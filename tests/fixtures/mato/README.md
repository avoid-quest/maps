# MATO fixtures

Public responses recorded on 2026-12-15 between 00:15 and 00:30 UTC from `POST https://mapi.5t.torino.it/routing/v1/routers/mat/index/graphql` with anonymous requests and a generic User-Agent. No request contained personal data: centres are public squares, and stops and lines are public identifiers. The probes ran at night, so no row carried realtime data; tests derive predicted, cancelled and malformed rows by modifying copies of recorded rows. Files are unmodified apart from trimming and JSON indentation.

| File | Request |
|---|---|
| `area-castello.json` | `stopsByRadius(lat: 45.071, lon: 7.686, radius: 1500, first: 50)` with the app's stop fields, trimmed to the first 24 edges |
| `area-porta-nuova.json` | `stopsByRadius(lat: 45.0623, lon: 7.6786, radius: 400, first: 12)`: one stop listed twice, other operators and a rail station without a code |
| `board-472.json` | The app's board query for `gtt:472` (`stoptimesForPatterns`, 5 departures per pattern, `startTime` 120 s before the request), trimmed to six patterns |
| `board-8225.json` | The same board query for the metro station `gtt:8225` (`code: null`) |
| `routes-4.json` | `routes(name: "4", feeds: ["gtt"])`: a prefix match returning 27 routes |
| `route-4U.json` | `route(id: "gtt:4U")` patterns with their stops, trimmed to four patterns |
| `stops-by-name-error.json` | `stopsByName(name: "castello")`: the server-side Lucene error, trimmed to one entry |
