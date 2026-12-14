#!/usr/bin/env python3
"""Exercise the manual planner on a portrait AOSP emulator.

Use the prerequisites of run.py, an empty or short saved list and standard
Android calendar and 24-hour clock dialogs. Use a tall AVD at normal text
size, or --compact on a 320 x 640 dp AVD at 2x text. The script leaves
public Turin pins on the AVD. Only --live selects a start and requests one
walking plan. Run that option interactively with connectivity, outside CI.
"""

import argparse
import re

from run import CLOSE, EXPAND, LARGO_IV_MARZO, MAP, ROUTE, SAVED, Emulator, Failure, require
from transfer import TIME, pick_arrival


START = LARGO_IV_MARZO
END = "45.06751,7.68259"
MAP_CHOICE = "Scegli la partenza sulla mappa"
FIND = "Cerca partenza"
OPEN = r"Partenza adesso, ora italiana\. Chiudi orario"
DATE = r"Data: oggi\. Scegli la data"


def pin_label(coordinate):
    return re.escape(", ".join(f"{float(part):.6f}" for part in coordinate.split(",")))


def saved_row(coordinate):
    return "Punto sulla mappa, Segnaposto, .+, " + pin_label(coordinate) + ", salvato"


def save_pin(app, coordinate):
    app.search(None)
    app.input("text", coordinate)
    label = pin_label(coordinate)
    result = "Punto sulla mappa, Segnaposto, .+, " + label + ".*"
    app.expect("public coordinate result", result)
    app.tap(result)
    app.expect("public pin", label, "Indicazioni")
    if not app.find(SAVED, button=True):
        app.tap("Salva luogo")
        app.expect("saved pin", label, SAVED)


def choose_tomorrow(app):
    # AOSP exposes a checked virtual day with a localized content description.
    # Use its numeric text so the script works in both Italian and English.
    def day(number=None):
        return next((n for n in app.nodes if n.clickable and n.attributes["text"].isdigit()
                     and n.attributes["class"] == "android.view.View"
                     and (n.attributes["checked"] == "true" if number is None
                          else int(n.attributes["text"]) == number)), None)

    app.tap(DATE)
    app.wait("Android date picker", lambda: app.find("OK") and day())
    tomorrow = int(day().attributes["text"]) + 1
    if not day(tomorrow):
        next_month = next((n for n in app.nodes if n.attributes.get("resource-id") == "android:id/next"), None)
        app.tap(re.escape(require(next_month, "Missing next month action").label))
        app.wait("next month", lambda: day(1) and not day())
        tomorrow = 1
    app.tap(re.escape(day(tomorrow).label))
    app.wait("tomorrow selected", lambda: day() == day(tomorrow))
    app.tap("OK")


def compact_schedule(app):
    with app.journey("compact_schedule_above_footer"):
        save_pin(app, END)
        app.tap("Indicazioni")
        app.expect("manual picker", "Mezzi", FIND, EXPAND)
        app.tap("Mezzi")
        app.expect("transit planner", "Mezzi", FIND, EXPAND)
        app.tap(EXPAND)
        app.expect("expanded planner", TIME, FIND, "Riduci scheda")
        app.tap(TIME)
        # A clipped row can still have a full label. Require complete
        # targets, not the sliver of the first row behind the footer.
        def all_reachable():
            close = app.find(CLOSE, button=True)
            if not close:
                return False
            minimum = close.bounds[3] - close.bounds[1] - 2
            return all((row := app.find(label, button=True)) and row.bounds[3] - row.bounds[1] >= minimum
                       for label in ("Partenza", "Arrivo", "Adesso", DATE, "Ora: .*"))

        app.wait("all time actions in reach without scrolling", all_reachable)
        app.tap(DATE)
        app.expect("native date dialog", "OK")
        app.back()
        app.wait("unchanged time form after date cancel", all_reachable)
        app.back()
        app.expect("collapsed planner", EXPAND, "Mezzi", FIND)
        app.tap(CLOSE)
        app.browse()
        app.check_denied()


def exercise(app, live, compact=False):
    if compact:
        app.preflight()
        app.launch(restart=True)
        app.browse()
        return compact_schedule(app)
    with app.journey("setup_saved_public_pins"):
        app.preflight()
        app.launch(restart=True)
        app.browse()
        save_pin(app, START)
        app.tap(CLOSE)
        app.browse()
        save_pin(app, END)

    destination = "Destinazione: " + pin_label(END) + ".*"
    with app.journey("manual_origin_map_and_editor_return"):
        app.tap("Indicazioni")
        app.expect("manual picker", "Partenza: Tocca la mappa.*", destination, FIND, EXPAND)
        app.tap(EXPAND)
        app.expect("expanded origin choices", "Partenza: Scegli la partenza.*", MAP_CHOICE, saved_row(START))
        require(not app.find(saved_row(END)), "Destination offered as a saved origin")
        app.tap(MAP_CHOICE)
        app.expect("full map picker", MAP, "Tocca la partenza sulla mappa", "Annulla")
        app.back()
        app.expect("restored expanded choices", MAP_CHOICE, destination, FIND)
        app.tap(FIND)
        app.expect("origin editor", "Torna al percorso", saved_row(START))
        require(not app.find(saved_row(END)), "Editor suggested the destination as an origin")
        app.tap("Torna al percorso")
        app.expect("expanded planner after editing", MAP_CHOICE, destination, "Mezzi")

    with app.journey("transit_time_back_cancel_and_reopen"):
        app.tap("Mezzi")
        app.expect("transit time", TIME)
        app.tap(TIME)
        app.expect("time editor", OPEN, DATE, "Arrivo")
        app.back()
        app.expect("collapsed time editor", TIME, EXPAND)
        app.tap(TIME)
        app.expect("time editor on first tap", OPEN, DATE, "Arrivo")
        app.tap(DATE)
        app.expect("native date dialog", "OK")
        app.back()
        app.expect("unchanged time after cancellation", OPEN, DATE, "Arrivo")
        pick_arrival(app, 17)
        arrival = r"Arrivo entro 17:00, ora italiana\. Cambia orario"
        app.expect("scheduled arrival", arrival, EXPAND)
        app.tap(arrival)
        app.expect("reopened schedule", DATE, "Arrivo")
        choose_tomorrow(app)
        tomorrow = r"Arrivo entro 17:00 · domani, ora italiana\. "
        app.expect("tomorrow at the same hour", tomorrow + "Chiudi orario", "Bici")
        app.tap("Bici")
        app.expect("bicycle planner", MAP_CHOICE, "Mezzi")
        require(not app.find("Arrivo"), "Transit editor persisted in bicycle mode")
        app.tap("Mezzi")
        app.expect("retained schedule", tomorrow + "Cambia orario", MAP_CHOICE)
        app.tap("A piedi")
        app.expect("saved walking options", saved_row(START), destination)
        app.check_denied()

    if live:
        with app.journey("one_tap_saved_walking_origin"):
            app.tap(saved_row(START))
            app.wait("walking route from saved pin", lambda: app.find(ROUTE) and app.find(destination)
                     and app.find("Partenza: " + pin_label(START) + ".*") and app.find(EXPAND), 30)
            app.check_denied()

    with app.journey("manual_planner_close"):
        app.tap(CLOSE)
        app.browse()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True, help="adb serial of a disposable emulator")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--live", action="store_true", help="Request one walking plan")
    mode.add_argument("--compact", action="store_true", help="Check enlarged schedule controls on a small display")
    args = parser.parse_args()
    try:
        exercise(Emulator(args.serial), args.live, args.compact)
    except Failure as error:
        raise SystemExit(str(error)) from None
