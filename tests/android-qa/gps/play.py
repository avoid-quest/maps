#!/usr/bin/env python3
"""Real-time GNSS trace player for a disposable Android emulator.

Feeds a trace from generate.ts at its own 1 Hz timing, skipping the dropouts and the tunnel gap.

Two transports, because neither carries every field:

* ``nmea`` (default): ``$GPGGA`` + ``$GPRMC`` through the emulator console. The goldfish GNSS HAL turns
  each RMC into a GPS fix with speed and course but always reports 5 m horizontal accuracy, 0.5 m/s
  speed accuracy and 30 degrees course accuracy: multipath jumps arrive looking precise, the hardest
  case for a filter that trusts accuracy. The HAL parses ``hhmmss`` without decimals and needs the
  magnetic variation fields, so both are always written.
* ``provider``: ``cmd location providers set-test-provider-location gps`` with the trace accuracy and
  no speed or course (the AOSP shell command has no such options), exercising the estimated-motion path.

Usage:
  play.py TRACE.json [--serial emulator-5600] [--via nmea|provider] [--hold SECONDS] [--speed 1.0]

The player first holds the stationary start fix for ``--hold`` seconds (or until the file named by
``--go`` exists), then plays the moving trace. Progress lines go to stderr as JSON.
Synthetic emulator input only: never evidence of physical-device behaviour.
"""

import argparse
import datetime
import json
import math
import os
import socket
import subprocess
import sys
import time

KNOTS = 1 / 0.514444
MINIMUM_SPACING = 1.012
ADB = os.environ.get("ADB", "adb")


def checksum(sentence):
    value = 0
    for char in sentence:
        value ^= ord(char)
    return f"{value:02X}"


def degrees_minutes(value, latitude):
    magnitude = abs(value)
    whole = int(magnitude)
    minutes = (magnitude - whole) * 60
    if latitude:
        return f"{whole:02d}{minutes:08.5f}", "N" if value >= 0 else "S"
    return f"{whole:03d}{minutes:08.5f}", "E" if value >= 0 else "W"


def sentences(latitude, longitude, speed, course, satellites=8, hdop=1.0, now=None):
    now = now or datetime.datetime.now(datetime.timezone.utc)
    clock = now.strftime("%H%M%S")
    date = now.strftime("%d%m%y")
    lat, ns = degrees_minutes(latitude, True)
    lon, ew = degrees_minutes(longitude, False)
    gga = f"GPGGA,{clock},{lat},{ns},{lon},{ew},1,{satellites:02d},{hdop:.1f},240.0,M,48.0,M,,"
    rmc = f"GPRMC,{clock},A,{lat},{ns},{lon},{ew},{speed * KNOTS:.2f},{course % 360:.1f},{date},0.0,E,A"
    return [f"${body}*{checksum(body)}" for body in (gga, rmc)]


class Console:
    """Authenticated emulator console (the same channel as ``adb emu``) kept open for 1 Hz writes."""

    def __init__(self, serial):
        port = int(serial.rsplit("-", 1)[1])
        token = open(os.path.expanduser("~/.emulator_console_auth_token")).read().strip()
        self.socket = socket.create_connection(("127.0.0.1", port), timeout=5)
        self.stream = self.socket.makefile("rwb")
        self.read()
        self.command(f"auth {token}")

    def read(self):
        lines = []
        while True:
            line = self.stream.readline().decode("utf-8", "replace").rstrip()
            if not line and self.stream.closed:
                raise RuntimeError("emulator console closed")
            lines.append(line)
            if line.startswith("OK") or line.startswith("KO"):
                if line.startswith("KO"):
                    raise RuntimeError(" | ".join(lines))
                return lines

    def command(self, text):
        self.stream.write((text + "\n").encode())
        self.stream.flush()
        return self.read()

    def close(self):
        try:
            self.socket.close()
        except OSError:
            pass


class NmeaTransport:
    def __init__(self, serial):
        self.console = Console(serial)

    def send(self, fix, hdop=1.0):
        for sentence in sentences(fix["latitude"], fix["longitude"], fix.get("speed", 0), fix.get("course", 0), hdop=hdop):
            self.console.command(f"geo nmea {sentence}")

    def close(self):
        self.console.close()


class ProviderTransport:
    """Replaces the emulator GPS with a test provider for the duration of the run."""

    def __init__(self, serial):
        self.serial = serial
        self.adb("shell", "appops", "set", "com.android.shell", "android:mock_location", "allow")
        self.adb("shell", "cmd", "location", "providers", "add-test-provider", "gps", "--requiresSatellite",
                 "--supportsAltitude", "--supportsSpeed", "--supportsBearing")
        self.adb("shell", "cmd", "location", "providers", "set-test-provider-enabled", "gps", "true")

    def adb(self, *args):
        return subprocess.run([ADB, "-s", self.serial, *args], capture_output=True, text=True, timeout=10, check=False)

    def send(self, fix, hdop=1.0):
        self.adb("shell", "cmd", "location", "providers", "set-test-provider-location", "gps",
                 "--location", f"{fix['latitude']:.7f},{fix['longitude']:.7f}", "--accuracy", f"{fix['accuracy']:.1f}")

    def close(self):
        self.adb("shell", "cmd", "location", "providers", "remove-test-provider", "gps")


class NetworkInterference:
    """A Wi-Fi/cell style ``network`` test provider between GPS fixes: 20-40 m off, slowly drifting.

    Devices that offer a network location provider deliver such fixes alongside GPS; this reproduces
    the mix on the emulator, which has none. Create it before guidance starts (the app registers the
    providers present at start). Deterministic per seed.
    """

    def __init__(self, serial, seed=7):
        import random
        self.serial = serial
        self.random = random.Random(seed)
        self.bias = [self.random.gauss(0, 18), self.random.gauss(0, 18)]
        self.adb("shell", "appops", "set", "com.android.shell", "android:mock_location", "allow")
        self.adb("shell", "cmd", "location", "providers", "add-test-provider", "network", "--requiresNetwork")
        self.adb("shell", "cmd", "location", "providers", "set-test-provider-enabled", "network", "true")

    def adb(self, *args):
        return subprocess.run([ADB, "-s", self.serial, *args], capture_output=True, text=True, timeout=10, check=False)

    def send(self, fix):
        truth = fix.get("truth", fix)
        # A slow walk around 20-40 m of offset plus a few metres of noise per fix.
        for axis in (0, 1):
            self.bias[axis] = 0.97 * self.bias[axis] + self.random.gauss(0, 4)
            if abs(self.bias[axis]) < 12:
                self.bias[axis] += 6 if self.bias[axis] >= 0 else -6
        east = self.bias[0] + self.random.gauss(0, 4)
        north = self.bias[1] + self.random.gauss(0, 4)
        latitude = truth["latitude"] + north / 111_195.0
        longitude = truth["longitude"] + east / (111_195.0 * math.cos(math.radians(truth["latitude"])))
        accuracy = min(45.0, max(20.0, math.hypot(east, north) * self.random.uniform(0.7, 1.1)))
        self.adb("shell", "cmd", "location", "providers", "set-test-provider-location", "network",
                 "--location", f"{latitude:.7f},{longitude:.7f}", "--accuracy", f"{accuracy:.1f}")

    def close(self):
        self.adb("shell", "cmd", "location", "providers", "remove-test-provider", "network")


def transport(serial, via):
    return NmeaTransport(serial) if via == "nmea" else ProviderTransport(serial)


def log(**fields):
    sys.stderr.write(json.dumps({"wall": round(time.time(), 3), **fields}) + "\n")
    sys.stderr.flush()


def hold(feed, trace, seconds=None, go=None, should_stop=lambda: False):
    """Stationary start fixes (a parked car or a person at the door) until released."""
    start = time.monotonic()
    fix = {**trace["hold"], "speed": 0.0, "course": 0.0}
    while not should_stop():
        if seconds is not None and time.monotonic() - start >= seconds:
            return
        if go and os.path.exists(go):
            return
        feed.send(fix)
        time.sleep(MINIMUM_SPACING)


def play(feed, trace, speed=1.0, should_stop=lambda: False, on_fix=None):
    """Plays the moving part at the trace's own timing; returns the number of fixes delivered."""
    start = time.monotonic()
    sent = 0
    last = -1.0
    for fix in trace["fixes"]:
        # The goldfish HAL drops a fix arriving less than its 1000 ms interval after the previous
        # one; a few milliseconds of spacing keeps every 1 Hz fix (about 1% slower than real time).
        due = max(start + fix["t"] / speed, last + MINIMUM_SPACING)
        while time.monotonic() < due:
            if should_stop():
                return sent
            time.sleep(min(0.05, max(0.0, due - time.monotonic())))
        hdop = 1.0 + fix["accuracy"] / 5
        last = time.monotonic()
        feed.send(fix, hdop=hdop)
        sent += 1
        if on_fix:
            on_fix(fix)
    return sent


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("trace")
    parser.add_argument("--serial", default=os.environ.get("SERIAL", "emulator-5600"))
    parser.add_argument("--via", choices=["nmea", "provider"], default="nmea")
    parser.add_argument("--hold", type=float, default=0.0, help="seconds of stationary start fixes")
    parser.add_argument("--go", help="hold until this file exists")
    parser.add_argument("--speed", type=float, default=1.0)
    args = parser.parse_args()
    if not args.serial.startswith("emulator-"):
        sys.exit("Refusing a non-emulator serial")
    with open(args.trace) as handle:
        trace = json.load(handle)
    feed = transport(args.serial, args.via)
    try:
        if args.hold or args.go:
            log(event="hold", seconds=args.hold, go=args.go)
            hold(feed, trace, args.hold or None, args.go)
        log(event="play", mode=trace["mode"], seed=trace["seed"], fixes=len(trace["fixes"]))
        sent = play(feed, trace, args.speed, on_fix=lambda fix: log(event="fix", t=fix["t"]))
        log(event="done", sent=sent)
    finally:
        feed.close()


if __name__ == "__main__":
    main()
