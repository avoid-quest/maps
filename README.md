# Avoid Maps

An Android maps app built with Expo, React Native, NativeWind and native MapLibre. It uses direct public services and local data, with no app account, API key, analytics SDK, or paid service required.

The interface is Italian. Local discovery uses a limited bundled place dataset; online geocoding supplements it.

## Available in this version

- Native vector map, manual map browsing and optional foreground Android location without Google Play services.
- Local discovery combines 23,274 bundled Overture records with separate OpenStreetMap data for streets, addresses, destinations and public facilities. The [OSM snapshot](docs/development/osm-places.md) covers Turin and nearby areas. Coverage is partial. Online Photon name and address search can supplement it.
- Place details, available contact links, provenance, and locally saved favourites.
- Walking, cycling and driving route previews with directions through FOSSGIS; experimental MATO transit journeys when choosing Mezzi.
- Nearby GTT stops with offline scheduled departures from a bundled timetable, refined by direct GTT realtime predictions, plus service alerts with freshness and missing-data states. An opt-in setting adds GTT's per-stop live passages (GTT then learns which stop is viewed).
- Local favourites, an on-device search history, a persisted **Ricerca online** switch and bundled regional lookup data. Network outages retain local discovery and show honest unavailable states for online functions.

Development version 0.1.8 adds **Avvia navigazione** for walking, cycling, driving and the selected transit journey, with native road progress, platform GPS, offline Italian speech when installed, and manual transit boarding/alighting/transfer confirmations. The integrated Android engine, GPS, speech and screen-off service still require runtime acceptance; see [the implementation and checks](docs/development/navigation.md). Route previews remain planning until explicitly started.

This is an early test build. Live road traffic, full offline routing, reviews, comprehensive business hours and all-Italy transit coverage remain unavailable. MATO's access/reuse policy remains unresolved. Choosing Mezzi requests its experimental journey planner and sends route coordinates to MATO/5T.

## Install on Android

When a signed APK is available, download `avoid-maps.apk` from the [public releases](https://github.com/avoid-quest/maps/releases), or copy `artifacts/avoid-maps.apk` from a local build. Open it in Android's Files app and permit that installer to install unknown apps when asked. The arm64 release bundles its JavaScript and runs without Metro, Expo Go, an Expo login, or Google Play.

For updates through Obtainium, add `https://github.com/avoid-quest/maps` as a GitHub source. Repository and release access require no GitHub account or token. Select `avoid-maps.apk` if asked to choose an asset. Updates use the same signing key; install over the existing app to retain favourites. Obtainium installation and upgrade preservation still require a device test.

Location is optional for browsing, manual-origin planning and confirming transit stops. Starting road guidance requires precise location. Denying it leaves map browsing and manual-origin search available. Read [Android installation and device checks](docs/development/android.md) before testing upgrades or rebuilding. Keep the signing key backed up privately so later APKs preserve app data.

## Develop

Use the pinned Bun version and Node 22, then `bun install --frozen-lockfile`. Run `bun check` for native typechecking, `bun run lint` for Expo/React Hooks checks, `bun test` for fixtures, or `bun run verify` for all three. See [development tooling](docs/development/tooling.md) for CI and the Node/Expo boundary. Native dependencies require a compiled Android app; Expo Go is unsupported. The browser version helps iterate on UI and may encounter provider CORS restrictions that do not apply to Android.

For the prepared local SDK/JDK/Node tools, run `source scripts/toolchain-env.sh`, then `bun run build:android`. See [Android build instructions](docs/development/android.md) for other toolchains and signing.

Prepare changes through feature branches and PRs following the [review workflow](docs/development/review.md).

## Data refresh and privacy

Public providers receive the requests sent to them and the user's IP address. Online map requests can reveal the area in view. With online search enabled, Photon receives typed names and addresses with a map-centre bias rounded to two decimal degrees, or a public neighbourhood point for a retry. Route providers receive precise route coordinates. Favourites and the search history remain on the device; the history is on by default and can be turned off or cleared in **Impostazioni**. Provider attribution and data terms are available in **Impostazioni › Fonti e licenze** and the [bundled licences and notices](src/data/licenses.json).

The APK includes GTT schedules for offline stop boards. Scheduled service varies by line and date. To match live updates after GTT changes trip identifiers, the app can read trip lists, calendars and feed metadata directly from GTT's static export with small ranged requests. The citywide live feeds and these requests omit the selected stop and device position. The optional GTT per-stop service receives the selected stop code. Transitous receives the selected station or stop identifier after disclosure and an explicit action.

No timetable mirror is configured. The bundled timetable and search data are updated through app builds. The [data preparation workflow](docs/development/data.md) covers source selection, verification and the optional timetable mirror infrastructure.

`bun run data:smoke` performs bounded live provider checks using public sample coordinates; ordinary unit tests use fixtures. Research and architectural tradeoffs are recorded in [the proposal](docs/research/recommendation.md).

[Feature gaps and the next device milestone](docs/development/roadmap.md) distinguish the current test build from the broader maps capability goal.

## Source and data terms

The original application source is licensed under the [GNU General Public License v3.0 or later](LICENSE) (`GPL-3.0-or-later`). Navigation dependencies retain their [bundled code notices](modules/avoid-navigation/android/src/main/assets/third-party/README.md).

Bundled datasets retain their separate [licences and notices](src/data/licenses.json).

- © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). The modified search data and indexes are available under the [Open Database Licence 1.0](https://opendatacommons.org/licenses/odbl/1-0/). [Download the machine-readable databases at this revision](docs/development/osm-places.md).
- Data source: GTT S.p.A. – Gruppo Torinese Trasporti ([GTT](https://www.gtt.to.it)). The [GTT licence](https://www.gtt.to.it/gtt_gtfs_license.html) permits non-commercial use and redistribution with attribution.
- [Overture place records](https://docs.overturemaps.org/attribution/) and their search index retain the terms of their respective sources.
