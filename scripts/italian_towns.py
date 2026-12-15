"""Build the separate Italian town lookup from the pinned GeoNames country file."""

import argparse
import hashlib
import io
import json
import re
import unicodedata
import zipfile
from collections import Counter, defaultdict
from datetime import date
from pathlib import Path


OUTPUT = Path(__file__).resolve().parents[1] / "src/data/italian-towns.json"
META = {
    "schema": 1,
    "source": "GeoNames",
    "sourceUrl": "https://download.geonames.org/export/dump/IT.zip",
    "sourceSha256": "3435c5451bf3c6f08f98f5a6c0f58b45233bede57c888079c4308c43bf1fa17b",
    "retrievedAt": "2026-12-14",
    "creditUrl": "https://www.geonames.org/",
    "license": "CC-BY-4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
    "preparation": "Selected Italian municipalities, matched seat points, regional labels and normalized names.",
}
CAPITALS = {"PPLC", "PPLA", "PPLA2"}
# Alternate names can be historical, ambiguous or just abbreviations. Keep
# only these full spellings, and only when supported by the actual seat.
ALIASES = {
    "milano": "milan", "torino": "turin", "firenze": "florence", "genova": "genoa",
    "mantova": "mantua", "napoli": "naples", "padova": "padua", "roma": "rome",
    "venezia": "venice", "bolzano": "bozen", "bressanone": "brixen", "merano": "meran",
    "reggio nell emilia": "reggio emilia", "reggio di calabria": "reggio calabria",
}


def normalize(text):
    """Keep the same keys as normalize() in src/services/geo.ts."""
    folded = re.sub(r"[\u0300-\u036f]", "", unicodedata.normalize("NFD", text)).lower()
    return re.sub("[^a-z0-9]+", " ", folded).strip()


def edit(row):
    stamp = row[18]
    if date.fromisoformat(stamp).isoformat() != stamp or stamp > META["retrievedAt"]:
        raise ValueError("Invalid GeoNames edit date")
    return stamp


def select(lines, *, include_small=False):
    regions = {}
    municipalities = {}
    name_counts = Counter()
    seats = defaultdict(list)
    for line in lines:
        row = line.rstrip("\r\n").split("\t")
        if len(row) != 19:
            raise ValueError("Unexpected GeoNames record format")
        if row[8] != "IT":
            continue
        code = tuple(row[10:13])
        category, kind = row[6:8]
        if (category, kind) == ("A", "ADM1"):
            regions[row[10]] = row[1].removeprefix("Regione Autonoma ")
        elif (category, kind) == ("A", "ADM3"):
            if code in municipalities:
                raise ValueError("Duplicate municipality code")
            name = row[1].split("/")[0]
            municipalities[code] = (name, row)
            # Consider homonyms even in towns outside the selection.
            name_counts[normalize(name)] += 1
        elif category == "P" and (kind in CAPITALS or kind == "PPLA3"):
            seats[code].append(row)

    towns = {}
    aliases = {}
    source_ids = set()
    for (region, province, code), (name, municipality) in municipalities.items():
        key = normalize(name)
        if name_counts[key] != 1:
            continue
        population = int(municipality[14])
        matches = []
        for seat in seats.get((region, province, code), ()):
            if not include_small and region not in ("12", "19") and population < 20_000 and seat[7] not in CAPITALS:
                continue
            names = {normalize(value) for value in [seat[1], *seat[3].split(",")]}
            if key in names:
                matches.append((seat, names))
        if len(matches) != 1:
            continue
        seat, names = matches[0]
        lat, lon = map(float, seat[4:6])
        if not (35 < lat < 48 and 6 < lon < 19):
            raise ValueError("Unexpected seat coordinates")
        if not (re.fullmatch("[0-9]{6}", code) and re.fullmatch("[A-Z]{2}", province)):
            raise ValueError("Unexpected municipality or province code")
        for identifier in (int(seat[0]), int(municipality[0])):
            if identifier <= 0 or identifier in source_ids:
                raise ValueError("Invalid or repeated GeoNames ID")
            source_ids.add(identifier)
        towns[key] = [
            name, province, regions[region], int(seat[0]), lat, lon, edit(seat),
            int(municipality[0]), edit(municipality), seat[7] in CAPITALS or population >= 100_000,
        ]
        alias = ALIASES.get(key)
        if alias and alias in names and not name_counts[alias]:
            if alias in aliases:
                raise ValueError("Ambiguous town alias")
            aliases[alias] = key
    return {"meta": META, "towns": towns, "aliases": aliases}


def generate(path):
    archive = path.read_bytes()
    if hashlib.sha256(archive).hexdigest() != META["sourceSha256"]:
        raise ValueError("Expected the pinned GeoNames IT.zip")
    with zipfile.ZipFile(io.BytesIO(archive)) as source, source.open("IT.txt") as country:
        data = select(io.TextIOWrapper(country, encoding="utf-8"))
    return (json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="Local copy of IT.zip")
    parser.add_argument("--check", action="store_true", help="Compare bytes without modifying the lookup")
    args = parser.parse_args()
    generated = generate(args.archive)
    if args.check:
        if generated != OUTPUT.read_bytes():
            raise SystemExit("Italian towns differ from the pinned extract")
    else:
        OUTPUT.write_bytes(generated)
    print(len(generated), "bytes", hashlib.sha256(generated).hexdigest())
