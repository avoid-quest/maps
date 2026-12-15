"""Offline geometry, privacy and package checks. No osmium install or PBF required."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import osm_places as osm


POINT = (7.68, 45.07)
STAMP = 1_700_000_000
ADDRESS = {"addr:street": "Via Esempio", "addr:housenumber": "14 bis/A"}
VENUE = {
    "name": "Caffè Esempio", "amenity": "cafe", "opening_hours": "Mo-Su 12:00-01:00",
    "phone": "+39 011 0000000", "website": "https://example.org/caffe", "cuisine": "italian;coffee_shop",
}


def rectangle(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)]


def fixture(reverse=False):
    boundaries = osm.Municipalities()
    boundaries.add(1, "Città", STAMP, [(rectangle(7.6, 45.0, 7.7, 45.1), [])])
    db = osm.Database(boundaries)
    building = rectangle(7.67, 45.06, 7.69, 45.08)
    street = {"name": "Via Esempio", "highway": "residential", "alt_name": "Via Esempio;V. Esempio"}
    records = [
        ("w", 27, street, {"path": [(7.67, 45.06), (7.69, 45.08)]}),
        ("w", 29, {**street, "highway": "footway"}, {"path": [(7.62, 45.04), (7.66, 45.05)]}),
        ("n", 4_300_000_000, ADDRESS, {"point": POINT}),
        ("n", 1, {**ADDRESS, "entrance": "main"}, {"point": POINT}),
        ("n", 2, {**ADDRESS, "addr:city": "Frazione", "addr:housenumber": "2"}, {"point": POINT}),
        ("w", 1, {**ADDRESS, "building": "yes"}, {"path": building}),
        ("r", 1, {**ADDRESS, **VENUE}, {"polygons": [(building, [])]}),
        ("n", 4, {"place": "city", "name": "Città", "name:en": "City"}, {"point": POINT}),
        ("n", 5, {"name": "Caffè Zero", "amenity": "cafe"}, {"point": POINT}),
    ]
    for kind, oid, tags, geometry in reversed(records) if reverse else records:
        db.collect(kind, oid, STAMP, tags, **geometry)
    return db.packages()


class GeometryTests(unittest.TestCase):
    def test_midpoint_lies_on_a_real_segment_even_when_the_road_bends(self):
        path = [(7.6, 45.0), (7.6, 45.04), (7.61, 45.04)]
        (x, y), _ = osm.midpoint(path)
        self.assertEqual(x, path[0][0])
        self.assertGreater(y, 45.0)
        self.assertLess(y, 45.04)
        self.assertIsNone(osm.midpoint([POINT, POINT]))
        directory = fixture()["osm-streets.json"]
        row = directory["streets"][0]
        self.assertEqual(row[:2], ["Via Esempio", "Città"])
        self.assertEqual(row[2], [27, 7_680_000, 45_070_000, STAMP, "residential", 1])
        self.assertEqual(row[3], ["V. Esempio"])
        self.assertIsNone(directory["streets"][1][2], "No synthetic street from a civic point")

    def test_delivery_window_fills_only_missing_geometry_in_the_same_municipality(self):
        bounds = osm.Municipalities()
        bounds.add(1, "Città", STAMP, [(rectangle(7.6, 45, 7.7, 45.1), [])])
        db = osm.Database(bounds)
        tags = {"name": "Via Esempio", "highway": "tertiary", "motor_vehicle": "no",
                "access:conditional": "delivery @ (Mo-Sa 10:30-12:30)", "short_name": "Altra via"}
        path = [(7.67, 45.06), (7.69, 45.08)]
        db.collect("w", 42, STAMP, tags, path=path)
        self.assertEqual(db.packages()["osm-streets.json"]["streets"], [])
        db.collect("n", 1, STAMP, {**ADDRESS, "addr:city": "Altrove"}, point=POINT)
        self.assertIsNone(db.packages()["osm-streets.json"]["streets"][0][2])
        db.collect("n", 2, STAMP, ADDRESS, point=POINT)
        data = db.packages()
        row = data["osm-streets.json"]["streets"][1]
        self.assertEqual(row, ["Via Esempio", "Città", [42, 7_680_000, 45_070_000, STAMP, "tertiary", 1], None, 1])
        db.collect("w", 43, STAMP, {"name": "Via Esempio", "highway": "footway"},
                   path=[(7.62, 45.04), (7.66, 45.05)])
        preferred = db.packages()
        self.assertEqual(preferred["osm-streets.json"]["streets"][1][2][0], 43)
        self.assertEqual(preferred["osm-civics.json"], data["osm-civics.json"])
        self.assertEqual(preferred["osm-pois.json"], data["osm-pois.json"])
        unknown = osm.Database(osm.Municipalities())
        unknown.collect("n", 1, STAMP, ADDRESS, point=POINT)
        unknown.collect("w", 42, STAMP, tags, path=path)
        self.assertIsNone(unknown.packages()["osm-streets.json"]["streets"][0][2])

    def test_delivery_window_does_not_open_a_private_street_venue_or_address(self):
        bounds = osm.Municipalities()
        bounds.add(1, "Città", STAMP, [(rectangle(7.6, 45, 7.7, 45.1), [])])

        def civic_only():
            db = osm.Database(bounds)
            db.collect("n", 1, STAMP, ADDRESS, point=POINT)
            return db

        baseline = civic_only().packages()
        tags = {"name": "Via Esempio", "highway": "residential", "access:conditional": "delivery @ (10:30-16:00)"}
        path = rectangle(7.67, 45.06, 7.69, 45.08)
        for extra in (
            {"access": "private"}, {"private": "yes"}, {"public": "no"}, {"military": "yes"},
            {"foot": "no"}, {"foot:conditional": "no @ Mo"}, {"highway": "service"},
            {"motor_vehicle": "private"}, {"vehicle": "private"}, {"construction": "yes"},
            {"contact:person": "secret"}, {"contact:name": "secret"}, {"landuse": "military"},
            {"note:it": "Area privata"}, {"description": "Closed to the public"},
            {"motor_vehicle:conditional": "private @ Sa"}, {"contact:email": "test@example.org"},
            {"access:conditional": "no @ (10:30-16:00)"}, {"access:conditional": "delivery @ (bad)"},
            {"access:conditional": "delivery @ (10:30-16:00); private @ Sa"},
            {"amenity": "cafe"}, ADDRESS, {"area": "yes"}, {"building": "house"}, {"name": "test@example.org"},
        ):
            with self.subTest(extra=extra):
                db = civic_only()
                db.collect("w", 2, STAMP, {**tags, **extra}, path=path)
                self.assertEqual(db.packages(), baseline)
        db = civic_only()
        db.collect("n", 3, STAMP, {**tags, **VENUE, **ADDRESS}, point=POINT)
        self.assertEqual(db.packages(), baseline)

    def test_surface_and_municipality_skip_holes_overlaps_and_edges(self):
        outer = rectangle(7.60, 45, 7.75, 45.1)
        hole = rectangle(7.63, 45.01, 7.71, 45.09)
        boundary = [(outer, [hole])]
        db = osm.Municipalities()
        db.add(1, "Città", STAMP, boundary)
        self.assertEqual(db.resolve(osm.surface(boundary), None), ("Città", 1))
        self.assertIsNone(osm.surface([(outer[:-1], [])]))
        for point in (POINT, (7.60, 45.05), (7.61, 45), (7.63, 45.05), (7.81, 45.0)):
            self.assertEqual(db.resolve(point, None), (None, None), point)
        self.assertEqual(db.resolve((7.61, 45.03), "Frazione"), ("Frazione", None))
        db.add(2, "Altra", STAMP, [(rectangle(7.60, 45, 7.62, 45.1), [])])
        self.assertEqual(db.resolve((7.61, 45.03), None), (None, None))

    def test_invalid_or_outside_geometries_are_omitted_without_clamping(self):
        db = osm.Database(osm.Municipalities())
        db.collect("n", 1, STAMP, {**VENUE, **ADDRESS}, point=(7.99, 45.1))
        db.collect("w", 2, STAMP, {**VENUE, **ADDRESS}, path=[POINT, (7.69, 45.07)])
        self.assertEqual((db.pois, db.civics), ({}, {}))


class SelectionTests(unittest.TestCase):
    def test_only_named_landmarks_accept_an_italian_article_title_for_their_own_city(self):
        tags = {"name": "Cattedrale", "amenity": "place_of_worship", "wikidata": "Q123",
                "addr:city": "Torino", "wikipedia": "it:Duomo di Torino", "alt_name": "La cattedrale"}

        def aliases(extra):
            db = osm.Database(osm.Municipalities())
            db.collect("n", 1, STAMP, {**tags, **extra}, point=POINT)
            row, = next(iter(db.pois.values()))
            self.assertEqual(row[0], tags["name"])
            return row[5]

        self.assertEqual(aliases({}), ["La cattedrale", "Duomo di Torino"])
        self.assertEqual(aliases({"wikipedia": "it:Duomo (Torino)"}), ["La cattedrale", "Duomo (Torino)"])
        for extra in (
            {"amenity": "cafe"}, {"wikidata": ""}, {"addr:city": "Chieri"}, {"addr:city": ""},
            {"wikipedia": "en:Duomo di Torino"}, {"wikipedia": "it:Duomo"},
            {"wikipedia": "it:Duomo#Cappella di Torino"}, {"wikipedia": "it:Test@example.org (Torino)"},
            {"wikipedia": "it:Cattedrale di Torino"}, {"wikipedia": "it:La cattedrale (Torino)"},
        ):
            with self.subTest(extra=extra):
                self.assertEqual(aliases(extra), ["La cattedrale"])
        for extra in ({"access": "permit"}, {"description": "Chiuso al pubblico"}, {"name": ""}):
            db = osm.Database(osm.Municipalities())
            db.collect("n", 1, STAMP, {**tags, **extra}, point=POINT)
            self.assertFalse(db.pois)

    def test_public_utilities_need_no_name_and_never_use_an_operator_as_the_name(self):
        db = osm.Database(osm.Municipalities())
        for oid, kind in enumerate(("drinking_water", "toilets", "charging_station", "atm", "taxi", "fuel"), 1):
            db.collect("n", oid, STAMP, {
                "amenity": kind, "access": "permissive", "fee": "yes", "operator": "secret", "brand": "secret",
            }, point=POINT)
            row, = db.pois["amenity:" + kind]
            self.assertIsNone(row[0])
            self.assertIsNone(row[5])
            self.assertEqual(row[15], {"access": "permissive", "fee": "yes"})
        db.collect("n", 11, STAMP, {"amenity": "fuel", "name": "Esempio", "fee": "no"}, point=POINT)
        db.collect("n", 12, STAMP, {"amenity": "atm", "fee": "secret"}, point=POINT)
        db.collect("n", 13, STAMP, {"amenity": "toilets", "fee": "no", "fee:conditional": "yes @ Sa"}, point=POINT)
        output = db.packages()
        self.assertNotIn("secret", osm.line(output))
        groups = output["osm-pois.json"]["categories"]
        self.assertEqual([row[0] for row in groups["amenity:fuel"]], [None, "Esempio"])
        self.assertEqual(groups["amenity:fuel"][1][15], {"fee": "no"})
        self.assertEqual(len(groups["amenity:atm"][1]), 15)
        self.assertEqual(len(groups["amenity:toilets"][1]), 15)
        self.assertEqual(osm.validate(output)["utilities"]["fuel"],
                         {"total": 2, "unnamed": 1, "withAccess": 1, "withFee": 2})

    def test_an_invalid_name_or_a_restricted_utility_is_never_an_anonymous_hit_or_a_civic(self):
        blocked = (
            {"name": "test@example.org"}, {"name": "Dottore Esempio"}, {"name:it": "Privato"},
            {"alt_name": "secret"}, {"name:fr": "secret"}, {"official_name": "secret"},
            {"amenity": "pharmacy"}, {"shop": "supermarket", "amenity": "restaurant"},
        )
        shared = (
            {"access": "customers"}, {"access": "private"}, {"access": "permit"}, {"access": "unknown"},
            {"foot": "customers"}, {"public": "no"}, {"indoor": "room"}, {"access:conditional": "yes @ Mo"},
            {"seasonal": "yes"}, {"seasonal": "spring;summer;autumn"}, {"intermittent": "yes"},
            {"opening_hours": "May-Sep Mo-Su 08:00-20:00"}, {"foot:conditional": "no @ Su"},
            {"disused:amenity": "atm"}, {"construction:amenity": "toilets"}, {"removed": "yes"},
            {"operational_status": "non-operational"}, {"abandoned": "yes"}, {"capacity": "0"},
            {"fixme": "Bagno non presente o non più accessibile."}, {"description:it": "Guasta da ieri"},
            {"note": "non funzionante"}, {"description": "Out of order"}, {"building": "house"},
        )
        specific = {
            "drinking_water": [{"drinking_water": "no"}, {"potable": "unknown"}, {"drinking_water:legal": "no"},
                               {"fountain": "decorative"}, {"note": "Acqua non potabile"},
                               {"drinking_water:conditional": "no @ summer"}, {"description": "Non-potable"}],
            "toilets": [{"toilets:access": "private"}, {"toilets:position": "urinal"}],
            "charging_station": [{"motorcar": "no"}, {"bicycle": "yes"}, {"authentication:membership_card": "yes"}],
            "fuel": [{"motor_vehicle": "private"}],
            "atm": [{"cash_out": "no"}, {"payment:onchain": "yes"}, {"currency:XBT": "yes"}],
        }
        cases = [{"amenity": "atm", **extra} for extra in blocked]
        for kind in osm.UTILITIES:
            for name in ({}, {"name": "Esempio"}):
                cases.extend({"amenity": kind, **name, **extra} for extra in (*shared, *specific.get(kind, [])))
        for tags in cases:
            with self.subTest(tags=tags):
                db = osm.Database(osm.Municipalities())
                db.collect("n", 1, STAMP, {**ADDRESS, **tags}, point=POINT)
                self.assertEqual((db.pois, db.civics), ({}, {}))

    def test_unnamed_pharmacy_requires_explicit_dispensing_and_retains_no_business_fields(self):
        tags = {**ADDRESS, "amenity": "pharmacy", "dispensing": "yes", "operator": "secret", "brand": "secret",
                "phone": "+39 011 0000000", "website": "https://example.org", "opening_hours": "24/7"}
        db = osm.Database(osm.Municipalities())
        db.collect("n", 1, STAMP, tags, point=POINT)
        row, = db.pois["amenity:pharmacy"]
        self.assertEqual(row[:6], [None, 3, 7_680_000, 45_070_000, STAMP, None])
        self.assertEqual(row[6:8], ["Via Esempio", "14 bis/A"])
        self.assertEqual(row[11:], [None, None, None, None, {"dispensing": "yes"}])
        self.assertNotIn("secret", osm.line(db.packages()))
        self.assertEqual(osm.validate(db.packages())["pharmacyDispensing"]["yes"], 1)
        for extra in (
            {"name": "Dottore Esempio"}, {"name:it": "test@example.org"}, {"official_name": "secret"},
            {"short_name": "secret"}, {"alt_name": "secret"}, {"contact:person": "secret"},
            {"access": "private"}, {"access": "permit"}, {"access": "customers"}, {"indoor": "yes"},
            {"dispensing": "no"}, {"dispensing": "unknown"}, {"dispensing:conditional": "no @ Su"},
            {"prescription": "no"}, {"description": "Fuori servizio"}, {"disused:amenity": "pharmacy"},
        ):
            with self.subTest(extra=extra):
                rejected = osm.Database(osm.Municipalities())
                rejected.collect("n", 1, STAMP, {**tags, **extra}, point=POINT)
                self.assertEqual((rejected.pois, rejected.civics), ({}, {}))
        for index, value in ((5, ["alias"]), (11, "24/7"), (12, tags["phone"]), (13, tags["website"]),
                             (14, "italian"), (15, {"dispensing": "no"})):
            with self.subTest(index=index):
                packages = json.loads(osm.line(db.packages()))
                packages["osm-pois.json"]["categories"]["amenity:pharmacy"][0][index] = value
                with self.assertRaisesRegex(ValueError, "Invalid unnamed POI"):
                    osm.build(packages)

    def test_dispensing_is_distinct_from_the_original_pharmacy_tag(self):
        db = osm.Database(osm.Municipalities())
        for oid, value in enumerate(("no", "yes", "unknown"), 1):
            db.collect("n", oid, STAMP, {"name": "Esempio", "amenity": "pharmacy", "dispensing": value}, point=POINT)
        rows = db.pois["amenity:pharmacy"]
        self.assertEqual([row[15:] for row in rows], [[{"dispensing": "no"}], [{"dispensing": "yes"}], []])
        self.assertEqual(osm.validate(db.packages())["pharmacyDispensing"], {"yes": 1, "no": 1, "unknown": 1})

    def test_excluded_destinations_do_not_reappear_as_an_address(self):
        for extra in (
            {"access": "private"}, {"access": "no"}, {"access": "permit"}, {"access:conditional": "no @ Su"},
            {"contact:person": "Person"}, {"contact:name": "Person"}, {"building": "house"}, {"disused": "yes"},
            {"disused:amenity": "cafe"}, {"private": "yes"}, {"name": "Dottore Esempio"},
            {"amenity": "doctors"}, {"military": "yes"}, {"garden:type": "residential"},
            {"aerodrome:type": "private"}, {"note": "Chiusa al pubblico"}, {"opening_hours": "24/7 closed"},
            {"name": "test@example.org"}, {"name": "Caffè\u202eEsempio"}, {"name": "Caffè 011 0000000"},
            {"website": "https://www.airbnb.it/rooms/12345"}, {"description": "Closed to the public"},
        ):
            with self.subTest(extra=extra):
                db = osm.Database(osm.Municipalities())
                db.collect("n", 1, STAMP, {**VENUE, **ADDRESS, **extra}, point=POINT)
                self.assertEqual((db.pois, db.civics), ({}, {}))

    def test_only_explicit_public_fields_survive(self):
        tags = {
            **VENUE, **ADDRESS, "access": "customers", "alt_name": "Bar Esempio;test@example.org",
            "contact:email": "test@example.org", "addr:unit": "99", "internet_access:password": "secret",
            "note": "secret", "operator": "secret", "name:en": "Bar Esempio",
        }
        db = osm.Database(osm.Municipalities())
        db.collect("n", 1, STAMP, tags, point=POINT)
        row = db.pois["amenity:cafe"][0]
        self.assertEqual(row[5:9], [["Bar Esempio"], "Via Esempio", None, None])
        self.assertEqual(row[11:], [VENUE[k] for k in ("opening_hours", "phone", "website", "cuisine")])
        self.assertNotIn("secret", osm.line(db.packages()))
        self.assertNotIn("test@example", osm.line(db.packages()))
        self.assertEqual(db.civics, {})

    def test_keep_suffixes_and_omit_private_units_and_ranges_without_guessing(self):
        for value in ("14", "14a", "14 bis/A", "14bis", "14 ter", "14/B", "14 quater"):
            self.assertEqual(osm.address({**ADDRESS, "addr:housenumber": value})[1], value)
        for value in ("14 int. 5", "14 scala A", "12-14", "14;16", "14/4", "SNC", "14\nA", "0141234567"):
            self.assertIsNone(osm.address({**ADDRESS, "addr:housenumber": value})[1], value)
        for key in ("addr:room", "addr:unit", "addr:door", "addr:flats"):
            self.assertIsNone(osm.address({**ADDRESS, key: "9"})[1])
        self.assertIsNone(osm.address({**ADDRESS, "addr:postcode": "1010"})[3])

    def test_contacts_are_limited_to_public_syntax_and_local_landlines(self):
        for url in (
            "file:///etc/", "javascript:alert(1)", "https://user@example.org", "http://localhost",
            "https://127.0.0.1/", "http://[::1]/", "https://example.org:8080/", "http://bad-.it",
            "https://example.org/?ref=tracking", "https://example.org/#profile", "https://example.org/%40x",
            "https://example.org/../x", "https://example.org/\\x", "https://www.facebook.com/user",
            "https://bit.ly/abc", "https://xn--bad.it", "https://example.org/\nabc", "https://example.org/@name",
        ):
            self.assertIsNone(osm.website(url), url)
        for number in ("+39 333 0000000", "112", "+39 011 0000000;0110000001", "011 1234", "011 000000 ext. 1"):
            self.assertIsNone(osm.business_fields({"phone": number})[1], number)

    def test_schedule_is_preserved_in_full_or_omitted_in_full(self):
        for hours in ("24/7", VENUE["opening_hours"], "Mo-Fr 08:00-12:00, 13:30-18:00; PH off",
                      "Tu-Su 09:00-18:30; Dec 25 off; Mo 09:00-14:00"):
            self.assertEqual(osm.business_fields({"opening_hours": hours})[0], hours)
        for hours in ('Mo-Su 09:00-17:00; Su "by appointment"', "Fr 25:00-06:00", "Mo 08:65-16:00",
                      "24/7 closed", "Call abc", "info@example.org", "Mo-Sa 10:00-16:00; Dec 25 call 000000"):
            self.assertIsNone(osm.business_fields({"opening_hours": hours})[0], hours)


class PackageTests(unittest.TestCase):
    def test_only_allowed_facilities_and_source_tags_can_be_packed(self):
        packages = fixture()
        pois = packages["osm-pois.json"]
        pois["poiSchema"] = 1
        with self.assertRaisesRegex(ValueError, "schema"):
            osm.build(packages)
        pois["poiSchema"] = osm.POI_SCHEMA
        pois["categories"]["amenity:cafe"][0][0] = None
        with self.assertRaisesRegex(ValueError, "unnamed"):
            osm.build(packages)
        for value in (None, {}, {"access": "customers"}, {"operator": "secret"}, {"fee": "unknown"},
                      {"fee": True}, {"dispensing": "no"}, {"fee": "no", "private": "yes"}):
            with self.subTest(value=value):
                db = osm.Database(osm.Municipalities())
                db.collect("n", 1, STAMP, {"amenity": "toilets"}, point=POINT)
                row = db.pois["amenity:toilets"][0]
                row.append(value)
                with self.assertRaisesRegex(ValueError, "details"):
                    osm.build(db.packages())
        row.pop()
        row[5] = ["Secret"]
        with self.assertRaisesRegex(ValueError, "unnamed"):
            osm.build(db.packages())

    def test_stable_bytes_lazy_rows_and_distinct_source_identity(self):
        first, second = fixture(), fixture(reverse=True)
        self.assertEqual(osm.build(first), osm.build(second))
        group = first["osm-civics.json"]["groups"][0]
        self.assertIsInstance(group, str)
        rows = json.loads(group)
        self.assertEqual([r[2] for r in rows], [12_900_000_000, 3, 4, 5])
        self.assertEqual([r[6] for r in rows], [0, 1, 2, 3])
        self.assertEqual(rows[0], ["14 bis/A", None, 12_900_000_000, 280_000, 170_000, STAMP, 0, 1])
        self.assertEqual(first["osm-streets.json"]["areas"][0][2], ["City"])
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            sentinel = out / "manifest.json"
            sentinel.write_bytes(b"untouched")
            osm.write(osm.build(first), out)
            self.assertEqual(sentinel.read_bytes(), b"untouched")
            self.assertEqual({p.name for p in out.iterdir()}, {*osm.PACKAGES, "osm-manifest.json", "manifest.json"})

    def test_malformed_timestamps_positions_ids_and_cross_file_references_fail(self):
        for index, value in ((0, "14;16"), (2, 2**53), (2, 4), (3, 999999), (4, True),
                             (5, 0), (5, osm.SOURCE_TIME + 1), (6, -1), (6, 2), (7, 99)):
            with self.subTest(index=index, value=value):
                packages = fixture()
                groups = packages["osm-civics.json"]["groups"]
                rows = json.loads(groups[0])
                rows[0][index] = value
                groups[0] = osm.line(rows)
                with self.assertRaises(ValueError):
                    osm.build(packages)
        packages = fixture()
        packages["osm-streets.json"]["streets"][0][-1] = 100
        with self.assertRaisesRegex(ValueError, "civic group"):
            osm.build(packages)
        packages = fixture()
        packages["osm-pois.json"]["categories"]["amenity:cafe"][0][7] = "19"
        with self.assertRaisesRegex(ValueError, "POI does not match"):
            osm.build(packages)
        packages = fixture()
        packages["osm-civics.json"]["meta"] = {**osm.META, "schema": True}
        with self.assertRaisesRegex(ValueError, "provenance"):
            osm.build(packages)
        packages = fixture()
        packages["osm-pois.json"]["categories"]["amenity:cafe"][0][13] = "file:///private"
        with self.assertRaisesRegex(ValueError, "business details"):
            osm.build(packages)

    def test_wrong_pbf_fails_before_dependency_loading_or_output(self):
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            source, sentinel = out / "other.osm.pbf", out / "osm-civics.json"
            source.write_bytes(b"wrong input")
            sentinel.write_bytes(b"unchanged")
            result = subprocess.run(
                [sys.executable, "-B", "-S", osm.__file__, source, "--output", out],
                capture_output=True, text=True, timeout=10,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("SHA-256 mismatch", result.stderr)
            self.assertEqual(sentinel.read_bytes(), b"unchanged")
            self.assertEqual(set(out.iterdir()), {source, sentinel})

    def test_shipped_files_round_trip_with_licence_hashes_and_real_coverage(self):
        packages = {name: json.loads((osm.OUTPUT / name).read_bytes()) for name in osm.PACKAGES}
        rebuilt = osm.build(packages)
        for name, blob in rebuilt.items():
            self.assertTrue(blob == (osm.OUTPUT / name).read_bytes(), name)
        self.assertTrue(rebuilt["osm-civics.json"].isascii())
        self.assertEqual(packages["osm-civics.json"]["meta"]["attribution"], "© OpenStreetMap contributors")
        manifest = json.loads(rebuilt["osm-manifest.json"])
        self.assertEqual(manifest["meta"]["attribution"], "© OpenStreetMap contributors")
        self.assertEqual(manifest["meta"]["licence"], "ODbL-1.0")
        self.assertEqual(manifest["meta"]["osmTimestamp"], "2026-12-12T00:00:00Z")
        self.assertEqual([manifest[k] for k in ("namedStreetGroups", "civicRecords", "areaRecords", "pois", "withHours")],
                         [9217, 109384, 488, 16966, 3177])
        self.assertEqual(manifest["poiSchema"], 2)
        self.assertEqual(manifest["pharmacyDispensing"], {"yes": 477, "no": 33, "unknown": 7})
        cities = manifest["searchCities"]
        self.assertEqual(len(cities), 51)
        self.assertTrue({"Torino", "Moncalieri", "Collegno", "Settimo Torinese"} <= {row[0] for row in cities})
        self.assertEqual({row[3] for row in cities}, {
            oid for name, tag, _, oid, _, _, _, city, _ in packages["osm-streets.json"]["areas"]
            if tag in ("city", "town") or (tag == "village" and name == city)
        })
        self.assertEqual(manifest["districtCities"], {
            str(oid): city for _, tag, _, oid, _, _, _, city, _ in packages["osm-streets.json"]["areas"]
            if tag in ("suburb", "quarter", "neighbourhood") and city
        })
        self.assertEqual({key: (value["total"], value["unnamed"]) for key, value in manifest["utilities"].items()}, {
            "drinking_water": (1344, 1215), "toilets": (205, 203), "charging_station": (232, 115),
            "fuel": (441, 67), "taxi": (56, 51), "atm": (83, 56),
        })
        directory, civics, pois = (packages[name] for name in osm.PACKAGES)
        by_street = {(name, city): group for name, city, _, _, group in directory["streets"] if group is not None}
        recovered = {"Via Milano": 55, "Via Franco Bonelli": 28, "Piazza Emanuele Filiberto": 45,
                     "Piazza Cesare Augusto": 8}
        self.assertEqual({
            name: len(json.loads(civics["groups"][group])) for name, city, way, _, group in directory["streets"]
            if name in recovered and city == "Torino" and way and group is not None
        }, recovered)

        def at(street, number):
            return [(city, r[2], r[6]) for (name, city), i in by_street.items() if name == street
                    for r in json.loads(civics["groups"][i]) if r[0] == number]

        # A shop and its street number are separate destinations, 43 m apart.
        self.assertEqual(at("Via Nizza", "224"), [("Torino", 4735799592 * 3, 0), ("Torino", 96238045 * 3 + 1, 3)])
        self.assertEqual(at("Via Po", "14 bis/A"), [("Torino", 4736054636 * 3, 0)])
        self.assertEqual({city for city, _, _ in at("Via Roma", "20")}, {"Rivoli", "Pino Torinese"})
        self.assertIn("Turin", next(r[2] for r in directory["areas"] if r[3] == 63621589))
        museum = next(r for r in pois["categories"]["tourism:museum"] if r[1] == 246516587 * 3)
        self.assertIn("Egyptian Museum", museum[5])
        self.assertIn("Dec 25 off", museum[11])
        nodes = {row[1] // 3: row for rows in pois["categories"].values() for row in rows if row[1] % 3 == 0}
        self.assertIsNone(nodes[1371985700][0])
        self.assertEqual(nodes[1371985700][15], {"access": "yes", "fee": "no"})
        self.assertEqual(nodes[2406157465][15], {"access": "yes", "fee": "yes"})
        self.assertEqual(nodes[2048347744][15], {"dispensing": "no"})
        anonymous = [row for row in pois["categories"]["amenity:pharmacy"] if row[0] is None]
        self.assertEqual(len(anonymous), 97)
        self.assertIsNone(nodes[563679659][0])
        self.assertEqual(nodes[563679659][15], {"dispensing": "yes"})
        self.assertEqual(nodes[563679659][6], "Via Aosta")
        self.assertEqual(nodes[5255625928][0], "Europam")
        for oid in (6851336193, 2214664854, 13748217431, 8749162023, 8322417303, 9031477313):
            self.assertNotIn(oid, nodes)


if __name__ == "__main__":
    unittest.main()
