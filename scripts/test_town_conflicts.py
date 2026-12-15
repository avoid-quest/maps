import tempfile
import unittest
from pathlib import Path

from test_italian_towns import feature, region
from town_conflicts import generate, review


def listing(address, *, identity="id", name="Shop", latitude=45.07, website=None):
    return [identity, name, latitude, 7.68, 0, None, None, address, website]


# A small municipality outside Piemonte can be absent from town search.
town = [region, feature("ADM3", "Città"), feature("PPLA3", "Città", latitude="45.21", longitude="7.68")]


class TownConflictTests(unittest.TestCase):
    def test_only_a_complete_final_municipality_field_can_match(self):
        row = listing("Via Roma, 7, CITTA")
        self.assertEqual(review([row], town), ({"overture:id": [row[7], 45.07, 7.68]}, {}))
        for address in [None, "Città", "Via Città", "Via Città, 7", "Via Città, Torino",
                        "Via Roma, Citt", "Via Roma, Città Alta", "Via Roma, Città, TO"]:
            with self.subTest(address=address):
                self.assertEqual(review([listing(address)], town), ({}, {}))

    def test_nearby_towns_and_namesakes_veto_a_dispute(self):
        row = listing("Via Roma, Città")
        self.assertEqual(review([listing(row[7], latitude=45.08)], town), ({}, {}))
        for kind in ("PPL", "ADM3"):
            nearby = feature(kind, "Borgata", aliases="Città", code="015147",
                             latitude="45.09", longitude="7.68")
            self.assertEqual(review([row], [*town, nearby]), ({}, {}))
        homonym = feature("ADM3", "Citta", code="015147")
        self.assertEqual(review([row], [*town, homonym]), ({}, {}))

    def test_nonmunicipal_exceptions_are_specific_to_the_reviewed_evidence(self):
        address = "VIA COGNETTI DE MARTIIS SALVATORE 21, CASE GHISIOLO"
        row = listing(address, identity="f639305e-fed4-4e94-8143-1c881c8eb4e1", name="Favoreat")
        locality = feature("PPL", "Case Ghisiolo", identifier=9033495, latitude="45.16917", longitude="10.82397")
        self.assertEqual(len(review([row], [locality])[1]), 1)
        self.assertEqual(review([row], [locality, feature("PPL", "Case Ghisiolo")]), ({}, {}))
        self.assertEqual(review([listing(address)], [locality]), ({}, {}))
        branch = listing("5511 Elmore Avenue, Suite B, Davenport", name="Field & Stream",
                         identity="881ae9bb-d9bb-44b1-8417-c2aa91b5b2d9",
                         website="https://stores.fieldandstreamshop.com/ia/davenport/4615/")
        self.assertEqual(len(review([branch], [])[1]), 1)
        branch[8] = None
        self.assertEqual(review([branch], []), ({}, {}))

    def test_unpinned_archive_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "IT.zip"
            path.write_bytes(b"new snapshot")
            with self.assertRaisesRegex(ValueError, "pinned"):
                generate(path)


if __name__ == "__main__":
    unittest.main()
