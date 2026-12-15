"""Build the separate ODbL search database from a pinned, local BBBike PBF.

Only reading the PBF needs pyosmium. Fixtures and verification of shipped
packages work offline with the Python standard library.
"""

import argparse
import hashlib
import json
import re
import tempfile
import unicodedata
from collections import defaultdict
from datetime import datetime
from importlib.metadata import version
from math import hypot
from pathlib import Path
from typing import NamedTuple
from urllib.parse import urlsplit


OUTPUT = Path(__file__).resolve().parents[1] / "src" / "data"
OSMIUM = "4.2.0"
META = {
    "schema": 1,
    "source": "OpenStreetMap via BBBike",
    "sourceUrl": "https://download.bbbike.org/osm/bbbike/Turin/Turin.osm.pbf",
    "attribution": "© OpenStreetMap contributors",
    "licence": "ODbL-1.0",
    "creditUrl": "https://www.openstreetmap.org/copyright",
    "licenceUrl": "https://opendatacommons.org/licenses/odbl/1-0/",
    "sourceSha256": "da312c15c0f94f2d5ce7a961cd9ae51ddfa2cd11da209e3321ba5d29ac5ef0ee",
    "osmTimestamp": "2026-12-12T00:00:00Z",
    "retrievedAt": "2026-12-14",
    "bounds": [7.43, 44.941, 7.929, 45.21],
    "generator": "https://download.BBBike.org",
    "preparation": "Selected public objects, representative points and OSM municipality lookup. No interpolation.",
}
SOURCE_TIME = int(datetime.fromisoformat(META["osmTimestamp"].replace("Z", "+00:00")).timestamp())
BASE = [7_400_000, 44_900_000]
SOURCES = ["n", "w", "r"]
TYPES = ["point", "entrance", "surface", "poi"]
PACKAGES = ["osm-streets.json", "osm-civics.json", "osm-pois.json"]
POI_SCHEMA = 2  # nullable name for public amenities, optional source tags after cuisine
STREETS = frozenset("""
    primary secondary tertiary road residential living_street service pedestrian
    footway steps unclassified track cycleway trunk path busway
""".split())
AREAS = frozenset("city town village suburb quarter neighbourhood hamlet locality".split())
# Allow public destinations and facilities. Exclude private practitioners,
# dwellings, individual accommodation units and unclassified businesses.
PUBLIC_TAGS = {
    "amenity": """
        arts_centre atm bank bar bicycle_rental bicycle_repair_station bureau_de_change
        bus_station cafe car_rental car_sharing car_wash charging_station cinema clinic
        college community_centre conference_centre courthouse drinking_water driving_school
        events_venue exhibition_centre fast_food ferry_terminal food_court fountain fuel
        hospital ice_cream kindergarten language_school library marketplace music_school
        nightclub parcel_locker parking pharmacy place_of_worship planetarium police
        post_office pub public_bath restaurant school taxi theatre toilets townhall
        university veterinary water_point
    """,
    "shop": """
        alcohol antiques appliance art baby_goods bag bakery bathroom_furnishing beauty
        bed beverages bicycle books boutique butcher camera car car_parts car_repair
        carpet cheese chemist chocolate clothes coffee computer confectionery convenience
        copyshop cosmetics craft dairy deli department_store doityourself dry_cleaning
        electronics fabric farm fashion_accessories florist food frozen_food furniture
        games garden_centre general gift greengrocer grocery hairdresser hardware
        health_food hearing_aids herbalist hifi houseware jewelry kiosk kitchen laundry
        leather lighting locksmith mall medical_supply mobile_phone motorcycle music
        musical_instrument newsagent optician outdoor paint pasta pastry perfumery
        pet pet_grooming photo repair seafood second_hand sewing shoe_repair shoes
        sports stationery supermarket tailor tea telecommunication ticket tobacco
        toys travel_agency tyres variety_store video_games wine
    """,
    "tourism": "artwork attraction camp_site caravan_site gallery hostel hotel motel museum picnic_site viewpoint zoo",
    "healthcare": "blood_donation clinic hospital laboratory",
    "leisure": """
        bowling_alley dance dog_park escape_game fitness_centre fitness_station garden
        ice_rink miniature_golf nature_reserve park playground sports_centre sports_hall
        stadium swimming_pool water_park
    """,
    "historic": "archaeological_site bridge castle gate memorial monument ruins tower",
    "aeroway": "aerodrome terminal",
    "railway": "station halt",
    "office": "government coworking",
    "place": "square",
}
CATEGORIES = {key: frozenset(values.split()) for key, values in PUBLIC_TAGS.items()}
UTILITIES = frozenset("drinking_water toilets charging_station atm taxi fuel".split())
UTILITY_TAGS = frozenset(f"amenity:{key}" for key in UTILITIES)
PUBLIC_ACCESS = ("yes", "permissive", "designated")
YES_NO = ("yes", "no")

CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]")
PERSONAL = re.compile(
    r"@|https?:|www\.|(?:\d[ .()-]*){7}|\b(?:dott(?:or[ei]?|oressa|ssa)?|dr|arch|ing|privat[oaie])\b",
    re.IGNORECASE,
)
RESTRICTED = re.compile(
    r"\b(?:privat[oaie]|chius[oa] al pubblico|attività chiusa|probabilmente chiuso|"
    r"closed (?:to the public|for renovations)|24/7 closed|non accessibile|solo (?:soci|residenti))\b",
    re.IGNORECASE,
)
UNAVAILABLE = re.compile(
    r"\b(?:guast[oaie]|rott[oaie]|chius[oaie]|dismess[oaie]|inagibil[ei]|fuori (?:uso|servizio)|"
    r"non (?:più )?(?:funziona\w*|in funzione|presente|attiv[oaie]|accessibil[ei]|potabil[ei]|utilizzabil[ei])|"
    r"solo (?:per |ai )?(?:i )?(?:clienti|soci|residenti|dipendenti)|in (?:manutenzione|riparazione)|"
    r"riservat[oaie]|privat[oaie]|out of (?:order|service)|broken|no longer (?:exists|available)|"
    r"not (?:operational|working|accessible|potable|drinkable|in use)|non[- ]?potable|unsafe|"
    r"contamin\w*|closed|removed|unavailable|disused|decommissioned|abandoned|(?:staff|customers?|members?)[ -]only)\b",
    re.IGNORECASE,
)
NUMBER = re.compile(r"[1-9][0-9]{0,3}(?: *(?:bis|ter|quater|quinquies))?(?: *[/-]? *[a-z])?", re.I | re.ASCII)
POSTCODE = re.compile("[0-9]{5}")
CUISINE = re.compile(r"[a-zA-Z_]+(?:;[a-zA-Z_]+)*")
PHONE = re.compile(r"(?:\+39[ .-]?)?011(?:[ .-]?[0-9]){6,8}")
HOST = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:it|com|org|eu|net|info|biz|shop|store|club)")
EXTERNAL_HOSTS = frozenset("""
    google.com google.it facebook.com instagram.com tiktok.com youtube.com twitter.com
    wixsite.com wordpress.com tinyurl.com bitly.com linktr.ee paginegialle.it tripadvisor.it
    airbnb.it airbnb.com booking.com quandoo.com blogspot.com googleusercontent.com fb.com
""".split())

# Preserve the whole schedule, or omit it. In particular never remove exceptions
# or comments to manufacture a simpler recurring schedule.
CLOCK = r"(?:(?:[01]?[0-9]|2[0-3]):[0-5][0-9]|24:00)"
DAY = r"(?:Mo|Tu|We|Th|Fr|Sa|Su|PH|SH)"
MONTH = r"(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)"
DATE = rf"{MONTH}(?: (?:0?[1-9]|[12][0-9]|3[01]))?"
RULE = (
    rf"(?:{DATE}(?:-{DATE})? )?(?:{DAY}(?: *[-,] *{DAY})* )?"
    rf"(?:24/7|off|closed|{CLOCK} *- *{CLOCK})"
)
HOURS = re.compile(rf"{RULE}(?: *[;,] *{RULE})*")
DELIVERY_WINDOW = re.compile(rf"delivery @ \((?:{DAY}(?:-{DAY})? )?{CLOCK}-{CLOCK}\)")


def clean(value, limit=180):
    if not value or len(value) > limit or CONTROL.search(value):
        return None
    return " ".join(unicodedata.normalize("NFC", value).split()) or None


def label(value):
    text = clean(value)
    return text if text and ";" not in text and not PERSONAL.search(text) else None


def names(tags):
    name = label(tags.get("name:it")) or label(tags.get("name"))
    if not name:
        return None, []
    aliases = []
    seen = {name.casefold()}
    for key in ("name", "short_name", "alt_name", "name:en", "loc_name", "name:pms"):
        for candidate in tags.get(key, "").split(";"):
            alias = label(candidate)
            if alias and alias.casefold() not in seen:
                aliases.append(alias)
                seen.add(alias.casefold())
    return name, aliases[:6]


def landmark_aliases(tags, venue, city, name, aliases):
    """Use a mapped Italian article title only on the named destination itself.
    No Wikipedia lookup. An explicit municipality must agree with the object.
    """
    if not city or not name or venue not in (
        "amenity:place_of_worship", "amenity:theatre", "amenity:townhall", "amenity:university",
        "historic:castle", "tourism:attraction", "tourism:museum",
    ):
        return aliases
    article = tags.get("wikipedia", "")
    if not article.startswith("it:") or not re.fullmatch(r"Q[1-9]\d*", tags.get("wikidata", "")):
        return aliases
    title = label(article[3:])
    if not title or any(char in title for char in ":/#%[]{}"):
        return aliases
    if not title.endswith((" (" + city + ")", " di " + city)):
        return aliases
    # Keep the municipality verbatim. Existing complete names and aliases
    # already match a trailing city and can belong to another mapped site.
    if any(title.casefold().startswith(entry.casefold() + " ") or title.casefold() == entry.casefold()
           for entry in (name, *aliases)):
        return aliases
    return [*aliases, title][:6]


def public(tags):
    return (
        tags.get("access") in (None, "yes", "permissive", "customers", "designated")
        and not any(tags.get(k) for k in (
            "access:conditional", "contact:person", "contact:name", "military", "club",
        ))
        and tags.get("landuse") != "military"
        and not any(tags.get(k) not in (None, "no") for k in (
            "disused", "abandoned", "demolished", "construction", "proposed", "closed", "private",
        ))
    )


def delivery_geometry(tags):
    """A street reference only. A delivery window grants no access to a destination."""
    if tags.get("highway") not in ("pedestrian", "residential", "tertiary") or not DELIVERY_WINDOW.fullmatch(
            tags.get("access:conditional", "")):
        return False
    other = dict(tags)
    del other["access:conditional"]
    return (
        public(other) and "access" not in other and other.get("public") in (None, "yes")
        and other.get("foot") in (None, *PUBLIC_ACCESS) and "foot:conditional" not in other
        and other.get("motor_vehicle") in (None, "no")
        and "building" not in other and other.get("area") != "yes"
        and not any(k in CATEGORIES or k.startswith(("addr:", "contact:")) or RESTRICTED.search(value)
                    for k, value in other.items())
    )


def usable_utility(tags):
    """Conservative eligibility for a public-use search, never an availability claim."""
    kind = tags["amenity"]
    if (tags.get("access") not in (None, *PUBLIC_ACCESS)
            or tags.get("foot") not in (None, *PUBLIC_ACCESS)
            or tags.get("public") == "no" or (tags.get("indoor") in ("yes", "room") and not tags.get("access"))
            or tags.get("operational_status") not in (None, "operational")
            or tags.get("operational") not in (None, "yes")
            or tags.get("capacity") == "0"
            or any(tags.get(k) not in (None, "no") for k in (
                "seasonal", "intermittent", "removed", "decommissioned", "razed", "destroyed",
                "temporary", "out_of_service", "under_construction", "broken",
            ))
            or any(tags.get(f"{prefix}:amenity") for prefix in (
                "removed", "decommissioned", "razed", "destroyed", "construction", "proposed", "closed",
            ))):
        return False
    for key, value in dict(tags).items():
        field = key.split(":")[0]
        if field == "fixme" or key in (
            "foot:conditional", "access:conditional", "drinking_water:conditional", "toilets:access:conditional",
            "motorcar:conditional", "motor_vehicle:conditional", "vehicle:conditional",
        ):
            return False
        if field in ("description", "note", "name", "opening_hours") and UNAVAILABLE.search(value):
            return False
        if field == "opening_hours" and re.search(rf"\b{MONTH}\b", value):
            return False
    if kind == "drinking_water":
        return (all(tags.get(k) in (None, "yes") for k in (
            "drinking_water", "drinking_water:legal", "potable", "drink:water",
        )) and tags.get("fountain") not in ("decorative", "splash_pad"))
    if kind == "toilets":
        return (tags.get("toilets:access") in (None, *PUBLIC_ACCESS)
                and tags.get("toilets:position") not in ("urinal", "vespasiano")
                and tags.get("toilets") != "no")
    if kind == "atm":
        # A crypto exchange kiosk does not imply access to ordinary bank withdrawals.
        return (all(tags.get(k) != "no" for k in ("cash_out", "cash_withdrawal", "currency:EUR"))
                and all(tags.get(k) != "yes" for k in ("currency:XBT", "currency:BTC", "payment:onchain"))
                and not re.search("bitcoin|crypto", tags.get("name", ""), re.I))
    if kind in ("charging_station", "fuel"):
        if any(tags.get(k) not in (None, *PUBLIC_ACCESS) for k in ("motorcar", "motor_vehicle", "vehicle")):
            return False
        if kind == "charging_station" and tags.get("bicycle") == "yes" and not tags.get("motorcar"):
            return False
    return True


def accepts_unnamed(tags):
    # A rejected name may contain a private contact or a control character. Never
    # bring that record back as an anonymous facility or substitute its operator.
    if tags.get("amenity") == "pharmacy":
        if (tags.get("dispensing") != "yes" or tags.get("dispensing:conditional")
                or tags.get("prescription") == "no" or not usable_utility(tags)):
            return False
    elif tags.get("amenity") not in UTILITIES:
        return False
    return not any(
        key in ("name", "short_name", "official_name", "loc_name", "alt_name") or key.startswith("name:")
        for key in dict(tags)
    )


def poi_details(tag, tags):
    """Append only explicitly published, allowlisted values. Absence means unknown."""
    details = {}
    if tag in UTILITY_TAGS:
        if tags.get("access") in PUBLIC_ACCESS:
            details["access"] = tags["access"]
        if tags.get("fee") in YES_NO and not tags.get("fee:conditional"):
            details["fee"] = tags["fee"]
    if tag == "amenity:pharmacy" and tags.get("dispensing") in YES_NO:
        details["dispensing"] = tags["dispensing"]
    return [details] if details else []


def category(tags):
    if tags.get("building") in (
        "house", "residential", "detached", "apartments", "bungalow", "semidetached_house", "dormitory",
    ):
        return None
    if (tags.get("tourism") in ("guest_house", "apartment", "apartments")
            or tags.get("aerodrome:type") == "private"
            or tags.get("garden:type") in ("private", "residential")
            or tags.get("landuse") == "residential"
            or tags.get("foot") in ("no", "private", "permit")
            or tags.get("authentication:membership_card") == "yes"
            or tags.get("opening_hours", "").lower() in ("off", "closed")
            or any(RESTRICTED.search(tags.get(k, "")) for k in (
                "note", "description", "service_times", "opening_hours", "fixme",
            ))
            or any("airbnb." in tags.get(k, "").lower() for k in ("website", "contact:website"))):
        return None
    if tags.get("amenity") in UTILITIES and not usable_utility(tags):
        return None
    for key, values in CATEGORIES.items():
        value = tags.get(key)
        if value in values:
            if any(tags.get(f"{prefix}:{key}") for prefix in ("disused", "abandoned", "demolished")):
                return None
            return f"{key}:{value}"
    return None


def website(value):
    text = clean(value, 260)
    if not text or not re.fullmatch(r"https?://[A-Za-z0-9.-]+(?:/[-a-zA-Z0-9._~/]*)?", text):
        return None
    url = urlsplit(text)
    host = url.hostname or ""
    if not HOST.fullmatch(host) or "xn--" in host or ".." in url.path or "//" in url.path:
        return None
    if any(host == d or host.endswith("." + d) for d in EXTERNAL_HOSTS):
        return None
    return text


def matching(value, pattern, limit):
    text = clean(value, limit)
    return text if text and pattern.fullmatch(text) else None


def business_fields(tags):
    return [
        matching(tags.get("opening_hours"), HOURS, 480),
        matching(tags.get("contact:phone") or tags.get("phone"), PHONE, 30),
        website(tags.get("contact:website") or tags.get("website")),
        matching(tags.get("cuisine"), CUISINE, 90),
    ]


def address(tags):
    street = label(tags.get("addr:street"))
    number = matching(tags.get("addr:housenumber"), NUMBER, 24)
    if not street or any(tags.get(k) for k in ("addr:unit", "addr:flats", "addr:door", "addr:room")):
        number = None
    return street, number, label(tags.get("addr:city")), matching(tags.get("addr:postcode"), POSTCODE, 5)


def edges(ring):
    return zip(ring, ring[1:])


def midpoint(path):
    """Half the way length in a local equirectangular approximation at 45°N."""
    lengths = [hypot((bx - ax) * 0.706, by - ay) * 111195 for (ax, ay), (bx, by) in edges(path)]
    size = sum(lengths)
    remaining = size / 2
    for ((ax, ay), (bx, by)), length in zip(edges(path), lengths):
        if length and remaining <= length:
            t = remaining / length
            return (ax + (bx - ax) * t, ay + (by - ay) * t), round(size)
        remaining -= length
    return None


def crossing(edge, y):
    (ax, ay), (bx, by) = edge
    if (ay > y) == (by > y):
        return None
    return ax + (y - ay) * (bx - ax) / (by - ay)


def surface(polygons):
    """Pick a point inside a complete area, respecting holes. Never an entrance."""
    best = None
    for outer, holes in polygons:
        if len(outer) < 4 or outer[0] != outer[-1]:
            continue
        lo, hi = min(y for _, y in outer), max(y for _, y in outer)
        for fraction in (0.50001, 0.25001, 0.75001):
            y = lo + (hi - lo) * fraction
            xs = sorted(x for ring in [outer, *holes] for e in edges(ring)
                        if (x := crossing(e, y)) is not None)
            if len(xs) % 2:
                continue
            for left, right in zip(xs[::2], xs[1::2]):
                if right > left and (not best or right - left > best[0]):
                    best = (right - left, ((left + right) / 2, y))
    return best and best[1]


class Municipalities:
    """Index complete administrative multipolygons by sparse latitude strips."""

    def __init__(self):
        self.records = {}
        self.strips = defaultdict(list)

    def add(self, oid, title, timestamp, polygons):
        self.records[oid] = [title, timestamp]
        for outer, holes in polygons:
            indices = defaultdict(list)
            for ring in [outer, *holes]:
                for edge in edges(ring):
                    lo, hi = sorted(int(p[1] * 500) for p in edge)
                    for strip in range(lo, hi + 1):
                        indices[strip].append(edge)
            west, east = min(x for x, _ in outer), max(x for x, _ in outer)
            for strip, nearby in indices.items():
                self.strips[strip].append((west, east, oid, nearby))

    def resolve(self, point, city):
        # An explicit locality may be a frazione. Never override it or assign
        # the nearest town when no complete, unambiguous boundary contains it.
        if city:
            return city, None
        x, y = point
        ids = set()
        for west, east, oid, nearby in self.strips.get(int(y * 500), []):
            if not west <= x <= east:
                continue
            inside = False
            for edge in nearby:
                (ax, ay), (bx, by) = edge
                if ay == by == y and min(ax, bx) <= x <= max(ax, bx):
                    return None, None
                hit = crossing(edge, y)
                if hit == x or point == (ax, ay):
                    return None, None
                if hit is not None and hit > x:
                    inside = not inside
            if inside:
                ids.add(oid)
        if len(ids) != 1:
            return None, None
        oid = ids.pop()
        return self.records[oid][0], oid


def in_extract(point):
    west, south, east, north = META["bounds"]
    return point and west <= point[0] <= east and south <= point[1] <= north


def packed_id(kind, oid):
    if type(oid) is not int or oid <= 0 or oid * 3 + SOURCES.index(kind) >= 2**53:
        raise ValueError("Invalid OSM object ID")
    return oid * 3 + SOURCES.index(kind)


class Segment(NamedTuple):
    oid: int
    x: int
    y: int
    edited: int
    highway: str
    boundary: int | None
    length: int
    aliases: list


def representative(segments):
    """Select a real way midpoint near the length-weighted centre."""
    minor = {"path", "footway", "steps", "service", "track", "cycleway"}
    candidates = [s for s in segments if s.highway not in minor] or segments
    total = sum(max(s.length, 1) for s in candidates)
    x = sum(s.x * max(s.length, 1) for s in candidates) / total
    y = sum(s.y * max(s.length, 1) for s in candidates) / total
    return min(candidates, key=lambda s: (((s.x - x) * 0.706)**2 + (s.y - y)**2, -s.length, s.oid))


def line(document, *, ascii_only=False):
    return json.dumps(document, ensure_ascii=ascii_only, separators=(",", ":"), allow_nan=False)


class Database:
    def __init__(self, municipalities):
        self.municipalities = municipalities
        self.ways = defaultdict(list)
        self.delivery_ways = defaultdict(list)
        self.civics = defaultdict(list)
        self.areas = []
        self.pois = defaultdict(list)

    def collect(self, kind, oid, edited, tags, *, point=None, path=None, polygons=None):
        allowed = public(tags)
        if not allowed and not (kind == "w" and delivery_geometry(tags)):
            return
        name, aliases = names(tags)
        if kind == "w" and name and tags.get("highway") in STREETS:
            mid = midpoint(path)
            if mid and in_extract(mid[0]):
                (x, y), length = mid
                city, boundary = self.municipalities.resolve(mid[0], None)
                if allowed or boundary is not None:
                    ways = self.ways if allowed else self.delivery_ways
                    ways[name, city].append(Segment(
                        oid, round(x * 1e6), round(y * 1e6), edited, tags["highway"], boundary, length,
                        aliases if allowed else [],
                    ))
        if not allowed:
            return
        venue = category(tags) if name or accepts_unnamed(tags) else None
        area = kind == "n" and name and tags.get("place") in AREAS
        if not (area or venue or (tags.get("addr:street") and tags.get("addr:housenumber"))):
            return
        if kind == "w":
            point = surface([(path, [])])
        elif kind == "r":
            point = surface(polygons)
        if not in_extract(point):
            return
        street, number, city, postcode = address(tags)
        city, boundary = self.municipalities.resolve(point, city)
        x, y = (round(value * 1e6) for value in point)
        source = packed_id(kind, oid)
        # An excluded establishment cannot reappear as a direct civic hit.
        has_place_tag = any(tags.get(k) for k in CATEGORIES)
        if street and number and (venue or not has_place_tag):
            if venue:
                role = "poi"
            elif kind != "n":
                role = "surface"
            elif tags.get("entrance") not in (None, "no"):
                role = "entrance"
            else:
                role = "point"
            self.civics[street, city].append([
                number, postcode, source, x - BASE[0], y - BASE[1], edited, TYPES.index(role), boundary,
            ])
        if area:
            self.areas.append([name, tags["place"], aliases or None, oid, x, y, edited, city, boundary])
        if venue:
            # An unnamed pharmacy is a mapped facility. Do not assign a business,
            # operator contacts or a weekly schedule to it.
            fields = [None] * 4 if not name and venue == "amenity:pharmacy" else business_fields(tags)
            aliases = landmark_aliases(tags, venue, city, name, aliases)
            self.pois[venue].append([
                name, source, x, y, edited, aliases or None, street, number, city, postcode, boundary,
                *fields, *poi_details(venue, tags),
            ])

    def packages(self):
        streets, groups = [], []
        # A delivery-controlled way can fill a civic-only group, never add or move a street.
        for key in sorted(self.ways.keys() | self.civics.keys(), key=lambda key: (key[0], key[1] or "")):
            ways = self.ways.get(key) or self.delivery_ways.get(key, [])
            segment = list(representative(ways)[:6]) if ways else None
            aliases = sorted({alias for way in ways for alias in way.aliases})
            addresses = self.civics.get(key)
            streets.append([*key, segment, aliases or None, len(groups) if addresses else None])
            if addresses:
                rows = sorted(addresses, key=lambda row: (row[0].casefold(), row[6], row[2]))
                # Metro sees one string per street. Decode only a matching group on device.
                groups.append(line(rows))
        boundaries = {str(k): v for k, v in sorted(self.municipalities.records.items())}
        areas = sorted(self.areas, key=lambda row: (row[0], row[3]))
        categories = {key: sorted(rows, key=lambda row: (row[0] or "", row[1])) for key, rows in sorted(self.pois.items())}
        return {
            "osm-streets.json": dict(meta=META, boundaries=boundaries, areas=areas, streets=streets),
            "osm-civics.json": dict(meta=META, base=BASE, types=TYPES, sources=SOURCES, groups=groups),
            "osm-pois.json": dict(meta=META, poiSchema=POI_SCHEMA, sources=SOURCES, categories=categories),
        }


def coordinates(nodes):
    return [(ref.location.lon, ref.location.lat) for ref in nodes]


def rings(area):
    for outer in area.outer_rings():
        yield coordinates(outer), [coordinates(hole) for hole in area.inner_rings(outer)]


def input_header(header):
    box = header.box()
    bounds = [box.bottom_left.lon, box.bottom_left.lat, box.top_right.lon, box.top_right.lat]
    timestamp = header.get("osmosis_replication_timestamp") or header.get("timestamp")
    if bounds != META["bounds"] or timestamp != META["osmTimestamp"] or header.get("generator") != META["generator"]:
        raise ValueError("Unexpected OSM source bounds, date or generator")


def extract(path):
    if hashlib.sha256(path.read_bytes()).hexdigest() != META["sourceSha256"]:
        raise ValueError("Source SHA-256 mismatch. A new BBBike snapshot needs a reviewed pin.")
    import osmium as osm

    if version("osmium") != OSMIUM:
        raise ValueError(f"Regeneration requires osmium=={OSMIUM}")
    input_header(osm.FileProcessor(path).header)
    municipalities = Municipalities()
    admin = osm.filter.KeyFilter("admin_level")
    for area in osm.FileProcessor(path).with_areas(admin).with_filter(osm.filter.KeyFilter("admin_level")):
        if area.type_str() != "a" or area.from_way():
            continue
        if area.tags.get("admin_level") == "8" and area.tags.get("boundary") == "administrative":
            name, _ = names(area.tags)
            if name:
                municipalities.add(area.orig_id(), name, int(area.timestamp.timestamp()), rings(area))

    db = Database(municipalities)
    keys = ("highway", "addr:street", *CATEGORIES)
    processor = osm.FileProcessor(path).with_areas(osm.filter.KeyFilter(*keys)).with_filter(osm.filter.KeyFilter(*keys))
    for obj in processor:
        kind, tags, edited = obj.type_str(), obj.tags, int(obj.timestamp.timestamp())
        if kind == "n" and obj.location.valid():
            db.collect(kind, obj.id, edited, tags, point=(obj.location.lon, obj.location.lat))
        elif kind == "w" and len(obj.nodes) >= 2 and all(ref.location.valid() for ref in obj.nodes):
            db.collect(kind, obj.id, edited, tags, path=coordinates(obj.nodes))
        elif kind == "a" and not obj.from_way():
            # Only assembled relation polygons. Closed ways have already been handled.
            db.collect("r", obj.orig_id(), edited, tags, polygons=rings(obj))
    return db.packages()


def require(valid, message):
    if not valid:
        raise ValueError(message)


def validate(packages):
    """Check all public references and return coverage for the manifest."""
    require(set(packages) == set(PACKAGES), "Unexpected OSM files")
    directory, civics, pois = (packages[name] for name in PACKAGES)
    require(set(directory) == {"meta", "boundaries", "areas", "streets"}
            and set(civics) == {"meta", "base", "types", "sources", "groups"}
            and set(pois) == {"meta", "poiSchema", "sources", "categories"}, "Unexpected OSM fields")
    require(pois["poiSchema"] == POI_SCHEMA, "Unexpected OSM POI schema")
    require(all(line(package["meta"]) == line(META) for package in packages.values()), "Missing OSM provenance")
    require(civics["types"] == TYPES and civics["base"] == BASE, "Unexpected civic encoding")
    require(civics["sources"] == pois["sources"] == SOURCES, "Unexpected source key")
    boundaries = directory["boundaries"]

    def stamp(t):
        require(type(t) is int and 1_072_915_200 <= t <= SOURCE_TIME, "Invalid source timestamp")

    def point(source, x, y, edited, city, boundary, seen):
        require(type(source) is int and 3 <= source < 2**53 and source not in seen, "Invalid or duplicate OSM ID")
        seen.add(source)
        require(type(x) is int and type(y) is int and in_extract((x / 1e6, y / 1e6)), "Point outside extract")
        stamp(edited)
        require(city is None or label(city) == city, "Invalid locality")
        require(boundary is None or (type(boundary) is int and str(boundary) in boundaries
                and boundaries[str(boundary)][0] == city), "Incorrect municipality reference")

    def title(name, aliases):
        require(name and label(name) == name and all(label(a) == a for a in aliases or []), "Invalid name")

    for key, (name, edited) in boundaries.items():
        require(str(int(key)) == key and int(key) > 0, "Invalid boundary")
        title(name, None)
        stamp(edited)
    seen_areas = set()
    for name, tag, aliases, oid, x, y, edited, city, boundary in directory["areas"]:
        title(name, aliases)
        require(tag in AREAS, "Invalid place type")
        point(packed_id("n", oid), x, y, edited, city, boundary, seen_areas)

    seen_ways, seen_civics, poi_addresses = set(), set(), {}
    group_count = largest = city_from_boundary = unknown_city = 0
    roles = dict.fromkeys(TYPES, 0)
    previous = None
    for name, city, way, aliases, group in directory["streets"]:
        title(name, aliases)
        key = (name, city or "")
        require(previous is None or previous < key, "Unsorted or duplicate street group")
        previous = key
        require(way or group is not None, "Empty street")
        if way:
            oid, x, y, edited, highway, boundary = way
            require(highway in STREETS, "Invalid highway")
            point(packed_id("w", oid), x, y, edited, city, boundary, seen_ways)
        if group is None:
            continue
        require(type(group) is int and group == group_count < len(civics["groups"]), "Invalid civic group")
        group_count += 1
        payload = civics["groups"][group]
        require(isinstance(payload, str), "Civic rows must stay packed")
        rows = json.loads(payload)
        require(rows and line(rows) == payload, "Empty or non-canonical civic group")
        require(rows == sorted(rows, key=lambda row: (row[0].casefold(), row[6], row[2])), "Unsorted civics")
        largest = max(largest, len(rows))
        for number, postcode, source, dx, dy, edited, role, boundary in rows:
            require(NUMBER.fullmatch(number) and (postcode is None or POSTCODE.fullmatch(postcode)),
                    "Invalid street number or postcode")
            require(type(role) is int and 0 <= role < len(TYPES), "Invalid civic role")
            require(type(dx) is int and type(dy) is int, "Invalid address offset")
            point(source, dx + BASE[0], dy + BASE[1], edited, city, boundary, seen_civics)
            if TYPES[role] in ("point", "entrance"):
                require(source % 3 == 0, "Only nodes can be direct address points")
            elif TYPES[role] == "surface":
                require(source % 3 != 0, "An address surface must be a way or relation")
            else:
                poi_addresses[source] = (name, number, city, postcode, boundary, dx + BASE[0], dy + BASE[1], edited)
            roles[TYPES[role]] += 1
            city_from_boundary += boundary is not None
            unknown_city += city is None
    require(group_count == len(civics["groups"]), "Unreferenced civic group")

    seen_pois = set()
    utilities = {key: dict(total=0, unnamed=0, withAccess=0, withFee=0) for key in sorted(UTILITIES)}
    dispensing = dict(yes=0, no=0, unknown=0)
    with_hours = with_phone = with_website = 0
    for category_key, rows in pois["categories"].items():
        key, value = category_key.split(":")
        require(value in CATEGORIES.get(key, ()), "Unexpected POI category")
        for row in rows:
            require(len(row) in (15, 16), "Unexpected POI row length")
            name, source, x, y, edited, aliases, street, nr, city, pc, boundary, hours, phone, web, cuisine = row[:15]
            details = row[15] if len(row) == 16 else {}
            require(isinstance(details, dict) and row[15:] == poi_details(category_key, details), "Invalid POI details")
            if name is None:
                pharmacy = (category_key == "amenity:pharmacy" and details.get("dispensing") == "yes"
                            and row[11:15] == [None] * 4)
                require((category_key in UTILITY_TAGS or pharmacy) and aliases is None, "Invalid unnamed POI")
            else:
                title(name, aliases)
            if category_key in UTILITY_TAGS:
                counts = utilities[value]
                counts["total"] += 1
                counts["unnamed"] += name is None
                counts["withAccess"] += "access" in details
                counts["withFee"] += "fee" in details
            if category_key == "amenity:pharmacy":
                dispensing[details.get("dispensing", "unknown")] += 1
            point(source, x, y, edited, city, boundary, seen_pois)
            require((street, nr, city, pc) == address({
                "addr:street": street, "addr:housenumber": nr, "addr:city": city, "addr:postcode": pc,
            }), "Invalid POI address")
            if nr:
                require(poi_addresses.pop(source, None) == (street, nr, city, pc, boundary, x, y, edited),
                        "POI does not match civic source")
            require(row[11:15] == business_fields({
                "opening_hours": hours, "phone": phone, "website": web, "cuisine": cuisine,
            }), "Invalid business details")
            with_hours += hours is not None
            with_phone += phone is not None
            with_website += web is not None
    require(not poi_addresses, "Unmatched POI address")
    return dict(
        municipalityRecords=len(boundaries), areaRecords=len(seen_areas),
        streetGroups=len(directory["streets"]), namedStreetGroups=len(seen_ways),
        civicGroups=group_count, maxCivicGroup=largest, civicRecords=len(seen_civics),
        civicRoles=roles, civicMunicipalityLookup=city_from_boundary, civicUnknownCity=unknown_city,
        pois=len(seen_pois), poiSchema=POI_SCHEMA, utilities=utilities, pharmacyDispensing=dispensing,
        withHours=with_hours, withPhone=with_phone, withWebsite=with_website,
    )


def build(packages):
    counts = validate(packages)
    # Category searches need only these names and centres. Loading the entire
    # street directory here would delay the first keystroke.
    cities = [area[:6] for area in packages["osm-streets.json"]["areas"]
              if area[1] in ("city", "town") or (area[1] == "village" and area[0] == area[7])]
    # Identify a district plus its actual municipality without guessing the
    # nearest town or loading the street directory while the user is typing.
    district_cities = {str(area[3]): area[7] for area in packages["osm-streets.json"]["areas"]
                       if area[1] in ("suburb", "quarter", "neighbourhood") and area[7]}
    # Civic rows contain only ASCII. Escaping the copyright sign in the JSON
    # metadata also keeps large group strings in narrow storage in JavaScriptCore.
    files = {name: (line(packages[name], ascii_only=name == "osm-civics.json") + "\n").encode()
             for name in PACKAGES}
    manifest = dict(
        meta=META, osmium=OSMIUM, **counts, searchCities=cities, districtCities=district_cities,
        totalBytes=sum(map(len, files.values())),
        files=[dict(name=name, bytes=len(blob), sha256=hashlib.sha256(blob).hexdigest())
               for name, blob in files.items()],
    )
    files["osm-manifest.json"] = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode()
    return files


def write(files, output):
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output) as temp:
        for name, data in files.items():
            (Path(temp) / name).write_bytes(data)
        for name in files:  # manifest last
            (Path(temp) / name).replace(output / name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pbf", type=Path, help="Local copy of the pinned Turin.osm.pbf")
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()
    files = build(extract(args.pbf))
    write(files, args.output)
    print(files["osm-manifest.json"].decode(), end="")
