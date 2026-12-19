# Online services for an Expo app without API keys

Research date: 2026-10-11. This documents keyless map, search, routing and transit services, their privacy behavior, and their usage limits. Recommendations depend on bounded traffic and provider policies.

## OpenFreeMap: basemap

The [official site](https://openfreemap.org/) and [source README](https://github.com/hyperknot/openfreemap) say the public instance is free, without registration, API keys, cookies or limits on map views/requests. It supplies vector maps and styles; it explicitly does **not** supply geocoding, directions, navigation or satellite imagery. The underlying map data is OpenStreetMap; attribution must remain visible. The site says there is no SLA or personalized support.

The [privacy policy](https://openfreemap.org/privacy/), updated October 8, 2026, explicitly covers the public tile service. Access logs omit IP addresses by default; error logs may include IP/URL and are deleted after seven days. Security investigations can temporarily enable IP logging for up to 30 days. Cloudflare may be used as CDN and has its own processing. Do not equate “no API key” with no network disclosure.

On 2026-11-01, the Liberty, Positron, Bright, Dark and Fiord style documents at `https://tiles.openfreemap.org/styles/<name>` returned HTTP 200. All five reference the same `openmaptiles` vector TileJSON, versioned sprites and Noto Sans glyphs. The TileJSON supplies the attribution string **OpenFreeMap © OpenMapTiles Data from OpenStreetMap**. The [styles repository](https://github.com/hyperknot/openfreemap-styles) is MIT-licensed. Upstream designs are BSD-3-Clause code with CC BY 4.0 design; Liberty's look and feel is inherited from Mapbox Open Styles under CC BY 3.0, and Positron derives from CC BY 3.0 CartoDB Basemaps. The app bundles Liberty verbatim, with its hash, and derives its light and dark brand styles from it through a documented transform; tiles, sprites and glyphs remain remote. See the [bundled-style notice](../../src/theme/map-styles/NOTICE.md). The README marks Dark and Fiord as unmodified upstream forks, outside the Quick Start set.

Building heights: on 2026-11-02 the TileJSON (tile build `20261025_080012_pt`) listed only `colour`, `hide_3d`, `render_height` and `render_min_height` for the `building` layer, at zooms 13–14 (overzoomed beyond). OpenFreeMap pins Planetiler commit `655572f3`, whose OpenMapTiles submodule (`60b0ea87`) computes `render_height = ceil(height ?? building:height ?? building:levels × 3.66 ?? 5)` and `render_min_height = floor(min_height ?? building:min_level × 3.66 ?? 0)`. A missing height is therefore a 5 m default indistinguishable by field from a supplied 5 m. Level-derived heights are approximations, also not marked. Four decoded central Turin z14 tiles contained only these fields; 8 of 132 merged building features carried exactly 5 m. The app's navigation extrusion excludes 5 m rather than inventing provenance ([navigation](../development/navigation.md#first-person-guidance-presentation)).

Direct HTTP page reads returned 403 during research, but the official site/privacy policy loaded in a browser. This is not an observed failure of map tiles. Integration instructions: https://openfreemap.org/quick_start/ . Actual native rendering remains a build test.

## Photon: geocoding

The [official README](https://github.com/komoot/photon) documents multilingual OSM search, typo tolerance, location bias, tag/bounding-box filters and reverse geocoding. Its public endpoint is `https://photon.komoot.io`.

The README permits use in projects while request volume remains reasonable, reserves throttling/banning for extensive use, and disclaims availability or change guarantees. This is more appropriate for bounded request volumes than assuming an unlimited hosted service. Debounce, cancel obsolete queries, cap results, cache appropriately and make the provider replaceable. A private instance is possible but adds substantial data/hosting work; it is not the proposed starting point.

**How the app uses it.** Only names and addresses go to Photon, with the map centre rounded to two decimal degrees on each axis as a location bias. At Turin this gives cells about 1.1 km north–south and 0.8 km east–west. This still reveals an approximate area. The typed words can include a precise address. The request queue limits traffic to one request per second, cancels superseded queries and caches results for five minutes per text and rounded bias. Ranking and distances use the original centre locally. Category words and neighbourhood words alone are answered on the device. Stop codes, line names and other transport-only queries (`472`, `M1`, `fermata 472`, `linea 4`) never go to Photon; codes and lines are looked up on [MATO](#mato-stops-departures-and-alerts). Photon, like the local index, needs every word to match: on 2026-11-02 `Eataly Lingotto` returned nothing while `Eataly` biased to the Lingotto node returned the Via Nizza 224 store 1.7 km from that node. So when the full query returns nothing and it names a neighbourhood from the bundled OSM gazetteer (`src/data/localities.json`, built by `scripts/localities.mjs` from one Overpass export), one more request sends the remaining words biased to that neighbourhood's public node instead of the map centre, and answers outside its approximate radius (2 km for suburbs, 900 m for quarters) are dropped. This adds at most one request per such search and discloses a public neighbourhood point rather than the user's map view. Results are labelled as venue, address, street or area from Photon's `osm_key`, `osm_value` and `type`.

A neighbourhood and its complete municipality name, such as `San Salvario Torino`, also stay on the device when the bundled OSM directory confirms the pairing. A different municipality or additional business name still follows the selected search policy.

A single bounded synthetic query returned HTTP 200 and matching OSM objects. This demonstrates technical access, not comprehensive business discovery. Photon cannot retrieve businesses absent from the data it indexes.

## FOSSGIS public routing: car, bike and foot

The [service overview](https://routing.openstreetmap.de/about.html) documents worldwide car/bike/foot profiles and routing-data updates roughly every two days. This is OSRM route calculation; it does not establish live road traffic, public-transport timetables, navigation speech or route-progress tracking.

Read the [full operator usage policy](https://www.fossgis.de/arbeitsgruppen/osm-server/nutzungsbedingungen/), not only a demo-page example. It applies to routing.openstreetmap.de and valhalla1.openstreetmap.de, among other services. Requirements include:

- Correct source attribution and a link to https://www.openstreetmap.org/fixthemap .
- A User-Agent identifying the actual app; generic library agents and impersonation are insufficient.
- A correct referrer where technically possible; at most two download connections, scripts limited to one.
- Routing at **one request per second maximum**; no mass downloads, high traffic or heavy usage.
- Operator contact information on app websites/store listings where present.
- Services may change, stop or withdraw usage permission; no availability guarantee.

The special prior-consent rule for apps automatically fetching tiles applies to **tile.openstreetmap.de**; it is not stated as a blanket prohibition on routing clients. The selected basemap provider is OpenFreeMap. Commercial use and higher traffic require separate evaluation against the routing operator's terms.

The overview explicitly says submitted start/destination/via coordinates are processed on the server and saved in logs; see [FOSSGIS privacy policy](https://www.fossgis.de/datenschutzerklärung). This is keyless, not local or anonymous routing.

One bounded synthetic walking probe returned HTTP 200 and `code=Ok`, with distance **468.4 metres**, duration **374.8 seconds**, and **six maneuver steps**. The service's profile selection must follow its documented endpoint rather than assuming the generic OSRM path segment identifies the travel mode. This probe did not validate route quality on the ground.

Avoid sending every GPS update to the route server. Compute progress on the existing route locally, and requery only when materially off-route or explicitly requested, with debouncing/backoff. Map matching, spoken guidance and background execution remain app/navigation-engine responsibilities.

## Transit services

See [the transit probes](turin-transit-data.md). The app bundles no transit timetable and does not read GTT's static or realtime feeds: stops, departures, lines and service alerts come from MATO on demand, and pilot rail station boards from Transitous. MATO's GraphQL also plans journeys, but its public API reuse terms, quotas and SLA remain unverified. Do not present it as an assured long-term contract.

Transitous is not an invisible automatic failover; its verified, explicitly invoked role is described below.

## MATO: stops, departures and alerts

`src/services/mato-transit.ts` sends JSON `POST` requests to `matoGraphqlUrl()` (`https://mapi.5t.torino.it/routing/v1/routers/mat/index/graphql` in release builds; see `src/services/endpoints.ts`), the keyless OpenTripPlanner/Digitransit GraphQL endpoint of 5T's regional planner (Muoversi a Torino) that journey planning already uses. Probe findings from 2026-12-15 are in [Turin transit data](turin-transit-data.md#mato-stop-and-board-probes-2026-12-15).

| Use | Query | MATO receives | When |
|---|---|---|---|
| Nearby stops (Trasporti) | `stopsByRadius(lat, lon, radius: 1500, first: 50)` | Map centre rounded to 3 decimals (about 110 m north–south, 80 m east–west in Turin) | On opening Trasporti and when the map settles for 600 ms in a new rounded cell more than 250 m from the last answered centre; an answer for the same rounded centre is reused for 30 minutes |
| Stop board | `stop(id)` with routes (line, mode, colours, operator), stop and route alerts and `stoptimesForPatterns(startTime: now − 120 s, numberOfDepartures: 5, omitNonPickups: true, omitCanceled: false)` | Stop ID, for example `gtt:472` | When a board opens, then every 30 s only while it is visible and the app is in the foreground |
| Stop code search | `stop(id: "gtt:<code>")` | Typed public code | 300 ms after typing settles; cached for the session (30 minutes) |
| Line search | `routes(name:, feeds: ["gtt"])` (prefix match; the exact name is chosen on the device), then `route(id)` patterns with their stops | Line name, then the route ID | As stop code search; the three nearest stops are offered, one reserved for the other direction |
| Stop names in search | `stopsByRadius` around the rounded map centre | Rounded map centre only; names are matched on the device. With **vicino a me**, the device fix only ranks and limits the answers on the phone and is never sent | As nearby stops, sharing their cache. With **Ricerca online** off, a place name asks for no stops; codes, lines and `fermata …` queries still do |
| Place details for a map transport label | `stopsByRadius` around the label's public coordinate, rounded the same way | Rounded public coordinate | When the place opens, for **Partenze vicine** |

**Privacy.** Only a typed stop code or line name reaches MATO. A typed stop name is matched on the device against the stops around the rounded search centre, so it finds only stops within roughly 1.5 km of walking from the searched area. These lookups never send the device position as such, but a map centred on the device reveals its rounded cell. Requests carry the generic User-Agent `AvoidMaps/0.1 (https://github.com/avoid-quest/maps)`, no cookies and no device or user identifiers; MATO sees the IP address and request time. Nothing polls in the background.

**Requests.** 10 s timeout, one in-flight request per key (each caller can cancel its own wait), 400 ms spacing between MATO requests. Rail-only stops and stops without a public code or routes are dropped from nearby lists; rail stays on Transitous. Stops of other operators in MATO (for example Arriva and extraurban operators) are listed too. MATO's `distance` is a walking distance, and a stop listed twice is deduplicated.

**Board rules.** Times are shown in Europe/Rome. A row with `realtime: true` and `realtimeState` UPDATED, ADDED or MODIFIED is **Previsione MATO** (a countdown within the hour, never the live green: MATO supplies no source timestamp); CANCELED is **Corsa cancellata** with the timetable time; everything else, including contradictory flags, is **Programmato**. **Aggiornato alle HH:MM** is when this device received the answer, never a source time. After 2 minutes without a successful fetch the board is stale (**· da aggiornare**): no countdowns, and predictions become **~HH:MM**, labelled **Previsione MATO non aggiornata**. **· solo orari programmati** appears when no visible row has a prediction. A predicted vehicle stays 60 s after its time as **Atteso ora**; a timetable row leaves when its time passes. MATO returns the next 5 departures per pattern (line and direction), so rows later than the earliest last departure of any pattern that returned all 5 are withheld: a gap never implies that no vehicle runs. The line filter applies the same rule on the device. Stop and route alerts appear as **Avvisi (n)** near the top, otherwise **Nessun avviso MATO per questa fermata alle HH:MM**.

**Offline and cache.** Answers are kept in memory and in AsyncStorage (`@avoid-maps/transit-cache-v1`): at most 20 boards and 6 nearby lists, each under 6 hours old. Neither the device position nor a map centre is stored, but the stored stops reveal which stops were opened recently and roughly which areas were viewed. Offline, a cached nearby list is chosen by the distance of its own public stops (400 m). A cached board shows **Dati delle HH:MM · senza connessione** (or **· aggiornamento non riuscito**) with **Riprova**; without one the board says **Partenze non disponibili senza connessione.** **Cancella partenze memorizzate** in Impostazioni › Trasporti clears the cache.

**Identifiers and journeys.** Stop shortcuts saved by earlier versions hold GTT `stop_id`s; they are read as `gtt:<public code>` without losing them, in the unchanged format. Any MATO boarding or alighting stop (`mato:<feed>:<id>`) links to that stop's board, without a catalogue or proximity check; the board confirms the stop. Transit following matches the planned trip on the board by MATO trip `gtfsId` and service date, the planner's own source, from 60 minutes before the planned departure. A trip beyond the board's complete window is reported as not yet listed; one missing inside it shows **Corsa non confermata** with the line's next departures, never presented as that trip.

**Terms and attribution.** No published reuse licence, quota or SLA was found for this endpoint; keep the request volume bounded. Boards show **Partenze e avvisi: MATO / 5T (Muoversi a Torino)** and **Operatore: …** from the routes (for example GTT Servizio Urbano). GTT data remain subject to GTT's licence.

## Transitous: rail station boards

Verified 2026-11-01 against the [API policy](https://transitous.org/api/), [privacy policy](https://transitous.org/privacy/), [sources page](https://transitous.org/sources/) and the MOTIS OpenAPI specification linked from the policy ([v2.10.2](https://raw.githubusercontent.com/motis-project/motis/refs/tags/v2.10.2/openapi.yaml); the production server also returned the newer `departureTimestampReason`/`arrivalTimestampReason` fields documented on MOTIS `master`).

**Policy.** Transitous is a volunteer, best-effort MOTIS 2 service for open-source, non-commercial projects. Requirements: source code published under an appropriate open-source licence (light prototype testing before that is allowed); an HTTP User-Agent on every request with the application name, client version and a contact (e-mail or website); a visible link to https://transitous.org/sources/ and compliance with the listed source conditions, including OpenStreetMap attribution; coordination in the project's Matrix channel for heavy use. More than about 720 requests per 24 hours of `/plan`, `/one-to-many` or `/one-to-all`, many users and automated requests are the named high-cost cases. Commercial use is not allowed. Staging and internal hosts must not be used by applications.

**Status.** Wired into the interface (2026-11-02): Trasporti lists the nearest pilot rail stations, computed on the device from the bundled mapping, and a station opens a departures/arrivals board. The explicit **Cerca su Transitous** fallback for GTT stop boards was removed on 2026-12-15: it needed GTT stop IDs from the removed bundled catalogue, and stop boards now come from MATO. A disclosure listing what is sent precedes the first request; its acknowledgement is stored only on the device. The first request follows an explicit action (opening a station, switching departures/arrivals, the refresh control). Since 2026-12-19 an open board then refreshes about every 75 seconds while it is visible and the app is in the foreground, unless automatic updates are off; nothing is requested for a board that is not on screen. The application source is published under GPL-3.0-or-later, meeting the policy's open-source condition; keep the request volume light and coordinate before any heavier use.

**Privacy.** Server logs store IP address, request time, requested URL and User-Agent for up to two days. The URL contains whatever the request sends, so the app sends only the selected stop/station/trip identifier or the typed search text plus fixed parameters identical for every user. It never sends the device position, a place bias, language preference or device data. The User-Agent is `AvoidMaps/<version> (+https://github.com/avoid-quest/maps)`.

**Endpoints used** (all `GET https://api.transitous.org`, keyless, JSON):

| Endpoint | Parameters sent | Purpose |
|---|---|---|
| `/api/v6/stoptimes` | `stopId`, `n=12` (arrivals add `arriveBy=true&direction=LATER`; MOTIS otherwise defaults arrivals to `EARLIER`, i.e. past events) | Rail pilot station board |
| `/api/v6/trip` | `tripId`, `detailedLegs=false` | Intermediate stops of a selected trip, without geometry |
| `/api/v1/geocode` | `text`, `type=STOP`, `numResults=8`, fixed Turin box `min`/`max` | Stop search by typed name |
| `/api/v6/map/stops` | ~300 m box around a bundled public stop | Mapping maintenance only |

`/plan` is not used, so the 720/day coordination threshold does not apply to this integration. Requests are serialized with one-second spacing; a 429 blocks the provider queue for 60 seconds; identical requests within 60 seconds of monotonic elapsed time return the cached snapshot (wall-clock corrections neither extend nor shorten it). The refresh of an open board runs just outside that cache, at 75 seconds: at most 48 `stoptimes` requests for an hour spent looking at one station. The policy names automated requests as a cost; keep the pace no faster than this and tied to a visible board.

**Measured behaviour (one bounded sample each).** Responses took 0.22–0.54 s. Porta Susa returned Trenitalia FR/RV/SFM/ICN departures, several with `realTime=true` and `PREDICTED` times (for example +2 and +7 minutes), plus an SNCF TGV through MOTIS's same-name station equivalence. Porta Nuova returned 20 departures, none with realtime data, which is consistent with predictions starting after a train leaves its origin. A GTT tram stop returned `PREDICTED` and `NO_RT_DATA` rows and one `INCONSISTENT_RT` row whose time MOTIS adjusted while reporting `realTime=false`. No event in the samples was cancelled. Platforms appeared only as `track` without a separate `scheduledTrack`.

**Interpretation rules.** MOTIS publishes no feed or entity timestamp. A `realTime=true` row is therefore labelled “Dichiarato in tempo reale · aggiornamento origine non disponibile”; age is never derived from retrieval time. `NO_RT_DATA` is a timetable time, not punctuality. `INCONSISTENT_RT` or a contradiction between `realTime` and the timestamp reason is unknown. `cancelled`/`tripCancelled` distinguish a skipped stop from a cancelled trip. A `realTime=true` event whose time cannot be parsed is unknown, never silently shown with its timetable time. A `track` without `scheduledTrack` is shown as published, not as a confirmed platform change. Boards drop events whose every known time is more than two minutes before retrieval. The trip-level `realTime` flag of `/trip` describes only the first departure and last arrival; the trip summary is derived from the stops' own timestamp reasons, and the leg flag is kept separately.

**Identifiers.** Transitous GTT stop IDs are `it-Piemonte-Gruppo-Torinese-Trasporti_<GTT stop_id>`, with the GTT `stop_code` as `stopCode`; the app no longer requests them. Rail boards accept events at the station's own ID or at a MOTIS same-station equivalent within 300 m (for example SNCF and Trenitalia France IDs at Porta Susa) and drop the rest; events without their own stop ID and name are dropped. Rail boards show trains plus buses from the Trenitalia dataset (a live probe at Porta Susa returned only Trenitalia buses TO315/TO392 at the rail stop) and exclude other operators' non-rail rows. Trip details are accepted only when the returned leg's `tripId` equals the requested one. The timetable-only board warning appears only when every row is scheduled; unknown rows get their own warning. Rail pilot stations use `it-trenitalia_*` IDs verified by one regional `map/stops` request and a `stoptimes` request per station; see `src/data/transitous-rail-stations.json`. Torino Dora, Zappata and San Paolo had no rail stop in Transitous and are excluded.

**Attribution.** The sources page lists both Turin datasets as published by BusOne: “BusOne (https://busone.app) and Trenitalia” (`it_trenitalia.gtfs.zip`) and “BusOne (https://busone.app) and GTT” (`it_Piemonte-Gruppo-Torinese-Trasporti.gtfs.zip`), free only for non-commercial use by individuals, nonprofits and NGOs, with original source terms continuing to apply. Only the removed stop fallback showed the GTT dataset. Rows from other datasets keep their dataset identifier and refer to the sources page.

**Data quirks.** Ciriè is published as “Ciri” (stop `it-trenitalia_00090` and SFM headsigns). The app corrects only that exact whole string within the Trenitalia dataset and keeps the supplied text. Other names are shown as supplied, including mixed case and abbreviations such as “Torino Reb.Foss.”.

## Whole-region data refreshes

Added 2026-12-19. The surveillance extract and Turin's ZTL gate file are bundled with the app and can be refreshed by the phone itself. No server of ours is involved: the phone asks the same public sources the bundled copies came from and applies the same processing ([`src/services/data-updates.ts`](../../src/services/data-updates.ts)).

**The rule.** What decides how a dataset is fetched is what the request reveals, not whether the data are live.

| Request | Examples | Policy |
|---|---|---|
| The same for every user | Camera extract, ZTL gate file | A copy ships in the app. The whole file is refreshed in the foreground, kept on the device and shown with its date. |
| Names a public object | A stop board, a station board | Requested while on screen, at a bounded pace. |
| Contains the user | A position, route endpoints, typed text | Only on an explicit action. |

**What is sent.** Two requests, identical for every installation, so a source learns an IP address and a time and nothing about where the user is or what they look at:

| Source | Request | Size (measured 2026-12-19) |
|---|---|---|
| Overpass API, `https://ovp.dresel.systems/api/interpreter` | `POST` with the fixed query in [`surveillance-build.ts`](../../src/services/surveillance-build.ts): a fixed rectangle and tag filters | 371,899 bytes of JSON in 3.5 s; its database was about a day behind |
| City of Turin / 5T open data, `https://opendata.5t.torino.it/get_access_control` | `GET`, no parameters | 6,075 bytes of XML, `Cache-Control: max-age=3600` |

Both carry the app's User-Agent and no cookies, identifiers or position.

**When.** Only with the app in the foreground, about 20 seconds after it comes to the front, and only when a copy is more than seven days old (counted from the last successful refresh, or from the day the bundled copy was retrieved). An attempt the source did not answer is not repeated for a day; an answer the checks refuse is not asked for again for a week, like an accepted one. Leaving the app cancels a refresh under way, including one started with **Aggiorna ora**; a cancelled request does not count as an attempt. Nothing runs in the background. **Impostazioni › Dati della mappa › Aggiornamenti automatici** turns this off and stops an automatic refresh already under way: the copies on the device stay in use with their dates, and **Aggiorna ora** remains as an explicit action. A choice that cannot be read back counts as off until the switch is used again. The switch governs these refreshes and the pace of an open rail board; map tiles, search, routing and stop boards still reach their providers when used.

**Replacing a copy.** A fetched answer goes through the same builder as the bundled copy and replaces the copy in use only if it passes the checks: the expected schema and rectangle, a source date no older than the copy in use (the OpenStreetMap database date, or the date the gate file declares), no fewer zones than the copy had (for the mapped zones also no fewer closed outlines, because an edit that leaves a boundary open would otherwise shrink a zone silently; for the gates every zone identifier the file had), and counts that have not collapsed against it (at least 60% of the cameras, of the enforcement devices and of the gates). The public Overpass instance can answer a busy moment with a partial result, a `remark` and a 200; that is treated as a refusal. Any failure keeps the copy in use. Refreshed copies live in app storage, outside Android backups; a copy that no longer reads is ignored in favour of the bundled one, and installing a different app version starts again from that version's bundled copies.

**Dates.** The app shows the date of the data, not of the download: the OpenStreetMap database date for the extract, and for the gates the date the municipality's file declares. On 2026-12-19 that file stated `generation_time="2024-04-01"` and validity until 2024-12-31, with 30 gates and weekday hours 07:30–10:30 for ZTL Centrale only; the municipality's page counts more camera points than the file lists. The app repeats those dates and says the file can be out of date.

**Terms.** Overpass data are OpenStreetMap under ODbL 1.0. The app asks the Europe instance run by dresel.systems, which the [OpenStreetMap wiki's list of public instances](https://wiki.openstreetmap.org/wiki/Overpass_API) (read 2026-12-19) gives as free to use without a key, with at most four parallel queries per address and a request to send a User-Agent that identifies the app, which the app does. Until 2026-12-19 it asked the main instance, `overpass-api.de`; the same page says that server is for the OpenStreetMap community and strongly discourages use by apps that only read OpenStreetMap data, so the app no longer uses it. The bundled copy comes from a one-off manual query. An instance whose database is older than the copy in use is refused by the date check, and the copy stays. The 5T feed is published under the Italian Open Data License 2.0, which asks for the source and the licensor to be named; **Fonti e licenze** carries both, with the full licence text. Neither service guarantees availability.

**Not measured on a phone.** The refresh was exercised on an emulator against the local mock, including the on-device rebuild, the weekly schedule and the switch. A request from a physical device to the public Overpass instance, its latency on a mobile connection and its behaviour under load were not.

## Optional account-based services

The [HeiGIT/openrouteservice plan page](https://account.heigit.org/info/plans), inspected through its browser-rendered interface, lists a €0 Standard account with 2,000 Directions V2/day and 40/minute, plus 3,000 geocoding/day and 100/minute. Its [terms](https://account.heigit.org/info/tos) require attribution, one account/person, respect for limits and current licences. They prohibit sending personal data outside account management; do not attach personal identifiers or assume a continuous identifiable location-tracking workload is within scope without clarifying that clause. No account/key or live routing request was made.

[Geoapify pricing](https://www.geoapify.com/pricing/) advertises a free plan with 3,000 credits/day, up to five requests/second, no credit card and attribution requirements. Credits are not synonymous with arbitrary requests across every endpoint. No account was created. Coverage/quality and data terms need evaluation before substitution; most OSM-derived search services will retain OSM's underlying gaps.

The benefit of such accounts is usually a documented service interface and quota or additional data, not automatic privacy or perfect reliability. Stay keyless initially; reconsider a specific service only when it solves a measured problem.
