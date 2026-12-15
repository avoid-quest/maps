"""Screen films for map rendering checks. `screenrecord` captures every composed frame on the device;
ffmpeg's signalstats reports per-frame luminance of the map region, which separates a rendered map
(textured, mid-to-high luminance) from a black or blank surface."""

import os
import re
import shutil
import subprocess
import time

from .errors import Skip

DEVICE_FILE = "/sdcard/avoid-qa-film.mp4"


def ffmpeg_path():
    found = os.environ.get("FFMPEG") or shutil.which("ffmpeg") or (
        os.path.expanduser("~/.local/bin/ffmpeg") if os.path.exists(os.path.expanduser("~/.local/bin/ffmpeg")) else None)
    if not found:
        raise Skip("ffmpeg is required for film checks (set FFMPEG or put it on PATH)")
    return found


class Recording:
    def __init__(self, device, path, limit=10):
        self.device = device
        self.path = path
        self.limit = limit
        self.process = None

    def __enter__(self):
        ffmpeg_path()
        self.device.shell(f"rm -f {DEVICE_FILE}", check=False)
        self.process = self.device.adb.popen("shell", "screenrecord", "--bit-rate", "8000000", "--time-limit",
                                             str(self.limit), DEVICE_FILE, stdout=subprocess.DEVNULL,
                                             stderr=subprocess.DEVNULL)
        # screenrecord needs a moment to configure the encoder; wait until the file exists.
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if self.device.shell(f"ls {DEVICE_FILE} 2>/dev/null", check=False).strip():
                break
            time.sleep(0.1)
        time.sleep(0.4)
        return self

    def __exit__(self, *exc):
        # SIGINT lets screenrecord finalise the MP4; then wait for it to exit.
        self.device.shell("pkill -INT screenrecord", check=False)
        try:
            self.process.wait(timeout=self.limit + 10)
        except subprocess.TimeoutExpired:
            self.process.kill()
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline and self.device.shell("pidof screenrecord", check=False).strip():
            time.sleep(0.2)
        self.device.adb.run("pull", DEVICE_FILE, self.path, timeout=60)
        self.device.shell(f"rm -f {DEVICE_FILE}", check=False)
        return False


def frame_stats(path, box):
    """[(seconds, mean luminance, 10-90 percentile spread, minimum luminance)] for a (left, top, right, bottom) box.
    Frames exist only where the screen changed; a value holds until the next frame."""
    left, top, right, bottom = box
    crop = f"crop={right - left}:{bottom - top}:{left}:{top},signalstats,metadata=print:file=-"
    out = subprocess.run([ffmpeg_path(), "-hide_banner", "-loglevel", "error", "-i", path, "-vf", crop, "-an", "-f", "null", "-"],
                         capture_output=True, text=True, timeout=180).stdout
    rows, current = [], {}
    for line in out.splitlines():
        match = re.search(r"pts_time:([\d.]+)", line)
        if match:
            if current:
                rows.append(current)
            current = {"t": float(match.group(1))}
            continue
        match = re.match(r"lavfi\.signalstats\.(YAVG|YLOW|YHIGH|YMIN)=([\d.]+)", line)
        if match:
            current[match.group(1)] = float(match.group(2))
    if current:
        rows.append(current)
    return [(row["t"], row.get("YAVG", 0.0), row.get("YHIGH", 0.0) - row.get("YLOW", 0.0), row.get("YMIN", 0.0)) for row in rows]


def dark_frames(rows, after=0.0, threshold=40):
    """Frames whose map region is nearly black (mean luminance below threshold) after `after` seconds."""
    return [row for row in rows if row[0] >= after and row[1] < threshold]


def summary(rows):
    return " ".join(f"{t:.2f}:{a:.0f}/{c:.0f}" for t, a, c, _ in rows[:120])
