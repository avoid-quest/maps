# Offline OpenStreetMap data

© [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). The modified search databases and lookup tables are available free of charge under the [Open Database Licence 1.0](https://opendatacommons.org/licenses/odbl/1-0/). The [full licence](../../src/data/licenses.json) is also included in the app.

## Get the machine-readable data

The links below point to the files at this revision. On GitHub, use **Download raw file** on an individual file or download the repository archive at the same revision to obtain all the files together. No regeneration or upstream account is required.

The BBBike extract supplies the [street and locality directory](../../src/data/osm-streets.json), [addresses](../../src/data/osm-civics.json) and [destinations and public facilities](../../src/data/osm-pois.json). The [manifest](../../src/data/osm-manifest.json) records the source, transformation, counts, sizes and SHA-256 digests. A separate [neighbourhood lookup](../../src/data/localities.json) contains OSM place nodes from an earlier Overpass query and approximate search radii. It also uses ODbL 1.0.

The application source retains its own licence. The [Overture package](data.md) and the online transit sources retain their own licences, attribution and update processes. The OSM generator reads none of their records. Keep attribution and the licence link available with OSM results and preserve the machine-readable ODbL database for each distributed revision.

The derived [venue](../../src/data/osm-pois.index.json), [street](../../src/data/osm-streets.index.json) and [civic check](../../src/data/osm-civic-checks.index.json) lookup tables also carry the ODbL licence. The [index build and byte comparisons](data.md#local-search-indexes) follow extraction. Each table refers only to the OSM database at the same revision.

In a published Android build, open **Impostazioni → Fonti e licenze → Dati OpenStreetMap** for this guide at the build's source revision. Keep that revision publicly accessible for each distributed build. Development builds without a recorded revision link to the guide on `main`, whose data can differ from local changes.

## Source and coverage

[BBBike's Turin extract](https://download.bbbike.org/osm/bbbike/Turin/) supplied the [PBF](https://download.bbbike.org/osm/bbbike/Turin/Turin.osm.pbf) retrieved on 2026-12-14. Its header records a snapshot at 2026-12-12 00:00 UTC and a bounding box of 7.430–7.929° E, 44.941–45.210° N. BBBike rotates this download. Exact regeneration needs the matching 23,926,973-byte PBF with SHA-256 `da312c15c0f94f2d5ce7a961cd9ae51ddfa2cd11da209e3321ba5d29ac5ef0ee`. Keep the raw extract outside Git.

The snapshot yields 9,217 named street groups with a representative way, 488 locality nodes, 109,384 single civic records and 16,966 destinations including 1,804 unnamed facilities. These are source objects. Multiple records can describe one establishment or number. Coverage varies by area, especially at the edges of the extract.

- A street result uses the midpoint of a real named way near the length-weighted centre of the street in that municipality. Nearby paths and service ways have lower priority. Another 603 directory groups have civic data only and no street point.
- Four Turin streets, including Via Milano, have mapped addresses but only named ways with delivery windows. The directory uses these ways solely for a street point when the street name and municipality match an existing civic group and no ordinary way qualifies. This adds no aliases, addresses or venues and establishes no right of access or route suitability.
- An address retains its source role. There are 101,668 address points, 1,219 tagged entrances, 1,371 representative points inside mapped surfaces and 5,126 destinations carrying an address. Only the entrance role implies an entrance tag. An area point can be far from the correct door.
- A single source number retains its letter and suffix, including forms such as `14 bis/A`. The selection omits ranges, combined numbers, staircases, interiors and address units. Missing numbers are never interpolated.
- Explicit `addr:city` takes precedence. For 92,833 civic records the city comes from containment in one complete OSM administrative boundary at level 8. The lookup respects polygon holes and leaves overlaps and boundary points unresolved. Another 548 records have no known city. No nearest-city fallback is used.
- Destinations use an allowlist of public-facing categories and exclude known access restrictions, private dwellings and individual practitioners. The filter uses only available tags. A missing restriction does not establish a right of entry. The output omits contact names, email, mobile numbers, mapper identity, notes and raw tags.
- Some public landmarks also match an Italian article title recorded in the same OSM object's `wikipedia` tag. The [generator](../../scripts/osm_places.py) requires a `wikidata` identifier and a title ending in the mapped municipality. For example, [way 110679251](https://www.openstreetmap.org/way/110679251) supplies `Duomo di Torino` for the Cattedrale di San Giovanni Battista. The title is a search alias only. The generator makes no external lookups and retains the mapped name, coordinates and edit time.
- The package has 3,177 schedules, 2,359 local landlines and 2,207 websites. It keeps whole supported schedules including exceptions and drops unsupported expressions in full. Contacts pass syntax and domain checks only. The generator never calls a number, follows a website or verifies the business. Object edit times and the extract date cannot establish current operation, opening status, ownership or contact accuracy.

A search for a public facility can match a record without a business name. The six supported OSM categories cover 1,344 drinking-water points, 205 toilets, 232 charging stations, 83 ATMs, 56 taxi stands and 441 fuel stations. Known restrictions, reported failures, conditional or seasonal operation and conflicting tags can exclude records. This selection cannot verify current availability, potability, equipment or accessibility.

The destination file and manifest use `poiSchema: 2`. A missing name stays null in the file. The app supplies an Italian label for display and keeps separate locations distinct. The optional final object preserves explicit `fee` and `access` tags for these facilities and `dispensing` for pharmacies. Missing values remain unknown. Of 517 mapped pharmacies, 477 specify `dispensing=yes`, 33 specify `dispensing=no` and 7 omit the tag. The 97 unnamed pharmacies each declare `dispensing=yes`. They carry no aliases, contacts or weekly schedules. These records cannot establish current operation, opening times, stock or duty shifts.

The manifest also lists 51 centres in `searchCities` for category searches. Each carries the name, place type, aliases, node ID and coordinates from a locality in the street directory. Cities, towns and villages with an identically named municipality qualify. This lets typing use the short list before the street index loads.

The `districtCities` table links 104 OSM suburb, quarter and neighbourhood node IDs to the municipality recorded in the same directory. A complete district name and its confirmed municipality can be recognised on the device before the street index loads. The table omits nodes with no known municipality. A nearby town does not establish membership.

## Regeneration and checks

The [generator](../../scripts/osm_places.py) uses a local file and no web services. Only PBF extraction needs `osmium==4.2.0`. Set `TURIN_PBF` to the external PBF path. The following commands reproduce and compare isolated outputs using Python 3.13.

```sh
work=$(mktemp -d)
python3 -m venv "$work/env"
"$work/env/bin/python" -m pip install 'osmium==4.2.0'
PYTHONHASHSEED=21 "$work/env/bin/python" -B scripts/osm_places.py "$TURIN_PBF" --output "$work/first"
PYTHONHASHSEED=777 "$work/env/bin/python" -B scripts/osm_places.py "$TURIN_PBF" --output "$work/second"
diff -qr "$work/first" "$work/second"
for file in "$work/first"/osm-*.json
do
  cmp "$file" "src/data/$(basename "$file")" || exit 1
done
```

The source hash, header, coordinates, object timestamps, packed IDs, group references, address roles, municipality names and POI address joins are checked before writing. Without `--output` the script replaces only these four files in `src/data`, with the manifest last. For a new snapshot, review the BBBike checksum, update the source pins in the generator and inspect changes in coverage, rejected records, public contacts and representative journeys. Update the snapshot assertions and this evidence alongside the regenerated files.

Ordinary checks use only the Python standard library and the committed database. They also run through `bun run verify`.

```sh
python3 -B -m unittest discover -s scripts -p 'test_osm_places.py' -v
bun test src/data-checks/osm-places.test.ts
```

## Common schema 1 and destination schema 2

Coordinates use integer millionths of a degree in longitude, latitude order. Timestamps are UTC Unix seconds for the source object edit. A nullable boundary ID links to `boundaries[relationId] = [name, edited]` when a municipality was inferred. The runtime can decode a packed source reference with `sources[ref % 3]` for the node, way or relation type and `Math.floor(ref / 3)` for the object ID. Avoid 32-bit bitwise operations.

| Collection | Row fields in order |
| --- | --- |
| `streets` | Name, city, representative way or null, aliases, civic group index or null |
| Representative way | Way ID, longitude, latitude, edited, highway tag, boundary ID |
| `areas` | Name, place tag, aliases, node ID, longitude, latitude, edited, city, boundary ID |
| `groups[index]` after JSON parsing | House number, postcode, packed source, longitude offset, latitude offset, edited, role index, boundary ID |
| `categories[key]` | Name or null, packed source, longitude, latitude, edited, aliases, street, number, city, postcode, boundary ID, opening hours, phone, website, cuisine, optional source tags |

Each civic group is one string containing an array of rows. Add `base` to its coordinate offsets and look up its role in `types`. Decode only groups matching the requested street. There are 4,196 groups with median size 8. The largest holds 807 records in 49,504 bytes. POI category keys preserve the tag family and value, such as `amenity:restaurant`.

### Checking a conflicting pin

The separate civic check table loads only for a complete address. It uses normalized street and municipality names as keys. Groups contain cells separated by `|`. Within each cell, comma-separated longitude, latitude and optional postcode precede a space-delimited list of exact house numbers. Coordinates are rounded to the closest 1/2000 degree. All input hashes and source credits travel with the table.

Only a mapped address point or entrance can establish a number. The supplied postcode, if present, must also agree. Any nearby mapped record at that number, including a building or a business, cancels the conflict. The app allows 40 metres for rounding before applying a one-kilometre disagreement threshold. A cell cannot serve as a replacement pin or destination. The source addresses, full coordinates, timestamps and licences remain in their original files.

## Desktop measurements

The three runtime files occupy 10,362,356 bytes of JSON. Independent generation with different Python hash seeds produced identical bytes, including the manifest. The same civic rows encoded as nested arrays would take 6,603,394 bytes versus 7,040,564 for grouped strings. The extra bytes reduce initial parsing and allocation in a desktop probe.

Across 17 fresh Bun 1.4.3 processes per case, median `JSON.parse` of the in-memory civic document took 37.0 ms with nested arrays and 14.9 ms with grouped strings. The median extra parse for the largest group was 0.49 ms. With the source text retained and garbage collection before and after parsing, the median JavaScriptCore heap increase was 12.75 MB for nested arrays and 6.70 MB for grouped strings. Escaping the copyright sign as a JSON Unicode escape keeps the parsed credit intact and avoids wide storage for otherwise ASCII civic strings in that probe.

These measurements exclude file reads, indexing, rendering and Metro bundling. Android release startup, repeated typing, memory and frame times require separate measurements with Hermes.
