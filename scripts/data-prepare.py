#!/usr/bin/env python3
"""Prepare the compact Overture place package; see --help."""

import argparse
import pathlib

from place_package import ValidationError, encoded, extraction_sql, prepare_places, read_json

ROOT = pathlib.Path(__file__).resolve().parent.parent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--places", help="raw Overture JSON array matching the pinned source metadata")
    parser.add_argument("--places-metadata", default=str(ROOT / "src/data/places.source.json"),
                        help="versioned source metadata with release, bounds, schema, hashes and counts")
    parser.add_argument("--places-sql", metavar="RAW_OUTPUT", help="print extraction SQL using pinned metadata, then exit; does not download")
    parser.add_argument("--validate-only", action="store_true", help="validate and round-trip the supplied inputs without writing any files")
    parser.add_argument("--output", default=str(ROOT / "src/data"), help="generated data directory")
    args = parser.parse_args()
    if args.places_sql:
        if args.places or args.validate_only:
            parser.error("--places-sql cannot be combined with data preparation")
        try:
            print(extraction_sql(args.places_metadata, args.places_sql), end="")
        except (ValidationError, OSError, ValueError, KeyError, TypeError) as error:
            parser.error(str(error))
        return
    if not args.places:
        parser.error("provide --places")
    output = pathlib.Path(args.output)
    files = {}
    try:
        manifest = read_json(output / "manifest.json") if (output / "manifest.json").exists() else {}
        payload, metadata = prepare_places(args.places, args.places_metadata)
        files["places.compact.json"] = payload
        manifest["places"] = metadata
        files["manifest.json"] = encoded(manifest)
    except (ValidationError, OSError, ValueError, KeyError, TypeError) as error:
        parser.error(str(error))
    if not args.validate_only:
        output.mkdir(parents=True, exist_ok=True)
        # All inputs have passed validation before the first output is replaced.
        for name, payload in files.items():
            target = output / name
            temporary = target.with_suffix(target.suffix + ".tmp")
            temporary.write_bytes(payload)
            temporary.replace(target)
    action = "Validated" if args.validate_only else "Prepared"
    data = manifest["places"]
    print(f"{action} {data['count']} places ({data['mainCount']} main), "
          f"{data['bytes']} bytes, SHA-256 {data['sha256']}")


if __name__ == "__main__":
    main()
