#!/usr/bin/env python3
"""Check Android accessibility bounds in a portrait AVD with location denied.

Use the same prerequisites as run.py. This uses a public coordinate and a
local category. It leaves history and map position on the AVD and never asks
for a route. It does not enable TalkBack or test speech.
"""

import argparse
import re
import xml.etree.ElementTree as ET

from run import (CATEGORY, CLOSE, EXPAND, HANDLE, LARGO_IV_MARZO, PACKAGE,
                 RESTAURANT, RESULT, ROW, Emulator, Failure, require, visible_nodes)


def bounds(node):
    rect = tuple(map(int, re.findall(r"-?\d+", node.get("bounds", ""))))
    require(len(rect) == 4, "Missing Android view bounds")
    return rect


def check_bounds(dump, planner):
    # run.visible_nodes intentionally ignores inverted bounds when choosing tap
    # targets. Inspect the original XML here so that those defects fail the run.
    xml = require(re.search(r"<hierarchy\b.*?</hierarchy>", dump, re.DOTALL), "Missing UI hierarchy")
    try:
        nodes = [n for n in ET.fromstring(xml.group()).iter("node") if n.get("package") == PACKAGE]
    except ET.ParseError:
        raise Failure("Invalid Android UI hierarchy") from None
    screens = {n.get("resource-id"): n for n in nodes}
    require("map-sheet" in screens, "Missing task sheet")
    left, top, right, bottom = bounds(screens["map-sheet"])
    if planner:
        require("route-actions" in screens, "Missing pinned actions")
        bottom = min(bottom, bounds(screens["route-actions"])[1])
    lists = [n for n in nodes if n.get("class") == "android.widget.ScrollView"]
    require(lists, "Missing scrollable sheet content")
    count = 0
    for scroll in lists:
        x0, y0, x1, y1 = bounds(scroll)
        # Yoga and the translated footer can round to adjacent physical pixels.
        require(left - 1 <= x0 < x1 <= right + 1 and top - 1 <= y0 < y1 <= bottom + 1,
                "Scroll region extends behind the sheet edge or pinned actions")
        for node in scroll.iter("node"):
            if node.get("clickable") != "true" or node.get("enabled") != "true":
                continue
            a, b, c, d = bounds(node)
            require(x0 <= a < c <= x1 and y0 <= b < d <= y1,
                    "Android exposes a control outside the visible scroll region")
            count += 1
    return count


def inspect(app, key, planner=False):
    dump = app.adb("exec-out", "uiautomator", "dump", "/dev/tty")
    app.metrics[key] = check_bounds(dump, planner)
    require(app.metrics[key] > 0, "No reachable actions in the sheet")
    app.nodes = list(visible_nodes(dump))


def drag(app, target):
    left, top, right, bottom = require(app.find(HANDLE), "Missing drag handle").bounds
    x = (left + right) // 2
    app.input("swipe", x, (top + bottom) // 2, x, target, 720)


def reveal(app, label):
    for attempt in range(5):
        row = app.find(label, button=True)
        close = app.button(CLOSE).bounds
        if row and row.bounds[3] - row.bounds[1] >= close[3] - close[1]:
            return
        if attempt < 4:
            app.scroll_sheet()
            app.expect("expanded place", RESTAURANT, "Riduci scheda")
    raise Failure("Last action did not scroll fully into view")


def exercise(app):
    with app.journey("sheet_keyboard_and_local_results"):
        app.preflight()
        app.launch(restart=True)
        app.browse()
        app.search(LARGO_IV_MARZO)
        pin = "Punto sulla mappa, Segnaposto, .*"
        app.expect("public coordinate result", pin)
        inspect(app, "keyboard_controls")
        app.tap(pin)
        app.expect("public pin", "Segnaposto", CLOSE)
        app.tap(CLOSE)
        app.browse()
        app.search(None)
        app.tap("Ristoranti")
        app.expect("local results", ROW, CATEGORY)
        inspect(app, "half_controls")
        half = app.find(HANDLE).bounds[1]
        drag(app, app.button(CATEGORY).bounds[3])
        app.expect("expanded results", "Riduci scheda", RESULT)
        inspect(app, "expanded_controls")
        drag(app, half)
        app.expect("collapsed results", EXPAND, ROW)
        inspect(app, "returned_controls")

    with app.journey("sheet_place_contacts_and_primary_actions"):
        app.tap(ROW)
        app.expect("collapsed place", RESTAURANT, "Indicazioni", "Condividi luogo")
        inspect(app, "peek_controls")
        require(not app.find("(Sito web|Chiama|Copia coordinate), .*"),
                "An unseen contact is actionable below the primary actions")
        app.tap(EXPAND)
        app.expect("place at middle height", HANDLE + "a metà schermo", "Indicazioni", EXPAND)
        inspect(app, "half_controls")
        app.tap(EXPAND)
        app.expect("expanded contacts", "Chiama, .*", "Riduci scheda")
        reveal(app, "Fonti e dettagli")
        app.tap("Fonti e dettagli")
        app.expect("place sources", RESTAURANT, "Riduci scheda")
        reveal(app, "Visualizza su OpenStreetMap")
        inspect(app, "scrolled_controls")
        app.tap("Riduci scheda")
        app.expect("primary actions again", EXPAND, "Indicazioni", "Condividi luogo")

    with app.journey("sheet_planner_and_fixed_footer"):
        app.tap("Indicazioni")
        app.expect("manual origin", "Cerca partenza", "Partenza: Tocca la mappa.*", "Mezzi", EXPAND)
        inspect(app, "half_controls", planner=True)
        half = app.find(HANDLE).bounds[1]
        drag(app, app.button("Usa la mia posizione").bounds[1])
        app.expect("expanded planner", "Riduci scheda", "Mezzi", "Cerca partenza")
        inspect(app, "expanded_controls", planner=True)
        drag(app, half)
        app.expect("collapsed planner", EXPAND, "Mezzi", "Cerca partenza")
        inspect(app, "returned_controls", planner=True)
        app.tap("Cerca partenza")
        app.expect("origin editor", "Cerca la partenza", "Torna al percorso")
        app.tap("Torna al percorso")
        app.expect("planner after editor", "Mezzi", "Cerca partenza")
        inspect(app, "restored_controls", planner=True)
        app.tap(CLOSE)
        app.browse()
        app.check_denied()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True, help="adb serial of a disposable emulator")
    args = parser.parse_args()
    try:
        exercise(Emulator(args.serial))
    except Failure as error:
        raise SystemExit(str(error)) from None


if __name__ == "__main__":
    main()
