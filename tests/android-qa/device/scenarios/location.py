"""Location: the planner origin under each permission and device state, the permission dialog, revocation."""

import time

from qa.app import DIRECTIONS, LOCATE, LOCATING, MUSEO, NIZZA, OVERVIEW, ROAD_SUMMARY, USE_POSITION_ORIGIN
from qa.checks import middle, position_dot_near
from qa.errors import Failure
from qa.scenario import PORTA_NUOVA, scenario
from qa.ui import literal
from qa.waits import poll, stays

NOT_AUTHORIZED = "Posizione non autorizzata. Puoi comunque cercare sulla mappa."
DISABLED = "Posizione disattivata nelle impostazioni Android. Attivala e riprova."
IMPRECISE = "Posizione imprecisa. Scegli la partenza sulla mappa o cercala."
NO_RECENT = r"(?:GPS attivo, ma non|Non) è arrivata una posizione recente\..*"
ANY_LOCATION_MESSAGE = r"(?:Posizione |Nessun servizio di posizione|GPS attivo|Non è arrivata).*"
DIALOG_ONCE = "com.android.permissioncontroller:id/permission_allow_one_time_button"
DIALOG_WHILE = "com.android.permissioncontroller:id/permission_allow_foreground_only_button"


def _open_directions(ctx):
    ctx.app.open_place(*MUSEO)
    ctx.ui.tap(literal(DIRECTIONS))
    ctx.ui.wait(r"Destinazione: Museo Egizio\. .*", timeout=15)


def _manual_origin_offered(ctx, timeout=20):
    ctx.ui.wait_all(r"Partenza: Tocca la mappa\. .*", literal("Cerca partenza"), timeout=timeout)


@scenario("location.origin_precise", "location", "Precise permission with a fix: the planner starts from La tua posizione",
          permission="precise", gps=PORTA_NUOVA)
def origin_precise(ctx):
    ui, app, mock = ctx.ui, ctx.app, ctx.mock
    _open_directions(ctx)
    ui.wait(r"Partenza: La tua posizione\. .*", timeout=45)
    pattern, node = app.wait_route(30)
    if pattern != ROAD_SUMMARY:
        raise Failure(f"No route from the device position: {node.label!r}")
    ctx.check(ui.find(literal("Avvia"), clickable=True), "Avvia missing for a device origin")
    entries = mock.requests("osrm")
    ctx.check(any(entry["path"].startswith("/routed-foot/route/v1/driving/7.677") for entry in entries),
              "The route did not start from the simulated position")


def _permission_dialog(screen):
    return [n for n in screen.nodes if n.resource_id.startswith("com.android.permissioncontroller:id/permission_")]


def _dialog_button(screen, *suffixes):
    return next((n for n in _permission_dialog(screen) if any(n.resource_id.endswith(s) for s in suffixes)), None)


@scenario("location.origin_approximate", "location",
          "Approximate grant: Directions falls back to a manual origin; the explicit origin asks for precision, then says imprecise at once",
          permission="approximate", gps=PORTA_NUOVA)
def origin_approximate(ctx):
    ui, mock = ctx.ui, ctx.mock
    _open_directions(ctx)
    _manual_origin_offered(ctx)
    ctx.check(not _permission_dialog(ui.last), "The automatic Directions origin asked for a permission")
    stays(lambda: not ui.find(r"Partenza: La tua posizione\. .*") and not _permission_dialog(ui.last),
          "no device origin and no prompt from the automatic Directions origin", 4)
    mock.assert_not_called("osrm", why="without a usable origin")
    ui.tap(literal(USE_POSITION_ORIGIN))
    started = time.monotonic()
    # Expected (docs/development/ux.md): a task that needs precision asks Android for it, or says the
    # position is imprecise. Neither may wait out the 30 s acquisition.
    screen = ui.wait_for(lambda s: _permission_dialog(s) or s.find(literal(IMPRECISE)), "Android's precision dialog or the imprecise message", 15)
    asked = bool(_permission_dialog(screen))
    ctx.metric("asked_for_precision", asked)
    if asked:
        ui.tap(_dialog_button(screen, "permission_deny_button", "permission_deny_and_dont_ask_again_button"))
    ui.wait(literal(IMPRECISE), timeout=10)
    ctx.metric("seconds_to_imprecise_message", round(time.monotonic() - started, 1))
    ui.assert_present(literal("Impostazioni Android"), "No shortcut to the app's Android settings beside the message")
    ui.wait_for(lambda s: s.find(r"Partenza: Tocca la mappa\. .*") and s.find(literal("Cerca partenza"))
                and not s.find(r"Partenza: La tua posizione\. .*"), "a manual origin", 15)
    ctx.check(ctx.device.permission_state() == "approximate", "Refusing the upgrade changed the grant")
    mock.assert_not_called("osrm", why="from an approximate position")


@scenario("location.origin_approximate_upgrade", "location",
          "Approximate grant: accepting Android's precise-location upgrade starts the route from La tua posizione",
          permission="approximate", gps=PORTA_NUOVA)
def origin_approximate_upgrade(ctx):
    ui, app, device = ctx.ui, ctx.app, ctx.device
    _open_directions(ctx)
    _manual_origin_offered(ctx)
    ui.tap(literal(USE_POSITION_ORIGIN))
    screen = ui.wait_for(_permission_dialog, "Android's precise-location dialog", 15)
    ui.tap(_dialog_button(screen, "permission_allow_foreground_only_button", "permission_allow_one_time_button"))
    ui.wait(r"Partenza: La tua posizione\. .*", timeout=45)
    pattern, node = app.wait_route(30)
    if pattern != ROAD_SUMMARY:
        raise Failure(f"No route after the upgrade: {node.label!r}")
    ctx.check(device.permission_state() == "precise", f"Permission after the upgrade: {device.permission_state()}")


@scenario("location.origin_denied", "location", "Denied permission: the planner asks for an origin and explains Usa la mia posizione")
def origin_denied(ctx):
    ui, app = ctx.ui, ctx.app
    _open_directions(ctx)
    _manual_origin_offered(ctx)
    ui.tap(literal(USE_POSITION_ORIGIN))
    ui.wait(literal(NOT_AUTHORIZED), timeout=20)
    app.choose_origin(*NIZZA)
    pattern, node = app.wait_route(30)
    if pattern != ROAD_SUMMARY:
        raise Failure(f"No route from a searched origin: {node.label!r}")


@scenario("location.origin_location_off", "location", "Device location off: Locate and the planner name the Android setting",
          permission="precise", location=False, gps=PORTA_NUOVA)
def origin_location_off(ctx):
    ui, app = ctx.ui, ctx.app
    ui.tap(literal(LOCATE))
    ui.wait(literal(DISABLED), timeout=30)
    ui.tap(literal("Chiudi avviso"))
    ui.wait_gone(literal(DISABLED), timeout=10)
    _open_directions(ctx)
    _manual_origin_offered(ctx, timeout=45)
    ui.assert_absent(r"Partenza: La tua posizione\. .*", "A device origin without device location")
    app.choose_origin(*NIZZA)
    app.wait_route(30)


@scenario("location.origin_no_fix_timeout", "location", "Precise permission without any fix: acquisition ends with a retryable message",
          permission="precise", gps="silent", timeout=600)
def origin_no_fix(ctx):
    ui, app = ctx.ui, ctx.app
    # An authorized launch starts acquiring at once; with silent providers it can only time out.
    ui.wait(literal(LOCATING), timeout=20)
    node = ui.wait(NO_RECENT, timeout=75)
    ctx.metric("message", node.label[:70])
    ui.wait(literal(LOCATE), timeout=15)
    ui.assert_reachable(ui.find(literal(LOCATE)), "Locate after the failure")
    ui.tap(literal("Chiudi avviso"))
    _open_directions(ctx)
    _manual_origin_offered(ctx, timeout=100)
    ui.assert_absent(r"Partenza: La tua posizione\. .*", "A device origin without a fix")
    app.choose_origin(*NIZZA)
    app.wait_route(30)


@scenario("location.permission_dialog_then_fix", "location", "Locate asks Android, and the fix that follows the dialog centres the map",
          permission="unasked", gps=PORTA_NUOVA)
def permission_dialog_then_fix(ctx):
    ui, app, device = ctx.ui, ctx.app, ctx.device
    ui.wait(literal(OVERVIEW))
    ui.tap(literal(LOCATE))
    screen = ui.wait_for(lambda s: any(n.resource_id in (DIALOG_ONCE, DIALOG_WHILE) for n in s.nodes),
                         "Android's location permission dialog", 20)
    button = next(n for n in screen.nodes if n.resource_id == DIALOG_WHILE)
    ui.tap(button)
    ui.wait_for(lambda s: s.find(literal(LOCATE)) and not s.find(literal(LOCATING)) and not s.find(literal(OVERVIEW)),
                "the located map", 45)
    ctx.check(device.permission_state() == "precise", f"Permission after the dialog: {device.permission_state()}")
    screen = ui.dump()
    ui.assert_absent(ANY_LOCATION_MESSAGE, "A location error after granting")
    center = middle(app.map_free_area(screen))
    poll(lambda: position_dot_near(device, center) >= 20, "the position dot at the map centre", 20, interval=1.0)


@scenario("location.revoked_mid_session", "location", "Revoking location while the app runs: the restarted app treats it as denied",
          permission="precise", gps=PORTA_NUOVA)
def revoked_mid_session(ctx):
    ui, app, device = ctx.ui, ctx.app, ctx.device
    ui.wait_for(lambda s: s.find(literal(LOCATE)) and not s.find(literal(OVERVIEW)), "a located launch", 45)
    before = device.pid()
    device.set_permission("denied")  # Android stops the process when a runtime permission is revoked
    poll(lambda: device.pid() != before, "Android to stop the app after the revocation", 15)
    app.launch()
    ui.tap(literal(LOCATE))
    ui.wait(literal(NOT_AUTHORIZED), timeout=20)
    ui.tap(literal("Chiudi avviso"))
    _open_directions(ctx)
    _manual_origin_offered(ctx, timeout=30)
    ui.assert_absent(r"Partenza: La tua posizione\. .*", "A device origin after revocation")
