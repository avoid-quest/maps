"""The app's Italian accessibility vocabulary and the flows scenarios share."""

import re

from .errors import Failure
from .ui import literal
from .waits import poll

MAP = r"Mappa MapLibre.*"
SEARCH = "Cerca luoghi, indirizzi, attività o fermate"
SETTINGS = "Impostazioni"
LOCATE = "Usa la mia posizione"
LOCATING = "Ricerca della posizione in corso"
OVERVIEW = "Vista panoramica di Torino, non la tua posizione"
CLOSE = "Chiudi e torna alla mappa"
BACK = "Indietro"
EXPAND = "Espandi scheda"
COLLAPSE = "Riduci scheda"
SHEET = r"Altezza della scheda.*"
TRANSPORT = "Trasporti"
SAVED = "Salvati"
CLOSE_SEARCH = "Chiudi ricerca"
CLEAR_SEARCH = "Cancella ricerca"
SEARCH_AREA = "Cerca in quest’area"
COUNT = r"(?:Primi )?\d+ risultat[io](?: · .*)?"
RESULT = r"[^,]+, [^,]+, (?:a )?[\d,]+ k?m (?:da te|dal centro della ricerca).*"
DIRECTIONS = "Indicazioni"
SAVE = "Salva luogo"
UNSAVE = "Salvato, rimuovi dai salvati"
ORIGIN = r"Partenza: (.+)\. Cambia partenza"
DESTINATION = r"Destinazione: (.+)\. Cambia destinazione"
SWAP = "Inverti partenza e destinazione"
FIND_ORIGIN = "Cerca partenza"
ORIGIN_FIELD = "Cerca la partenza"
USE_POSITION_ORIGIN = "Usa la mia posizione come partenza"
ROAD_SUMMARY = r"(?:\d+ h )?\d+ min · [\d,]+ k?m, arrivo stimato alle \d\d:\d\d senza traffico"
TRANSIT_SUMMARY = r"\d\d:\d\d–\d\d:\d\d, .*"
ALTERNATIVE = r"Alternativa (\d+): .*"
RETRY = "Riprova"
ROUTE_ERROR = r"Errore: .+"
MODES = ("A piedi", "Bici", "Auto", "Mezzi")
NOTICE_CLOSE = "Chiudi avviso"

# Public test places served by the provider mock (tests/android-qa/mock/photon.ts).
MUSEO = ("museo egizio", r"Museo Egizio, Museo, .*")
NIZZA = ("via nizza 224", r"Via Nizza 224, Indirizzo, .*")
CASTELLO = ("piazza castello", r"Piazza Castello, Piazza, .*")


class App:
    def __init__(self, device, ui):
        self.device = device
        self.ui = ui

    # ------------------------------------------------------------- launch
    def wait_ready(self, timeout=60):
        """The map, the search field and a location control (idle or busy) are on screen."""
        def ready(screen):
            return (screen.find(MAP) and (screen.find(literal(SEARCH)) or screen.find(literal(CLOSE)))
                    and (screen.find(literal(LOCATE)) or screen.find(literal(LOCATING)) or screen.find(literal(CLOSE))))
        poll(lambda: self.device.foreground_package() == self.device.package, "the app in the foreground", timeout)
        return self.ui.wait_for(ready, "map ready", timeout)

    def launch(self, timeout=60):
        self.device.launch()
        return self.wait_ready(timeout)

    # --------------------------------------------------------- map / root
    def neutral(self, screen=None):
        screen = screen or self.ui.dump()
        return bool(screen.find(literal(TRANSPORT)) and screen.find(literal(SAVED)) and not screen.find(SHEET)
                    and screen.find(literal(SEARCH)))

    def wait_neutral(self, timeout=15):
        return self.ui.wait_for(self.neutral, "the unselected map (shortcuts, no sheet)", timeout)

    def to_map(self, limit=6):
        """Close tasks until the unselected map shows, preferring the sheet's Close action."""
        for _ in range(limit):
            screen = self.ui.dump()
            if self.neutral(screen):
                return
            close = screen.find(literal(CLOSE), clickable=True) or screen.find(literal(CLOSE_SEARCH), clickable=True)
            if close:
                self.ui.tap(close)
            else:
                self.ui.back()
            self.ui.wait_for(lambda s: s.find(MAP), "map", 10)
        self.wait_neutral()

    def map_free_area(self, screen=None):
        """The part of the map not covered by the search bar, the sheet or the shortcut row."""
        screen = screen or self.ui.dump()
        left, top, right, bottom = screen.find(MAP).bounds
        handle = screen.find(SHEET)
        if handle:
            bottom = handle.bounds[1]
        search = screen.find(literal(SEARCH)) or screen.find(literal(CLOSE_SEARCH))
        if search and search.bounds[3] < bottom:
            top = max(top, search.bounds[3])
        shortcuts = screen.find(literal(TRANSPORT), clickable=True)
        if shortcuts and not handle:
            bottom = min(bottom, shortcuts.bounds[1])
        return left, top, right, bottom

    def scroll_sheet_to(self, pattern, swipes=6, clickable=None):
        """Scroll the task sheet's content up until a node matches; returns it."""
        for attempt in range(swipes + 1):
            screen = self.ui.dump()
            node = screen.find(pattern, clickable=clickable)
            handle = screen.find(SHEET)
            if node and (not handle or node.bounds[1] > handle.bounds[3]):
                return node
            if attempt == swipes:
                break
            top = handle.bounds[3] if handle else screen.find(MAP).bounds[1]
            bottom = screen.find(MAP).bounds[3]
            span = bottom - top
            self.ui.swipe(540, top + span * 3 // 4, 540, top + span // 4, 600)
        raise Failure(f"'{pattern}' not found in the sheet after {swipes} scrolls")

    # ------------------------------------------------------------- search
    def open_search(self):
        self.ui.tap(literal(SEARCH))
        node = self.ui.wait_for(lambda s: (n := s.find(literal(SEARCH), editable=True)) and n.focused,
                                "focused search field", 15)
        poll(self.device.keyboard_shown, "soft keyboard", 10)
        return node

    def search_text(self, screen=None):
        screen = screen or self.ui.dump()
        field = screen.find(literal(SEARCH), editable=True)
        if not field:
            raise Failure("Search field not on screen")
        return field.value

    def search(self, query, row=None, submit=False, timeout=25):
        """Type a query into the search field (opening it first) and wait for results or a given row."""
        field = self.ui.find(literal(SEARCH), editable=True)
        if not field or not field.focused:
            self.open_search()
        self.ui.type(query)
        if submit:
            self.ui.enter()
        if row:
            return self.ui.wait(row, timeout=timeout)
        return self.ui.wait(COUNT, timeout=timeout)

    def category(self, name):
        """Tap a category shortcut, scrolling the horizontal row until it shows."""
        for _ in range(5):
            screen = self.ui.dump()
            chip = screen.find(literal(name), clickable=True)
            row = screen.find(literal("Categorie"))
            if chip and (not row or chip.bounds[2] <= row.bounds[2]):
                return self.ui.tap(chip)
            if not row:
                break
            left, top, right, bottom = row.bounds
            y = (top + bottom) // 2
            self.ui.swipe(right - 60, y, left + (right - left) // 3, y, 400)
        raise Failure(f"Category {name!r} not found in the shortcut row")

    def open_place(self, query, row, title=None, submit=False):
        found = self.search(query, row, submit=submit)
        self.ui.tap(found)
        name = title or found.label.split(",")[0]
        self.ui.wait_all(literal(DIRECTIONS), literal(name), timeout=20)
        return name

    # ------------------------------------------------------------ planner
    def origin(self, screen=None):
        node = (screen or self.ui.dump()).find(ORIGIN)
        return re.fullmatch(ORIGIN, node.label).group(1) if node else None

    def destination(self, screen=None):
        node = (screen or self.ui.dump()).find(DESTINATION)
        return re.fullmatch(DESTINATION, node.label).group(1) if node else None

    def choose_origin(self, query, row):
        self.ui.tap(literal(FIND_ORIGIN))
        self.ui.wait_for(lambda s: (n := s.find(literal(ORIGIN_FIELD), editable=True)) and n.focused, "origin editor", 15)
        self.ui.type(query)
        self.ui.tap(self.ui.wait(row, timeout=25))
        self.ui.wait(ORIGIN, timeout=20)

    def mode(self, name):
        self.ui.tap(literal(name), clickable=True)
        self.ui.wait_for(lambda s: (n := s.find(literal(name), clickable=True)) and (n.checked or n.selected),
                         f"{name} selected", 10)

    def wait_route(self, timeout=30):
        return self.ui.wait_any(ROAD_SUMMARY, ROUTE_ERROR, timeout=timeout)

    def plan_road(self, destination=MUSEO, origin=NIZZA):
        """Open the destination, open directions and pick an origin by search; wait for the walking route."""
        self.open_place(*destination)
        self.ui.tap(literal(DIRECTIONS))
        self.ui.wait(DESTINATION, timeout=15)
        if self.origin() in (None, "Tocca la mappa"):
            self.choose_origin(*origin)
        pattern, node = self.wait_route()
        if pattern != ROAD_SUMMARY:
            raise Failure(f"Expected a walking route, got: {node.label}")
        return node
