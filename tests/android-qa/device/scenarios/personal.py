"""Map layers, home and work, private notes and lists, and the on-device data refresh."""

import re

from qa.app import COLLAPSE, DESTINATION, EXPAND, MUSEO, SAVE, SAVED, SETTINGS, UNSAVE
from qa.scenario import scenario
from qa.ui import literal

LAYERS = "Livelli della mappa"
CAMERAS = "Telecamere"
ZONES = "ZTL"
CAMERA_COUNT = r"(\d+) telecamere e \d+ lettori di targhe mappati"
GATE_COUNT = r"\d+ zone mappate su OpenStreetMap e (\d+) varchi con telecamera pubblicati dal Comune"
HOME_UNSET = "Casa non impostata"
HOME_ROUTE = "Indicazioni per Casa"
MARK_HOME = "Segna come Casa"
HOME_SET = "Casa, selezionato. Tocca per togliere"
ADD_NOTE = "Aggiungi una nota privata"
ADD_LIST = "Aggiungi a una lista"
AUTOMATIC = "Aggiornamenti automatici"
AUTOMATIC_OFF = "Nessuna richiesta automatica per questi dati: restano quelli già sul dispositivo"
REFRESH = r"Aggiorna ora, .*"
PROVIDERS = ("photon", "osrm", "mato", "transitous", "overpass", "torino5t")


def _open_layers(ctx, expanded=True):
    ui = ctx.ui
    ui.tap(literal(LAYERS), clickable=True)
    ui.wait(literal("Luoghi salvati"), timeout=15)
    if expanded:
        ui.tap(literal(EXPAND))
        ui.wait(literal(COLLAPSE), timeout=10)


def _expand_fully(ctx):
    """A place rests at its lowest height: the header control steps through the heights to the top."""
    for _ in range(3):
        if ctx.ui.find(literal(COLLAPSE)):
            return
        ctx.ui.tap(literal(EXPAND))
        ctx.ui.wait_any(literal(EXPAND), literal(COLLAPSE), timeout=10)
    ctx.ui.wait(literal(COLLAPSE), timeout=10)


def _stop_automatic_updates(ctx):
    """The weekly refresh starts 20 s after launch once the bundled copies are a week old. Until the
    switch is off its requests fail, so the copies stay as bundled; switching it off also stops a
    run under way. From here on only an explicit refresh asks the sources."""
    ctx.mock.scenario("datasets-error")
    ctx.ui.tap(literal(SETTINGS), clickable=True)
    switch = ctx.app.scroll_sheet_to(literal(AUTOMATIC), clickable=True)
    ctx.check(switch.checked, "Automatic updates are not on by default")
    ctx.ui.tap(switch)
    ctx.app.scroll_sheet_to(literal(AUTOMATIC_OFF))
    ctx.app.to_map()


def _count(ctx, pattern):
    return int(re.fullmatch(pattern, ctx.app.scroll_sheet_to(pattern).label).group(1))


@scenario("layers.switch_persist_offline_data", "layers", "Layers switch on from data on the device, with no request, and stay on after a restart")
def layers_switch_persist(ctx):
    ui, app, mock = ctx.ui, ctx.app, ctx.mock
    _stop_automatic_updates(ctx)
    since = mock.mark()
    _open_layers(ctx)
    saved = ui.wait(literal("Luoghi salvati"), clickable=True)
    ctx.check(saved.checked, "The user's own places are not on by default")
    for name in (ZONES, CAMERAS):
        switch = app.scroll_sheet_to(literal(name), clickable=True)
        ctx.check(not switch.checked, f"{name} is on before the user chose it")
        ui.tap(switch)
        ui.wait_for(lambda s, name=name: (n := s.find(literal(name), clickable=True)) and n.checked, f"{name} on", 10)
    ctx.check(_count(ctx, CAMERA_COUNT) > 500, "The bundled camera extract is missing")
    ctx.check(_count(ctx, GATE_COUNT) == 30, "The bundled gate file should list 30 gates")
    app.scroll_sheet_to(r".*l’app non può dire che un percorso sia libero da ZTL o telecamere\.")
    for provider in PROVIDERS:
        mock.assert_not_called(provider, since, why="layers are drawn from data on the device")
    app.to_map()
    ctx.device.force_stop()
    app.launch()
    _open_layers(ctx)
    for name in (ZONES, CAMERAS):
        ctx.check(app.scroll_sheet_to(literal(name), clickable=True).checked, f"{name} did not stay on after a restart")
    # Back from a page opened on the map returns to the map, not to the settings list.
    ui.back()
    ui.back()
    app.wait_neutral()


@scenario("layers.parking_free_spaces", "layers", "Parcheggi asks 5T once when switched on, shows when the numbers were measured, and a car park opens with its free spaces")
def parking_free_spaces(ctx):
    ui, app, mock = ctx.ui, ctx.app, ctx.mock
    _stop_automatic_updates(ctx)
    mock.scenario("normal")
    since = mock.mark()
    _open_layers(ctx)
    switch = app.scroll_sheet_to(literal("Parcheggi"), clickable=True)
    ctx.check(not switch.checked, "Parcheggi is on before the user chose it")
    mock.assert_not_called("torino5t", since, why="before the layer is switched on")
    ui.tap(switch)
    # Switching the layer on is the request, also with automatic updates off.
    mock.wait_request("torino5t", since, status=200)
    app.scroll_sheet_to(r"3 parcheggi, posti liberi misurati alle \d\d:\d\d")
    ctx.check(mock.count("torino5t", since) == 1, "Switching Parcheggi on must ask 5T once")
    for provider in ("photon", "osrm", "mato", "transitous", "overpass"):
        mock.assert_not_called(provider, since, why="for the parking layer")
    app.to_map()


@scenario("personal.home_note_list_shortcut", "personal", "A saved place becomes home with a note and a list, and the shortcut plans the route")
def home_note_list(ctx):
    ui, app = ctx.ui, ctx.app
    app.open_search()
    ui.wait(literal(HOME_UNSET), timeout=15)
    ui.back()
    app.to_map()
    app.open_place(*MUSEO)
    ui.tap(literal(SAVE))
    ui.wait(literal(UNSAVE))
    _expand_fully(ctx)
    ui.tap(app.scroll_sheet_to(literal(MARK_HOME), clickable=True))
    ui.wait(literal(HOME_SET), timeout=10)
    ui.tap(app.scroll_sheet_to(literal(ADD_NOTE), clickable=True))
    ui.wait(literal("Nota privata"), timeout=10)
    ui.type("Ingresso dal cortile")
    ui.tap(literal("Salva nota"))
    ui.wait(literal("Modifica la nota privata"), timeout=15)
    _expand_fully(ctx)
    ui.wait(literal("Nota privata: Ingresso dal cortile"), timeout=15)
    ui.tap(app.scroll_sheet_to(literal(ADD_LIST), clickable=True))
    ui.wait(literal("Nome della lista"), timeout=10)
    ui.type("Da rivedere")
    ui.tap(literal("Salva lista"))
    ui.wait(literal("Lista Da rivedere. Cambia lista"), timeout=15)
    app.to_map()
    # The saved list leads with home, offers the list as a filter and a one-tap route.
    ui.tap(literal(SAVED), clickable=True)
    ui.wait_all(r"Casa · Museo Egizio, .*", literal("Da rivedere"), literal("Indicazioni per Casa · Museo Egizio"), timeout=15)
    app.to_map()
    # What was written survives a restart, and the shortcut plans the route home.
    ctx.device.force_stop()
    app.launch()
    app.open_search()
    ui.tap(ui.wait(literal(HOME_ROUTE), timeout=15))
    ui.wait(DESTINATION, timeout=20)
    ctx.check(app.destination() == "Museo Egizio", f"The home shortcut planned to {app.destination()!r}")


@scenario("data.manual_refresh_replaces_only_whole_answers", "data", "Aggiorna ora rebuilds the camera, gate and stop data on the device and refuses a partial answer")
def manual_refresh(ctx):
    ui, app, mock = ctx.ui, ctx.app, ctx.mock
    # Switched off, the explicit refresh below still works: a tap is a choice.
    _stop_automatic_updates(ctx)
    _open_layers(ctx)
    cameras, gates = _count(ctx, CAMERA_COUNT), _count(ctx, GATE_COUNT)
    app.to_map()
    ui.tap(literal(SETTINGS), clickable=True)
    # A fraction of the data with a 200: the copies in use stay.
    mock.scenario("datasets-partial")
    since = mock.mark()
    ui.tap(app.scroll_sheet_to(REFRESH, clickable=True))
    mock.wait_request("overpass", since, status=200)
    mock.wait_request("torino5t", since, status=200)
    mock.wait_request("mato", since, operation="stops", status=200, timeout=40)
    app.scroll_sheet_to(r"Telecamere e controlli: risposta incompleta, restano i dati di prima\. Varchi ZTL: risposta incompleta, restano i dati di prima\. "
                        r"Fermate: risposta incompleta, restano i dati di prima\.")
    mock.scenario("normal")
    since = mock.mark()
    ui.tap(app.scroll_sheet_to(REFRESH, clickable=True))
    mock.wait_request("overpass", since, status=200)
    mock.wait_request("torino5t", since, status=200)
    mock.wait_request("mato", since, operation="stops", status=200, timeout=40)
    # The phone rebuilds a list of thousands of stops before the row offers a refresh again.
    ui.wait(REFRESH, timeout=60)
    app.scroll_sheet_to(literal("Dati aggiornati."))
    ctx.check(mock.count("overpass", since) == 1 and mock.count("torino5t", since) == 1 and mock.count("mato", since) == 1,
              "A refresh must send one request to each source")
    app.to_map()
    # The mock adds one stop of another operator: a stop asked for by name is found anywhere in town, with no request.
    since = mock.mark()
    app.open_search()
    ui.type("fermata collaudo")
    ui.wait(r".*COLLAUDO.*Fermata 999001.*|.*999001.*COLLAUDO.*", timeout=20)
    mock.assert_not_called("mato", since, why="for a stop name")
    ui.back()
    app.to_map()
    # The mock adds one marked camera and one marked gate to the bundled data.
    _open_layers(ctx)
    ctx.check(_count(ctx, CAMERA_COUNT) == cameras + 1, "The refreshed camera extract is not in use")
    ctx.check(_count(ctx, GATE_COUNT) == gates + 1, "The refreshed gate file is not in use")
    app.to_map()
    # The refreshed copies and the choice survive a restart.
    ctx.device.force_stop()
    app.launch()
    _open_layers(ctx)
    ctx.check(_count(ctx, CAMERA_COUNT) == cameras + 1, "The refreshed data did not survive a restart")
    app.to_map()
    ui.tap(literal(SETTINGS), clickable=True)
    ctx.check(not app.scroll_sheet_to(literal(AUTOMATIC), clickable=True).checked, "The switch did not stay off")
