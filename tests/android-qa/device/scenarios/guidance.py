"""Road guidance on a recorded public car route, fed by the GPS replay tools in tests/android-qa/gps.

The mock answers the trace's route request with the recorded FOSSGIS route, so the planned route and the
simulated drive match. Fixes go through the emulator console as NMEA (speed and course included).
Synthetic emulator fixes are not physical-device evidence of reception, accuracy or background limits.
"""

import json
import os
import subprocess
import sys
import threading
import time

from qa.app import DIRECTIONS
from qa.errors import Failure
from qa.mock import REPO, bun_path
from qa.scenario import scenario
from qa.ui import literal
from qa.waits import poll, stays

sys.path.insert(0, os.path.join(REPO, "tests", "android-qa", "gps"))
import play  # noqa: E402

STOP = "Interrompi navigazione"
BANNER = r"Tra .+"
PAUSED = r"(?:Guida in pausa|Attendo la posizione|Cerca un punto all’aperto).*"
NORTH_UP = "Mappa con il nord in alto. Orienta nella direzione di marcia"
HEADING_UP = "Mappa orientata nella direzione di marcia. Metti il nord in alto"
TRACE_DIR = os.path.join(REPO, ".local", "android-qa", "traces")


def car_trace():
    """The seed-1 car trace, generated once per checkout (generate.ts is deterministic for a seed)."""
    path = os.path.join(TRACE_DIR, "car-1.json")
    if not os.path.exists(path):
        os.makedirs(TRACE_DIR, exist_ok=True)
        out = subprocess.run([bun_path(), os.path.join(REPO, "tests", "android-qa", "gps", "generate.ts"), "car", "1"],
                             cwd=REPO, capture_output=True, timeout=120, check=True).stdout
        with open(path, "wb") as handle:
            handle.write(out)
    with open(path) as handle:
        return json.load(handle)


def clean(trace):
    """The trace's ground truth as fixes: these functional checks need guidance, not the error model's
    multipath and canyon episodes (tests/android-qa/gps/analyze.py measures those)."""
    fixes = [{**fix, "latitude": fix["truth"]["latitude"], "longitude": fix["truth"]["longitude"],
              "speed": fix["truth"]["speed"], "course": fix["truth"]["course"], "accuracy": 4.0}
             for fix in trace["fixes"]]
    return {**trace, "fixes": fixes, "gaps": []}


class Drive:
    """Holds the start fix until released, then plays the trace in real time; can pause the feed."""

    def __init__(self, ctx, trace):
        self.trace = clean(trace)
        self.feed = play.transport(ctx.device.serial, "nmea")
        self.released = threading.Event()
        self.stopping = threading.Event()
        self.paused = threading.Event()
        self.thread = threading.Thread(target=self._run, daemon=True)

    def _run(self):
        try:
            play.hold(self.feed, self.trace, should_stop=lambda: self.released.is_set() or self.stopping.is_set())
            if not self.stopping.is_set():
                self._play()
        except Exception:  # noqa: BLE001 -- a closed console ends the feed; the scenario's waits report it
            pass

    def _play(self):
        """play.play's real-time schedule. While paused the car keeps driving without fixes, as through a
        tunnel: fixes due during the pause are dropped and the feed resumes at the current trace time."""
        fixes = self.trace["fixes"]
        base = time.monotonic() - fixes[0]["t"]
        last = float("-inf")
        for fix in fixes:
            due = max(base + fix["t"], last + play.MINIMUM_SPACING)
            while time.monotonic() < due:
                if self.stopping.is_set():
                    return
                time.sleep(max(0.0, min(0.05, due - time.monotonic())))
            if self.stopping.is_set():
                return
            if self.paused.is_set():
                continue
            self.feed.send(fix, hdop=1.0 + fix["accuracy"] / 5)
            last = time.monotonic()

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *exc):
        self.stopping.set()
        self.thread.join(timeout=5)
        self.feed.close()
        return False


def start_car_guidance(ctx, drive):
    ui, app, device = ctx.ui, ctx.app, ctx.device
    app.launch()
    destination = drive.trace["destination"]
    device.open_uri(f"geo:{destination['latitude']:.6f},{destination['longitude']:.6f}")
    ui.tap(ui.wait(literal(DIRECTIONS), clickable=True, timeout=40))
    ui.wait(r"Partenza: La tua posizione\. .*", timeout=45)
    app.mode("Auto")
    since = ctx.mock.mark()
    ui.tap(ui.wait(literal("Avvia"), clickable=True, timeout=45))
    ui.wait(literal(STOP), timeout=45)
    routes = ctx.mock.wait_request("osrm", since, timeout=30)
    ctx.check(any(e["path"].startswith("/routed-car/") for e in routes), "Guidance did not request a car route")


def service_running(device):
    return "ServiceRecord{" in device.shell(f"dumpsys activity services {device.package}", check=False)


def app_location_requests(device):
    """Current listeners and provider requests made for the app (not the dump's history)."""
    out = device.shell("dumpsys location", check=False)
    current = out.split("Location Providers:", 1)[-1].split("Historical Aggregate", 1)[0]
    return [line.strip() for line in current.splitlines() if device.package in line]


def guiding(ctx, timeout=90):
    """Moving guidance: the banner counts down to the next maneuver."""
    return ctx.ui.wait(BANNER, timeout=timeout)


GUIDANCE = dict(permission="precise", launch=False, timeout=600)


@scenario("guidance.car_follow_north_up_stop", "guidance",
          "Car guidance on a recorded route: countdown, north-up toggle, Interrompi releases service and GPS", **GUIDANCE)
def car_follow_north_up_stop(ctx):
    ui, device = ctx.ui, ctx.device
    with Drive(ctx, car_trace()) as drive:
        start_car_guidance(ctx, drive)
        drive.released.set()
        banner = guiding(ctx)
        ctx.metric("first_banner", banner.label[:60])
        ctx.check(service_running(device), "No foreground navigation service while guiding")
        toggle = ui.wait(literal(HEADING_UP), clickable=True, timeout=20)
        ui.assert_reachable(toggle, "north-up toggle")
        ui.tap(toggle)
        ui.wait(literal(NORTH_UP), clickable=True, timeout=10)
        guiding(ctx, 30)
        ui.tap(literal(NORTH_UP), clickable=True)
        ui.wait(literal(HEADING_UP), clickable=True, timeout=10)
        stop = ui.wait(literal(STOP), clickable=True)
        ui.assert_reachable(stop, STOP)
        ui.tap(stop)
        ui.wait_gone(literal(STOP), timeout=20)
        poll(lambda: not service_running(device), "the navigation service to stop", 20)
        poll(lambda: not app_location_requests(device), "the app's location requests to end", 20)


@scenario("guidance.background_resume", "guidance", "Guidance keeps its service in the background and resumes on the same screen",
          **GUIDANCE)
def background_resume(ctx):
    ui, app, device = ctx.ui, ctx.app, ctx.device
    with Drive(ctx, car_trace()) as drive:
        start_car_guidance(ctx, drive)
        drive.released.set()
        guiding(ctx)
        device.home()
        poll(lambda: device.foreground_package() != device.package, "the launcher in front", 10)
        stays(lambda: service_running(device), "the foreground service while in the background", 15, interval=3)
        device.launch()
        ui.wait_all(literal(STOP), BANNER, timeout=40)
        ui.tap(literal(STOP), clickable=True)
        ui.wait_gone(literal(STOP), timeout=20)


@scenario("guidance.gps_loss_recovery", "guidance", "Losing every fix pauses guidance with a reason; fixes resume it without Riprova",
          **GUIDANCE)
def gps_loss_recovery(ctx):
    ui, device = ctx.ui, ctx.device
    with Drive(ctx, car_trace()) as drive:
        start_car_guidance(ctx, drive)
        drive.released.set()
        guiding(ctx)
        drive.paused.set()  # the car drives on without fixes, as through a tunnel
        device.silence_location()  # the emulator otherwise repeats the last fix forever
        node = ui.wait(PAUSED, timeout=90)
        ctx.metric("pause_label", node.label[:60])
        ctx.check(ui.find(literal(STOP), clickable=True), "Interrompi disappeared while paused")
        device.restore_location_providers()
        drive.paused.clear()
        ui.wait(BANNER, timeout=90)
        ui.assert_absent(PAUSED, "Guidance still shows the pause after fixes resumed")
        ui.tap(literal(STOP), clickable=True)
        ui.wait_gone(literal(STOP), timeout=20)


@scenario("guidance.back_confirmation", "guidance", "Android Back during guidance asks first; Continua keeps guiding, Interrompi stops",
          **GUIDANCE)
def back_confirmation(ctx):
    ui, device = ctx.ui, ctx.device
    with Drive(ctx, car_trace()) as drive:
        start_car_guidance(ctx, drive)
        drive.released.set()
        guiding(ctx)
        ui.back()
        ui.wait(r"Interrompere la navigazione\?", timeout=15, any_package=True)
        ui.tap(ui.wait(r"(?i)continua", clickable=True, any_package=True))
        ui.wait_gone(r"Interrompere la navigazione\?", timeout=10, any_package=True)
        ui.wait_all(literal(STOP), BANNER, timeout=20)
        ctx.check(service_running(device), "Continua stopped the service")
        ui.back()
        ui.wait(r"Interrompere la navigazione\?", timeout=15, any_package=True)
        ui.tap(ui.wait(r"(?i)interrompi", clickable=True, any_package=True))
        ui.wait_gone(literal(STOP), timeout=20)
        poll(lambda: not service_running(device), "the navigation service to stop", 20)
        if ui.find(literal(STOP)):
            raise Failure("Guidance still on screen after confirming Interrompi")
