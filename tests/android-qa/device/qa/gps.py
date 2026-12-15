"""Simulated positions through the emulator console: single fixes, NMEA with speed and course,
a background feeder that holds a position, and polyline playback at a chosen speed."""

import math
import threading
import time
from datetime import datetime, timezone

EARTH_RADIUS = 6371000.0
KNOTS_PER_MPS = 1.943844


def checksum(body):
    value = 0
    for char in body:
        value ^= ord(char)
    return f"{value:02X}"


def sentence(body):
    return f"${body}*{checksum(body)}"


def _dm(value, positive, negative, degree_digits):
    hemisphere = positive if value >= 0 else negative
    value = abs(value)
    degrees = int(value)
    minutes = (value - degrees) * 60
    return f"{degrees:0{degree_digits}d}{minutes:07.4f}", hemisphere


def nmea_pair(lat, lon, speed_mps=0.0, course=0.0, altitude=240.0, when=None):
    """GPGGA (position, fix quality) and GPRMC (speed in knots, course over ground) for one instant."""
    when = when or datetime.now(timezone.utc)
    clock = when.strftime("%H%M%S.") + f"{when.microsecond // 10000:02d}"
    lat_text, ns = _dm(lat, "N", "S", 2)
    lon_text, ew = _dm(lon, "E", "W", 3)
    gga = sentence(f"GPGGA,{clock},{lat_text},{ns},{lon_text},{ew},1,08,0.9,{altitude:.1f},M,48.0,M,,")
    rmc = sentence(f"GPRMC,{clock},A,{lat_text},{ns},{lon_text},{ew},{speed_mps * KNOTS_PER_MPS:.2f},{course % 360:.1f},"
                   f"{when.strftime('%d%m%y')},,,A")
    return gga, rmc


def distance(a, b):
    lat1, lon1, lat2, lon2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * EARTH_RADIUS * math.asin(math.sqrt(h))


def bearing(a, b):
    lat1, lon1, lat2, lon2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    y = math.sin(lon2 - lon1) * math.cos(lat2)
    x = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(lon2 - lon1)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def along(points, travelled):
    """The (lat, lon, course) at a distance along a polyline of (lat, lon) points."""
    for a, b in zip(points, points[1:]):
        step = distance(a, b)
        if travelled <= step and step > 0:
            f = travelled / step
            return a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, bearing(a, b)
        travelled -= step
    last = points[-1]
    return last[0], last[1], bearing(points[-2], points[-1]) if len(points) > 1 else 0.0


class Gps:
    def __init__(self, device):
        self.adb = device.adb
        self._thread = None
        self._stop = threading.Event()
        self.sent = 0
        self.last = None

    def fix(self, lat, lon, altitude=None):
        args = ["geo", "fix", f"{lon:.6f}", f"{lat:.6f}"]
        if altitude is not None:
            args.append(f"{altitude:.1f}")
        self.adb.emu(*args, timeout=15)
        self.sent += 1
        self.last = (lat, lon)

    def nmea(self, lat, lon, speed_mps=0.0, course=0.0):
        for line in nmea_pair(lat, lon, speed_mps, course):
            self.adb.emu("geo", "nmea", line, timeout=15)
        self.sent += 1
        self.last = (lat, lon)

    # ---------------------------------------------------------- background
    def _run(self, step):
        while not self._stop.is_set():
            try:
                step()
            except Exception:  # a transient console error must not end the feed
                pass
            self._stop.wait(self._interval)

    def _start(self, step, interval):
        self.stop()
        self._stop = threading.Event()
        self._interval = interval
        self._thread = threading.Thread(target=self._run, args=(step,), daemon=True)
        self._thread.start()

    def hold(self, lat, lon, interval=2.0):
        """Keep reporting the same position, as a receiver does while standing still."""
        self.fix(lat, lon)
        self._start(lambda: self.fix(lat, lon), interval)

    def play(self, points, speed_mps, interval=1.0, loop=False):
        """Move along points at speed_mps with NMEA speed and course, once per interval."""
        total = sum(distance(a, b) for a, b in zip(points, points[1:]))
        started = time.monotonic()

        def step():
            travelled = (time.monotonic() - started) * speed_mps
            if loop and total > 0:
                travelled %= total
            lat, lon, course = along(points, min(travelled, total))
            self.nmea(lat, lon, speed_mps if travelled < total else 0.0, course)

        self._start(step, interval)
        return total / speed_mps if speed_mps > 0 else 0

    def stop(self):
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=5)
        self._thread = None
