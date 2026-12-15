# Offline Italian town lookup

[GeoNames](https://www.geonames.org/) provides the [Italy country file](https://download.geonames.org/export/dump/IT.zip) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The [bundled lookup](../../src/data/italian-towns.json) adapts this source by selecting municipalities, matching their seat points, shortening regional labels, normalizing names and indexing a small set of alternate spellings. It is separate from the OSM and Overture packages.

The 2026-12-14 snapshot has 1,694 towns across all 20 regions and 14 aliases. A point locates the town approximately. It provides no municipal boundary, street address, business listing, offline map tiles or route coverage. GeoNames supplies the data as is and gives no guarantee of accuracy, timeliness or completeness.

## Selection and provenance

- Consider municipalities in Piemonte and Valle d’Aosta, municipalities with a recorded population of at least 20,000 elsewhere, and national, regional and provincial capitals regardless of size.
- Match an Italian municipality (`ADM3`) to exactly one eligible populated seat (`PPLA3`, `PPLA2`, `PPLA` or `PPLC`) with the same region, province and municipality codes. The municipality name before any bilingual slash must match the seat name or one of its alternate names after [normalization](../../src/services/geo.ts).
- Exclude names shared by multiple Italian municipalities, including those outside the selection. This excludes both municipalities named Samone. An alias must appear on the seat, be explicitly allowed by the [generator](../../scripts/italian_towns.py) and avoid collisions with every municipality name.

Of 1,747 candidates in this snapshot, 53 failed the name or seat checks. The lookup covers 1,136 of 1,180 municipalities in Piemonte, 71 of 74 in Valle d’Aosta and all 112 municipalities identified by GeoNames as national, regional or provincial capitals. A missing result can still be a real place.

In schema 1, `aliases` maps normalized alternate spellings to canonical keys in `towns`. Each town row holds the display name, province code, region label, seat GeoNames ID, WGS84 latitude and longitude in degrees, seat edit date, municipality GeoNames ID, municipality edit date and a zoom hint, in that order. The hint is true for capitals and municipalities with a recorded population of at least 100,000. The edit dates refer to the respective source records. Neither date certifies when someone last checked the coordinates.

## Reproduce and update

The source archive was retrieved on 2026-12-14 with a `Last-Modified` value of 2026-12-14 02:43:58 UTC and SHA-256 `3435c5451bf3c6f08f98f5a6c0f58b45233bede57c888079c4308c43bf1fa17b`. The download URL changes contents daily. Keep the matching archive outside Git. From the repository root, compare the pinned input to the bundled file without writing it.

```sh
python3 -B scripts/italian_towns.py /path/to/IT.zip --check
```

Omit `--check` to regenerate the file. The generator verifies the archive hash before extracting any rows. For a new snapshot, review the [source terms and fields](https://download.geonames.org/export/dump/readme.txt), update the hash and retrieval date in the generator, then review changed names, IDs, coordinates, aliases and exclusions. Update the documented snapshot, attribution and [data checks](../../src/data-checks/italian-towns.test.ts) together.

The following checks run offline without the archive. The Bun test also runs the Python selection fixtures.

```sh
bun test src/data-checks/italian-towns.test.ts
bun run verify
```
