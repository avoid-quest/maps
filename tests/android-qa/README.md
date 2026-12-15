# Deterministic provider tests

Live public services answer differently minute to minute, so emulator journeys against them cannot assert exact results. A **QA build** of the app sends every online provider request to a local **mock server** that answers from fixtures, relative to the current time, in the formats the app parses. A control endpoint selects the scenario: normal service, slow or failing providers, delays, cancellations, alerts. Host-level **contract tests** point the app's real clients at the same mock, so the fixtures stay in step with the parsers.

Release builds are unchanged: without the build variable every provider keeps its public URL, and `src/services/endpoints.test.ts` pins those URLs.

## What is routed

`src/services/endpoints.ts` holds the provider origins. In a QA build each origin becomes `<base>/<provider>` with the original path and query kept, so the mock sees exactly what production would send.

| Provider | Production origin | QA path | Used for |
|---|---|---|---|
| `photon` | `https://photon.komoot.io` | `/photon/api/?q=…` | Online place search |
| `fossgis` | `https://routing.openstreetmap.de` | `/fossgis/routed-foot/route/v1/driving/…` | Road previews (JavaScript) and Android route requests, Start and rerouting (`RoadRequestCoordinator.kt`) |
| `mato` | `https://mapi.5t.torino.it` | `/mato/routing/v1/routers/mat/index/graphql` | Journey planning (`plan`), nearby stops, stop boards, stop codes, lines and alerts |
| `transitous` | `https://api.transitous.org` | `/transitous/api/v6/stoptimes`, `/trip`, `/api/v1/geocode`, `/api/v6/map/stops` | Rail station boards |

Not routed:

- **Map tiles, styles, sprites and glyphs** stay on OpenFreeMap. They do not affect the asserted data.
- **GTT static ZIP** (trip-ID remap). The app reads it only after joining a realtime feed that names unknown trips. With the feed at 503, a QA build never reaches this step.
- **GTT per-stop service** (Tempo reale esteso dalla fermata). It is off by default. Leave it off on QA devices, because it would query GTT directly.
- **Timetable mirrors**: none are configured.

JavaScript reads the QA base from `extra.qaEndpoint` in the Expo config (`src/services/endpoint-config.native.ts`). Android's native road requests read the `quest.avoid.maps.QA_ENDPOINT` manifest entry. The QA config plugin writes both.

## QA build

```sh
source scripts/toolchain-env.sh
AVOID_MAPS_ARCH=x86_64 bun run build:android:qa
```

This runs `scripts/build-android.sh --qa`. The output is `artifacts/avoid-maps-qa-x86_64.apk` with its SHA-256 file, signed like a release. The build never writes the release artifact name. `--qa` defaults the architecture to x86_64 and the endpoint to `http://10.0.2.2:8787`, the emulator's alias for the host's loopback interface. Set `AVOID_MAPS_QA_ENDPOINT` to use another port. An `https://` origin may name any host. A cleartext `http://` origin must use `10.0.2.2`. A build without `--qa` unsets the variable.

The QA build differs from a release in four ways:

- The label is **avoid maps qa**.
- The application ID is `quest.avoid.maps.qa`. It installs beside a release with its own data, and it cannot be installed as an update over a release.
- `extra.qaEndpoint` and the manifest entry name the mock.
- A network security configuration (`plugins/withQaEndpoint.js`) allows cleartext HTTP to `10.0.2.2` only. Everything else stays HTTPS-only.

It is still a self-contained release build: JavaScript is bundled and no Metro server is needed. The QA endpoint cannot be combined with the development variant.

## Mock server

```sh
bun run qa:mock --port 8787            # or: bun tests/android-qa/mock/server.ts --port 8787
```

The server listens on `127.0.0.1` only, using Bun and the Node standard library with no extra dependencies. Options:

- `--scenario <name>` sets the starting scenario. The default is `normal`.
- `--slow-ms` sets the delay of `slow` modes. The default is 8000.
- `--hang-ms` sets how long a `hang` holds the connection before dropping it. The default is 30000, which is longer than the app's 18-second request deadline and its 6-second Photon deadline.

Control routes, on the same port:

| Route | Effect |
|---|---|
| `POST /__scenario` `{"name": "stops-delayed", "modes": {"alerts": "active"}, "slowMs": 8000, "hangMs": 30000}` | Selects a preset and optionally changes individual providers. Unknown names or modes return 400; nothing is ignored silently. |
| `POST /__reset` | Selects `normal` and clears the request log |
| `GET /__state` | Current scenario, modes, mock clock, request log and any GraphQL fields the mock does not serve (`unknownFields`) |
| `GET /__requests?provider=mato` | Request log, optionally for one provider (`photon`, `osrm`, `mato`, `transitous`) |
| `GET /__scenarios` | Every provider mode and preset |

Each log entry records the provider, path, query, MATO root fields (`operations`, for example `["plan"]`), the mode applied, the status (0 for a dropped connection) and the duration. The log stays in memory, capped at 500 entries. Its queries contain the coordinates the app sent. Use public test points only.

### Scenarios

Every non-default `<provider>-<mode>` pair is a preset, for example `photon-slow`, `osrm-no-route`, `plan-cancelled`, `stops-delayed`, `alerts-active` or `transitous-not-found`.

| Provider | Modes (first is the default) |
|---|---|
| `photon` | `normal`, `empty`, `slow`, `hang`, `error` (500), `rate-limit` (429), `malformed` (truncated JSON) |
| `osrm` | `normal`, `no-route` (400 `NoRoute`, as OSRM answers), `slow`, `hang`, `error`, `rate-limit`, `malformed` |
| `plan` | `normal`, `delayed`, `cancelled`, `missed-connection`, `empty`, `slow`, `hang`, `error`, `graphql-error`, `malformed` |
| `stops` | `normal`, `delayed`, `early`, `cancelled`, `no-realtime`, `empty`, `slow`, `hang`, `error`, `graphql-error`, `malformed` |
| `alerts` | `none`, `active` |
| `transitous` | `normal`, `empty`, `slow`, `hang`, `error`, `rate-limit`, `not-found` (404), `malformed` |

Combined presets:

- `transit-disrupted`: cancelled plan, cancelled departures and active alerts.
- `slow-network`: every provider slow.
- `providers-down`: every provider returns 500.

Test the device being offline with the emulator's network controls, not with the mock.

### Fixtures

**Photon.** A query matches a place when every query word begins a word of the place. The catalogue:

- the address Via Nizza 224
- the venue Museo Egizio
- the station Torino Porta Nuova
- the square Piazza Castello
- the street Via Roma
- the towns San Mauro Torinese and San Mauro Pascoli. Pascoli is a distant namesake and is returned first.

Places that the app's bundled OpenStreetMap extract also contains keep their public OSM ID and coordinate, so the app merges them as it would merge a real answer. Other queries return no features. The app answers many searches on the device and calls Photon only for name and address queries, so a Photon scenario is visible only for such queries.

**OSRM.** Every route request gets an L-shaped route between the requested points. It goes east or west on *Via di prova Est/Ovest*, turns, and arrives along *Corso di prova Nord/Sud*. That gives depart, turn and arrive maneuvers, with speeds of 1.25, 4.2 and 8.3 m/s for walking, cycling and driving. The answer includes every field that Ferrostar's OSRM parser requires. Its geometry follows the request: GeoJSON for JavaScript previews, `polyline6` for the Android module.

**MATO.** The mock parses the GraphQL query: variables, aliases, arguments, nested selections and inline fragments. It answers exactly the requested selection. Unknown root fields return a GraphQL error; unknown nested fields return `null` and are listed in `/__state`. The fixture data comes from GTT's published GTFS:

- 16 public GTT stops near Porta Nuova, Porta Susa, Piazza Castello and Via Nizza, plus stop 630.
- Lines 4, 9, 10, 13, 15, 11, 18, 35, 55, 56, 58, 67, 68, STAR 2, SE1 and M1, with their stop orders. The in-trip times of lines 4, 11, 13, 56, 58 and M1 towards Fermi also come from the GTFS.

Other in-trip times and all headways are fixture choices. Service runs all day, so a test finds departures at any hour. Trip IDs are synthetic, but they are stable for a line, date and start time, so a trip in a journey plan is the same trip on the stop board.

- `plan` always returns the Porta Nuova → Piazza Castello corridor, with walking legs from and to the requested points:
  - a direct journey on tram 4, stop 253 → 247, live +60 s;
  - a one-transfer journey on M1, Porta Nuova → XVIII Dicembre, timetable only, then a walk and tram 13, stop 27 → 471.

  Use origins and destinations near that corridor, such as the Photon fixtures, for plausible walks. The time comes from the request's `date`/`time` (`arriveBy` supported) or, if absent, from now. Each mode changes one thing:
  - `delayed` adds +180 s to the trams.
  - `cancelled` cancels the tram 4 leg.
  - `missed-connection` makes the metro arrive two minutes after the tram leaves. The legs then overlap and the app discards that journey with a warning.
- As on the live server (probed 2026-12-15), a GTT stop's ID is its public code (`gtt:472`), its name has no `Fermata 472 - ` prefix, and metro stations have `code: null` (`gtt:8224`). `stop(id:)` returns the stop with `stoptimesForPatterns` (the next departures of each line and direction), `stoptimesWithoutPatterns`, `routes`, `patterns` and `alerts`. `stopsByRadius` returns a connection of `{ distance, stop }` nodes. `stops(name:)` matches only an exact public code, as live: names find nothing (the live `stopsByName` fails server-side). `routes(name:)` matches the start of the short name, case-insensitively. `route` and `alerts` are also served.
- Departure times are seconds from `serviceDay`, as OTP defines them: noon minus 12 h, which differs from midnight on DST change days.
  - In `normal`, departures due within 30 minutes are `UPDATED` with a delay of −30 to +120 s. Later departures are `SCHEDULED`.
  - The metro is always `SCHEDULED`, because GTT publishes no metro predictions.
  - `delayed` and `early` set the delay of live departures to +180 s and −60 s. `no-realtime` makes everything `SCHEDULED`. `empty` returns no departures.
  - `cancelled` marks `CANCELED` the next trip of each bus and tram pattern to leave the pattern's first fixture stop.
  - As the live schema declares (`omitCanceled: true` by default for `stoptimesForPatterns` and `stoptimesWithoutPatterns`), cancelled trips are returned only when the query passes `omitCanceled: false`, which the app's board query does. No cancelled trip existed during the live probe, so the server's handling of one was not observed.
- `alerts-active` serves three alerts, worded as test text, with periods aligned to the hour so they stay the same between polls: a stop alert at stop 472, a line 13 alert and a line 15 alert that starts tomorrow. `Stop.alerts` returns the stop's own alerts by default. `alerts(types: [STOP, ROUTES])` adds the alerts of the lines serving the stop.

**Transitous.** Station boards for Porta Nuova, Porta Susa and Lingotto, with departures or arrivals (`arriveBy=true`) and a track on every row. Trains due within 90 minutes are `PREDICTED` with a delay of 0–5 minutes. Later trains are `NO_RT_DATA`. In the next clock hour, one train is cancelled and one train's platform changes. Lingotto includes the published "Ciri" spelling, which the app corrects to Ciriè. The former GTT stop fallback (`it-Piemonte-Gruppo-Torinese-Trasporti_<stop_id>`) still answers but the app no longer requests it. `trip`, `geocode` and `map/stops` also answer. An unknown stop returns 404.

## Selecting scenarios from a device test

1. Start the mock on the host. Install the QA APK on an emulator whose clock follows the host. Use the Europe/Rome time zone if the test asserts displayed times.
2. Before each journey, `POST /__reset` and then `POST /__scenario`. From the host this is `http://127.0.0.1:8787`; from the emulator it is `http://10.0.2.2:8787`.
3. Drive the UI. Assert the labels for the state the scenario selects, not absolute clock times, because fixtures move with the current time. Also assert the requests the app made: `GET /__requests?provider=mato` shows one `plan` per search, a `stopsByRadius` per newly settled Trasporti area and a `stop` board query per open board and 30-second refresh.
4. To change behaviour mid-journey, for example to make a retry succeed after an error, post a new scenario and act on the UI.

Simulated GPS positions, permissions and network state remain emulator controls (see `tests/android-journeys`). A passing QA run shows how the app handles these provider answers. It says nothing about the live providers' current behaviour or on-device GPS reception.

## Host tests

`bun run verify` runs:

- `tests/android-qa/mock/contract.test.ts`: the app's real Photon search, road and MATO planners and Transitous client against the mock, covering the places, route plans, warnings, board rows and errors for each scenario;
- `tests/android-qa/mock/mock.test.ts`: the control endpoint and the MATO stop, departure, search and alert query shapes for the on-demand transit client;
- `src/services/endpoints.test.ts` and `plugins/withQaEndpoint.test.js`: production URLs, QA config and the manifest changes.

These tests finish in about two seconds. The app's provider queues space requests with `performance.now()`. To start each scenario without waiting, the contract tests move that clock forward and never rewind it (`test-clock.ts`). JVM tests for the native road URL are in `modules/avoid-navigation/android/src/test/.../RoadEndpointTest.kt` and run through Gradle.
