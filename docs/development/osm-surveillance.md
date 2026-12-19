# Surveillance, enforcement and limited-traffic zones

© [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). The extract and anything derived from it are available free of charge under the [Open Database Licence 1.0](https://opendatacommons.org/licenses/odbl/1-0/). The [full licence](../../src/data/licenses.json) is also included in the app.

The [machine-readable file](../../src/data/osm-surveillance.json) at this revision holds what the optional map layers and the notices on a planned route use: mapped surveillance cameras and plate readers, speed and red-light enforcement devices, and limited-traffic zones (ZTL) with their mapped access rule. On GitHub, use **Download raw file**. No regeneration or account is required.

**The data are crowd-mapped and incomplete.** A place without a symbol can have a camera, a check or a restriction that nobody mapped. A mapped object can have been moved or removed. A mapped access rule is a volunteer's reading of a municipal order: suspensions, new gates and permits change, and road signs always prevail. The app says this wherever it shows the data and never presents an area or a route as free of cameras.

## Source and selection

One [Overpass API](https://overpass-api.de/) request, made on 2026-12-19 against a database dated 2026-12-19 14:31 UTC, for the rectangle of the [OSM lookup data](osm-places.md) (7.430–7.929° E, 44.941–45.210° N). The exact query is the `QUERY` constant in [the builder](../../src/services/surveillance-build.ts) and is recorded in the output. The raw export is 486,676 bytes with SHA-256 `56340e784c34abda2fd84ccb8054b91364241206736fcfadbe901063dc84c02f`. Keep it outside Git: `out meta` includes mapper names, which the generator never copies.

The request sends only that fixed rectangle and the tag filters. A developer makes it once to prepare the bundled copy; with automatic updates on, the app repeats the same request about weekly ([below](#refreshing-on-the-phone)).

| Output | Count | Selection |
| --- | --- | --- |
| Cameras | 824 | `man_made=surveillance` nodes except `surveillance=indoor`. |
| Plate readers | 22 | The same, with `surveillance:type=ALPR`. |
| Speed enforcement | 86 | `highway=speed_camera` nodes and the devices of `enforcement=maxspeed` relations, with `maxspeed` from the node or relation. |
| Red-light enforcement | 70 | Nodes tagged with traffic-signal enforcement and the devices of `enforcement=traffic_signals` relations; the signal itself when a relation names no device. |
| Zones | 4 | `boundary=limited_traffic_zone` relations, and ways that belong to none. Member ways are joined into closed rings; an open chain is dropped, never closed by a guess. |

| Police, military and prison sites | 151 | `amenity=police` (93), `landuse=military`, `military=barracks\|office\|checkpoint` and `building=barracks\|military` (54), `amenity=prison` (3), and `amenity=prison` with `prison:for=migrant`, an immigration detention centre (1). One point each: the centre of an area. |

A device is listed once: a camera that is an enforcement device appears only as enforcement. A site is listed once too: a military area stands for the mapped buildings within 150 m of its centre, and a police office mapped both as a point and as its building (same name, within 40 m) is one site. Nothing else is merged. A site on the map is a mapped address, with the operator a mapper recorded; it says nothing about patrols or checks.

Only allowlisted values are kept: camera type (`fixed`, `dome`, `panning`), mount, watched zone, scope, operator, name, the survey date (`survey:date` or `check_date`) and the day of the object's last edit. A direction is kept only as mapped degrees or a compass point; relative values such as `forward` are dropped because they mean nothing without the road. Mapper identity, notes to other mappers, image references and raw tags are not copied. A mapper's `fixme` on an enforcement device becomes a single "position unverified" flag: several red-light cameras in Turin were mapped from a news report and still need a survey.

For a zone the generator keeps `motor_vehicle` or `vehicle`, the matching `:conditional` rule split into who may pass and when, the classes tagged `yes` (motorcycles, bicycles, public transport, disabled, emergency), the mapper's note, an `https` website and `check_date`. A `:conditional` value it cannot split leaves the zone without a rule, so its state is unknown rather than taken from the plain value alone. The municipality comes from the `ZTL <city> - <name>` form of `alt_name` when present.

## Camera gates from the City of Turin

The [gate file](../../src/data/ztl-gates.json) is a second, independent source for one zone. It comes from the City of Turin's access-control feed, published by 5T at `https://opendata.5t.torino.it/get_access_control` under the [Italian Open Data License 2.0](https://www.dati.gov.it/content/italian-open-data-license-v20) and listed among the [mobility open data](https://www.muoversiatorino.it/it/open-data/). The download of 2026-12-19 is 6,075 bytes with SHA-256 `4ebd6b2502c91a8701cbfec678bf78b44e1eb6976a0ca46424011a14632c428c`.

[The reader](../../src/services/ztl-feed.ts) keeps, for each zone, its name, the weekday hours and each gate's identifier, name, position and heading. It drops the outline (the mapped one is used), gates outside the map rectangle and anything it cannot read; a file with no usable gate is refused whole. The feed describes **ZTL Centrale** only: 30 gates, weekdays 07:30–10:30.

The feed states its own age: produced on 2024-04-01 and declared valid until 2024-12-31. The app shows those dates on every gate and says the file can be out of date. The municipality's own page counts more camera points than the feed lists, and none of the plate readers mapped in OpenStreetMap lies within 80 m of a published gate, so the two sources describe different devices. Neither is a census.

```sh
bun scripts/ztl-feed.ts "$ACCESS_CONTROL_XML" 2026-12-19
```

## Refreshing on the phone

Both files are refreshed by the app itself when automatic updates are on, through the same builder and reader as the bundled copies. What is requested, when, how an answer is checked before it replaces a copy, and how to turn it off are in [online services](../research/online-services.md#whole-region-data-refreshes).

## How the app reads it

- **Nothing is inferred.** A camera without a mapped direction has no shape on the map. A mapped direction is drawn as a short wedge of fixed size: it shows which way the camera was mapped as facing, not its range or its field of view, which OpenStreetMap does not record. A dome is not drawn as a circle.
- **Zone state.** `src/services/traffic-zones.ts` reads only the weekly part of a conditional rule (`Mo-Fr 07:30-10:30`, lists, `PH`, spans past midnight) and evaluates it in Europe/Rome. Anything else — dates, seasons, comments — makes the rule unreadable and the state unknown. On an Italian public holiday (4 October included from 2026), Easter Sunday or Turin's patron day a rule that names days applies only if it also names `PH`, while hours with no days apply every day; otherwise the state is unknown. The app then says **Stato non determinabile · controlla i cartelli**.
- **Along a route.** `src/services/route-notices.ts` works on the device from the route already shown. Published gates within 20 m, enforcement devices within 25 m and cameras within 30 m of the line are listed; a device can face the other carriageway, and the wording says so. A route enters a zone only when it reaches 25 m inside the outline (less for a narrow zone): mapped outlines usually follow the middle of the boundary streets, which stay open, so a route along one of them must not be reported. The state shown is the rule at the present time, labelled **ora**, never a forecast for the time of entry.

## Regeneration and checks

```sh
bun scripts/osm-surveillance.ts "$OVERPASS_EXPORT" 2026-12-19
```

The script needs Bun only. Run it twice into different files with `--output` and compare: the output is byte-identical for the same input. For a new export, record its date, size and hash here, review the changed counts and any new tag values the allowlists drop, and read the zone rules again: a rule the app cannot parse is shown as unreadable, which is correct but worth noticing.

`bun test src/data-checks/osm-surveillance.test.ts` checks the committed file (licence, selection text, bounds, row shapes, closed rings, no mapper identity), runs the builder on a small synthetic export and checks when a refreshed copy may replace the one in use. `src/services/ztl-feed.test.ts` does the same for the gate file. `src/services/traffic-zones.test.ts` and `src/services/route-notices.test.ts` cover the rule evaluation and the route checks, including the bundled ZTL Centrale of Turin.
