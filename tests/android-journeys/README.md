# Android journey checks

Run on an **unlocked, disposable Android emulator** in portrait with an installed, self-contained build of Avoid Maps, Italian app labels, a working keyboard and both fine and coarse location denied. Use an AVD with public test data only. Start without active guidance, app services, dialogs or another driver controlling the emulator. The app should open on a public area of Turin. The script refuses physical devices and checks location permission before and after the run. It never grants or revokes permissions.

Use Python 3.9 or later and the Android SDK's `adb`. From the repository root, replace the example serial with the dedicated AVD's serial from `adb devices`.

```sh
source scripts/toolchain-env.sh
python3 tests/android-journeys/run.py --serial emulator-5554
```

The default run exercises the installed UI through Android input and accessibility.

1. Launch the app, pan the map, drop a pin and move the map to Largo IV Marzo.
2. Browse restaurants, inspect Piola Da Cianci and save it once.
3. Check that Home and resume preserve details. Use Android Back to restore the category, pan and explicitly repeat the search in the new area.
4. Drag the sheet up, scroll, inspect a different place and check that Back restores the same row at the same height.
5. Restart the process and reopen the saved restaurant, expanding and scrolling past saved journeys and stops if needed.
6. Check nearby stops for a line and direction.

This changes search history, map position and Favorites on the AVD. A repeat run reports `already_saved` and leaves the favorite in place. To test a fresh save again, use a fresh AVD. No app data is cleared. The script makes no calls to providers itself. Normal app traffic such as loading map tiles can still occur.

## Optional provider checks

For a single interactive run with working connectivity, add `--live`.

```sh
python3 tests/android-journeys/run.py --serial emulator-5554 --live
```

This also opens the first nearby stop with a direction and checks a departure time, destination and GTT attribution. A scheduled departure is valid. It then searches for Via Nizza 224, uses a map tap for the walking origin, edits the destination on the map, switches to cycling, and verifies Android Back restores the original address and query. These are route planning checks. They do not start guidance. Keep live runs out of CI and loops. If service availability, timetables or local place data change, inspect the failing screen before retrying.

## Transfer and manual follow

Run this separately on a tall portrait AVD with location denied. The opt-in journey uses the app's public search, MATO journey planner and GTT departure board. It expects two visible options, including one with a single transfer between two vehicles, a GTT stop, and walking legs at the start, change and end. Service varies with the day and time. The script makes one attempt and leaves the screen available for inspection if the timetable or provider cannot supply this itinerary.

```sh
python3 -B tests/android-journeys/transfer.py --serial emulator-5554 --live --arrival-hour 9
```

For the example, use the Europe/Rome time zone, the standard Android 24-hour clock dialog and an early weekday morning. Choose an hour from 7 to 20 at least two hours ahead on the same day. Omit `--arrival-hour` to depart now. Overnight, the alternatives may be direct trains with no transfer. The script does not change the device clock.

1. Search for Reggia di Venaria, open directions, choose Mezzi and set Via Nizza 224 as the starting address. When scheduling, use the native time dialog. Older builds may require setting the origin first.
2. Compare the alternatives, select a transfer and verify that the displayed departure and arrival change with the selection.
3. Open a stop board, check the stop code, direction, time and attribution, then verify that Back restores the selected itinerary and scroll position. This is the stop's current board. Its next departures may differ from those in a future plan.
4. Inspect the walking transfer and final walk. Use Segui viaggio to confirm each simulated boarding, alighting and arrival manually. Close the completed trip and use Android Back to restore the typed search.

This exercises the in-app manual journey UI with no GPS or voice. It cannot verify travel, live vehicle positions, background operation or the map camera at arrival. If the run stops while following a trip, use the app's Stop or Chiudi control to exit.

## Network recovery and simulated walking guidance

This is a separate, opt-in exercise. Use a disposable AOSP Android 16 AVD in portrait with **only public test data**, no accounts, one Android user and no other user-installed applications. Start on the map with no active sessions, location enabled, airplane mode off and a working network. Grant precise location and notification permissions on that AVD before the test. The script checks those prerequisites and never grants permissions. Only pass the confirmation flag after checking that the emulator is dedicated to testing. Android's account and package checks cannot classify the app's local history.

```sh
python3 -B tests/android-journeys/guidance.py --serial emulator-5554 --live --disposable-test-avd
```

The script sends a fixed, simulated position near Via Nizza 224 to the emulator and makes a single walking journey using the app's normal providers. Run once interactively. Do not put this in CI or a retry loop.

1. Select the public address. Enable airplane mode, verify Android has no default network, and request directions. Check for an unavailable route with both endpoints retained. Restore connectivity, tap Riprova and check the walking plan.
2. Disconnect again and tap Avvia. Check that the failed calculation names the destination and releases both the foreground service and the app's location listeners. Pan and recenter on the destination. Restore connectivity and verify the error still offers Riprova before any tracking resumes.
3. Tap Riprova. Check for the southbound departure cue, maneuver, street, estimate, foreground service and active location request. Open the route overview and check that a new fix leaves it open. Return to follow, pan the map and verify another simulated fix leaves Ricentra available. Recenter, open the navigation details and inspect the destination, attribution and location information.
4. Go Home, check that the app's foreground navigation service remains active, and return to the same guidance screen.
5. Briefly disable device location and check the pause message and suspended estimate. Restore location and check that the settings advice disappears. The report records whether the test observed a wait for a new position before the emulator supplied one. Send another simulated fix and verify recovery without tapping Retry. Stop through Android Back, confirm the service is gone and return to the map.

The script restores airplane and location settings on normal exit, failed assertions and ordinary interruptions. It leaves the simulated test position and app history on the AVD. If the host or adb connection is lost, check those settings and stop any remaining navigation session in the app. A pass cannot verify real movement, GPS reception, spoken instructions, screen-off operation, battery use or the behavior of another Android build. The report's `visual_only_notice` field indicates whether a no-voice message was visible in the details.

## Reading the result

The script stops on the first failure, exits nonzero and leaves the emulator available for inspection. Each completed stage writes a JSON line to standard output. Redirect output locally when needed. The report excludes serials, raw UI data, coordinates, queries and screenshots.

- `actions` counts taps, swipes, long presses, text entries, key events and launches. A whole text entry counts once. Setup and return actions are included in their own stages where shown.
- `elapsed_ms` includes adb input and UIAutomator polling, which can add several seconds per observation. Treat it as automation wall time. `activity_start_ms`, when available, comes from Android's activity manager. Neither measures time to rendered tiles.
- A pass verifies the named accessibility states and interactions. Separately inspect the actual map pixels, marker placement, route geometry, clipping, touch response, TalkBack and physical-device behavior.
