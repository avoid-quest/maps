#!/usr/bin/env python3
"""Drive the installed Italian Android UI on an explicitly selected test AVD."""

import argparse
import json
import re
import subprocess
import time
import xml.etree.ElementTree as ET
from contextlib import contextmanager
from dataclasses import dataclass


PACKAGE = "quest.avoid.maps"
LARGO_IV_MARZO = "45.07327,7.68275"
MAP = r"Mappa MapLibre.*"
HANDLE = r"Altezza della scheda.*"
SEARCH = "Cerca luoghi, indirizzi, attività o fermate"
CLOSE = "Chiudi e torna alla mappa"
EXPAND = "Espandi scheda"
AREA = "Cerca in quest’area"
SAVED = "Salvato, rimuovi dai salvati"
RESTAURANT = "Piola Da Cianci"
ROW = RESTAURANT + r", Ristorante.*"
CATEGORY = "Categoria selezionata, Ristoranti.*"
RESULT = r".+, .+, .+dal centro della ricerca, .+"
ADDRESS = "Via Nizza 224"
ADDRESS_ROW = ADDRESS + r", Indirizzo, .*Torino.*"
STOP = r".+, Fermata (\d+) · .+ verso .+"
DEPARTURE = r"Linea (?!non indicata)[^,]+, (?!direzione non indicata).+GTT.*(?:alle |tra \d+ minut|In arrivo).*"
ROUTE = r".*\d+ min.* · .*\d+ (?:km|m), Passaggi.*"


class Failure(Exception):
    """Only contain fixed descriptions safe to include in a report."""


def require(value, message):
    if not value:
        raise Failure(message)
    return value


@dataclass(frozen=True)
class Node:
    label: str
    bounds: tuple
    attributes: dict

    @property
    def clickable(self):
        return self.attributes.get("clickable") == "true"


def visible_nodes(dump):
    # UIAutomator can return invisible FlatList rows with inverted clipped bounds.
    xml = re.search(r"<hierarchy\b.*?</hierarchy>", dump, re.DOTALL)
    if not xml:
        return
    for element in ET.fromstring(xml.group()).iter("node"):
        if element.get("package") != PACKAGE or element.get("enabled") != "true":
            continue
        bounds = tuple(map(int, re.findall(r"-?\d+", element.get("bounds", ""))))
        if len(bounds) == 4 and bounds[2] > bounds[0] >= 0 and bounds[3] > bounds[1] >= 0:
            yield Node(element.get("content-desc") or element.get("text", ""), bounds, element.attrib)


class Emulator:
    def __init__(self, serial):
        require(re.fullmatch(r"emulator-[0-9]+", serial), "An emulator serial is required")
        self.serial = serial
        self.nodes = []
        self.actions = 0
        self.metrics = {}

    def adb(self, *args):
        try:
            return subprocess.run(
                ["adb", "-s", self.serial, *map(str, args)], capture_output=True,
                check=True, timeout=25, encoding="utf-8", errors="replace",
            ).stdout.strip()
        except (OSError, subprocess.SubprocessError):
            raise Failure("adb unavailable, failed or timed out") from None

    def check_denied(self):
        package = self.adb("shell", "dumpsys", "package", PACKAGE)
        for kind in ("FINE", "COARSE"):
            grants = re.findall(rf"android\.permission\.ACCESS_{kind}_LOCATION: granted=(\w+)", package)
            require(grants and set(grants) == {"false"}, "Install the app with location denied")

    def preflight(self):
        require(self.adb("shell", "getprop", "ro.kernel.qemu") == "1", "Refusing a non-emulator target")
        self.check_denied()
        services = self.adb("shell", "dumpsys", "activity", "services", PACKAGE)
        require("ServiceRecord{" not in services, "Stop any app service before running the suite")

    @contextmanager
    def journey(self, name):
        self.actions = 0
        self.metrics = {}
        start = time.monotonic()
        result = {"journey": name, "status": "error"}
        try:
            yield
        except Failure as error:
            result.update(status="fail", reason=str(error))
            raise
        else:
            result.update(status="pass")
        finally:
            print(json.dumps({**result, "actions": self.actions, **self.metrics,
                              "elapsed_ms": round((time.monotonic() - start) * 1000)}), flush=True)

    def find(self, pattern, button=False):
        return next((node for node in self.nodes if (not button or node.clickable)
                     and re.fullmatch(pattern, node.label)), None)

    def button(self, pattern):
        return require(self.find(pattern, button=True), "Expected an actionable control")

    def wait(self, name, condition, timeout=14):
        deadline = time.monotonic() + timeout
        while True:
            try:
                self.nodes = list(visible_nodes(self.adb("exec-out", "uiautomator", "dump", "/dev/tty")))
            except ET.ParseError:
                self.nodes = []
            if self.nodes and condition():
                return
            if time.monotonic() >= deadline:
                raise Failure("Missing " + name)
            time.sleep(0.25)

    def expect(self, name, *patterns):
        self.wait(name, lambda: all(self.find(pattern) for pattern in patterns))

    def input(self, *args):
        self.actions += 1
        self.adb("shell", "input", *args)
        self.nodes = []

    def tap(self, pattern):
        left, top, right, bottom = self.button(pattern).bounds
        self.input("tap", (left + right) // 2, (top + bottom) // 2)

    def back(self):
        self.input("keyevent", "BACK")

    def launch(self, restart=False):
        if restart:
            self.adb("shell", "am", "force-stop", PACKAGE)
        self.actions += 1
        result = self.adb("shell", "am", "start", "-W", PACKAGE + "/.MainActivity")
        require("Status: ok" in result, "Activity failed to launch")
        total = re.search(r"TotalTime: (\d+)", result)
        if total:
            self.metrics["activity_start_ms"] = int(total[1])

    def browse(self):
        self.expect("browse controls", MAP, "Fonti della mappa", SEARCH, "Salvati", "Trasporti")

    def point(self, fraction):
        left, _, right, bottom = require(self.find(MAP), "Missing map").bounds
        top = require(self.find("Usa la mia posizione"), "Missing location control").bounds[3]
        for boundary in (HANDLE, "Annulla", "Trasporti"):
            if node := self.find(boundary):
                bottom = min(bottom, node.bounds[1])
        require(bottom > top, "No exposed map between controls and sheet")
        return round(left + fraction * (right - left)), (top + bottom) // 2

    def pan(self):
        self.input("swipe", *self.point(0.22), *self.point(0.82), 580)

    def sheet_bounds(self):
        # Use the visible task body, independent of the library's decorative background.
        body = next((node for node in self.nodes if node.attributes.get("resource-id") == "map-sheet"), None)
        return require(body, "Missing sheet body").bounds

    def scroll_sheet(self):
        left, _, right, bottom = self.sheet_bounds()
        top = self.button(CLOSE).bounds[3]
        x = (left + right) // 2
        margin = (bottom - top) // 7
        require(margin > 0, "No visible sheet body")
        self.input("swipe", x, bottom - margin, x, top + margin, 780)

    def search(self, query):
        self.tap(SEARCH)
        self.wait("focused search", lambda: (field := self.find(SEARCH))
                  and field.attributes.get("focused") == "true" and self.find("Ristoranti"))
        if query:
            require(query in (LARGO_IV_MARZO, ADDRESS), "Only public fixtures are supported")
            self.input("text", query.replace(" ", "%s"))


def explore(app):
    with app.journey("01_launch_pan_and_drop_pin"):
        app.launch(restart=True)
        app.browse()
        app.pan()
        app.browse()
        point = app.point(0.5)
        app.input("swipe", *point, *point, 760)
        app.expect("dropped pin", "Segnaposto", "Indicazioni", "Condividi luogo")
        app.back()
        app.browse()

    with app.journey("setup_largo_iv_marzo"):
        # A local coordinate result anchors the camera regardless of previous runs.
        app.search(LARGO_IV_MARZO)
        pin = "Punto sulla mappa, Segnaposto, .*"
        app.expect("public coordinate result", pin)
        app.tap(pin)
        app.expect("public pin", "Segnaposto", CLOSE)
        app.tap(CLOSE)
        app.browse()


def check_scroll_return(app):
    with app.journey("08_drag_scroll_and_return_to_same_row"):
        left, top, right, bottom = require(app.find(HANDLE), "Missing handle").bounds
        x = (left + right) // 2
        end = app.button(CATEGORY).bounds[3] + (bottom - top)
        app.input("swipe", x, (top + bottom) // 2, x, end, 460)
        app.expect("expanded results", "Riduci scheda", HANDLE, RESULT)
        first = app.button(RESULT).label
        top, bottom = app.button(CLOSE).bounds[3], app.sheet_bounds()[3]
        app.scroll_sheet()
        app.wait("results scrolled", lambda: (row := app.find(RESULT, button=True)) and row.label != first)
        # Choose a row near the middle, away from clipped rows at either edge.
        rows = [node for node in app.nodes if node.clickable and re.fullmatch(RESULT, node.label)]
        row = min(rows, key=lambda node: abs(node.bounds[1] + node.bounds[3] - top - bottom))
        app.tap(re.escape(row.label))
        app.expect("selected place details", re.escape(row.label.split(", ")[0]) + ".*", "Indicazioni")
        app.back()
        app.wait("expanded list at the same scroll offset", lambda: app.find("Riduci scheda")
                 and (restored := app.find(re.escape(row.label), button=True))
                 and abs(restored.bounds[1] - row.bounds[1]) <= (row.bounds[3] - row.bounds[1]) // 8)
        app.tap(CLOSE)
        app.browse()


def open_saved_restaurant(app):
    app.tap("Salvati")
    app.expect("saved places sheet", "Salvati", HANDLE, CLOSE)
    target = ROW + ", salvato"
    # Saved journeys and stops can take the entire first screen. Never open or
    # remove those items. Ignore a sliver of a clipped place at the lower edge.
    for attempt in range(6):
        row = app.find(target, button=True)
        close = app.button(CLOSE)
        if row and row.bounds[3] - row.bounds[1] >= close.bounds[3] - close.bounds[1]:
            app.tap(target)
            app.expect("persistent saved state", RESTAURANT, SAVED, "Indicazioni")
            return
        if attempt == 5:
            break
        if app.find(EXPAND, button=True):
            app.tap(EXPAND)
        else:
            app.scroll_sheet()
        app.expect("expanded saved places", "Riduci scheda", HANDLE, CLOSE)
    raise Failure("Saved restaurant missing after expansion and scrolling")


def discover(app):
    with app.journey("02_nearby_restaurant_details_and_save"):
        app.search(None)
        app.tap("Ristoranti")
        app.expect("nearby restaurant and address", ROW, CATEGORY)
        app.tap(ROW)
        app.expect("restaurant details", RESTAURANT, "Ristorante italiano", "(?i).*largo 4 marzo.*",
                   "Indicazioni", "Condividi luogo")
        if app.find(SAVED, button=True):
            app.metrics["save"] = "already_saved"
        else:
            app.tap("Salva luogo")
            app.expect("saved state", RESTAURANT, SAVED)
            app.metrics["save"] = "newly_saved"
        # This public fixture has mapped hours and conflicting websites. A
        # plausible-looking website from the wrong source would be a failure.
        app.tap("Mostra gli orari di apertura")
        app.expect("restaurant hours and uncertainty", "Riduci scheda", "Orari di apertura",
                   "Tutti i giorni .*", "OpenStreetMap .*Gli orari possono cambiare.*",
                   "Alcuni contatti .*non concordano.*", "Chiama, .+")
        require(not app.find("Sito web, .+"), "Disputed website was exposed")

    with app.journey("12_resume_restaurant_details"):
        app.input("keyevent", "HOME")
        time.sleep(1)
        app.launch()
        app.expect("resumed expanded details", RESTAURANT, "Riduci scheda", "Orari di apertura", "Chiama, .+")

    with app.journey("08_back_to_category"):
        app.back()
        app.expect("collapsed place", RESTAURANT, SAVED)
        app.back()
        app.expect("original category", ROW, CATEGORY)

    with app.journey("05_pan_and_repeat_category"):
        original = app.button(RESULT).label
        app.pan()
        app.expect("search this area and retained results", AREA, ROW)
        require(app.button(RESULT).label == original, "Results changed before tapping")
        app.tap(AREA)
        app.wait("changed nearby results", lambda: app.find(CATEGORY) and not app.find(AREA)
                 and (first := app.find(RESULT, button=True))
                 and first.label.split(", ")[0] != original.split(", ")[0])

    check_scroll_return(app)

    with app.journey("02_reopen_saved_restaurant_after_restart"):
        app.launch(restart=True)
        app.browse()
        open_saved_restaurant(app)
        app.tap(CLOSE)
        app.browse()


def transit(app, live):
    with app.journey("06_nearby_stops_and_directions"):
        app.tap("Trasporti")
        app.expect("nearby stop with line and direction", STOP)
    if live:
        with app.journey("06_board_times_and_provenance"):
            stop = re.fullmatch(STOP, app.button(STOP).label)
            app.tap(STOP)
            app.expect("matching stop board", "Fermata " + stop[1], "Raggiungi la fermata a piedi",
                       "Aggiorna arrivi")
            expanded = not app.find(DEPARTURE) and app.find(EXPAND, button=True)
            if expanded:
                app.tap(EXPAND)
            app.wait("departure, direction, time and GTT attribution", lambda: app.find(DEPARTURE), 24)
            if expanded:
                app.back()
                app.expect("collapsed board", "Fermata " + stop[1])
            app.back()
            app.expect("original nearby stop", re.escape(stop[0]))
    with app.journey("close_nearby"):
        app.tap(CLOSE)
        app.browse()


def plan(app):
    with app.journey("03_address_and_walking_plan_without_gps"):
        app.search(ADDRESS)
        app.expect("exact address", ADDRESS_ROW)
        app.tap(ADDRESS_ROW)
        app.expect("address details", ADDRESS, "Indicazioni")
        app.tap("Indicazioni")
        app.expect("manual origin", "Partenza: Tocca la mappa.*", "Destinazione: " + ADDRESS + ".*")
        require(app.button("A piedi").attributes.get("checked") == "true", "Expected walking by default")
        app.input("tap", *app.point(0.25))
        app.wait("walking summary and frame action", lambda: app.find(ROUTE)
                 and app.find("Mostra tutto il percorso") and app.find("Avvia dalla tua posizione"), 24)

    with app.journey("04_replace_destination_and_cycle"):
        origin = app.button("Partenza: .*").label
        app.tap("Destinazione: " + ADDRESS + ".*")
        app.expect("destination picker", "Cerca la destinazione", "Scegli sulla mappa")
        app.tap("Scegli sulla mappa")
        app.expect("destination prompt", "Tocca la destinazione sulla mappa", "Annulla")
        app.input("tap", *app.point(0.71))
        app.wait("replanned destination", lambda: app.find(ROUTE) and app.find(re.escape(origin))
                 and app.find(r"Destinazione: \d+.*Cambia destinazione"), 24)
        destination = app.button("Destinazione: .*").label
        app.tap("Bici")
        app.wait("bike summary with retained endpoints", lambda: app.find(ROUTE)
                 and (bike := app.find("Bici")) and bike.attributes.get("checked") == "true"
                 and app.find(re.escape(origin)) and app.find(re.escape(destination)), 24)

    with app.journey("08_back_from_route_to_address_results"):
        app.back()
        app.expect("original address details", ADDRESS, "Indicazioni")
        app.back()
        app.expect("address results", SEARCH, ADDRESS_ROW)
        require(app.button(SEARCH).attributes.get("text") == ADDRESS, "Search lost original query")
        app.tap(CLOSE)
        app.browse()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True, help="adb serial of a disposable emulator")
    parser.add_argument("--live", action="store_true", help="allow board and route provider checks")
    args = parser.parse_args()
    try:
        app = Emulator(args.serial)
        with app.journey("09_emulator_location_denied"):
            app.preflight()
        explore(app)
        discover(app)
        transit(app, args.live)
        if args.live:
            plan(app)
        with app.journey("09_location_still_denied"):
            app.check_denied()
    except Failure as error:
        raise SystemExit(str(error)) from None


if __name__ == "__main__":
    main()
