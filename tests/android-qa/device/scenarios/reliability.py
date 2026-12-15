"""Provider failures and recovery: slow, failing and rate-limited routing, providers down, offline."""

import time

from qa.app import DIRECTIONS, MUSEO, NIZZA, RETRY, ROAD_SUMMARY, ROUTE_ERROR, SHEET
from qa.errors import Failure
from qa.scenario import scenario
from qa.ui import literal
from qa.waits import poll

UNAVAILABLE = "Servizio di percorsi temporaneamente non disponibile. Riprova."
RATE_LIMITED = "Il servizio ha limitato le richieste. Riprova tra un minuto."


def _start_planner(ctx):
    """Destination and origin chosen, route requested: returns once a route or an error shows."""
    app, ui = ctx.app, ctx.ui
    app.open_place(*MUSEO)
    ui.tap(literal(DIRECTIONS))
    ui.wait(r"Destinazione: Museo Egizio\. .*", timeout=15)
    app.choose_origin(*NIZZA)


def _error(ctx, text, timeout=40):
    node = ctx.ui.wait(r"Errore: " + literal(text), timeout=timeout)
    retry = ctx.ui.wait(literal(RETRY), clickable=True)
    ctx.ui.assert_reachable(retry, "Riprova")
    return node


@scenario("reliability.route_slow", "reliability", "A slow route keeps the sheet still and arrives without user action",
          mock={"name": "osrm-slow", "slowMs": 8000})
def route_slow(ctx):
    ui, app, mock = ctx.ui, ctx.app, ctx.mock
    _start_planner(ctx)
    screen = ui.dump()
    ctx.check(not screen.find(ROAD_SUMMARY), "A route appeared before the slow provider answered")
    handle = screen.find(SHEET).bounds[1]
    pattern, node = app.wait_route(40)
    if pattern != ROAD_SUMMARY:
        raise Failure(f"Slow route ended in {node.label!r}")
    ctx.check(abs(ui.dump().find(SHEET).bounds[1] - handle) < 4, "The sheet moved when the slow route arrived")
    ctx.check(len(mock.requests("osrm")) == 1, "The slow route was requested more than once")


@scenario("reliability.route_500_retry", "reliability", "A routing 500 shows Riprova; Riprova recovers once the provider is back",
          mock="osrm-error")
def route_500(ctx):
    ui, app, mock = ctx.ui, ctx.app, ctx.mock
    _start_planner(ctx)
    _error(ctx, UNAVAILABLE)
    ui.assert_present(r"Percorso non disponibile.*")
    mock.scenario("normal")
    since = mock.mark()
    ui.tap(literal(RETRY))
    pattern, node = app.wait_route(30)
    if pattern != ROAD_SUMMARY:
        raise Failure(f"Retry after the provider recovered showed {node.label!r}")
    ctx.check(mock.requests("osrm", since), "Riprova did not request the route again")


@scenario("reliability.route_rate_limited", "reliability", "A 429 is respected for its cooldown, then Riprova recovers",
          mock="osrm-rate-limit", timeout=600)
def route_rate_limited(ctx):
    ui, app, mock = ctx.ui, ctx.app, ctx.mock
    _start_planner(ctx)
    _error(ctx, RATE_LIMITED)
    limited_at = time.monotonic()
    mock.scenario("normal")
    since = mock.mark()
    ui.tap(literal(RETRY))
    # During the server's Retry-After the app counts down instead of asking again.
    ui.wait(r"Errore: Limite di richieste\. Nuovo tentativo tra \d+ s\.", timeout=20)
    mock.assert_not_called("osrm", since, why="during the server's 60 s Retry-After")
    remaining = 62 - (time.monotonic() - limited_at)
    if remaining > 0:
        time.sleep(remaining)
    pattern, node = ui.wait_any(ROAD_SUMMARY, literal(RETRY), timeout=30)
    if pattern != ROAD_SUMMARY:
        ui.tap(node)
        pattern, node = app.wait_route(30)
    if pattern != ROAD_SUMMARY:
        raise Failure(f"After the cooldown the planner showed {node.label!r}")
    statuses = [entry["status"] for entry in mock.requests("osrm")]
    ctx.check(statuses == [429, 200], f"Unexpected routing requests {statuses}")


@scenario("reliability.providers_down", "reliability", "Every provider failing: local search still answers; routes and journeys offer Riprova",
          mock="providers-down")
def providers_down(ctx):
    ui, app, mock = ctx.ui, ctx.app, ctx.mock
    app.open_search()
    app.search(*MUSEO)  # the bundled place index answers without Photon
    ui.wait(r"Solo risultati locali.*|Dati locali.*", timeout=20)
    ui.tap(ui.wait(MUSEO[1]))
    ui.tap(literal(DIRECTIONS))
    app.choose_origin(*NIZZA)
    _error(ctx, UNAVAILABLE)
    app.mode("Mezzi")
    ui.wait(r"(?:Errore: )?.*(?:non disponibil|Riprova|riprova).*", timeout=40)
    ui.wait(literal(RETRY), clickable=True, timeout=10)
    mock.scenario("normal")
    ui.tap(literal(RETRY))
    ui.wait(r"\d\d:\d\d–\d\d:\d\d, .*", timeout=40)
    app.mode("A piedi")
    pattern, node = app.wait_route(30)
    if pattern != ROAD_SUMMARY:
        if ui.find(literal(RETRY), clickable=True):
            ui.tap(literal(RETRY))
            pattern, node = app.wait_route(30)
    if pattern != ROAD_SUMMARY:
        raise Failure(f"Walking route after recovery showed {node.label!r}")


@scenario("reliability.offline_cold_start", "reliability", "Airplane-mode cold start keeps local search; reconnecting restores routes",
          airplane=True, launch=False)
def offline_cold_start(ctx):
    ui, app, device, mock = ctx.ui, ctx.app, ctx.device, ctx.mock
    app.launch()
    ui.wait(literal(MUSEO[1].split(",")[0]) + "|.*", timeout=1)  # dump once for evidence
    ctx.shot("offline-launch")
    app.open_search()
    app.search(*MUSEO)  # the bundled place index answers offline
    ui.wait(r"Solo risultati locali\. Connessione non disponibile.*", timeout=20)
    mock.assert_not_called("photon", why="while offline")
    ui.tap(ui.wait(MUSEO[1]))
    ui.tap(literal(DIRECTIONS))
    app.choose_origin(*NIZZA)
    node = ui.wait(ROUTE_ERROR, timeout=40)
    ctx.metric("offline_route_message", node.label[:80])
    mock.assert_not_called("osrm", why="while offline")
    device.set_airplane(False)
    poll(lambda: device.host_reachable(mock.port), "the mock reachable after reconnecting", 30)
    ui.tap(literal(RETRY))
    pattern, node = app.wait_route(40)
    if pattern != ROAD_SUMMARY:
        raise Failure(f"Route after reconnecting showed {node.label!r}")
