#!/usr/bin/env python3
"""Recover the same Android task after reclaiming only the test app's background process."""

import argparse
import re
import time
import xml.etree.ElementTree as ET

from run import ADDRESS, ADDRESS_ROW, CLOSE, PACKAGE, SEARCH, Emulator, Failure, require

ORIGIN = "Piazza Castello"
EDITOR = "Cerca la partenza"


def process(app):
    return app.adb("shell", "pidof " + PACKAGE + " || true")


def restore(app):
    """Stop only a background process whose activity state Android has saved."""
    services = app.adb("shell", "dumpsys", "activity", "services", PACKAGE)
    before = process(app)
    require(before.isdigit() and "ServiceRecord{" not in services, "Expected a single app process with no services")
    app.input("keyevent", "HOME")
    deadline = time.monotonic() + 8
    while True:
        stack = app.adb("shell", "dumpsys", "activity", "activities")
        task = re.search(r"Hist\s+#[0-9]+: ActivityRecord\{[^}]* " + re.escape(PACKAGE)
                         + r"/\.MainActivity [^}]*\}(.*?)(?:\* Hist|\* Task|\Z)", stack, re.DOTALL)
        if task and "mHaveState=true" in task[1] and "com.android.launcher3" in next((
                line for line in stack.splitlines() if "topResumedActivity=" in line), ""):
            break
        require(time.monotonic() < deadline, "Expected the AOSP launcher and saved activity state")
        time.sleep(.2)
    require("ServiceRecord{" not in app.adb("shell", "dumpsys", "activity", "services", PACKAGE),
            "An app service started during the test")
    app.adb("shell", "am", "kill", "--user", "current", PACKAGE)
    deadline = time.monotonic() + 6
    while process(app):
        require(time.monotonic() < deadline, "The background process did not stop")
        time.sleep(.25)

    app.input("keyevent", "APP_SWITCH")
    dump = app.adb("exec-out", "uiautomator", "dump", "/dev/tty")
    xml = require(re.search(r"<hierarchy\b.*?</hierarchy>", dump, re.DOTALL), "Cannot read Recents")
    try:
        tree = ET.fromstring(xml[0])
    except ET.ParseError:
        raise Failure("Invalid Recents hierarchy") from None
    cards = [node for node in tree.iter("node") if node.get("resource-id") == "com.android.launcher3:id/snapshot"
             and node.get("content-desc") == "avoid maps"]
    require(len(cards) == 1, "Expected exactly one Avoid Maps card")
    bounds = list(map(int, re.findall(r"-?\d+", cards[0].get("bounds", ""))))
    require(len(bounds) == 4 and bounds[2] > bounds[0] >= 0 and bounds[3] > bounds[1] >= 0,
            "The app's task card is not visible")
    app.input("tap", (bounds[0] + bounds[2]) // 2, (bounds[1] + bounds[3]) // 2)
    app.wait("a recreated Android task", lambda: bool(app.nodes), 20)
    after = process(app)
    require(after.isdigit() and after != before, "Expected a new process after task recreation")
    app.metrics["process_changed"] = True


def exercise(app):
    with app.journey("12_prepare_offline_search"):
        app.preflight()
        require(app.adb("shell", "cmd", "connectivity", "airplane-mode") == "enabled",
                "Use a dedicated offline AOSP Android 16 AVD in airplane mode")
        app.launch(restart=True)
        app.browse()
        app.search(ADDRESS)
        app.expect("numbered address", ADDRESS_ROW)
        app.tap(ADDRESS_ROW)
        app.expect("place detail", ADDRESS, "Indicazioni")

    with app.journey("12_recreate_selected_address"):
        restore(app)
        app.expect("recovered place", ADDRESS, "Indicazioni")
        app.tap("Indicazioni")
        app.expect("manual planner", "Cerca partenza", "Destinazione: " + ADDRESS + ".*")
        app.tap("Cerca partenza")
        app.expect("origin picker", EDITOR, "Scegli sulla mappa")
        app.input("text", ORIGIN.replace(" ", "%s"))
        app.expect("local endpoint matches", ORIGIN + ", .*")

    with app.journey("12_recreate_editor_and_unwind"):
        restore(app)
        app.expect("recovered picker", EDITOR, ORIGIN + ", .*", "Torna al percorso")
        require(app.button(EDITOR).attributes.get("text") == ORIGIN, "Lost the typed endpoint")
        app.back()
        app.expect("planner beneath editor", "Cerca partenza", "Destinazione: " + ADDRESS + ".*")
        app.back()
        app.expect("original address detail", ADDRESS, "Indicazioni")
        app.back()
        app.expect("original results", ADDRESS_ROW, SEARCH)
        require(app.button(SEARCH).attributes.get("text") == ADDRESS, "Lost the typed search")
        app.tap(CLOSE)
        app.browse()

    with app.journey("12_closed_search_stays_closed"):
        restore(app)
        app.browse()
        require(app.button(SEARCH).attributes.get("text") != ADDRESS, "Closed query came back")
        app.check_denied()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True, help="adb serial of a disposable AOSP test AVD")
    parser.add_argument("--disposable-test-avd", required=True, action="store_true",
                        help="confirm only public fixtures and no active tasks on this test emulator")
    try:
        exercise(Emulator(parser.parse_args().serial))
    except Failure as error:
        raise SystemExit(str(error)) from None
