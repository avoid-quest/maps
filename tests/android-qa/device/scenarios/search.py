"""Search: typing, editing, clearing, Back with the keyboard open, category search and first-result latency."""

import os
import time

from qa.app import CASTELLO, CLEAR_SEARCH, CLOSE_SEARCH, COUNT, MUSEO, SEARCH
from qa.errors import Failure
from qa.film import Recording, frame_stats
from qa.scenario import scenario
from qa.ui import literal
from qa.waits import poll


@scenario("search.typing_results", "search", "Typing a name shows its result above the keyboard and asks Photon once")
def typing_results(ctx):
    ui, app, mock = ctx.ui, ctx.app, ctx.mock
    since = mock.mark()
    app.open_search()
    row = app.search(MUSEO[0], MUSEO[1])
    ctx.check(app.search_text() == MUSEO[0], "The field lost typed text")
    ctx.check(ctx.device.keyboard_shown(), "Keyboard closed while typing")
    ui.assert_reachable(row, "first result row")
    ui.assert_present(COUNT)
    calls = [entry for entry in mock.requests("photon", since) if "q=museo+egizio" in entry["query"]]
    ctx.check(calls, "Photon never received the full query")
    ctx.metric("photon_requests", mock.count("photon", since))


@scenario("search.edit_query", "search", "Editing a typed query replaces the previous results")
def edit_query(ctx):
    ui, app = ctx.ui, ctx.app
    app.open_search()
    app.search(CASTELLO[0], CASTELLO[1])
    ui.move_cursor_end()
    ui.delete_chars(len("castello"))
    poll(lambda: app.search_text() == "piazza ", "query trimmed to 'piazza '", 10)
    ui.type("carlo felice")
    row = ui.wait(r"Piazza Carlo Felice, .*", timeout=25)
    ctx.check(app.search_text() == "piazza carlo felice", f"Unexpected field text {app.search_text()!r}")
    ui.wait_gone(CASTELLO[1], timeout=15)
    ui.assert_reachable(row, "edited query's first result")


@scenario("search.clear", "search", "Clearing keeps the search open and empty; closing returns to the map")
def clear(ctx):
    ui, app = ctx.ui, ctx.app
    app.open_search()
    app.search(MUSEO[0], MUSEO[1])
    ui.tap(literal(CLEAR_SEARCH))
    ui.wait_for(lambda s: app.search_text(s) == "" and not s.find(COUNT) and not s.find(MUSEO[1]), "an empty search", 15)
    field = ui.find(literal(SEARCH), editable=True)
    ctx.check(field.focused, "Clearing moved focus away from the field")
    ui.tap(literal(CLOSE_SEARCH))
    app.wait_neutral()


@scenario("search.back_with_keyboard", "search", "Back first hides the keyboard and keeps the query, then returns to the map")
def back_with_keyboard(ctx):
    ui, app, device = ctx.ui, ctx.app, ctx.device
    app.open_search()
    app.search(MUSEO[0], MUSEO[1])
    ui.back()
    poll(lambda: not device.keyboard_shown(), "keyboard hidden after Back", 10)
    screen = ui.wait(MUSEO[1])
    ctx.check(app.search_text() == MUSEO[0], "Back with the keyboard open lost the query")
    ui.assert_reachable(screen, "result after hiding the keyboard")
    for _ in range(3):
        if app.neutral():
            break
        ui.back()
        ui.wait_for(lambda s: s.find(literal(SEARCH)), "search bar", 10)
    app.wait_neutral()
    ctx.check(app.search_text() == "", "The query survived closing the search")


@scenario("search.category_local", "search", "A category shortcut lists nearby places from device data and never calls Photon")
def category_local(ctx):
    ui, app, mock = ctx.ui, ctx.app, ctx.mock
    since = mock.mark()
    app.open_search()
    app.category("Farmacie")
    ui.wait(COUNT, timeout=25)
    rows = ui.wait(r"[^,]+, Farmacia, .*", timeout=20)
    ui.assert_reachable(rows, "first pharmacy")
    mock.assert_not_called("photon", since, why="for a category search")


def _first_change(rows, after, value, threshold):
    """Time of the first frame at or after `after` whose value(row) moved more than threshold from the first frame."""
    base = value(rows[0])
    return next((row[0] for row in rows if row[0] >= after and abs(value(row) - base) > threshold), None)


def _film_query(ctx, query, index):
    ui, app, device = ctx.ui, ctx.app, ctx.device
    field = ui.find(literal(SEARCH), editable=True)
    left, top, right, bottom = field.bounds
    # The hint text fills this box until the first character replaces it.
    hint_box = (left + 90, top + 35, left + 500, bottom - 35)
    # The first result's title; the bare "Cerco…" line and the category row sit above it.
    row_box = (left + 130, bottom + 206, left + 550, bottom + 416)
    # Where the category row is replaced by "Cerco…" once a query is searched.
    status_box = (left + 130, bottom + 90, left + 550, bottom + 170)
    path = ctx.artifact(f"keystroke-{index}.mp4")
    with Recording(device, path, limit=15):
        time.sleep(1.2)
        ui.type(query)
        ui.wait(COUNT, timeout=12)
        time.sleep(0.5)
    hint = frame_stats(path, hint_box)
    rows = frame_stats(path, row_box)
    status = frame_stats(path, status_box)
    t_key = _first_change(hint, 0.0, lambda row: row[1], 3.0)
    if t_key is None:
        raise Failure(f"The first typed character of {query!r} never appeared in the film")
    t_row = next((row[0] for row in rows if row[0] >= t_key and row[3] < 120), None)
    if t_row is None:
        raise Failure(f"No result row for {query!r} appeared in the film")
    t_status = _first_change(status, t_key, lambda row: row[1], 2.0)
    result = {"query": query, "first_char_s": t_key, "first_row_s": t_row,
              "first_char_to_first_row_ms": round((t_row - t_key) * 1000),
              "searching_shown_ms": round((t_row - t_status) * 1000) if t_status and t_status < t_row else None,
              "film": os.path.basename(path)}
    ui.tap(literal(CLEAR_SEARCH))
    ui.wait_for(lambda s: app.search_text(s) == "", "an empty field", 10)
    return result


@scenario("search.first_result_latency", "search", "Film: time from the first typed character to the first result row")
def first_result_latency(ctx):
    """Measures, does not judge. `adb input text` types about one character per 0.2-0.3 s, like a quick
    typist, so the figure includes typing the rest of the word. One letter never searches (two are needed).
    A hang guard fails only past 10 seconds."""
    ctx.app.open_search()
    results = [_film_query(ctx, query, index) for index, query in enumerate(("museo", "farmacia"))]
    ctx.write_json("latency.json", results)
    for result in results:
        ctx.metric(f"{result['query']}_first_char_to_row_ms", result["first_char_to_first_row_ms"])
        if result["searching_shown_ms"] is not None:
            ctx.metric(f"{result['query']}_searching_shown_ms", result["searching_shown_ms"])
        ctx.check(result["first_char_to_first_row_ms"] < 10_000, f"{result['query']}: first row after {result['first_char_to_first_row_ms']} ms")


@scenario("search.submit_right_after_typing", "search", "Enter right after the last letter submits and records the whole query")
def submit_right_after_typing(ctx):
    ui, app, device = ctx.ui, ctx.app, ctx.device
    app.open_search()
    # Letters and Enter from one shell command: Enter follows the last letter by a few milliseconds.
    ui.actions += 1
    device.shell("input text 'piazza%scastello' && input keyevent KEYCODE_ENTER", timeout=30)
    ui.wait(CASTELLO[1], timeout=25)
    ctx.check(app.search_text() == CASTELLO[0], f"Field shows {app.search_text()!r}")
    ui.tap(literal(CLEAR_SEARCH))
    ui.wait(literal("Recenti"), timeout=15)
    entry = ui.wait(r"Ricerca recente, .*", timeout=10)
    ctx.check(entry.label == f"Ricerca recente, {CASTELLO[0]}",
              f"The submitted query was recorded as {entry.label.split(', ', 1)[1]!r}, not {CASTELLO[0]!r}")
