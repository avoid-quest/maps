"""Device-level controls for a disposable emulator: app lifecycle, permissions, location,
network, display and appearance settings, with a restore journal for everything changed."""

import json
import os
import re
import time

from .adb import Adb, AdbError
from .errors import Failure
from .waits import poll

PACKAGE = "quest.avoid.maps.qa"
FINE = "android.permission.ACCESS_FINE_LOCATION"
COARSE = "android.permission.ACCESS_COARSE_LOCATION"
PERMISSION_STATES = ("precise", "approximate", "denied", "unasked")
COMPACT_DISPLAY = ("720x1440", 320)


def _bounds(text):
    values = list(map(int, re.findall(r"-?\d+", text)))
    return tuple(values) if len(values) == 4 else None


class Device:
    def __init__(self, serial, package=PACKAGE, journal_dir=None):
        if not re.fullmatch(r"emulator-\d+", serial):
            raise Failure("The suite only drives emulators (serial emulator-NNNN)")
        self.serial = serial
        self.package = package
        self.adb = Adb(serial)
        self.journal = os.path.join(journal_dir, f"restore-{serial}.json") if journal_dir else None
        self._activity = None

    # ------------------------------------------------------------------ basics
    def shell(self, command, **kwargs):
        return self.adb.shell(command, **kwargs)

    def preflight(self):
        if self.shell("getprop ro.kernel.qemu").strip() != "1":
            raise Failure("Refusing a non-emulator target")
        poll(lambda: self.shell("getprop sys.boot_completed").strip() == "1", "boot completed", 120)
        self.shell("input keyevent KEYCODE_WAKEUP")
        self.shell("wm dismiss-keyguard", check=False)
        self.shell("settings put global window_animation_scale 1", check=False)

    def sdk(self):
        return int(self.shell("getprop ro.build.version.sdk").strip() or 0)

    def installed_version(self):
        out = self.shell(f"dumpsys package {self.package}")
        match = re.search(r"versionName=(\S+)", out)
        return match.group(1) if match else None

    def install(self, apk):
        if not os.path.exists(apk):
            raise Failure(f"QA APK not found: {apk}. Build it with `bun run build:android:qa`.")
        self.adb.run("install", "-r", apk, timeout=300)

    def clear_data(self):
        out = self.shell(f"pm clear {self.package}")
        if "Success" not in out:
            raise Failure(f"pm clear failed: {out.strip()[:200]}")

    def activity(self):
        if not self._activity:
            out = self.shell(f"cmd package resolve-activity --brief -c android.intent.category.LAUNCHER {self.package}")
            lines = [line.strip() for line in out.splitlines() if "/" in line]
            if not lines:
                raise Failure(f"{self.package} is not installed or has no launcher activity")
            self._activity = lines[-1]
        return self._activity

    def launch(self):
        out = self.shell(f"am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n {self.activity()}", timeout=60)
        if "Error" in out:
            raise Failure(f"Launch failed: {out.strip()[:200]}")
        return out

    def open_uri(self, uri):
        out = self.shell(f"am start -W -a android.intent.action.VIEW -d '{uri}' {self.package}", timeout=60)
        if "Error" in out:
            raise Failure(f"VIEW intent failed: {out.strip()[:200]}")
        return out

    def force_stop(self):
        self.shell(f"am force-stop {self.package}")

    def pid(self):
        return self.shell(f"pidof {self.package}", check=False).strip() or None

    def kill_in_background(self):
        """`am kill` only stops a process that is not in the foreground, as Android does under memory pressure."""
        self.shell(f"am kill {self.package}")

    def home(self):
        self.shell("input keyevent KEYCODE_HOME")

    def foreground_package(self):
        out = self.shell("dumpsys activity activities | grep -E 'topResumedActivity|mResumedActivity'", check=False)
        match = re.search(r"u0 ([\w.]+)/", out)
        return match.group(1) if match else None

    def app_task_alive(self):
        """The app still has a task in Recents (a killed background process keeps it)."""
        out = self.shell("dumpsys activity recents", check=False)
        return f"A={self.package}" in out or f"{self.package}/" in out

    # ------------------------------------------------------------- permissions
    def permission_state(self):
        out = self.shell(f"dumpsys package {self.package}")
        def granted(name):
            found = re.findall(rf"{re.escape(name)}: granted=(\w+)", out)
            return bool(found) and found[-1] == "true"
        fine, coarse = granted(FINE), granted(COARSE)
        return "precise" if fine else "approximate" if coarse else "denied"

    def set_permission(self, state):
        """precise: fine+coarse; approximate: coarse only; denied: both refused with "don't ask again"
        (Android answers requests without a dialog); unasked: both revoked, dialog shown on request.
        Revoking a granted permission makes Android kill the app's process."""
        if state not in PERMISSION_STATES:
            raise ValueError(state)
        pkg = self.package
        for perm in (FINE, COARSE):
            self.shell(f"pm clear-permission-flags {pkg} {perm} user-set user-fixed", check=False)
        if state == "precise":
            self.shell(f"pm grant {pkg} {COARSE}"); self.shell(f"pm grant {pkg} {FINE}")
        elif state == "approximate":
            self.shell(f"pm revoke {pkg} {FINE}"); self.shell(f"pm grant {pkg} {COARSE}")
            self.shell(f"pm set-permission-flags {pkg} {FINE} user-set")
        else:
            self.shell(f"pm revoke {pkg} {FINE}"); self.shell(f"pm revoke {pkg} {COARSE}")
            if state == "denied":
                for perm in (FINE, COARSE):
                    self.shell(f"pm set-permission-flags {pkg} {perm} user-set user-fixed")
        expected = "denied" if state == "unasked" else state
        if self.permission_state() != expected:
            raise Failure(f"Permission state {state} not applied")

    def grant_notifications(self):
        self.shell(f"pm grant {self.package} android.permission.POST_NOTIFICATIONS", check=False)

    # ---------------------------------------------------------------- settings
    def _setting(self, namespace, key):
        value = self.shell(f"settings get {namespace} {key}").strip()
        return None if value == "null" else value

    def _put(self, namespace, key, value):
        if value is None:
            self.shell(f"settings delete {namespace} {key}")
        else:
            self.shell(f"settings put {namespace} {key} {value}")

    def location_enabled(self):
        return self.shell("cmd location is-location-enabled").strip() == "true"

    def set_location_enabled(self, enabled):
        self._remember("location", self.location_enabled())
        self.shell(f"cmd location set-location-enabled {'true' if enabled else 'false'}")
        poll(lambda: self.location_enabled() == enabled, f"location {'on' if enabled else 'off'}", 10)

    SILENT_PROVIDERS = ("gps", "network", "fused")

    def silence_location(self):
        """Replace Android's location providers with test providers that never report, so a request
        can only time out. The emulator's GNSS otherwise repeats its last injected position forever."""
        self._remember("silent_location", False)
        self.shell("appops set com.android.shell android:mock_location allow")
        for provider in self.SILENT_PROVIDERS:
            self.shell(f"cmd location providers add-test-provider {provider}", check=False)
            self.shell(f"cmd location providers set-test-provider-enabled {provider} true", check=False)
        out = self.shell("dumpsys location | grep -E '^ +gps provider'", check=False)
        if "[mock]" not in out:
            raise Failure("Could not replace the GPS provider with a silent test provider")

    def restore_location_providers(self):
        for provider in self.SILENT_PROVIDERS:
            self.shell(f"cmd location providers remove-test-provider {provider}", check=False)

    def location_silenced(self):
        return "[mock]" in self.shell("dumpsys location | grep -E '^ +gps provider'", check=False)

    def airplane(self):
        return self._setting("global", "airplane_mode_on") == "1"

    def online(self):
        out = self.shell("dumpsys connectivity | grep -m1 'Active default network'", check=False)
        return bool(re.search(r"Active default network: \d+", out))

    def set_airplane(self, enabled, wait_online=True):
        self._remember("airplane", self.airplane())
        self.shell(f"cmd connectivity airplane-mode {'enable' if enabled else 'disable'}")
        poll(lambda: self.airplane() == enabled, "airplane mode setting", 15)
        if enabled:
            poll(lambda: not self.online(), "no default network", 20)
        elif wait_online:
            poll(lambda: self.online(), "default network after airplane mode", 45)

    def host_reachable(self, port):
        out = self.shell(f"printf 'GET /__health HTTP/1.0\\r\\n\\r\\n' | nc -w 3 10.0.2.2 {port}", check=False, timeout=15)
        return '"ok":true' in out

    def font_scale(self):
        return float(self._setting("system", "font_scale") or 1.0)

    def set_font_scale(self, scale):
        self._remember("font_scale", self._setting("system", "font_scale"))
        self._put("system", "font_scale", f"{scale:g}")
        poll(lambda: abs(self.font_scale() - scale) < 0.01, "font scale", 10)

    def display(self):
        size = self.shell("wm size")
        density = self.shell("wm density")
        override_size = re.search(r"Override size: (\d+x\d+)", size)
        override_density = re.search(r"Override density: (\d+)", density)
        return (override_size.group(1) if override_size else None,
                int(override_density.group(1)) if override_density else None)

    def screen_size(self):
        size = self.shell("wm size")
        match = re.search(r"Override size: (\d+)x(\d+)", size) or re.search(r"Physical size: (\d+)x(\d+)", size)
        return int(match.group(1)), int(match.group(2))

    def set_display(self, size=None, density=None):
        self._remember("display", list(self.display()))
        self.shell(f"wm size {size}" if size else "wm size reset")
        self.shell(f"wm density {density}" if density else "wm density reset")
        poll(lambda: self.display() == (size, density), "display size", 10)

    def night(self):
        return "yes" in self.shell("cmd uimode night")

    def set_night(self, enabled):
        self._remember("night", self.night())
        self.shell(f"cmd uimode night {'yes' if enabled else 'no'}")
        poll(lambda: self.night() == enabled, "night mode", 10)

    def show_soft_keyboard(self):
        self._remember("show_ime", self._setting("secure", "show_ime_with_hard_keyboard"))
        self._put("secure", "show_ime_with_hard_keyboard", "1")

    # ------------------------------------------------------------ window state
    def keyboard_shown(self):
        out = self.shell("dumpsys input_method | grep -m2 -E 'mInputShown|mIsInputViewShown'", check=False)
        return "mInputShown=true" in out

    def insets(self):
        """Visible status bar, navigation bar and IME frames from the window manager."""
        out = self.shell("dumpsys window | grep 'InsetsSource id='", check=False)
        frames = {}
        for line in out.splitlines():
            match = re.search(r"type=(\w+) frame=(\[[-\d]+,[-\d]+\]\[[-\d]+,[-\d]+\]).*?visible=(\w+)", line)
            if match and match.group(3) == "true" and match.group(1) not in frames:
                frames[match.group(1)] = _bounds(match.group(2))
        return frames

    def visible_window(self):
        """The region not covered by system bars or the keyboard: (left, top, right, bottom)."""
        width, height = self.screen_size()
        frames = self.insets()
        top = frames["statusBars"][3] if "statusBars" in frames else 0
        bottom = frames["navigationBars"][1] if "navigationBars" in frames and frames["navigationBars"][1] > height / 2 else height
        if self.keyboard_shown() and "ime" in frames:
            bottom = min(bottom, frames["ime"][1])
        return (0, top, width, bottom)

    def screenshot(self, path):
        data = self.adb.run("exec-out", "screencap", "-p", binary=True, timeout=30)
        with open(path, "wb") as handle:
            handle.write(data)
        return path

    def raw_frame(self):
        """Uncompressed RGBA screenshot: (width, height, bytes)."""
        data = self.adb.run("exec-out", "screencap", binary=True, timeout=30)
        width = int.from_bytes(data[0:4], "little"); height = int.from_bytes(data[4:8], "little")
        header = len(data) - width * height * 4
        return width, height, data[header:]

    def region_luma(self, box, step=6):
        """Mean and 10th-90th percentile spread of luminance in a screen box, from a raw frame."""
        width, height, pixels = self.raw_frame()
        left, top, right, bottom = box
        values = []
        for y in range(max(0, top), min(height, bottom), step):
            row = y * width * 4
            for x in range(max(0, left), min(width, right), step):
                i = row + x * 4
                values.append((pixels[i] * 299 + pixels[i + 1] * 587 + pixels[i + 2] * 114) // 1000)
        if not values:
            return 0, 0
        values.sort()
        return sum(values) / len(values), values[int(len(values) * 0.9)] - values[int(len(values) * 0.1)]

    def count_pixels(self, box, predicate, step=3):
        """How many sampled pixels in a screen box satisfy predicate(r, g, b)."""
        width, height, pixels = self.raw_frame()
        left, top, right, bottom = box
        count = 0
        for y in range(max(0, top), min(height, bottom), step):
            row = y * width * 4
            for x in range(max(0, left), min(width, right), step):
                i = row + x * 4
                if predicate(pixels[i], pixels[i + 1], pixels[i + 2]):
                    count += 1
        return count

    # ------------------------------------------------------------- restoration
    def _remember(self, key, value):
        """Record the first original value of a setting before the suite changes it."""
        if not self.journal:
            return
        state = self._load_journal()
        if key not in state:
            state[key] = value
            os.makedirs(os.path.dirname(self.journal), exist_ok=True)
            with open(self.journal, "w") as handle:
                json.dump(state, handle)

    def _load_journal(self):
        if self.journal and os.path.exists(self.journal):
            with open(self.journal) as handle:
                return json.load(handle)
        return {}

    def restore(self):
        """Put back every setting recorded in the journal, then delete it. Safe to call repeatedly,
        including at the start of a run after an interrupted one."""
        state = self._load_journal()
        errors = []
        steps = {
            "display": lambda v: (self.shell(f"wm size {v[0]}" if v[0] else "wm size reset"),
                                  self.shell(f"wm density {v[1]}" if v[1] else "wm density reset")),
            "font_scale": lambda v: self._put("system", "font_scale", v),
            "night": lambda v: self.shell(f"cmd uimode night {'yes' if v else 'no'}"),
            "airplane": lambda v: self.shell(f"cmd connectivity airplane-mode {'enable' if v else 'disable'}"),
            "location": lambda v: self.shell(f"cmd location set-location-enabled {'true' if v else 'false'}"),
            "show_ime": lambda v: self._put("secure", "show_ime_with_hard_keyboard", v),
            "silent_location": lambda v: self.restore_location_providers(),
        }
        for key, action in steps.items():
            if key in state:
                try:
                    action(state[key])
                except (AdbError, Failure) as error:
                    errors.append(f"{key}: {error}")
        if "airplane" in state and not state["airplane"]:
            try:
                poll(self.online, "network after restore", 45)
            except Failure as error:
                errors.append(str(error))
        if self.journal and os.path.exists(self.journal) and not errors:
            os.remove(self.journal)
        return errors

    def baseline(self):
        """The neutral state every scenario starts from (the journal keeps the originals)."""
        if self.airplane():
            self.set_airplane(False)
        if not self.location_enabled():
            self.set_location_enabled(True)
        if abs(self.font_scale() - 1.0) > 0.01:
            self.set_font_scale(1.0)
        if self.display() != (None, None):
            self.set_display(None, None)
        if self.night():
            self.set_night(False)
        if self.location_silenced():
            self.restore_location_providers()
        self.show_soft_keyboard()
