# Android build verification

## Field-test pre-release: 0.2.0-beta.5

Version **0.2.0-beta.5 / Android code 16** is prepared as a GitHub pre-release (not marked latest). It makes the map personal and adds layers, from data on the device and keyless public feeds:

- **Personal places:** home and work with one-tap routes, a private note and a list per saved place, and a copy of everything saved that the user exports and imports as a file.
- **Layers:** saved places, public transport stops that open their departures, live free spaces in Turin's monitored car parks, drinking fountains, public toilets, cycle paths, limited-traffic zones with camera gates, enforcement, surveillance cameras, and police, military and prison sites.
- **Along a route:** a car preview names the mapped ZTL it enters with the rule's state now, the gates it passes and mapped enforcement. Route previews remain planning.
- **Stops on the phone:** nearby stops and stop search read a list of 18,929 stops on the device, with no request. Only a departure board and a line lookup ask MATO.
- **Data that refresh themselves:** the camera extract, the gate file and the stop list refresh about weekly with the app in front. One switch stops every automatic request; **Aggiorna ora** stays.
- **Speed and idle work:** a stop-list refresh went from still running after 14 seconds to under 3 on the emulator, and an idle screen no longer re-renders every 30 seconds.

No dependency, permission or native code changed since beta.4.

Android 16 AOSP emulator evidence (no Google services):

- 62 of 62 device scenarios passed on the QA build of the tree before the version bump; transit following is not yet scripted.
- A beta.4 x86_64 build upgraded in place to this version with the same signing key. A saved place and a saved stop survived, and Impostazioni showed the new version.
- On that upgraded release build, against the public services: **Aggiorna ora** refreshed the gate file and the stop list; Parcheggi showed 42 car parks with counts measured minutes earlier. The camera extract was kept: the Overpass server's data were a day older than the bundled copy, and a refresh never steps back. The settings row words that as an incomplete answer.

Physical GPS guidance, screen-off operation, battery, map performance with every layer on, the backup pickers, a weekly refresh on a phone, TalkBack and an Obtainium upgrade remain field checks.

Beta.5 field checklist: set home and work and plan the route home; add a note and a list to a saved place; export a copy and import it; switch on Fermate, Parcheggi and the ZTL and camera layers and open what they draw; plan a car route into the centre and read its notices; look up stops in airplane mode; tap **Aggiorna ora**; confirm favourites and saved stops survived the upgrade.

## Field-test pre-release: 0.2.0-beta.4

Version **0.2.0-beta.4 / Android code 15** is prepared as a GitHub pre-release (not marked latest). It reworks everyday use:

- **Search:** nearby results first, exact house numbers and merged duplicates. The bundled lookup data ships as compressed APK assets.
- **History and settings:** an on-device history that can be switched off or cleared, and a grouped settings list.
- **Transit:** stops, departures, lines and alerts are read live from MATO instead of a bundled GTT timetable. After an upgrade the app deletes the timetable databases an earlier version stored.
- **Guidance:** a native position filter keeps the puck on the road on noisy GPS, with a steadier camera and a reworked guidance view.
- **Resume:** the map keeps its last frame when the app returns from the background.

It also adds a QA build with a provider mock and a deterministic device suite. Permissions are unchanged; five JavaScript and native dependencies were removed.

Android 16 AOSP emulator evidence (no Google services) on the QA build:

- 58 of 59 device scenarios passed on the feature tree before the upgrade cleanup and version bump; transit following is not yet scripted.
- Synthetic urban GNSS replays reduced car puck jumps from 17.4 to 2.4 per minute (100.6 to 2.7 with interleaved network fixes).
- A beta.3 x86_64 build upgraded in place to this version with the same signing key. A saved place and a saved stop survived, the 16 MB of timetable databases beta.3 had imported were deleted, and the map tile cache was kept.
- After the upgrade, the saved stop's board showed live MATO predictions in service hours, with delays and early running.

Physical GPS guidance, screen-off operation, battery, TextureView GPU cost, MATO cancellations and an Obtainium upgrade remain field checks.

Beta.4 field checklist: search from home and away; open nearby stops and a board in service hours; plan and start a car, bike and walk route; check the puck and camera on real streets; return to the app with a route open; confirm favourites and saved stops survived the upgrade.

## Field-test pre-release: 0.2.0-beta.3

Version **0.2.0-beta.3 / Android code 14** is prepared as a GitHub pre-release (not marked latest). It adds restrained grey building volumes from zoom 17, using the existing OpenFreeMap tiles. Heights can come from mapped height tags or estimates from floor counts; they are approximate map context, not surveyed measurements. The 5 m tile default is excluded conservatively, also hiding genuine 5 m buildings. Browsing, planning, transit rides and route overview at every zoom keep flat footprints. No provider, dependency, permission or native code changed.

Android 16 AOSP development-client evidence with 1 Hz synthetic walking fixes covers building rendering beside a central Turin route, visible route/casing, junction arrow and puck, live light/dark changes, panning, overview/recenter and Stop returning to flat planning. Screenshots and a recording are retained outside Git. Unit regressions cover guidance modes and the close-zoom overview bug (red before the fix, green after). Physical-device readability, GPS, frame pacing and battery remain field checks; cycling/driving and transit walking rendering have not been separately replayed for this increment. The emulator's sparse Android UI frame sample does not establish map-renderer performance or physical smoothness.

Beta.3 field checklist: compare buildings and route visibility in both themes; check a short-route overview stays flat; pan/recenter and stop guidance; check street recognition, outdoor readability and sustained performance.

## Field-test pre-release: 0.2.0-beta.2

Version **0.2.0-beta.2 / Android code 13** is a second GitHub pre-release (not marked latest). It adds first-person guidance: an app-controlled, course-up, pitched follow camera driven only by accepted native fixes, an original directional puck, turn framing ahead of each maneuver, a maneuver banner with glyphs and "Poi …", a compact bottom strip, traveled/remaining route rendering with a junction arrow, and a walking camera for transit access walks. Emulator replays verified anchor placement, framing timing, stationary stability, pan/recenter intent and degraded states; physical GPS course quality, frame pacing, screen-off guidance, voice timing and battery remain field-test checks. The navigation source archive is unchanged (same SHA-256).

## Field-test pre-release: 0.2.0-beta.1

Version **0.2.0-beta.1 / Android code 12** is a GitHub **pre-release** for a physical-device field test; it is not marked latest, so 0.1.9 remains the normal release for Obtainium's default source. It adds the redesigned black/white interface with dark mode and bottom sheets, greyscale brand basemaps, navigation that starts and keeps guiding at real city GPS accuracy, GTT departures from a bundled timetable with identity joins across trip-ID rotations, transit journey following without GPS, a Transitous fallback and rail station pilot, multi-token search with Turin neighbourhoods and stop/line results, editable planner endpoints with a time chip, and an "open in another app" hand-off. The navigation source archive is unchanged from 0.1.9 (same SHA-256), because the bundled navigation dependencies did not change.

Emulator evidence (Android 16 AOSP, no Google services) covers launch, theme switching, sheets, search, stop boards, road navigation start at 30–45 m accuracy, replayed walking with reroute, transit following by confirmations with device location off, the date/time dialogs and the Organic Maps hand-off. Physical GPS, screen-off guidance, real boarding/transfers, audible voice and battery remain field-test checks; the release notes carry the checklist.

## Unreleased: first-person guidance

Development-client evidence on the Android 16 AOSP emulator (no Google services, software ANGLE rendering) with 1 Hz test-provider replays of FOSSGIS walking, cycling and driving routes in Turin: the puck stays on its anchor (median error 0.08–0.19% of the screen height, p95 ≤ 0.66% during steady segments), the planner's projection matches MapLibre's own `project()` within about 1–2 px median, turn framing begins within one fix of the 8/10/12 s window, a 30 s stop holds bearing and zoom, a pan enters free at gesture start (about 60–75 ms to the free intent) and reroutes leave a free camera untouched, Ricentra issues one 500 ms move, degraded fixes stop the lead and keep the labelled last instruction, a live light/dark switch keeps the route, puck and basemap adjustments, and a transit access walk uses the walking camera. Emulator frame times (median 57 ms under screen recording) qualify the emulator only; physical-device smoothness, GPS course and speed quality, screen-off guidance and battery use remain field checks.

## Current release line: 0.1.9

Version **0.1.9 / Android code 11** combines compact map-first UI, stable task/navigation geometry, foreground location acquisition and read-only provider diagnostics. Navigation still uses its existing GPS source and 20 m / 10 s acceptance policy. The production launcher exclusion keeps Google barcode-scanner dependencies out of the runtime graph while the separate development client remains available.

The signed APK, checksums, matching third-party source archive and exact artifact validation belong to the [0.1.9 release record](https://github.com/avoid-quest/maps/releases/tag/v0.1.9). Source/browser checks do not establish physical navigation, audible voice, screen-off operation, Android keyboard/accessibility or upgrade preservation. Run the acceptance checks in [android.md](android.md) and [navigation.md](navigation.md) for those boundaries.

Version [0.1.8](https://github.com/avoid-quest/maps/releases/tag/v0.1.8) already delivered native navigation and its matching source archive. Earlier observations below describe their named artifacts and are historical; statements that navigation or source publication was pending do not describe current delivery status.

## Historical verification

Application id: `quest.avoid.maps`. Released [version 0.1.7](https://github.com/avoid-quest/maps/releases/tag/v0.1.7) / Android code `8`, from `9411d02cb727e8796ee556285a3b1516b06360ed`, contains active-view transit refresh and strict journey-stop links. Signed arm64 APK: 48,004,992 bytes; SHA-256 `67d246d643fd5b81bddfd3ecc7ad4b51c1acc0e0c424ec6468b639b7b9bb2a5c`. The separate emulator runtime evidence remains tied to 0.1.2. Development 0.1.8 / Android code `9` adds native navigation; no new signed release artifact or integrated Android navigation runtime has been accepted.

## Released 0.1.7 evidence

Both independent final reviews and exact-head CI passed with typecheck, zero-warning lint and 169 tests. The release tree equals reviewed head `42ab4c6158864c9b53e845a50ef4691ab24d62ef`. Artifact checks passed signature/v2 certificate continuity with 0.1.6, all 18 arm64 ELF/ZIP 16 KB alignments, all 698 entry CRC/private/signing scans with zero hits, bundled Hermes version 96 (11,143,956 bytes), expected permissions, disabled backup and the default platform location engine. The inspected runtime graph has no GMS/Firebase or navigation dependency. Anonymous normal/latest/tag/source/APK/checksum downloads were verified; the release has only APK/checksum assets. [Public delivery evidence](https://github.com/avoid-quest/maps/pull/9#issuecomment-6113450627).

These checks establish source/browser/artifact delivery of active-view refresh and strict stop links. They do not establish healthy native map/location/lifecycle, accessibility, force-stop persistence, real-provider cadence/battery or physical same-key upgrade behavior.

## Earlier 0.1.6 implementation and packaging

Released [version 0.1.6](https://github.com/avoid-quest/maps/releases/tag/v0.1.6) / Android code `7`, from `5ce9bb387a6b33bbe4b16db80a9ad46dbbba1868`: 47,991,500 bytes; SHA-256 `5b1f31ad133335a36d2ce009a4dbbcd2a649658bc0a6e557c78d7f8279cc284e`. The following historical evidence describes that artifact.

- Expo SDK 54, RN 0.81.5 and MapLibre React Native 11.5 compile through the normal build script into a locally signed arm64 APK with bundled Hermes bytecode version 96. Embedded app version, code and public revision match the release.
- APK signature verification and 16 KB ZIP alignment pass. All 18 arm64 shared libraries have ELF LOAD alignment of at least 16 KB. The signing certificate and v2 signature scheme match 0.1.5; physical upgrade preservation remains unverified.
- The release runtime classpath contains no Google Play services, Google Mobile Services or Firebase dependencies. MapLibre uses Android's default platform location engine.
- The manifest requests foreground approximate/precise location, Internet, network/Wi-Fi state and AndroidX's application-private receiver permission. Storage, microphone, overlay and vibration permissions are removed; Android cloud backup is disabled.
- Bun typechecking, zero-warning Expo ESLint and all 130 Bun tests, including 23 Python pipeline regressions, passed for 0.1.6. Both final independent Standards and Spec/privacy reviews and PR-head/merged-main CI passed. The first PR-head CI attempt hit the Python wrapper's default five-second outer timeout; the unchanged-head rerun passed. A separately reviewed tooling change now gives that test a 35-second outer budget around its unchanged 30-second subprocess limit.
- Browser checks cover selected-alternative save/reload/restore with zero route/search/GTT/location requests, original source age, explicit refresh with unchanged saved bytes, failed writes/removals and delayed-response races. Changed same-ID stops can be replaced directly; failed replacement retains the old bytes. A real MATO itinerary was saved/reloaded/restored under provider-failure fixtures; a real FOSSGIS walking response was saved. Basemap requests remained enabled. Earlier discovery, transit and diagnostics evidence does not establish native interaction or complete offline operation.
- Anonymous repository, source, latest-release, APK and checksum downloads passed. The downloaded digest matches the inspected arm64 artifact. The release is normal/latest for Obtainium's default GitHub source; an on-device Obtainium update remains unverified.

All 698 APK ZIP entries passed CRC and signing-material/private-metadata/local-path scans with zero hits. Version 0.1.6 makes compiler path mapping part of the normal build, quoting complete arguments for the pinned CMake/Ninja/shell path and rejecting unsupported delimiters or controls with a fixed error. This replaces 0.1.5's generated-only build override. The [delivery evidence](https://github.com/avoid-quest/maps/pull/6#issuecomment-6112862714) records the audit and anonymous verification. Keep release credentials outside Git and preserve the signing key across upgrades.

Active-view refresh merged in [PR8](https://github.com/avoid-quest/maps/pull/8) after both independent Standards and Spec production reviews, the final one-line test-delta review and exact-head `verify` CI passed. The final reviewed head was `c8b22300898c067e78494caec8071a118d86a4d1`; merged main `d7f863fcb4d080053657c6f05453d96c35216c65` has the same tree. Full verification passed typecheck, zero-warning lint and 161 tests. Source/fixture and simulated browser checks include both review fixes: retaining the original deadline on a young manual cache hit and reevaluating alert source age without renewing retrieval age. [The roadmap](roadmap.md#active-view-transit-refresh-implemented-at-sourcebrowser-level) records the contract and acceptance limits. The 0.1.7 release above contains this scope; the historical 0.1.6 artifact does not.

## Native evidence and checks outstanding

On 2026-10-11, a Google-free AOSP API 36 x86_64 software emulator booted and installed the separately audited 0.1.2/code 3 APK. The installed version was confirmed; the Google Play services package was absent. With Metro stopped and no ADB reverse mappings, a cold ActivityManager launch exited successfully with `Status: ok`.

A usable screenshot showed the app's Italian main interface beneath Android's “Process system isn't responding” dialog; the map stayed gray/loading. This confirms bundled JavaScript rendered the main UI. The system-process ANR prevented healthy interaction checks, and the final UI-hierarchy capture timed out. Its root cause was not established. The older 0.1.0/code 1 install attempt timed out and supplies no accepted baseline or upgrade evidence.

Native discovery preference/coverage behavior, compact-package startup/search/memory, transit UI, keyboard/TalkBack, map rendering, diagnostics preview/copy/off/clear, permission denial and location acquisition, lifecycle recovery, force-stop saved-travel persistence and physical same-key upgrade preservation remain unverified. The older emulator launch does not validate these controls or the released 0.1.6 package. Use the acceptance list in [android.md](android.md) and [data preparation](data.md); physical-device GPS accuracy, approximate permission behavior and battery use require separate device evidence. Development 0.1.8 integrates a native location foreground service, Ferrostar road guidance, offline Italian TTS and manual transit transitions. Module compilation and JVM policy/transition tests pass; the integrated engine/JNA/GPS/TTS/service has not run on a usable Android runtime. Follow [navigation acceptance](navigation.md) for mode-specific journeys and screen-off/lifecycle checks. The production browser notice viewer passed offline-text checks with fetch blocked at 320 and 390 pixels for Ferrostar BSD, desugared OpenJDK GPL/exception and UniFFI MPL content, with zero fetches and no horizontal overflow. Final signed-artifact bundling, notice presence and native alignment remain separate inspection gates.

The prepared navigation source archive contains complete official desugared OpenJDK 2.1.5/Ferrostar 0.57.0 source and the nine unmodified MPL-2.0 UniFFI crates. Its notice hashes/component references, source version/build inputs and private-path/declaration/signing-content audit passed; generic OpenJDK key-store API/resource/test terminology was confirmed verbatim upstream source. Source delivery remains pending until the archive and checksum are published alongside the matching APK from the same release location. Publisher bit-for-bit rebuild and binary-to-source equivalence are not established. Private QA logs/screenshots stay outside Git and public reports.

## Artifacts

The build script produces `artifacts/avoid-maps.apk` and its SHA-256 companion. Build outputs and signing secrets are excluded from Git. Publish only inspected arm64 artifacts in [releases](https://github.com/avoid-quest/maps/releases); x86_64 builds are emulator artifacts. Release version and checksum identify the inspected download.
