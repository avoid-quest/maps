#!/usr/bin/env python3
"""Exercise geo: receipt, rejected links, Android Back and Recents on an offline disposable AVD."""

import argparse
import re
import shlex

from recreation import restore
from run import ADDRESS, ADDRESS_ROW, CLOSE, EXPAND, PACKAGE, SEARCH, Emulator, Failure, require

POINT = "geo:45.0703,7.6869"
LABELLED = "geo:0,0?q=45.0703%2C7.6869(Piazza%20Castello)"
QUERY = "geo:0,0?q=Via+Nizza+224"
STREET = "geo:0,0?q=Via+Nizza"
TORINO_STREET = "Via Nizza, Via, .*Torino"
PIN = r"45\.070300, 7\.686900"
MISSING = "Nessun’altra app può aprire questo luogo."
PLAN = "Destinazione: Via Nizza 224.*"


def receive(app, uri):
    app.actions += 1
    command = shlex.join(["am", "start", "-W", "-a", "android.intent.action.VIEW",
                          "-c", "android.intent.category.BROWSABLE", "-p", PACKAGE, "-d", uri])
    result = app.adb("shell", command)
    require("Status: ok" in result, "The app did not resolve the public test link")
    total = re.search(r"TotalTime: (\d+)", result)
    if total:
        app.metrics["activity_start_ms"] = int(total[1])


def results(app):
    app.expect("local civic and explicit online action", ADDRESS_ROW, SEARCH, "Solo risultati locali", "Cerca online")
    require(app.button(SEARCH).attributes.get("text") == ADDRESS, "Received address lost")
    require(not app.find(re.escape(MISSING)), "An earlier handoff error covered the new search")


def exercise(app):
    app.preflight()
    require(app.adb("shell", "cmd", "connectivity", "airplane-mode") == "enabled"
            and "Active default network: none" in app.adb("shell", "dumpsys", "connectivity"),
            "Use an offline AVD in airplane mode")
    handlers = app.adb("shell", "cmd", "package", "query-activities", "--components",
                       "-a", "android.intent.action.VIEW", "-d", POINT)
    require(handlers == PACKAGE + "/.task.GeoActivity", "Use an AVD with only Avoid Maps handling geo: links")

    with app.journey("geo_cold_pin_and_no_other_map"):
        app.adb("shell", "am", "force-stop", PACKAGE)
        receive(app, POINT)
        app.expect("received point", "Segnaposto", PIN, "Indicazioni", "Condividi luogo")
        app.tap(EXPAND)
        app.expect("map handoff", "Apri in un’altra app.*")
        app.tap("Apri in un’altra app.*")
        app.expect("no alternative map app", re.escape(MISSING), PIN)

    with app.journey("geo_warm_address_and_manual_planner"):
        receive(app, QUERY)
        app.expect("search confirmation", r"Aprire una nuova ricerca\?", "(?i)Apri", "(?i)Annulla")
        app.tap("(?i)Apri")
        results(app)
        app.tap(ADDRESS_ROW)
        app.expect("selected address", ADDRESS, "Indicazioni")
        app.tap("Indicazioni")
        app.expect("manual planner", PLAN, "Cerca partenza")

    with app.journey("geo_reject_and_cancel_without_losing_plan"):
        for rejected in ("geo:0,0?q=Via+Po&unknown=x", "geo:0,0?q=91,7(Label)", "geo:0,0?q=" + "A" * 1024):
            receive(app, rejected)
            app.expect("unchanged plan after an unsupported link", PLAN, "Cerca partenza")
        receive(app, LABELLED)
        app.expect("point confirmation and replacement warning", "(?s).*Il percorso aperto verrà chiuso.*", "(?i)Apri")
        app.back()
        app.expect("plan after cancel", PLAN, "Cerca partenza")

    with app.journey("geo_open_pin_back_to_query_and_recreate"):
        receive(app, LABELLED)
        app.expect("point confirmation", "(?i)Apri")
        app.tap("(?i)Apri")
        app.expect("unlabelled coordinate", "Punto sulla mappa", PIN, "Indicazioni")
        app.back()
        results(app)
        restore(app)
        results(app)
        app.tap(CLOSE)
        app.browse()
        app.check_denied()

    with app.journey("geo_street_refine_with_visible_keyboard"):
        receive(app, STREET)
        app.expect("received street", TORINO_STREET, "Cerca online")
        app.tap(TORINO_STREET)
        app.expect("street details", "Cerca numero civico", "Indicazioni")
        app.tap("Cerca numero civico")
        # A focused EditText accepts injected keys even if Android ignored the
        # request to show the keyboard. Check both before injecting digits.
        app.wait("prefilled street and visible soft keyboard", lambda:
                 (field := app.find(SEARCH)) and field.attributes.get("focused") == "true"
                 and field.attributes.get("text") == "Via Nizza "
                 and "mInputShown=true" in app.adb("shell", "dumpsys", "input_method"))
        app.input("text", "224")
        results(app)
        app.tap(ADDRESS_ROW)
        app.expect("selected civic", ADDRESS, "Indicazioni")
        app.back()
        results(app)
        app.tap(CLOSE)
        app.browse()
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
