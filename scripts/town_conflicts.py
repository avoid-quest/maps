"""Reproduce the reviewed town disagreements in one Overture release."""

import argparse
import hashlib
import io
import json
import math
import zipfile
from collections import defaultdict
from pathlib import Path

import italian_towns


DATA = Path(__file__).resolve().parents[1] / "src/data"
OUTPUT = DATA / "town-conflicts.json"
RELEASE = "2026-09-23.1"
PLACES_SHA256 = "0698a38c0cf2527f3adb22517f03ec915b518659fbbb511c26a02297b3763ce3"
SEAT_METERS = 15_000
NEARBY_METERS = 12_000


def distance(a, b):
    lat, lon, other_lat, other_lon = map(math.radians, (*a, *b))
    h = (math.sin((lat - other_lat) / 2) ** 2
         + math.cos(lat) * math.cos(other_lat) * math.sin((lon - other_lon) / 2) ** 2)
    return 12_742_000 * math.asin(math.sqrt(h))


def town(address):
    stem, _, suffix = (address or "").rpartition(",")
    return italian_towns.normalize(suffix) if stem.strip() else ""


def review(rows, lines):
    """Keep the original Overture fields only. Never assign a new point."""
    keys = {town(row[7]) for row in rows} - {""}
    namesakes = defaultdict(list)

    def country():
        for line in lines:
            row = line.rstrip("\r\n").split("\t")
            if len(row) == 19 and row[8] == "IT" and row[6] in ("A", "P", "L"):
                names = {italian_towns.normalize(s) for s in (row[1], row[2], *row[3].split(","))}
                for key in names & keys:
                    namesakes[key].append((row[0], row[7], (float(row[4]), float(row[5]))))
            yield line

    # A small municipality outside Piemonte can still appear in a Turin
    # business address. Retain the same uniqueness and seat checks as search.
    seats = italian_towns.select(country(), include_small=True)["towns"]
    municipalities = {}
    exceptions = {}
    for row in rows:
        identity = "overture:" + row[0]
        name, lat, lon, address = row[1], row[2], row[3], row[7]
        key = town(address)
        if not key or any(distance((lat, lon), p) < NEARBY_METERS for _, _, p in namesakes[key]):
            continue
        record = [address, lat, lon]
        seat = seats.get(key)
        if seat and distance((lat, lon), seat[4:6]) >= SEAT_METERS:
            municipalities[identity] = record
            continue

        # Neither exception is a municipality. Never generalise these to
        # arbitrary hamlets, foreign-looking addresses or website strings.
        if (row[0] == "f639305e-fed4-4e94-8143-1c881c8eb4e1" and name == "Favoreat"
                and address == "VIA COGNETTI DE MARTIIS SALVATORE 21, CASE GHISIOLO"
                and len(namesakes[key]) == 1):
            identifier, kind, point = namesakes[key][0]
            if (identifier, kind) == ("9033495", "PPL") and distance((lat, lon), point) > 200_000:
                exceptions[identity] = [*record, name]
        if (row[0] == "881ae9bb-d9bb-44b1-8417-c2aa91b5b2d9" and name == "Field & Stream"
                and address == "5511 Elmore Avenue, Suite B, Davenport"
                and row[8] == "https://stores.fieldandstreamshop.com/ia/davenport/4615/"
                and not namesakes[key]):
            exceptions[identity] = [*record, name, row[8]]
    return municipalities, exceptions


def generate(path):
    archive = path.read_bytes()
    if hashlib.sha256(archive).hexdigest() != italian_towns.META["sourceSha256"]:
        raise ValueError("Expected the pinned GeoNames IT.zip")
    compact = (DATA / "places.compact.json").read_bytes()
    if hashlib.sha256(compact).hexdigest() != PLACES_SHA256:
        raise ValueError("Review the changed Overture package before regenerating")
    catalog = json.loads(compact)
    if catalog["release"] != RELEASE:
        raise ValueError("Unexpected Overture release")
    with zipfile.ZipFile(io.BytesIO(archive)) as source, source.open("IT.txt") as country:
        municipalities, exceptions = review(catalog["places"], io.TextIOWrapper(country, encoding="utf-8"))
    if len(municipalities) != 50 or len(exceptions) != 2:
        raise ValueError("Review the changed selection before regenerating")
    data = {
        "schema": 1, "release": RELEASE, "placesSha256": PLACES_SHA256,
        "geoNames": {k: v for k, v in italian_towns.META.items() if k not in ("schema", "preparation")},
        "preparation": "Selected unchanged Overture Maps IDs, addresses and pins after town review. See licenses.json and docs/development/town-conflicts.md.",
        "municipalities": municipalities, "exceptions": exceptions,
    }
    return (json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="Local copy of IT.zip")
    parser.add_argument("--check", action="store_true", help="Compare bytes without modifying the review")
    args = parser.parse_args()
    generated = generate(args.archive)
    if args.check:
        if generated != OUTPUT.read_bytes():
            raise SystemExit("Town conflicts differ from the reviewed extract")
    else:
        OUTPUT.write_bytes(generated)
    print(len(generated), "bytes", hashlib.sha256(generated).hexdigest())
