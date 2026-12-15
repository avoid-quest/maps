"""Place detail, saving, unsaving and the saved list."""

from qa.app import CLOSE, DIRECTIONS, MUSEO, SAVE, SAVED, UNSAVE
from qa.scenario import scenario
from qa.ui import literal


@scenario("places.save_unsave_saved_list", "places", "Save a place, find it in Salvati, reopen it and unsave it")
def save_unsave(ctx):
    ui, app = ctx.ui, ctx.app
    app.open_place(*MUSEO)
    screen = ui.dump()
    for label in (DIRECTIONS, SAVE, "Condividi luogo", CLOSE):
        ui.assert_reachable(screen.find(literal(label)) or ui.assert_present(literal(label)), label)
    ui.tap(literal(SAVE))
    ui.wait(literal(UNSAVE))
    app.to_map()
    ui.tap(literal(SAVED), clickable=True)
    saved = ui.wait(r"Museo Egizio.*", clickable=True, timeout=15)
    ui.tap(saved)
    ui.wait_all(literal(DIRECTIONS), literal(UNSAVE), timeout=15)
    ui.tap(literal(UNSAVE))
    ui.wait(literal(SAVE))
    app.to_map()
    ui.tap(literal(SAVED), clickable=True)
    ui.wait(literal("Nessun preferito"), timeout=15)
    ui.assert_absent(r"Museo Egizio.*", "The unsaved place is still listed", clickable=True)
