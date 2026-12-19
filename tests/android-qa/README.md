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
| `overpass` | `https://ovp.dresel.systems` | `/overpass/api/interpreter` (`POST`) | The camera, enforcement and zone extract the phone refreshes |
| `torino5t` | `https://opendata.5t.torino.it` | `/torino5t/get_access_control`, `/torino5t/get_pk` | Turin's ZTL gate file the phone refreshes; the free spaces of three car parks for the Parcheggi layer (one without a count), under the `datasets` mode |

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
| `POST /__scenario` `{"name": "stops-delayed", "modes": {"alerts": "active"}, "slowMs": 8000, "hangMs": 30000, "keepAliveMs": 0}` | Selects a preset and optionally changes individual providers. Unknown names or modes return 400; nothing is ignored silently. |
| `POST /__reset` | Selects `normal` and clears the request log |
| `GET /__state` | Current scenario, modes, mock clock, request log and any GraphQL fields the mock does not serve (`unknownFields`) |
| `GET /__requests?provider=mato` | Request log, optionally for one provider (`photon`, `osrm`, `mato`, `transitous`) |
| `GET /__scenarios` | Every provider mode and preset |

Each log entry records the provider, path, query, MATO root fields (`operations`, for example `["plan"]`) and GraphQL `variables` (a board's stop ID), the mode applied, the status (0 for a dropped connection) and the duration. The log stays in memory, capped at 500 entries. Its queries and variables contain the coordinates the app sent. Use public test points only.

**Connections.** By default every answer carries `Connection: close` and the socket closes after it, so no test depends on when a client reuses an idle connection. `keepAliveMs` above 0 keeps connections open and closes them from the server after that many idle milliseconds, as production servers do; the `stale-keepalive` preset sets 5000. A client must treat such a dropped idle socket as a reason to reconnect, not as an outage.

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
| `datasets` | `normal`, `partial` (a 200 with a fraction of the data), `error`, `malformed` |

Combined presets:

- `transit-disrupted`: cancelled plan, cancelled departures and active alerts.
- `slow-network`: every provider slow.
- `providers-down`: every provider returns 500.
- `stale-keepalive`: normal answers over kept-alive connections that the server closes after 5 seconds idle.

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
- As on the live server (probed 2026-12-15), a GTT stop's ID is its public code (`gtt:472`), its name has no `Fermata 472 - ` prefix, and metro stations have `code: null` (`gtt:8224`). `stop(id:)` returns the stop with `stoptimesForPatterns` (the next departures of each line and direction), `stoptimesWithoutPatterns`, `routes`, `patterns` and `alerts`. `stops(name:)` matches only an exact public code, as live: names find nothing (the live `stopsByName` fails server-side). `stops` with no selection is the whole list the app refreshes weekly: every stop of the bundled list plus one marked stop of another operator, governed by the `datasets` mode (`partial` answers a few stops). `routes(name:)` matches the start of the short name, case-insensitively. `route` and `alerts` are also served.
- Departure times are seconds from `serviceDay`, as OTP defines them: noon minus 12 h, which differs from midnight on DST change days.
  - In `normal`, departures due within 30 minutes are `UPDATED` with a delay of −30 to +120 s. Later departures are `SCHEDULED`.
  - The metro is always `SCHEDULED`, because GTT publishes no metro predictions.
  - `delayed` and `early` set the delay of live departures to +180 s and −60 s. `no-realtime` makes everything `SCHEDULED`. `empty` returns no departures.
  - `cancelled` marks `CANCELED` the next trip of each bus and tram pattern to leave the pattern's first fixture stop.
  - As the live schema declares (`omitCanceled: true` by default for `stoptimesForPatterns` and `stoptimesWithoutPatterns`), cancelled trips are returned only when the query passes `omitCanceled: false`, which the app's board query does. No cancelled trip existed during the live probe, so the server's handling of one was not observed.
- `alerts-active` serves three alerts, worded as test text, with periods aligned to the hour so they stay the same between polls: a stop alert at stop 472, a line 13 alert and a line 15 alert that starts tomorrow. `Stop.alerts` returns the stop's own alerts by default. `alerts(types: [STOP, ROUTES])` adds the alerts of the lines serving the stop.

**Data refreshes.** `overpass` and `torino5t` answer with the data bundled in the app, rebuilt into each source's own format, plus one marked object each (a camera and a gate in Piazza Castello) and today's date, so a test can see that a refresh took effect. `datasets-partial` answers 200 with a fraction of the data, as a busy public server can; the app must keep the copies in use.

**Transitous.** Station boards for Porta Nuova, Porta Susa and Lingotto, with departures or arrivals (`arriveBy=true`) and a track on every row. Trains due within 90 minutes are `PREDICTED` with a delay of 0–5 minutes. Later trains are `NO_RT_DATA`. In the next clock hour, one train is cancelled and one train's platform changes. Lingotto includes the published "Ciri" spelling, which the app corrects to Ciriè. The former GTT stop fallback (`it-Piemonte-Gruppo-Torinese-Trasporti_<stop_id>`) still answers but the app no longer requests it. `trip`, `geocode` and `map/stops` also answer. An unknown stop returns 404.

## Selecting scenarios from a device test

1. Start the mock on the host. Install the QA APK on an emulator whose clock follows the host. Use the Europe/Rome time zone if the test asserts displayed times.
2. Before each journey, `POST /__reset` and then `POST /__scenario`. From the host this is `http://127.0.0.1:8787`; from the emulator it is `http://10.0.2.2:8787`.
3. Drive the UI. Assert the labels for the state the scenario selects, not absolute clock times, because fixtures move with the current time. Also assert the requests the app made: `GET /__requests?provider=mato` shows one `plan` per search and a `stop` board query per open board and 30-second refresh. Nearby stops and stop search make no request; `stops` appears only for a refresh of the whole list.
4. To change behaviour mid-journey, for example to make a retry succeed after an error, post a new scenario and act on the UI.

Simulated GPS positions, permissions and network state remain emulator controls; the device suite below sets them for each scenario. A passing QA run shows how the app handles these provider answers. It says nothing about the live providers' current behaviour or on-device GPS reception.

## Simulated GPS journeys

`tests/android-qa/gps` replays synthetic urban GNSS traces during road guidance on an emulator and measures what the traveller would see.

- `trace.ts` / `generate.ts`: reproducible 1 Hz traces along the public route fixtures in `routes/` (recorded FOSSGIS answers between public Turin points, ODbL) for driving (30–50 km/h with stops), cycling and walking. The error model is a 5–15 m random-walk bias, 3–8 m white noise, 30–60 m multipath jumps lasting one to three fixes, urban-canyon windows, short dropouts and one ten-second tunnel gap with a coarse reacquisition. Each fix keeps its ground truth. `bun tests/android-qa/gps/generate.ts car 1 > /tmp/car-1.json`.
- `play.py`: feeds a trace in real time. `nmea` (default) writes `$GPGGA`/`$GPRMC` to the emulator console, which gives speed and course but always 5 m accuracy (the goldfish GNSS HAL), so multipath arrives looking precise. `provider` uses a test provider with the trace accuracy and no speed or course. Start the emulator with `-no-passive-gps`, or its own one-second repeat of an old position competes with the trace.
- `guidance_replay.py`: holds the start fix, opens the destination as a `geo:` link, plans with the trace mode, presses **Avvia**, plays the trace and records logcat, sparse accessibility dumps, screenshots and (`--film`) a three-minute screen recording. `--network` adds coarse fixes from a `network` test provider between GPS fixes. With the QA build installed it resets the mock first; the mock answers a request between a trace's endpoints with its recorded route (`recorded-routes.ts`), so no public router is contacted. A reroute from elsewhere gets the synthetic route.
- `analyze.py`: per-minute puck jumps (side steps, backward steps, leaps against the true motion), camera rotations without a turn, camera shake, zoom reversals, lateral offset, off-route entries, reroutes, pauses, suspended turns, maneuver reverts, instruction blinks and countdown rises.

The per-snapshot `[guidance-trace]` rows the analyzer reads contain coordinates. They exist only in a QA build made with the variable set; a build without `--qa` unsets it:

```sh
AVOID_MAPS_GUIDANCE_TRACE=1 AVOID_MAPS_ARCH=x86_64 bun run build:android:qa
bun run qa:mock &
python3 -B tests/android-qa/gps/guidance_replay.py /tmp/car-1.json --out /tmp/run-car-1 --film
python3 -B tests/android-qa/gps/analyze.py /tmp/run-car-1
```

The mock port is fixed in the QA build. When another checkout's mock already holds 8787, build with `AVOID_MAPS_QA_ENDPOINT=http://10.0.2.2:<port>`, start `bun run qa:mock --port <port>` and pass `--mock http://127.0.0.1:<port>`. The driver refuses a mock that does not answer the trace's recorded route before it resets anything.

The native JVM tests replay compact copies of the seed-1 traces through the road position filter (`export-jvm-fixtures.ts` regenerates them), and `src/features/navigation/guidance-replay.test.ts` replays them through the camera planner. Synthetic traces on an emulator are not physical-device evidence: real receivers, their reported accuracy and Doppler, and frame pacing need an outdoor journey.

## Host tests

`bun run verify` runs:

- `tests/android-qa/mock/contract.test.ts`: the app's real Photon search, road and MATO planners and Transitous client against the mock, covering the places, route plans, warnings, board rows and errors for each scenario, and every field path of the recorded live MATO answers in `tests/fixtures/mato` against the mock's answers to the same app queries;
- `tests/android-qa/mock/mock.test.ts`: the control endpoint, connection handling and the MATO stop, departure, search and alert query shapes for the on-demand transit client;
- `src/services/endpoints.test.ts` and `plugins/withQaEndpoint.test.js`: production URLs, QA config and the manifest changes.

These tests finish in about two seconds. The app's provider queues space requests with `performance.now()`. To start each scenario without waiting, the contract tests move that clock forward and never rewind it (`test-clock.ts`). JVM tests for the native road URL are in `modules/avoid-navigation/android/src/test/.../RoadEndpointTest.kt` and run through Gradle.

## Device scenarios

`tests/android-qa/device` drives the QA build on an emulator through `adb`, UI Automator and the emulator console. It needs Python 3.9 or later (standard library only), the Android SDK's `adb`, Bun for the mock and, for the film checks, `ffmpeg`. Run it from the repository root on a disposable AVD that nothing else drives:

```sh
source scripts/toolchain-env.sh
AVOID_MAPS_ARCH=x86_64 bun run build:android:qa         # once per app change
python3 -B tests/android-qa/device/run.py --serial emulator-5554
python3 -B tests/android-qa/device/run.py --serial emulator-5554 --only search,transit --repeat 3
python3 -B tests/android-qa/device/run.py --serial emulator-5554 --list
```

The runner installs `artifacts/avoid-maps-qa-x86_64.apk` (`--apk`, or `--no-install`), starts the mock on port 8787 (`--port` must match the build's endpoint) and refuses a port that is already taken. For each scenario it:

1. stops the simulated GPS feed, puts the emulator in its neutral state (airplane mode off, location on, text size 1.0, default display, light theme, soft keyboard shown even with a hardware keyboard), resets the mock and selects the scenario's preset;
2. force-stops the app, clears its data and sets the location permission: `precise`, `approximate`, `denied` (refused, so Android answers without a dialog) or `unasked`;
3. applies the scenario's own preconditions: compact display (720×1440 at 320 dpi, 360×720 dp), 2.0× text, dark theme, device location off, airplane mode, a held GPS position, or `silent` location providers (test providers that never report, because the emulator's GNSS otherwise repeats its last position forever);
4. cold-launches the app, waits for the map, runs the steps and restores the device.

Settings the runner changes are journalled under `.local/android-qa/` before the first change, so an interrupted run is undone by the next run. Each run writes `report.json` and `report.md` to `.local/android-qa/<timestamp>/` (`--out` to choose; never commit it): pass, fail, flaky (passed and failed across `--repeat` runs), skip or pending per scenario, durations, metrics, and on failure a screenshot, the UI Automator dump, filtered logcat and the mock's state and request log. `--stop-on-failure` leaves the failing screen in place.

Waits poll the accessibility tree until a deadline and never assert elapsed time. A UI Automator dump takes about one to three seconds on a loaded host, so the suite is slow but not timing-sensitive. Assertions use Italian accessibility labels, mock request logs (for example that a category search never calls Photon, or that the Trasporti area centre is rounded to three decimals) and on-screen bounds: a control counts as reachable only when it lies inside the window, below the status bar and above the navigation bar and the soft keyboard.

The map is drawn by MapLibre outside the accessibility tree, so a few checks read pixels: rendered map texture, the position dot's live green, a result pin's filled disc, and dark frames in a `screenrecord` film of a warm resume. The search latency scenario films typing and reports the time from the first visible character to the first result row; it fails only past 10 seconds.

| Area | Scenarios |
|---|---|
| `launch` | neutral cold launch with the Turin overview and no provider calls; authorized launch centred on a fresh fix |
| `map` | pan and double-tap zoom with a category search open (explicit **Cerca in quest’area**, no Photon); a result pin opens the same place as its row |
| `search` | typing, editing a query, clearing, Back with the keyboard open, category search on the device, Enter right after the last letter, first-result latency film |
| `places` | detail, save, Salvati, unsave |
| `directions` | walk, bike and car profiles; swap; destination change; a mode change after a server-closed idle connection |
| `location` | planner origin with precise, approximate (Android's precise-location dialog refused or accepted), denied, location off and no fix; Android's permission dialog followed by a fix; permission revoked while running |
| `reliability` | slow route, routing 500 then Riprova, 429 respected for its cooldown, every provider down, airplane-mode cold start and reconnection |
| `transit` | MATO direct and transfer journeys, cancelled leg, missed connection, boarding stop board and Back; nearby stops from the list on the device while offline, board rows, alerts, line filter, a board going stale offline, a cached board in an offline cold start; Transitous rail board and arrivals |
| `lifecycle` | warm resume film without black frames; process death restores the open place |
| `layout` | compact screen with 2.0× text for search, place, planner and transit |
| `appearance` | Android dark theme under Sistema; Scuro stored across a restart |
| `links` | `geo:` point, labelled point (the sender's label is not trusted) and address query |
| `history` | record, reopen, remove one, switch off, clear; history across a restart; Impostazioni pages and Back; 2.0× text |
| `layers` | layers switch on from data on the device with no request, state their coverage limit and stay on after a restart; Back from Livelli returns to the map; Parcheggi asks 5T once when switched on and says when its numbers were measured |
| `personal` | a saved place becomes home with a note and a list, leads Salvati with a list filter and directions, survives a restart and plans from the search shortcut |
| `data` | **Aggiorna ora** sends one request to each source, refuses a partial answer, puts the rebuilt data in use (a stop that only the refreshed list has is found by name with no request) and keeps them and the switch across a restart |
| `guidance` | car guidance on the recorded car route: countdown, north-up toggle, Interrompi releasing the service and location requests; background and resume; every fix lost (silent providers) and recovered; Back asking before stopping |

The guidance scenarios use the GPS replay tools in `tests/android-qa/gps`: the seed-1 car trace from `generate.ts` (cached under `.local/android-qa/traces/`), played in real time as NMEA by `play.py`. They feed the trace's ground truth rather than its error model, because they check guidance states, not filter quality (`analyze.py` measures that). For GPS loss the providers go silent while the car drives on, as through a tunnel, and fixes resume further along the route. Following a transit trip is listed as `pending` and runs only with `--run-pending`.

Emulator results are not physical-device validation. They cover what the app does with these provider answers, permissions and simulated positions; they cannot show GPS reception, real network transitions, battery use, TalkBack behaviour or another Android build.
