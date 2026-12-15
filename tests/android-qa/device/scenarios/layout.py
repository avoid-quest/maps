"""Compact screen (720x1440 at 320 dpi, 360x720 dp) with 2.0x text: every task keeps its controls reachable."""

from qa.app import (CLOSE, CLOSE_SEARCH, DIRECTIONS, FIND_ORIGIN, MUSEO, NIZZA, ORIGIN, DESTINATION, SAVE, SEARCH,
                    ROAD_SUMMARY)
from qa.errors import Failure
from qa.scenario import scenario
from qa.ui import literal
from qa.waits import poll

COMPACT = {"display": "compact", "font_scale": 2.0}


def reachable(ctx, *patterns, **kwargs):
    screen = ctx.ui.dump()
    for pattern in patterns:
        node = screen.find(pattern, **kwargs)
        if not node:
            raise Failure(f"Missing '{pattern}' on the compact screen")
        ctx.ui.assert_reachable(node, pattern)


@scenario("layout.compact_search", "layout", "Compact + 2.0x text: field, results and close stay above the keyboard", **COMPACT)
def compact_search(ctx):
    ui, app = ctx.ui, ctx.app
    app.open_search()
    row = app.search(*MUSEO)
    reachable(ctx, literal(SEARCH), literal(CLOSE_SEARCH))
    ui.assert_reachable(row, "first result")
    ctx.shot("compact-search")


@scenario("layout.compact_place", "layout", "Compact + 2.0x text: a place keeps Indicazioni, Salva and Close reachable", **COMPACT)
def compact_place(ctx):
    app = ctx.app
    app.open_place(*MUSEO)
    poll(lambda: not ctx.device.keyboard_shown(), "keyboard hidden", 10)
    reachable(ctx, literal(DIRECTIONS), literal(SAVE), literal(CLOSE), literal("Museo Egizio"))
    ctx.shot("compact-place")


@scenario("layout.compact_planner", "layout", "Compact + 2.0x text: planner endpoints, modes, summary and start reachable", **COMPACT)
def compact_planner(ctx):
    ui, app = ctx.ui, ctx.app
    app.open_place(*MUSEO)
    ui.tap(literal(DIRECTIONS))
    ui.wait(DESTINATION, timeout=15)
    reachable(ctx, literal(FIND_ORIGIN), literal(CLOSE))
    app.choose_origin(*NIZZA)
    pattern, node = app.wait_route(30)
    if pattern != ROAD_SUMMARY:
        raise Failure(f"No route: {node.label!r}")
    poll(lambda: not ctx.device.keyboard_shown(), "keyboard hidden", 10)
    reachable(ctx, ORIGIN, DESTINATION, ROAD_SUMMARY, r"Avvia.*", literal(CLOSE))
    reachable(ctx, *(literal(mode) for mode in ("A piedi", "Bici", "Auto", "Mezzi")), clickable=True)
    ctx.shot("compact-planner")


@scenario("layout.compact_transit", "layout", "Compact + 2.0x text: transit time, options and Segui viaggio reachable", **COMPACT)
def compact_transit(ctx):
    from scenarios.transit import OPTIONS, plan_transit
    plan_transit(ctx)
    poll(lambda: not ctx.device.keyboard_shown(), "keyboard hidden", 10)
    reachable(ctx, OPTIONS, literal("Segui viaggio"))
    # The half-height planner leaves the time chip to the expanded sheet on a compact window.
    if not ctx.ui.find(r"Partenza adesso.*"):
        ctx.ui.tap(literal("Espandi scheda"))
        ctx.ui.wait(literal("Riduci scheda"), timeout=10)
    reachable(ctx, r"Partenza adesso.*", OPTIONS, literal("Segui viaggio"))
    ctx.ui.tap(ctx.ui.find(OPTIONS))
    ctx.ui.wait(r"Alternativa \d+: .*", timeout=15)
    reachable(ctx, r"Alternativa 1: .*", literal("Segui viaggio"))
    ctx.shot("compact-transit")
