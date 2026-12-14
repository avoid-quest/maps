#!/usr/bin/env python3
"""Exercise the actual AOSP emulator touch device over the installed Android map."""

import argparse
import math
import re
import time

from run import CLOSE, HANDLE, LARGO_IV_MARZO, MAP, PACKAGE, SEARCH, Emulator, Failure, require

NORTH = "Orienta a nord e raddrizza la mappa"
FIXTURE = r"Punto sulla mappa, Segnaposto, .*"
COORDINATES = r"-?\d+\.\d{6}, -?\d+\.\d{6}"


def viewport(app):
    dimensions = re.findall(r"(\d+)x(\d+)", app.adb("shell", "wm", "size"))
    width, height = map(int, require(dimensions, "No display dimensions")[-1])
    require(width < height and app.button(MAP).bounds[2] == width, "Use a full portrait phone window")
    return width, height


def gesture(app, name):
    """Two type-B multitouch contacts on AOSP's 0..32767 touch surface."""
    w, h = viewport(app)
    x, y = app.point(0.5)
    top = app.button("Usa la mia posizione").bounds[3]
    radius = min(round(w * 0.21), y - top - 8)
    require(radius > w * .08, "Expose more map above the sheet")
    activities = app.adb("shell", "dumpsys", "activity", "activities")
    require(any("topResumedActivity=" in row and PACKAGE + "/" in row for row in activities.splitlines()),
            "Map activity is no longer in the foreground")

    def send(events):
        result = app.adb("emu", "event", "send", *events, "0:0:0")
        require("OK" in result and "KO:" not in result, "The emulator refused the two-finger gesture")

    def step(progress, first=False):
        angle = progress * 1.25 if name == "rotate" else 0
        reach = radius
        if name in ("pinch", "spread"):
            reach = w * (.08 + .32 * (progress if name == "spread" else 1 - progress))
        center_y = y + radius * (1 - 2 * progress) if name == "tilt" else y
        events = []
        for slot, direction in enumerate((-1, 1)):
            px = round(32767 * (x + direction * reach * math.cos(angle)) / w)
            py = round(32767 * (center_y + direction * reach * math.sin(angle)) / h)
            events.append(f"3:47:{slot}")
            if first:
                events.extend((f"3:57:{300 + slot}", "3:48:6", "3:49:6", "3:58:50"))
            events.extend((f"3:53:{px}", f"3:54:{py}"))
        send(events)

    app.actions += 1
    start = time.monotonic()
    try:
        step(0, first=True)
        for i in range(1, 21):
            time.sleep(max(0, start + .032 * i - time.monotonic()))
            step(i / 20)
    finally:
        send(["3:47:1", "3:57:-1", "3:47:0", "3:57:-1"])
    time.sleep(.65)
    results(app)


def results(app):
    app.expect("coordinate results above a draggable handle", MAP, HANDLE, FIXTURE, SEARCH)
    require(app.button(SEARCH).attributes.get("text") == LARGO_IV_MARZO, "Gesture lost the query")


def drop(app, fraction):
    point = app.point(fraction)
    app.input("swipe", *point, *point, 730)
    app.expect("a new dropped pin", "Segnaposto", COORDINATES, "Indicazioni")
    lat, lon = map(float, app.find(COORDINATES).label.split(", "))
    app.back()
    results(app)
    return lat, lon


def distance(a, b):
    # Local planar distance suffices to check relative scale across the same strip of pixels.
    return math.hypot((b[0] - a[0]) * 111200, (b[1] - a[1]) * 111200 * math.cos(math.radians(a[0])))


def span(app):
    return distance(drop(app, 0.24), drop(app, 0.76))


def exercise(app):
    with app.journey("01_anchor_after_keyboard_back"):
        app.preflight()
        app.launch(restart=True)
        app.browse()
        app.search(None)
        app.back()
        app.expect("shortcut grid after hiding the keyboard", "Ristoranti", "Caffè e bar", "Negozi",
                   "Farmacie", "Spesa", "Pizzerie", HANDLE)
        require(app.button("Pizzerie").bounds[3] - app.button("Pizzerie").bounds[1] >=
                app.button("Ristoranti").bounds[3] - app.button("Ristoranti").bounds[1] - 1,
                "Last shortcut is clipped")
        app.search(LARGO_IV_MARZO)
        app.expect("coordinate result", FIXTURE)
        app.input("keyevent", "ENTER")
        results(app)
    with app.journey("01_rotate_and_tilt_then_reset"):
        for name in ("rotate", "tilt"):
            gesture(app, name)
            app.expect("orientation reset control", NORTH, FIXTURE)
            app.tap(NORTH)
            app.wait("north-up orientation", lambda: app.find(HANDLE) and not app.find(NORTH))
        results(app)
    with app.journey("01_map_scale_across_sheet_returns"):
        before = span(app)
        gesture(app, "spread")
        near = span(app)
        gesture(app, "pinch")
        far = span(app)
        require(near > 0 and before > 1.5 * near and far > 1.5 * near, "Map scale did not follow both gestures")
        point = app.point(.5)
        tap = f"input tap {point[0]} {point[1]}"
        app.actions += 2
        app.adb("shell", f"{tap} && sleep .08 && {tap}")
        time.sleep(.9)
        results(app)
        closer = span(app)
        require(closer > 0 and far > 1.3 * closer, "Double tap failed to zoom")
        app.metrics.update(spread=round(before / near, 2), pinch=round(far / near, 2),
                           double_tap=round(far / closer, 2))
        app.tap(CLOSE)
        app.browse()
        app.check_denied()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True, help="adb serial of a disposable AOSP test AVD")
    try:
        exercise(Emulator(parser.parse_args().serial))
    except Failure as error:
        raise SystemExit(str(error)) from None
