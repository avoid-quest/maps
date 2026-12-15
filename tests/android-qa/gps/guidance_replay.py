#!/usr/bin/env python3
"""Drive road guidance on a disposable emulator while replaying a synthetic GNSS trace.

  bun tests/android-qa/gps/generate.ts car 1 > /tmp/car-1.json
  python3 -B tests/android-qa/gps/guidance_replay.py /tmp/car-1.json --out /tmp/run-car-1 [--via nmea] [--film]

Steps: hold the stationary start fix, open the trace destination as a geo: link, plan with the
trace mode, press Avvia, wait for active guidance, then play the moving trace in real time while
capturing logcat (``AvoidNav`` codes and, in QA builds made with AVOID_MAPS_GUIDANCE_TRACE=1, the
``[guidance-trace]`` rows), sparse accessibility dumps, screenshots and optional screen recordings.
Finally it holds the arrival point, records the end state and stops guidance with its own controls.
``analyze.py`` turns the output directory into jitter metrics.

Requires an emulator (start it with ``-no-passive-gps`` so the console's NMEA is the only GPS source)
and the app installed. Prefer the QA build (``AVOID_MAPS_GUIDANCE_TRACE=1 bun run build:android:qa``)
with the mock running (``bun run qa:mock``): the mock answers the trace's route request with the
recorded public route, so no public router is contacted. The driver grants precise location and
notifications. Refuses physical devices. Emulator replays of synthetic traces are not
physical-device validation.
"""

import argparse
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.request
import xml.etree.ElementTree as ET

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import play  # noqa: E402

PACKAGE = "quest.avoid.maps"
ADB = os.environ.get("ADB", "adb")
MODE_LABEL = {"car": "Auto", "bicycle": "Bici", "walk": "A piedi"}
STOP = "Interrompi navigazione"
CLOSE = "Chiudi navigazione"


class Device:
    def __init__(self, serial):
        if not serial.startswith("emulator-"):
            sys.exit("Refusing a non-emulator serial")
        self.serial = serial

    def adb(self, *args, binary=False, timeout=30, check=False):
        result = subprocess.run([ADB, "-s", self.serial, *map(str, args)], capture_output=True, timeout=timeout, check=check)
        return result.stdout if binary else result.stdout.decode("utf-8", "replace").strip()

    def nodes(self):
        for _ in range(4):
            out = self.adb("exec-out", "uiautomator", "dump", "--compressed", "/dev/tty")
            match = re.search(r"<hierarchy\b.*?</hierarchy>", out, re.S)
            if match:
                break
            time.sleep(0.3)
        else:
            return []
        result = []
        for element in ET.fromstring(match.group()).iter("node"):
            if element.get("package") != PACKAGE:
                continue
            bounds = tuple(map(int, re.findall(r"-?\d+", element.get("bounds", ""))))
            label = element.get("content-desc") or element.get("text") or ""
            if len(bounds) == 4 and bounds[2] > bounds[0] and bounds[3] > bounds[1] and label:
                result.append({"label": label, "bounds": bounds, "clickable": element.get("clickable") == "true"})
        return result

    def find(self, pattern, nodes=None):
        rx = re.compile(pattern, re.S)
        return [n for n in (nodes if nodes is not None else self.nodes()) if rx.search(n["label"])]

    def tap(self, pattern, clickable=True):
        hits = [n for n in self.find(pattern) if n["clickable"] or not clickable]
        if not hits:
            raise RuntimeError(f"not found: {pattern}")
        left, top, right, bottom = hits[0]["bounds"]
        self.adb("shell", "input", "tap", (left + right) // 2, (top + bottom) // 2)

    def wait(self, pattern, seconds=30, clickable=False):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            hits = [n for n in self.find(pattern) if n["clickable"] or not clickable]
            if hits:
                return hits[0]
            time.sleep(0.5)
        raise RuntimeError(f"timeout waiting for {pattern}")

    def shot(self, path):
        with open(path, "wb") as handle:
            handle.write(self.adb("exec-out", "screencap", "-p", binary=True))


class Feeder(threading.Thread):
    """Holds the start fix until released, then plays the trace, then holds the arrival point."""

    def __init__(self, transport, trace, events, network=None):
        super().__init__(daemon=True)
        self.transport, self.trace, self.events, self.network = transport, trace, events, network
        self.release = threading.Event()
        self.stopping = threading.Event()
        self.finished = threading.Event()

    def run(self):
        play.hold(self.transport, self.trace, should_stop=lambda: self.release.is_set() or self.stopping.is_set())
        if self.stopping.is_set():
            return
        self.events.append({"event": "play", "wall": time.time()})
        def delivered(fix):
            self.events.append({"event": "fix", "t": fix["t"], "wall": time.time()})
            if self.network:
                # Half a second after each GPS fix, as an independent provider would report.
                threading.Timer(0.5, self.network.send, args=(fix,)).start()
        play.play(self.transport, self.trace, should_stop=self.stopping.is_set, on_fix=delivered)
        self.events.append({"event": "played", "wall": time.time()})
        self.finished.set()
        last = self.trace["fixes"][-1]
        end = {"hold": {"latitude": last["truth"]["latitude"], "longitude": last["truth"]["longitude"], "accuracy": 5}}
        play.hold(self.transport, end, should_stop=self.stopping.is_set)


PROFILES = {"car": "routed-car", "bicycle": "routed-bike", "walk": "routed-foot"}


def check_mock(origin, trace):
    """Refuse a mock that does not serve this trace's recorded route (an older or another session's
    mock on the same port) before resetting anything; the QA build's port is fixed at build time."""
    start, end = trace["origin"], trace["destination"]
    path = (f"/fossgis/{PROFILES[trace['mode']]}/route/v1/driving/{start['longitude']},{start['latitude']};"
            f"{end['longitude']},{end['latitude']}?steps=true&overview=full&geometries=geojson&alternatives=false")
    fixture = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "routes", f"{trace['mode']}.json")))
    try:
        answer = json.loads(urllib.request.urlopen(origin + path, timeout=5).read())
        recorded = len(answer["routes"][0]["legs"][0]["steps"]) == len(fixture["routes"][0]["legs"][0]["steps"])
    except (OSError, ValueError, KeyError, IndexError):
        sys.exit(f"The QA build needs this checkout's mock at {origin}: run `bun run qa:mock --port <port>` first")
    if not recorded:
        sys.exit(f"The mock at {origin} does not serve the recorded GPS routes: another mock may hold that port")
    urllib.request.urlopen(urllib.request.Request(f"{origin}/__reset", method="POST"), timeout=5).read()


def start_guidance(device, trace):
    device.adb("shell", "am", "force-stop", PACKAGE)
    device.adb("shell", "pm", "grant", PACKAGE, "android.permission.ACCESS_FINE_LOCATION")
    device.adb("shell", "pm", "grant", PACKAGE, "android.permission.POST_NOTIFICATIONS")
    # Open the app first: a warm geo: link reliably lands on its pin.
    device.adb("shell", "monkey", "-p", PACKAGE, "-c", "android.intent.category.LAUNCHER", "1")
    device.wait(f"^Cerca luoghi|{STOP}|{CLOSE}", 40)
    # A session left by an interrupted run: stop or close it with the app's own controls.
    for _ in range(3):
        if device.find(STOP):
            device.tap(STOP)
            time.sleep(1.5)
            if device.find(r"(?i)^interrompi$"):
                device.tap(r"(?i)^interrompi$")
        elif device.find(CLOSE):
            device.tap(CLOSE)
        else:
            break
        time.sleep(1.5)
    device.wait("^Cerca luoghi", 20)
    time.sleep(2)
    destination = trace["destination"]
    uri = f"geo:{destination['latitude']:.6f},{destination['longitude']:.6f}"
    device.adb("shell", "am", "start", "-W", "-a", "android.intent.action.VIEW", "-c", "android.intent.category.BROWSABLE",
               "-p", PACKAGE, "-d", uri)
    if device.find(CLOSE):
        device.tap(CLOSE)
    device.wait("^Indicazioni$", 30, clickable=True)
    device.tap("^Indicazioni$")
    device.wait(f"^{MODE_LABEL[trace['mode']]}$", 20, clickable=True)
    device.tap(f"^{MODE_LABEL[trace['mode']]}$")
    time.sleep(1.0)
    device.wait("^Avvia$", 40, clickable=True)
    time.sleep(1.5)
    device.tap("^Avvia$")
    device.wait(STOP, 40)
    # Routed and guiding: a countdown, or a walking departure or position notice before the first one.
    device.wait("^Tra .+|Arrivo stimato|Controlla la direzione|Verifica la posizione|Posizione incerta", 60)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("trace")
    parser.add_argument("--out", required=True)
    parser.add_argument("--serial", default=os.environ.get("SERIAL", "emulator-5600"))
    parser.add_argument("--via", choices=["nmea", "provider"], default="nmea")
    parser.add_argument("--film", action="store_true", help="screen-record the first three minutes")
    parser.add_argument("--network", action="store_true", help="add coarse network-provider fixes between GPS fixes")
    parser.add_argument("--settle", type=float, default=6.0, help="seconds of stationary guidance before moving")
    parser.add_argument("--package", help="app package (default: the QA build when installed)")
    parser.add_argument("--mock", default="http://127.0.0.1:8787", help="QA mock origin, reset before a QA-build run")
    args = parser.parse_args()
    device = Device(args.serial)
    global PACKAGE
    installed = device.adb("shell", "pm", "list", "packages", "quest.avoid.maps")
    PACKAGE = args.package or ("quest.avoid.maps.qa" if "package:quest.avoid.maps.qa" in installed.split() else "quest.avoid.maps")

    if device.adb("shell", "getprop", "ro.kernel.qemu") != "1" and device.adb("shell", "getprop", "ro.boot.qemu") != "1":
        sys.exit("An Android emulator is required")
    with open(args.trace) as handle:
        trace = json.load(handle)
    if PACKAGE.endswith(".qa"):
        check_mock(args.mock, trace)
    os.makedirs(args.out, exist_ok=True)
    with open(os.path.join(args.out, "trace.json"), "w") as handle:
        json.dump(trace, handle)
    events = []
    transport = play.transport(args.serial, args.via)
    network = play.NetworkInterference(args.serial) if args.network else None
    feeder = Feeder(transport, trace, events, network)
    logcat = None
    film = None
    try:
        feeder.start()
        time.sleep(3)
        start_guidance(device, trace)
        device.adb("logcat", "-c")
        logcat = subprocess.Popen([ADB, "-s", args.serial, "logcat", "-v", "epoch", "ReactNativeJS:I", "AvoidNav:I", "*:S"],
                                  stdout=open(os.path.join(args.out, "logcat.txt"), "w"), stderr=subprocess.DEVNULL)
        if args.film:
            film = subprocess.Popen([ADB, "-s", args.serial, "shell", "screenrecord", "--time-limit", "180", "--bit-rate", "6000000", "/sdcard/guidance.mp4"])
        events.append({"event": "guidance", "wall": time.time()})
        device.shot(os.path.join(args.out, "start.png"))
        time.sleep(args.settle)
        feeder.release.set()
        ui = open(os.path.join(args.out, "ui.jsonl"), "w")
        shots = 0
        while not feeder.finished.is_set():
            time.sleep(4)
            labels = [n["label"] for n in device.nodes() if re.search(r"^Tra |Arrivo|Guida|Ricalcolo|Fuori|Posizione|Verifica|Segnale|Precisione", n["label"])]
            ui.write(json.dumps({"wall": time.time(), "labels": labels}) + "\n")
            ui.flush()
            if shots < 40 and int(time.time()) % 20 < 4:
                device.shot(os.path.join(args.out, f"moving-{shots:02d}.png"))
                shots += 1
        time.sleep(10)
        device.shot(os.path.join(args.out, "end.png"))
        ui.write(json.dumps({"wall": time.time(), "labels": [n["label"] for n in device.nodes()][:40]}) + "\n")
        ui.close()
    finally:
        events.append({"event": "end", "wall": time.time()})
        with open(os.path.join(args.out, "events.json"), "w") as handle:
            json.dump(events, handle)
        if film:
            film.wait(timeout=200) if film.poll() is None and time.time() - events[0]["wall"] > 170 else film.terminate()
            time.sleep(2)
            device.adb("pull", "/sdcard/guidance.mp4", os.path.join(args.out, "film.mp4"), timeout=120)
        if logcat:
            logcat.terminate()
        try:
            if device.find(STOP):
                device.tap(STOP)
                time.sleep(1)
                if device.find(r"(?i)^interrompi$"):
                    device.tap(r"(?i)^interrompi$")
            elif device.find(CLOSE):
                device.tap(CLOSE)
        except RuntimeError:
            pass
        feeder.stopping.set()
        feeder.join(timeout=5)
        transport.close()
        if network:
            network.close()


if __name__ == "__main__":
    main()
