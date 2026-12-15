"""Map gestures with a search active, and results linked to their map pins."""

from qa.app import COUNT, MUSEO, SEARCH, SEARCH_AREA, SHEET
from qa.checks import find_solid_blob, inner, middle
from qa.scenario import scenario
from qa.ui import literal
from qa.waits import poll


def _map_signature(device, box):
    mean, spread = device.region_luma(box, step=8)
    return round(mean, 1), spread


@scenario("map.pan_zoom_with_results", "map", "Panning and double-tap zoom keep a category search and offer an explicit area search")
def pan_zoom_with_results(ctx):
    ui, app, device, mock = ctx.ui, ctx.app, ctx.device, ctx.mock
    since = mock.mark()
    app.open_search()
    app.category("Farmacie")
    first = ui.wait(r"[^,]+, Farmacia, .*", timeout=25)
    if device.keyboard_shown():
        ui.back()  # hide the keyboard, keep the search
        poll(lambda: not device.keyboard_shown(), "keyboard hidden", 10)
    first = ui.wait(r"[^,]+, Farmacia, .*")
    title = first.label.split(",")[0]
    screen = ui.dump()
    free = app.map_free_area(screen)
    sheet_top = screen.find(SHEET).bounds[1]
    before = _map_signature(device, inner(free))
    cx, cy = middle(free)
    ui.swipe(cx + 200, cy, cx - 150, cy + 60, 500)
    ui.wait(literal(SEARCH_AREA), timeout=15)
    ui.double_tap(cx, cy)
    poll(lambda: _map_signature(device, inner(free)) != before, "the map view to change after pan and zoom", 10, interval=0.5)
    screen = ui.dump()
    ctx.check(screen.find(literal(title) + ", Farmacia, .*"), "The result list changed after map gestures")
    ctx.check(abs(screen.find(SHEET).bounds[1] - sheet_top) < 4, "The sheet moved after map gestures")
    ctx.check(screen.find(COUNT), "Result count disappeared")
    mock.assert_not_called("photon", since, why="for a category search or map gestures")
    ui.tap(literal(SEARCH_AREA))
    ui.wait_gone(literal(SEARCH_AREA), timeout=15)
    ui.wait(r"[^,]+, Farmacia, .*", timeout=20)


@scenario("map.result_pin_opens_place", "map", "A result's map pin and its list row open the same place; Back keeps the list")
def result_pin_opens_place(ctx):
    ui, app, device = ctx.ui, ctx.app, ctx.device
    app.open_search()
    app.search(MUSEO[0], MUSEO[1], submit=True)
    poll(lambda: not device.keyboard_shown(), "keyboard hidden after submit", 10)
    ui.tap(ui.wait(MUSEO[1]))
    ui.wait_all(literal("Indicazioni"), literal("Museo Egizio"))
    ui.back()
    ui.wait(MUSEO[1], timeout=15)
    # The pin is drawn by MapLibre, outside the accessibility tree: find the filled marker in the map.
    free = app.map_free_area()
    pin = poll(lambda: find_solid_blob(device, free), "the result pin on the map", 15, interval=1.0)
    ctx.metric("pin_offset_px", [pin[0] - middle(free)[0], pin[1] - middle(free)[1]])
    ui.tap_xy(*pin)
    ui.wait_all(literal("Indicazioni"), literal("Museo Egizio"), timeout=15)
    ui.back()
    ui.wait(MUSEO[1], timeout=15)
    ctx.check(app.search_text() == MUSEO[0], "Back from the pinned place lost the query")
