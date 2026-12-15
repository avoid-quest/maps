# Business pins and distant towns

A Turin pin can carry an address in another part of Italy. For example, the Overture record for Metro Pizza names Brescia, about 204 km from its pin. Either field could be wrong. Withhold the disputed listing from suggestions and preserve any existing save for inspection. Keep independent listings available. Never move a business to the centre of a town or infer that it has closed.

## Review of release 2026-09-23.1

The [offline review](../../scripts/town_conflicts.py) checks the last comma-separated address field against the [GeoNames municipality and seat rules](italian-towns.md). It requires a complete normalized name and considers towns of every size. It ignores business names, street words, partial matches and postcode guesses.

The review found 50 records across 37 municipalities with a seat at least 15 km from the pin. A matching administrative area, populated place or locality in the GeoNames country file within 12 km vetoes a conflict, including alternate names. These thresholds apply to this extract. The farthest matching seat among local OpenStreetMap POIs with an explicit or inferred city was 11.1 km away. A town centre gives approximate evidence and cannot establish a municipal boundary or confirm a street number.

Two records have separate checks.

- The Favoreat address ends in Case Ghisiolo. Its only matching locality in the country file is [GeoNames 9033495](https://www.geonames.org/9033495), about 249 km away in the province of Mantova.
- The Field & Stream address names Elmore Avenue in Davenport. The supplied store link identifies the same branch in Iowa. The review requires that precise URL. It makes no claim about the current website or store.

The [on-device check](../../src/services/town-conflict.ts) uses the reviewed Overture release, ID, exact address and original coordinates. It allows up to 70 m for a saved label that retained the point tapped on the map. The two separate checks also require the original name. A changed address, a different release or an independent map object falls outside this review. The [OpenStreetMap civic check](osm-places.md) remains independent.

## Sources and reproduction

The [review table](../../src/data/town-conflicts.json) selects unchanged fields from the [Overture Maps package](data.md). Original contributors, update times and [licence notices](../../src/data/licenses.json) remain with that package. Overture, BrightQuery, Meta and Microsoft supply data under CDLA-Permissive-2.0, Foursquare under Apache-2.0 and AllThePlaces under CC0-1.0.

The comparison uses the [GeoNames](https://www.geonames.org/) Italian extract retrieved 2026-12-14 under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The generator normalizes settlement names and compares distances in memory. The table contains no GeoNames coordinates, OpenStreetMap records or information from device storage.

Use the [pinned country archive](italian-towns.md) outside Git. The generator verifies both input hashes and compares bytes without network access.

```sh
python3 -B scripts/town_conflicts.py /path/to/IT.zip --check
bun test src/services/town-conflict.test.ts
```

Omit `--check` to regenerate the table. On a data refresh, inspect changed IDs, names, addresses, pins and nearby namesakes before updating the release, input hashes, expected counts and test digest. Run `bun run verify` and check search, map taps, old saves and planning again.
