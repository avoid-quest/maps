"""Search history and the Impostazioni list: record, reopen, delete, switch off, clear; navigation and Back."""

from qa.app import CASTELLO, CLOSE, CLOSE_SEARCH, DIRECTIONS, MUSEO, SETTINGS
from qa.scenario import scenario
from qa.ui import literal

RECENTI = "Recenti"
MANAGE = "Gestisci la cronologia"
SWITCH = "Salva la cronologia"
CLEAR = "Cancella la cronologia"
PLACE_ENTRY = r"Luogo recente, Piazza Castello, .*"
QUERY_ENTRY = r"Ricerca recente, piazza castello"
MUSEO_ENTRY = r"Luogo recente, Museo Egizio, .*"


def _record(ctx):
    """A submitted search and an opened place, then back to the map. The query is submitted once its
    results show, as a reader does (search.submit_right_after_typing covers an immediate Enter)."""
    ui, app = ctx.ui, ctx.app
    app.open_search()
    app.search(CASTELLO[0], CASTELLO[1])
    ui.enter()
    ui.tap(ui.wait(CASTELLO[1]))
    ui.wait(literal(DIRECTIONS), timeout=15)
    app.to_map()


def _settings_status(ctx, pattern):
    return ctx.ui.wait(literal(SWITCH) + ".*", timeout=10) and ctx.ui.wait(pattern, timeout=15)


@scenario("history.record_reopen_delete_off_clear", "history", "History records, reopens, deletes one entry, switches off and clears")
def record_reopen_delete(ctx):
    ui, app = ctx.ui, ctx.app
    _record(ctx)
    app.open_search()
    ui.wait_all(literal(RECENTI), PLACE_ENTRY, QUERY_ENTRY, timeout=15)
    place = ui.find(PLACE_ENTRY)
    query = ui.find(QUERY_ENTRY)
    ctx.check(place.bounds[1] < query.bounds[1], "Newest entry (the opened place) is not first")
    ui.assert_reachable(place, "newest history row")
    # Reopen: the place entry opens its detail.
    ui.tap(place)
    ui.wait_all(literal(DIRECTIONS), literal("Piazza Castello"), timeout=15)
    app.to_map()
    # Delete one entry with its own action.
    app.open_search()
    ui.tap(ui.wait(literal("Rimuovi piazza castello dalla cronologia"), timeout=15))
    ui.wait_gone(QUERY_ENTRY, timeout=10)
    ui.wait(PLACE_ENTRY)
    # Manage: switching history off deletes it and stops recording.
    ui.tap(literal(MANAGE))
    ui.wait(r"1 elemento · solo su questo dispositivo", timeout=15)
    ui.tap(ui.wait(literal(SWITCH), clickable=True))
    ui.wait(r"Disattivata · non salva nulla", timeout=10)
    ui.tap(literal(CLOSE))
    app.wait_neutral()
    app.open_place(*MUSEO)
    app.to_map()
    app.open_search()
    ui.wait(literal("Ristoranti"), timeout=10)
    ui.assert_absent(literal(RECENTI), "History shown while switched off")
    ui.assert_absent(MUSEO_ENTRY, "A place was recorded while history was off")
    # Back on, record again, then clear everything.
    ui.tap(literal(CLOSE_SEARCH))
    app.wait_neutral()
    ui.tap(literal(SETTINGS), clickable=True)
    ui.tap(ui.wait(literal(SWITCH), clickable=True))
    ui.wait(r"Vuota · solo su questo dispositivo", timeout=10)
    ui.tap(literal(CLOSE))
    app.open_place(*MUSEO)
    app.to_map()
    ui.tap(literal(SETTINGS), clickable=True)
    ui.wait(r"1 elemento · solo su questo dispositivo", timeout=15)
    ui.tap(ui.wait(literal(CLEAR), clickable=True))
    ui.wait(literal("Cronologia cancellata."), timeout=10)
    ui.wait(r"Vuota · solo su questo dispositivo", timeout=10)


@scenario("history.survives_restart", "history", "History is kept on the device across a restart")
def survives_restart(ctx):
    ui, app, device = ctx.ui, ctx.app, ctx.device
    _record(ctx)
    device.force_stop()
    app.launch()
    app.open_search()
    ui.wait_all(literal(RECENTI), PLACE_ENTRY, QUERY_ENTRY, timeout=20)


@scenario("settings.navigation_back", "history", "Impostazioni pages: open Privacy and Fonti e licenze, Back and the header arrow return")
def settings_navigation(ctx):
    ui, app = ctx.ui, ctx.app
    ui.tap(literal(SETTINGS), clickable=True)
    for group in ("Aspetto", "Ricerca", "Cronologia", "Posizione"):
        ui.wait(literal(group), timeout=15)
    ui.tap(app.scroll_sheet_to(r"Privacy, .*", clickable=True))
    ui.wait(r"Nessun account, nessuna telemetria\..*", timeout=15)
    ui.back()
    ui.wait(literal("Aspetto"), timeout=15)
    ui.tap(app.scroll_sheet_to(r"Fonti e licenze, .*", clickable=True))
    ui.wait_all(literal("Mappe"), r"OpenFreeMap · .*", timeout=15)
    ui.tap(literal("Indietro"), clickable=True)
    app.scroll_sheet_to(r"Fonti e licenze, .*", clickable=True)
    ui.back()
    app.wait_neutral()


@scenario("settings.large_text", "history", "2.0x text: settings rows and history rows stay reachable", font_scale=2.0)
def settings_large_text(ctx):
    ui, app = ctx.ui, ctx.app
    _record(ctx)
    app.open_search()
    ui.assert_reachable(ui.wait(PLACE_ENTRY, timeout=15), "history row")
    ui.assert_reachable(ui.wait(literal(MANAGE)), "Gestisci")
    ui.tap(literal(MANAGE))
    ui.assert_reachable(ui.wait(literal(SWITCH), clickable=True, timeout=15), SWITCH)
    for label in ("Sistema", "Chiaro", "Scuro", CLOSE):
        ui.assert_reachable(ui.wait(literal(label), clickable=True), label)
    ctx.shot("large-text-settings")
