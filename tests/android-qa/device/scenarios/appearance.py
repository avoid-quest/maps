"""Appearance: Android's dark theme under Sistema, and a stored Scuro choice across restarts."""

from qa.app import CLOSE, SETTINGS
from qa.checks import inner, wait_map_rendered
from qa.scenario import scenario
from qa.ui import literal
from qa.waits import poll


def _chrome_dark(device):
    mean, _ = device.region_luma((0, 0, device.screen_size()[0], 120), step=6)
    return mean < 60


@scenario("appearance.system_dark", "appearance", "Android dark theme with Sistema: dark basemap and chrome", night=True)
def system_dark(ctx):
    app, device = ctx.app, ctx.device
    free = inner(app.map_free_area())
    wait_map_rendered(device, free, dark=True)
    ctx.check(_chrome_dark(device), "Status bar area is not dark under the dark theme")
    ctx.shot("system-dark")


@scenario("appearance.scuro_persists", "appearance", "Choosing Scuro repaints the map and survives a restart")
def scuro_persists(ctx):
    ui, app, device = ctx.ui, ctx.app, ctx.device
    free = inner(app.map_free_area())
    wait_map_rendered(device, free)
    ui.tap(literal(SETTINGS), clickable=True)
    ui.tap(ui.wait(literal("Scuro"), clickable=True))
    ui.wait_for(lambda s: (n := s.find(literal("Scuro"), clickable=True)) and (n.checked or n.selected), "Scuro selected", 10)
    ui.tap(literal(CLOSE))
    app.wait_neutral()
    wait_map_rendered(device, free, dark=True)
    device.force_stop()
    app.launch()
    wait_map_rendered(device, free, dark=True)
    poll(lambda: _chrome_dark(device), "dark chrome after restart", 10)
