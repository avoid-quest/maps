"""Public transport through the MATO and Transitous mocks: journeys, disruptions, boarding boards, rail boards."""

import re

from qa.app import ALTERNATIVE, CASTELLO, DIRECTIONS, TRANSPORT
from qa.errors import Failure
from qa.scenario import PORTA_NUOVA, scenario
from qa.ui import literal
from qa.waits import poll

PORTA_NUOVA_ORIGIN = ("torino porta nuova", r"Torino Porta Nuova, .*")
DIRECT = r"Alternativa \d+: .*Linea 4, Nessun cambio.*"
TRANSFER = r"Alternativa \d+: .*Linea M1, poi Linea 13, 1 cambio.*"
OPTIONS = r"\d\d:\d\d–\d\d:\d\d, .*"
BOARD_LINK = r"Partenze della fermata (\d+), .*"


def plan_transit(ctx):
    """Piazza Castello from Torino Porta Nuova by public transport; returns the summary node."""
    app, ui, mock = ctx.app, ctx.ui, ctx.mock
    app.open_place(*CASTELLO)
    ui.tap(literal(DIRECTIONS))
    ui.wait(r"Destinazione: Piazza Castello\. .*", timeout=15)
    app.choose_origin(*PORTA_NUOVA_ORIGIN)
    app.mode("Mezzi")
    node = ui.wait(OPTIONS, timeout=40)
    mock.wait_request("mato", operation="plan")
    return node


def open_alternatives(ctx):
    ui = ctx.ui
    ui.tap(ui.wait(OPTIONS))
    ui.wait(ALTERNATIVE, timeout=15)


@scenario("transit.direct_and_transfer", "transit", "MATO plan: a direct tram and a metro + tram transfer, one plan request")
def direct_and_transfer(ctx):
    ui, mock = ctx.ui, ctx.mock
    plan_transit(ctx)
    open_alternatives(ctx)
    ui.wait_all(DIRECT, TRANSFER, timeout=15)
    plans = mock.requests("mato", operation="plan")
    ctx.check(len(plans) == 1, f"Expected one MATO plan request, got {len(plans)}")
    transfer = ui.find(TRANSFER)
    ui.tap(transfer)
    ui.wait_for(lambda s: (n := s.find(TRANSFER)) and (n.checked or n.selected), "the transfer alternative selected", 15)
    summary = ui.wait(OPTIONS).label
    start = re.match(r"Alternativa \d+: partenza (\d\d:\d\d), arrivo (\d\d:\d\d)", transfer.label)
    ctx.check(start and summary.startswith(f"{start.group(1)}–{start.group(2)}"),
              f"Summary {summary!r} does not follow the selected alternative")
    ui.assert_present(r".*Metro linea 1.*|.*M1.*")


@scenario("transit.cancelled_leg", "transit", "A cancelled tram leg is labelled as cancelled", mock="plan-cancelled")
def cancelled_leg(ctx):
    ui = ctx.ui
    plan_transit(ctx)
    open_alternatives(ctx)
    ui.wait(r"Alternativa \d+: .*Linea 4.*(?:cancellat|Cancellat).*", timeout=15)
    ui.wait(r".*(?:Corsa cancellata|corsa cancellata).*", timeout=15)


@scenario("transit.missed_connection", "transit", "An impossible transfer is dropped with a warning; the direct option remains",
          mock="plan-missed-connection")
def missed_connection(ctx):
    ui = ctx.ui
    plan_transit(ctx)
    open_alternatives(ctx)
    ui.wait(DIRECT, timeout=15)
    ui.assert_absent(TRANSFER, "The overlapping transfer journey was offered")
    ctx.app.scroll_sheet_to(r".*Alcune alternative contenevano dati non validi.*", swipes=8)


@scenario("transit.boarding_board_and_back", "transit", "The boarding stop opens its board; Back returns to the same journey")
def boarding_board_and_back(ctx):
    ui = ctx.ui
    plan_transit(ctx)
    open_alternatives(ctx)
    direct = ui.wait(DIRECT)
    ui.tap(direct)
    ui.wait_for(lambda s: (n := s.find(DIRECT)) and (n.checked or n.selected), "the direct alternative selected", 15)
    summary = ui.wait(OPTIONS).label
    link = None
    for _ in range(6):
        link = ui.find(BOARD_LINK, clickable=True)
        if link and link.bounds[3] < ui.last.find(OPTIONS).bounds[1]:
            break
        screen = ui.last
        sheet = screen.find(r"Altezza della scheda.*")
        top = sheet.bounds[3] + 300 if sheet else 900
        ui.swipe(540, top + 700, 540, top, 600)
        link = None
    if not link:
        raise Failure("No 'Partenze della fermata' link in the itinerary")
    code = re.fullmatch(BOARD_LINK, link.label).group(1)
    ctx.check(code == "253", f"Boarding link names stop {code}, expected 253")
    ui.tap(link)
    ui.wait(r"Fermata 253.*", timeout=20)
    ui.back()
    ui.wait(DIRECT, timeout=20)
    ui.wait_for(lambda s: (n := s.find(DIRECT)) and (n.checked or n.selected), "the same alternative still selected", 15)
    ctx.check(ui.wait(OPTIONS).label == summary, "Back returned to a different journey summary")


@scenario("transit.rail_station_board", "transit", "Rail station board from Transitous: platforms, cancellation, arrivals",
          permission="precise", gps=PORTA_NUOVA)
def rail_station_board(ctx):
    ui, mock = ctx.ui, ctx.mock
    ui.tap(literal(TRANSPORT), clickable=True)
    station = ui.wait(r"Torino Porta Nuova, stazione ferroviaria.*", timeout=40)
    ui.tap(station)
    ui.tap(ui.wait(literal("Continua"), timeout=20))  # one-time consent before contacting Transitous
    row = ui.wait(r"[A-Z]+ \d+, .+, alle \d\d:\d\d, .*Binario \d+.*", timeout=30)
    ui.wait(r".*Dichiarato in tempo reale · aggiornamento origine non disponibile.*")
    ui.wait(r"Fonte online: Transitous · consultato alle \d\d:\d\d")
    entries = mock.requests("transitous")
    ctx.check(any(e["path"] == "/api/v6/stoptimes" and "arriveBy=true" not in e["query"] for e in entries), "No departures request")
    since = mock.mark()
    ui.tap(literal("Arrivi"), clickable=True)
    ui.wait_for(lambda s: (n := s.find(literal("Arrivi"), clickable=True)) and (n.checked or n.selected), "Arrivi selected", 15)
    poll(lambda: any("arriveBy=true" in e["query"] for e in mock.requests("transitous", since)), "an arrivals request", 20)
    ui.wait(r"[A-Z]+ \d+, .+, .*Binario \d+.*", timeout=30)
    ctx.metric("first_departure_row", row.label.split(",")[0])


# ------------------------------------------------------------------------------------------------
# Stops from the list on the device (src/services/stop-list.ts) and their boards, answered on
# demand by MATO (src/services/mato-transit.ts).

CASTELLO_STOP = (45.0705, 7.6851)  # between the public stops 471 and 472 Castello
STOP_472 = r"(?:Linea [^,]+, )?CASTELLO, Fermata 472.*"
# Headsigns contain commas ("PARELLA, PIAZZA CAMPANELLA"): match the state word after them.
PREDICTED_ROW = r"Linea [^,]+, .+?, Previsione MATO(?:, .*)?"
SCHEDULED_ROW = r"Linea [^,]+, .+?, (?:Programmato|Orari programmati)(?:, .*)?"
CANCELLED_ROW = r"Linea [^,]+, .+?, Corsa cancellata(?:, .*)?"
ANY_ROW = r"Linea [^,]+, .+?, (?:Previsione MATO|Programmato|Orari programmati|Corsa cancellata)(?:, .*)?"
UPDATED = r"Aggiornato alle \d\d:\d\d.*"


def open_castello_board(ctx):
    ui = ctx.ui
    ui.tap(literal(TRANSPORT), clickable=True)
    ui.tap(ui.wait(STOP_472, clickable=True, timeout=40))
    ui.wait(r"Fermata 472.*", timeout=20)
    ui.wait(UPDATED, timeout=30)
    ui.tap(ui.wait(literal("Espandi scheda"), clickable=True))
    ui.wait(literal("Riduci scheda"), timeout=10)


@scenario("transit.nearby_stops", "transit", "Trasporti lists nearby stops from the list on the device, offline and without a request",
          permission="precise", gps=CASTELLO_STOP)
def nearby_stops(ctx):
    ui, mock, device = ctx.ui, ctx.mock, ctx.device
    ui.wait_gone(literal("Ricerca della posizione…"), timeout=40)
    since = mock.mark()
    device.set_airplane(True)
    ui.tap(literal(TRANSPORT), clickable=True)
    ui.wait_all(STOP_472, r"(?:Linea [^,]+, )?CASTELLO, Fermata 471.*", timeout=20)
    device.set_airplane(False)
    # No place, map centre or stop reaches MATO for the list: only the weekly whole list may.
    asked = [entry for entry in mock.requests("mato", since) if entry.get("operations") != ["stops"]]
    ctx.check(not asked, f"Nearby stops asked MATO: {asked[:2]}")


@scenario("transit.stop_board_rows", "transit", "Stop board: predicted, scheduled and cancelled rows, alerts and attribution",
          permission="precise", gps=CASTELLO_STOP, mock={"name": "stops-cancelled", "modes": {"alerts": "active"}})
def stop_board_rows(ctx):
    ui, app, mock = ctx.ui, ctx.app, ctx.mock
    open_castello_board(ctx)
    ui.wait(CANCELLED_ROW, timeout=20)
    boards = mock.requests("mato", operation="stop")
    ctx.check(any((e.get("variables") or {}).get("id") == "gtt:472" for e in boards), "The board did not ask MATO for gtt:472")
    ui.tap(ui.wait(r"Avvisi \(\d+\)", clickable=True, timeout=15))
    ui.wait(r"Avvisi MATO consultati alle \d\d:\d\d", timeout=10)
    app.scroll_sheet_to(r".*Avviso di prova: fermata 472 Castello spostata.*")
    hide = ui.find(literal("Nascondi avvisi"))
    if hide:
        ui.tap(hide)
    # The first five rows can all be cancelled trips (about one minute in six with this mock): open the rest
    # before looking for a prediction. The whole board always holds all three kinds.
    more = r"Altri passaggi \(\d+\)"
    app.scroll_sheet_to(rf"(?:{PREDICTED_ROW}|{more})")
    predicted = ui.find(PREDICTED_ROW)
    ui.tap(app.scroll_sheet_to(more, clickable=True))
    if not predicted:
        app.scroll_sheet_to(PREDICTED_ROW)
    app.scroll_sheet_to(SCHEDULED_ROW)
    app.scroll_sheet_to(r"Partenze e avvisi: MATO / 5T \(Muoversi a Torino\)")


@scenario("transit.stop_board_line_filter", "transit", "Stop board line filter keeps only one line and clears again",
          permission="precise", gps=CASTELLO_STOP)
def stop_board_line_filter(ctx):
    ui = ctx.ui
    open_castello_board(ctx)
    ui.tap(ui.wait(literal("Filtra per linea"), clickable=True, timeout=15))
    ui.tap(ui.wait(literal("Solo linea 15"), clickable=True, timeout=15))
    chip = ui.wait(literal("Linea 15, mostra tutte le linee"), timeout=15)
    rows = ui.wait_for(lambda s: s.find_all(ANY_ROW), "filtered rows", 15).find_all(ANY_ROW)
    others = [row.label for row in rows if not row.label.startswith("Linea 15,")]
    ctx.check(not others, f"Other lines under the line 15 filter: {others[:2]}")
    ui.tap(chip)
    ui.wait_for(lambda s: any(not n.label.startswith("Linea 15,") for n in s.find_all(ANY_ROW)),
                "other lines back after clearing the filter", 15)


@scenario("transit.stop_board_stale_offline", "transit", "Offline for over 2 minutes the board keeps its rows, marked old, then recovers",
          permission="precise", gps=CASTELLO_STOP, timeout=600)
def stop_board_stale(ctx):
    ui, device, mock = ctx.ui, ctx.device, ctx.mock
    open_castello_board(ctx)
    ctx.app.scroll_sheet_to(PREDICTED_ROW)
    device.set_airplane(True)
    # Refreshes every 30 s fail offline; after 2 minutes predictions lose their countdown.
    ui.wait(r"Dati delle \d\d:\d\d · senza connessione.*", timeout=90)
    ui.wait(r"Linea [^,]+, .+?, Previsione MATO non aggiornata(?:, .*)?", timeout=150)
    ui.assert_absent(PREDICTED_ROW, "A prediction still counts down on an old board")
    device.set_airplane(False)
    since = mock.mark()
    ui.tap(ui.wait(literal("Aggiorna partenze"), clickable=True, timeout=10))
    ui.wait(UPDATED, timeout=60)
    ctx.app.scroll_sheet_to(PREDICTED_ROW)
    ctx.check(mock.requests("mato", since, operation="stop"), "No board request after reconnecting")


@scenario("transit.stop_board_offline_cache", "transit", "A board seen online reopens from the device cache in an offline cold start",
          permission="precise", gps=CASTELLO_STOP)
def stop_board_offline_cache(ctx):
    ui, app, device = ctx.ui, ctx.app, ctx.device
    open_castello_board(ctx)
    ctx.app.scroll_sheet_to(PREDICTED_ROW)
    device.force_stop()
    device.set_airplane(True)
    app.launch()
    app.open_search()
    ui.tap(ui.wait(r"Fermata recente, .*472.*|.*Fermata 472.*", clickable=True, timeout=20))
    ui.wait(r"Fermata 472.*", timeout=20)
    ui.wait(r"Dati delle \d\d:\d\d · senza connessione.*", timeout=40)
    ui.wait(ANY_ROW + r"|Linea [^,]+, .+?, Previsione MATO non aggiornata(?:, .*)?", timeout=10)
