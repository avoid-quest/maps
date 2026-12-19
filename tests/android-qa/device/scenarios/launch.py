"""Cold launch: the neutral map, its controls and the location state the app starts in."""

import re

from qa.app import LOCATE, LOCATING, MAP, OVERVIEW, SAVED, SEARCH, SETTINGS, SHEET, TRANSPORT
from qa.checks import inner, middle, position_dot_near, wait_map_rendered
from qa.scenario import PORTA_NUOVA, scenario
from qa.ui import literal
from qa.waits import poll


@scenario("launch.cold_map_ready", "launch", "Cold launch without location shows the neutral Turin overview", launch=False)
def cold_map_ready(ctx):
    ui, app, device = ctx.ui, ctx.app, ctx.device
    out = device.launch()
    total = re.search(r"TotalTime: (\d+)", out)
    if total:
        ctx.metric("activity_start_ms", int(total.group(1)))
    screen = app.wait_ready()
    ui.wait(literal(OVERVIEW))
    screen = ui.dump()
    for label in (SEARCH, SETTINGS, LOCATE, TRANSPORT, SAVED, "Fonti della mappa"):
        ui.assert_reachable(screen.find(literal(label)) or ui.assert_present(literal(label)), label)
    ctx.check(not screen.find(SHEET), "A task sheet is open at launch")
    ctx.check(app.search_text(screen) == "", "The search field is not empty at launch")
    free = app.map_free_area(screen)
    wait_map_rendered(device, inner(free))
    for provider in ("photon", "osrm", "transitous"):
        ctx.mock.assert_not_called(provider, why="at launch without an action")
    # The weekly refresh of the whole stop list names no place; nothing else reaches MATO unasked.
    asked = [entry for entry in ctx.mock.requests("mato") if entry.get("operations") != ["stops"]]
    ctx.check(not asked, f"mato was called at launch without an action: {asked[:2]}")


@scenario("launch.precise_fix_on_launch", "launch", "Authorized launch acquires a fresh fix and centres the map on it",
          permission="precise", gps=PORTA_NUOVA, launch=False)
def precise_fix_on_launch(ctx):
    ui, app, device = ctx.ui, ctx.app, ctx.device
    app.launch()
    ui.wait_for(lambda s: s.find(literal(LOCATE)) and not s.find(literal(LOCATING)), "location acquisition to finish", 45)
    screen = ui.dump()
    ctx.check(not screen.find(literal(OVERVIEW)), "Overview label still shown after a precise fix")
    ctx.check(not screen.find(r"Posizione .*|Non è arrivata.*|GPS attivo.*"), "A location error is shown with a fix available")
    center = middle(app.map_free_area(screen))
    poll(lambda: position_dot_near(device, center) >= 20, "the position dot at the map centre", 20, interval=1.0)
    ctx.check(screen.find(MAP), "Map missing")
