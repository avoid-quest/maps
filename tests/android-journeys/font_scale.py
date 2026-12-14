#!/usr/bin/env python3
"""Test Android text resizing on a dedicated AVD and restore the original settings.

With --display-size also resize the display and measure the planner caption
using an in-memory Android screen capture. Only pixel widths are reported.
"""

import argparse
import re
import struct
import subprocess
import time

from run import ADDRESS, ADDRESS_ROW, CLOSE, SEARCH, Emulator, Failure, require


def set_scale(app, value):
    app.adb("shell", "settings", "put", "system", "font_scale", value)


def text_bounds(app, label):
    return next((node.bounds for node in app.nodes if not node.clickable
                 and node.attributes.get("text") == label), None)


def text_width(app, label):
    bounds = text_bounds(app, label)
    return bounds[2] - bounds[0] if bounds else 0


def painted_width(app, bounds):
    """Measure lettering inside a high-contrast button. Keep the screen in memory only."""
    try:
        screen = subprocess.run(
            ["adb", "-s", app.serial, "exec-out", "screencap"], capture_output=True,
            check=True, timeout=15,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        raise Failure("Could not capture the Android display") from None
    require(len(screen) >= 16, "Incomplete Android capture")
    width, height, format_id = struct.unpack_from("<III", screen)
    start = len(screen) - width * height * 4
    require(format_id in (1, 2) and start in (12, 16), "Expected an RGBA or RGBX emulator display")
    left, top, right, bottom = bounds
    if not (0 <= left < right <= width and 0 <= top < bottom <= height):
        return 0
    # Light and dark themes both use a black and white primary button.
    # Its background extends to the corner of the text bounds.
    background = screen[start + (top * width + left) * 4]
    ink = [x for x in range(left, right) if any(
        abs(screen[start + (y * width + x) * 4] - background) > 128 for y in range(top, bottom)
    )]
    return ink[-1] - ink[0] + 1 if ink else 0


def check_planner_caption(app, density):
    # On a live tablet resize after a font change, the text and accessibility
    # bounds both said "Cerca partenza" while the screen showed just "Cerca".
    label = "Cerca partenza"

    def caption_height():
        bounds = text_bounds(app, label)
        return bounds[3] - bounds[1] if bounds else 0

    initial = require(caption_height(), "Missing planner caption")
    normal = painted_width(app, text_bounds(app, label))
    require(normal > initial * 3, "Missing full-size caption on the display")
    set_scale(app, "1.3")
    app.wait("enlarged planner caption", lambda: caption_height() > initial * 1.1)
    set_scale(app, "1.0")
    app.wait("restored planner caption", lambda: abs(caption_height() - initial) <= 3)
    app.adb("shell", "wm", "density", "180")
    expected = round(normal * 180 / density[0])

    def full_caption():
        if abs(caption_height() - initial * 180 / density[0]) > 3:
            return False
        ink = painted_width(app, text_bounds(app, label))
        app.metrics["planner_caption_px"] = [expected, ink]
        return abs(ink - expected) <= expected * 0.2

    app.wait("both words of the planner caption on the display", full_caption)
    app.adb("shell", "wm", "density", density[1])
    app.wait("original planner density", lambda: abs(caption_height() - initial) <= 3)


def editor_ready(app, name):
    field = app.find(name)
    if not field or field.attributes.get("text") != ADDRESS or field.attributes.get("focused") != "true":
        return False
    # mIsInputViewShown can remain true even after the IME window closes.
    keyboard = app.adb("shell", "dumpsys", "input_method")
    return app.find(ADDRESS_ROW) and "mInputShown=true" in keyboard and "mWindowVisible=false" not in keyboard


def display_density(app):
    info = app.adb("shell", "wm", "density")
    physical = require(re.search(r"Physical density: (\d+)", info), "Missing physical density")
    override = re.search(r"Override density: (\d+)", info)
    return int((override or physical)[1]), override[1] if override else "reset"


def exercise(app, density):
    with app.journey("live_android_text_resize"):
        set_scale(app, "1.0")
        app.launch(restart=True)
        app.browse()
        normal = require(text_width(app, "Trasporti"), "Missing shortcut text")
        app.search(ADDRESS)
        app.expect("exact address", ADDRESS_ROW)
        app.tap(ADDRESS_ROW)
        app.expect("selected address", ADDRESS, "Indicazioni")
        initial = require(text_width(app, "Indicazioni"), "Missing directions text")

        app.input("keyevent", "HOME")
        time.sleep(1)
        set_scale(app, "1.3")
        if density:
            app.adb("shell", "wm", "density", str(round(density[0] * 0.9)))
        app.launch()
        app.wait("resized selected address", lambda: app.find(ADDRESS)
                 and text_width(app, "Indicazioni") > initial)
        app.back()
        app.expect("original results", SEARCH, ADDRESS_ROW)
        require(app.button(SEARCH).attributes.get("text") == ADDRESS, "Search query lost on resize")
        app.tap(CLOSE)
        app.browse()

        set_scale(app, "2.0")
        app.wait("enlarged home shortcuts", lambda: app.find("Salvati")
                 and text_width(app, "Trasporti") > normal * 1.3)
        if density:
            # Resize again in front. React Native can otherwise replay an old
            # font scale during the next layout and crop the enlarged labels.
            reduced = text_width(app, "Trasporti")
            app.adb("shell", "wm", "density", density[1])
            app.wait("enlarged labels at original density", lambda: text_width(app, "Trasporti") > reduced * 1.05)
        app.metrics["shortcut_width_px"] = [normal, text_width(app, "Trasporti")]
        set_scale(app, "1.0")
        app.wait("restored shortcut size", lambda: abs(text_width(app, "Trasporti") - normal) <= 1)

    with app.journey("resize_with_keyboard_and_planner_open"):
        app.search(ADDRESS)
        app.wait("focused address search", lambda: editor_ready(app, SEARCH))
        normal = require(text_width(app, ADDRESS), "Missing address text")
        set_scale(app, "2.0")
        app.wait("resized address search with keyboard", lambda: editor_ready(app, SEARCH)
                 and text_width(app, ADDRESS) > normal)
        app.tap(ADDRESS_ROW)
        app.expect("selected address", ADDRESS, "Indicazioni")
        app.tap("Indicazioni")
        app.expect("planner with destination", "Destinazione: " + ADDRESS + ".*", "Cerca partenza")
        app.tap("Cerca partenza")
        editor = "Cerca la partenza"
        app.wait("focused endpoint editor", lambda: (field := app.find(editor))
                 and field.attributes.get("focused") == "true")
        app.input("text", ADDRESS.replace(" ", "%s"))
        app.wait("focused endpoint results", lambda: editor_ready(app, editor))
        large = require(text_width(app, ADDRESS), "Missing enlarged result")
        set_scale(app, "1.0")
        app.wait("resized editor with query and keyboard", lambda: editor_ready(app, editor)
                 and 0 < text_width(app, ADDRESS) < large)
        app.input("keyevent", "KEYCODE_DEL")
        app.wait("editable retained query", lambda: (field := app.find(editor))
                 and field.attributes.get("text") == ADDRESS[:-1])
        app.input("text", ADDRESS[-1])
        app.wait("updated endpoint results", lambda: editor_ready(app, editor))
        app.tap("Torna al percorso")
        app.expect("original planner", "Destinazione: " + ADDRESS + ".*", "Cerca partenza")
        if density:
            check_planner_caption(app, density)
        app.tap(CLOSE)
        app.browse()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True, help="adb serial of a disposable emulator")
    parser.add_argument("--display-size", action="store_true", help="resize the display and check the rendered caption")
    args = parser.parse_args()
    app = Emulator(args.serial)
    app.preflight()
    original = app.adb("shell", "settings", "get", "system", "font_scale")
    require(original == "null" or re.fullmatch(r"\d+(?:\.\d+)?", original), "Unexpected font setting")
    density = display_density(app) if args.display_size else None
    try:
        exercise(app, density)
        app.check_denied()
    finally:
        if original == "null":
            app.adb("shell", "settings", "delete", "system", "font_scale")
        else:
            set_scale(app, original)
        if density and display_density(app) != density:
            app.adb("shell", "wm", "density", density[1])
            require(display_density(app) == density, "Could not restore the Android display density")
        require(app.adb("shell", "settings", "get", "system", "font_scale") == original,
                "Could not restore the Android font setting")


if __name__ == "__main__":
    try:
        main()
    except Failure as error:
        raise SystemExit(str(error)) from None
