#!/usr/bin/env python3
"""Single live, manual-mode transit acceptance journey on a dedicated Android AVD."""

import argparse
import re

from run import ADDRESS, ADDRESS_ROW, CLOSE, DEPARTURE, EXPAND, SEARCH, Emulator, Failure, require


DESTINATION = "Reggia di Venaria"
RESULT = DESTINATION + r", (?:Castello|Luogo), .+Venaria Reale\b.*"
TIME = r"Partenza adesso, ora italiana\. Cambia orario"
SUMMARY = r"\d\d:\d\d–\d\d:\d\d, .+"
OPTION = r"Alternativa \d+: partenza (\d\d:\d\d), arrivo (\d\d:\d\d), .+"
BOARD = r"Partenze della fermata (\d+), .+"
CONNECTION = r"Coincidenza(?: · .*)?"


def pick_arrival(app, hour):
    """Choose today's arrival on the 24-hour Android clock, never changing system time."""
    app.tap("Arrivo")

    def clock_value(resource):
        return next((n.label for n in app.nodes if n.attributes.get("resource-id") == "android:id/" + resource), "")

    def tick(value):
        # AOSP exposes clock marks as virtual children without clickable=true.
        def mark():
            return next((n for n in app.nodes if n.label == str(value)
                         and "RadialTimePickerView" in n.attributes.get("class", "")), None)

        app.wait("Android clock dial", lambda: clock_value("hours") and mark())
        left, top, right, bottom = mark().bounds
        app.input("tap", (left + right) // 2, (top + bottom) // 2)

    tick(hour)
    tick(0)
    app.wait("selected arrival hour", lambda: clock_value("hours") == f"{hour:02}"
             and clock_value("minutes") == "00" and app.find("OK", button=True))
    app.tap("OK")
    app.expect("confirmed Italian arrival time", f"Arrivo entro {hour:02}:00, ora italiana.*")


def plan(app, hour):
    with app.journey("07_destination_and_transit"):
        app.search(None)
        app.input("text", DESTINATION.replace(" ", "%s"))
        app.expect("exact Reggia result", RESULT)
        app.tap(RESULT)
        app.expect("Reggia details", DESTINATION, "Indicazioni")
        app.tap("Indicazioni")
        app.expect("transport modes", "Mezzi", "Cerca partenza")
        app.tap("Mezzi")
        app.expect("transit origin picker", "Cerca partenza", "Mezzi")
        require(app.button("Mezzi").attributes.get("checked") == "true", "Transit mode not selected")

    with app.journey("07_choose_origin_and_plan"):
        if hour is not None and app.find(EXPAND, button=True):
            app.tap(EXPAND)
            app.expect("expanded planner", "Riduci scheda", "Cerca partenza")
        # Older builds ignore the time chip until both endpoints are set.
        scheduled = False
        if hour is not None and app.find(TIME, button=True):
            app.tap(TIME)
            app.wait("time editor or origin prompt", lambda: app.find("Arrivo") or app.find(TIME))
            if app.find("Arrivo", button=True):
                pick_arrival(app, hour)
                scheduled = True
        app.tap("Cerca partenza")
        app.wait("focused origin search", lambda: (field := app.find("Cerca la partenza"))
                 and field.attributes.get("focused") == "true")
        app.input("text", ADDRESS.replace(" ", "%s"))
        app.expect("Via Nizza address", ADDRESS_ROW)
        app.tap(ADDRESS_ROW)
        app.wait("MATO plan", lambda: app.find(SUMMARY) and app.find("Segui viaggio"), 30)
        if hour is not None and not scheduled:
            if app.find(EXPAND, button=True):
                app.tap(EXPAND)
                app.expect("expanded time controls", "Riduci scheda", TIME)
            app.tap(TIME)
            app.expect("time editor", "Arrivo")
            pick_arrival(app, hour)
            app.wait("scheduled plan", lambda: app.find(SUMMARY) and app.find("Segui viaggio"), 30)
        if hour is not None:
            app.metrics["arrival_before_origin"] = scheduled
            require(app.find(f"Arrivo entro {hour:02}:00, ora italiana.*"), "Arrival preference lost")
        require(app.find(f"Partenza: {ADDRESS}.*") and app.find(f"Destinazione: {DESTINATION}.*"),
                "Wrong transit endpoints")


def itinerary_rows(app, pattern):
    # Android can report rows hidden behind the fixed header or footer as enabled.
    top = app.button(CLOSE).bounds[3]
    bottom = app.button(SUMMARY).bounds[1]
    return [node for node in app.nodes if re.fullmatch(pattern, node.label)
            and top < (node.bounds[1] + node.bounds[3]) // 2 < bottom]


def reveal(app, pattern, name, *, above_footer=False):
    for attempt in range(6):
        rows = itinerary_rows(app, pattern)
        if above_footer:
            # A clipped label still exposes its full text. Require breathing room
            # above the footer, scaled by a standard 48 dp control.
            bottom = app.button(SUMMARY).bounds[1]
            _, top, _, end = app.button(CLOSE).bounds
            rows = [node for node in rows if node.bounds[1] >= end and node.bounds[3] < bottom - (end - top) // 4]
        if rows:
            return rows[0]
        if attempt == 5:
            raise Failure("Missing " + name)
        left, bottom, right, _ = app.button(SUMMARY).bounds
        top = app.button(CLOSE).bounds[3]
        x, margin = (left + right) // 2, (bottom - top) // 6
        app.input("swipe", x, bottom - margin, x, top + margin, 780)
        app.expect("scrollable itinerary", SUMMARY, CLOSE)


def compare(app):
    with app.journey("07_compare_and_select_transfer"):
        app.tap(SUMMARY)
        app.expect("expanded options", "Riduci scheda", OPTION)
        options = itinerary_rows(app, OPTION)
        require(len(options) >= 2, "Fewer than two visible MATO options")
        app.metrics["visible_options"] = len(options)
        chosen = next((row for row in reversed(options) if ", 1 cambio," in row.label), None)
        require(chosen, "No one-transfer itinerary among visible options")
        # If only the selected option transfers, inspect another then reselect it.
        if chosen.attributes.get("checked") == "true":
            other = next(row for row in options if row != chosen)
            app.tap(re.escape(other.label))
            app.wait("alternative selected", lambda: (row := app.find(re.escape(other.label)))
                     and row.attributes.get("checked") == "true")
        app.tap(re.escape(chosen.label))
        departure, arrival = re.fullmatch(OPTION, chosen.label).groups()
        app.wait("transfer selected and summary updated", lambda: app.find(f"{departure}–{arrival}, .+")
                 and (row := app.find(re.escape(chosen.label))) and row.attributes.get("checked") == "true")
        return re.escape(app.button(SUMMARY).label)


def inspect(app, summary):
    with app.journey("07_board_and_return_to_itinerary"):
        board = reveal(app, BOARD, "GTT stop in the itinerary", above_footer=True)
        code = re.fullmatch(BOARD, board.label)[1]
        line = re.search(r", linea ([^,]+)$", board.label)
        app.tap(re.escape(board.label))
        app.expect("matching board", "Fermata " + code, "Aggiorna arrivi")
        expand = not app.find(DEPARTURE) and app.find(EXPAND, button=True)
        if expand:
            app.tap(EXPAND)
        app.wait("GTT departure with time and direction", lambda: app.find(DEPARTURE), 24)
        if line:
            departures = (node for node in app.nodes if re.fullmatch(DEPARTURE, node.label))
            require(all(node.label.startswith(f"Linea {line[1]}, ") for node in departures)
                    and not app.find("Filtra per linea"), "Board lost the selected line")
            app.metrics["boarding_line_checked"] = True
        if expand:
            app.back()
            app.expect("collapsed board", "Fermata " + code)
        app.back()
        app.wait("same option and scroll position", lambda: app.find(summary)
                 and (row := app.find(re.escape(board.label)))
                 and abs(row.bounds[1] - board.bounds[1]) < (board.bounds[3] - board.bounds[1]) // 2)
    with app.journey("07_transfer_and_final_walk"):
        reveal(app, "Cambio a piedi", "walking transfer", above_footer=True)
        reveal(app, "A piedi fino alla destinazione", "last walking leg", above_footer=True)
        reveal(app, "Arrivo · " + DESTINATION, "arrival at the Reggia", above_footer=True)
        require(app.find("Segui viaggio", button=True), "Follow control lost at end of itinerary")


def follow(app, summary):
    with app.journey("07_simulate_manual_follow"):
        app.tap("Segui viaggio")
        app.expect("manual access walk", "Manuale .*senza GPS né voce", "Sono alla fermata", "Stop")
        riding_leg = None
        for action, expected in (
            ("Sono alla fermata", "Sono a bordo"),
            ("Sono a bordo", CONNECTION),
            ("Sono sceso", "Cambio"),
            ("Sono alla fermata", "Sono a bordo"),
            ("Sono a bordo", "Sono sceso"),
            ("Sono sceso", "Sono arrivato"),
            ("Sono arrivato", "Sei arrivato"),
        ):
            app.tap(action)
            app.expect("manual transition to " + expected, expected)
            if expected == CONNECTION:
                # Older predictions and unknown timing should not promise a transfer interval.
                app.metrics["connection_window_visible"] = bool(app.find("Nel piano · .* per il cambio.*"))
                riding_leg = app.find(r"Tratt[ae] \d+(?:–\d+)? di \d+")
            if expected == "Cambio":
                warning = app.find(r"Traccia (?:indicativa|non disponibile).*segnaletica.*")
                require(warning and warning.bounds[3] <= app.button("Sono alla fermata").bounds[1],
                        "Missing walking trace warning above confirmation")
                app.metrics["transfer_trace_warning"] = True
                app.tap("Annulla ultimo passaggio")
                app.expect("mistaken alighting undone", "A bordo", "Sono sceso", CONNECTION)
                if riding_leg:
                    require(app.find(re.escape(riding_leg.label)), "Undo returned to a different leg")
                app.tap("Sono sceso")
                app.expect("corrected alighting", "Cambio", "Sono alla fermata")
                app.metrics["alighting_undo_checked"] = True
            if expected == "Sono arrivato":
                require(app.find(DESTINATION + r"(?:\..*)?"), "Lost the destination on the final walk")
        app.tap("Chiudi")
        app.expect("selected plan after arrival", summary, "Segui viaggio")
    with app.journey("08_return_from_transit_to_original_search"):
        if app.find("Riduci scheda", button=True):
            app.back()
            app.expect("collapsed planner", summary, EXPAND)
        app.back()
        app.expect("original Reggia details", DESTINATION, "Indicazioni")
        app.back()
        app.expect("original Reggia results", RESULT, SEARCH)
        require(app.button(SEARCH).attributes.get("text") == DESTINATION, "Lost original query")
        app.check_denied()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True, help="adb serial of a disposable emulator")
    parser.add_argument("--live", action="store_true", required=True, help="allow live app requests")
    parser.add_argument("--arrival-hour", type=int, choices=range(7, 21), metavar="H",
                        help="arrive by H:00 today in Turin, default depart now")
    args = parser.parse_args()
    try:
        app = Emulator(args.serial)
        with app.journey("07_start_location_denied"):
            app.preflight()
            if args.arrival_hour is not None:
                require(app.adb("shell", "getprop", "persist.sys.timezone") == "Europe/Rome",
                        "Scheduled test requires an AVD using Europe/Rome")
                hour, minute = map(int, app.adb("shell", "date", "+%H:%M").split(":"))
                require((args.arrival_hour - hour) * 60 - minute >= 120,
                        "Choose an arrival at least two hours ahead or depart now")
            app.launch(restart=True)
            app.browse()
        plan(app, args.arrival_hour)
        summary = compare(app)
        inspect(app, summary)
        follow(app, summary)
    except Failure as error:
        raise SystemExit(str(error)) from None


if __name__ == "__main__":
    main()
