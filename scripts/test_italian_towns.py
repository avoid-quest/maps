import tempfile
import unittest
from pathlib import Path

import italian_towns as towns


def feature(kind, name, *, region="09", province="MI", code="015146", aliases="",
            population=1, identifier=None, edited="2020-06-07", country="IT",
            latitude="45.46", longitude="9.19"):
    if identifier is None:
        identifier = {"ADM1": 1, "ADM3": 10}.get(kind, 20)
    return "\t".join([
        str(identifier), name, "", aliases, latitude, longitude, "A" if kind.startswith("ADM") else "P",
        kind, country, "", region, province, code, "", str(population), "", "", "Europe/Rome", edited,
    ]) + "\n"


region = feature("ADM1", "Lombardia")
city = feature("ADM3", "Milano", population=30_000, latitude="45.47", longitude="9.16")
seat = feature("PPLA", "Milan", aliases="Milano", edited="2026-04-01")


class TownsTests(unittest.TestCase):
    def test_exact_seat_and_municipality_keep_distinct_source_dates_and_ids(self):
        data = towns.select([seat, city, region])
        self.assertEqual(data["towns"], {
            "milano": ["Milano", "MI", "Lombardia", 20, 45.46, 9.19, "2026-04-01", 10, "2020-06-07", True],
        })
        self.assertEqual(data["aliases"], {"milan": "milano"})
        self.assertEqual(towns.select([region, city, feature("PPLA", "Milano")])["aliases"], {})

    def test_same_code_alone_is_not_enough(self):
        for mismatch in [
            feature("PPLA2", "Via Milano"), feature("PPL", "Milano"),
            feature("PPLA", "Milano", country="FR"), feature("PPLA", "Milano", region="12"),
            feature("PPLA", "Milano", province="TO"), feature("PPLA", "Milano", code="001272"),
        ]:
            with self.subTest(mismatch=mismatch):
                self.assertEqual(towns.select([region, city, mismatch])["towns"], {})

    def test_both_ambiguous_points_and_homonyms_outside_the_selection_are_excluded(self):
        for conflict in [feature("PPLA3", "Milano"), feature("ADM3", "MILANÒ", code="015147")]:
            with self.subTest(conflict=conflict):
                data = towns.select([region, city, seat, conflict])
                self.assertEqual(data["towns"], {})
                self.assertEqual(data["aliases"], {})

    def test_coverage_and_zoom_depend_on_the_municipality_and_seat_role(self):
        for code, size, role, large in [
            ("09", 19_999, "PPLA3", None), ("09", 20_000, "PPLA3", False),
            ("09", 100_000, "PPLA3", True), ("09", 10_000, "PPLA2", True),
            ("12", 200, "PPLA3", False), ("19", 200, "PPLA3", False),
        ]:
            with self.subTest(region=code, population=size, role=role):
                data = towns.select([
                    feature("ADM1", "Regione", region=code),
                    feature("ADM3", "Città", region=code, population=size),
                    feature(role, "Citta", region=code, population=200_000),
                ])
                record = data["towns"].get("citta")
                self.assertIs(record[-1] if record else None, large)

    def test_bilingual_name_and_alias_must_agree_with_the_seat(self):
        municipality = feature("ADM3", "Bolzano/Bozen")
        for alternate in ["Bozen", "BZ"]:
            data = towns.select([region, municipality, feature("PPLA2", "Bolzano", aliases=alternate)])
            self.assertEqual(data["towns"]["bolzano"][0], "Bolzano")
            self.assertEqual(data["aliases"], {"bozen": "bolzano"} if alternate == "Bozen" else {})

    def test_alias_cannot_hide_a_municipality_outside_the_selection(self):
        conflict = feature("ADM3", "Milan", code="015147")
        data = towns.select([region, city, seat, conflict])
        self.assertIn("milano", data["towns"])
        self.assertEqual(data["aliases"], {})

    def test_unpinned_input_fails_before_extraction(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "IT.zip"
            path.write_bytes(b"other snapshot")
            with self.assertRaisesRegex(ValueError, "pinned"):
                towns.generate(path)

    def test_invalid_point_ids_coordinates_and_dates_fail(self):
        for bad in [
            {"identifier": 10}, {"identifier": 0}, {"latitude": "nan"}, {"longitude": "19.5"},
            {"edited": "2026-02-29"}, {"edited": "2099-01-01"},
        ]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                towns.select([region, city, feature("PPLA", "Milano", **bad)])


if __name__ == "__main__":
    unittest.main()
