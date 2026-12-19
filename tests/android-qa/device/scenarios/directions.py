"""Road directions against deterministic mock routes: modes, swap, destination change, idle connections."""

import re
import time

from qa.app import CASTELLO, DESTINATION, ROAD_SUMMARY, SWAP
from qa.errors import Failure
from qa.scenario import scenario
from qa.ui import literal

# OSRM profile → mock speed: 5.0 km at 1.25, 4.2 and 8.3 m/s (tests/android-qa/mock/osrm.ts).
EXPECTED = {"A piedi": ("routed-foot", "1 h 6 min"), "Bici": ("routed-bike", "20 min"), "Auto": ("routed-car", "10 min")}
NIZZA_TO_MUSEO = "7.668207,45.035138;7.684351,45.068435"
MUSEO_TO_NIZZA = "7.684351,45.068435;7.668207,45.035138"


def _summary(ctx, timeout=30):
    pattern, node = ctx.app.wait_route(timeout)
    if pattern != ROAD_SUMMARY:
        raise Failure(f"Expected a route, got {node.label!r}")
    return node.label


def _wait_summary_starting(ctx, prefix, timeout=30):
    return ctx.ui.wait(re.escape(prefix) + r" · .*arrivo stimato alle .*", timeout=timeout).label


@scenario("directions.walk_bike_car", "directions", "Walk, bike and car each request their own profile and show its route")
def walk_bike_car(ctx):
    app, mock = ctx.app, ctx.mock
    since = mock.mark()
    summary = app.plan_road().label
    ctx.check(summary.startswith(EXPECTED["A piedi"][1]), f"Walking summary {summary!r}")
    for mode in ("Bici", "Auto"):
        app.mode(mode)
        _wait_summary_starting(ctx, EXPECTED[mode][1])
    paths = [entry["path"] for entry in mock.requests("osrm", since)]
    for mode, (profile, _) in EXPECTED.items():
        hits = [path for path in paths if path.startswith(f"/{profile}/") and NIZZA_TO_MUSEO in path]
        ctx.check(len(hits) == 1, f"{mode}: expected one {profile} request, got {len(hits)}")


@scenario("directions.swap", "directions", "Swapping endpoints swaps the labels and plans the reverse route")
def swap(ctx):
    ui, app, mock = ctx.ui, ctx.app, ctx.mock
    app.plan_road()
    since = mock.mark()
    ui.tap(literal(SWAP))
    ui.wait_all(r"Partenza: Museo Egizio\. .*", r"Destinazione: Via Nizza 224\. .*", timeout=15)
    _summary(ctx)
    entries = mock.wait_request("osrm", since)
    ctx.check(any(MUSEO_TO_NIZZA in entry["path"] for entry in entries), "No reverse route request after swap")


@scenario("directions.change_destination", "directions", "Changing the destination keeps the origin and mode and replans")
def change_destination(ctx):
    ui, app, mock = ctx.ui, ctx.app, ctx.mock
    app.plan_road()
    app.mode("Bici")
    _wait_summary_starting(ctx, EXPECTED["Bici"][1])
    since = mock.mark()
    ui.tap(DESTINATION)
    ui.wait_for(lambda s: any(n.focused and n.cls.endswith("EditText") for n in s.app_nodes()), "destination editor", 15)
    ui.type(CASTELLO[0])
    ui.tap(ui.wait(CASTELLO[1], timeout=25))
    ui.wait_all(r"Destinazione: Piazza Castello\. .*", r"Partenza: Via Nizza 224\. .*", timeout=15)
    node = ui.wait(literal("Bici"), clickable=True)
    ctx.check(node.checked or node.selected, "The mode reset after changing the destination")
    _summary(ctx)
    entries = mock.wait_request("osrm", since)
    ctx.check(any(entry["path"].startswith("/routed-bike/") and entry["path"].endswith("7.68589,45.070927") for entry in entries),
              "No bike route to Piazza Castello was requested")


@scenario("directions.mode_after_idle_connection", "directions",
          "After more than 6 s idle on a server-closed keep-alive connection, a mode change still gets a route",
          mock="stale-keepalive")
def mode_after_idle(ctx):
    ui, app, mock = ctx.ui, ctx.app, ctx.mock
    app.plan_road()
    time.sleep(7)  # longer than the mock's 5 s server-side idle close: the pooled socket is now dead
    since = mock.mark()
    app.mode("Bici")
    pattern, node = app.wait_route(30)
    if pattern != ROAD_SUMMARY:
        raise Failure(f"Mode change after idle showed {node.label!r} instead of a route")
    ctx.check(mock.requests("osrm", since), "The route did not reach the provider")
    ui.assert_absent(r"Errore: .*")
