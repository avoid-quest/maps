"""Thin adb wrapper bound to one emulator serial."""

import os
import shutil
import subprocess


class AdbError(Exception):
    pass


def adb_path():
    if os.environ.get("ADB"):
        return os.environ["ADB"]
    # scripts/toolchain-env.sh sets ANDROID_HOME; its default task-local SDK is the last fallback.
    toolchain = os.environ.get("AVOID_MAPS_TOOLCHAIN") or os.path.expanduser("~/.local/share/avoid-maps/toolchain")
    for root in (os.environ.get("ANDROID_HOME"), os.environ.get("ANDROID_SDK_ROOT"), os.path.join(toolchain, "android-sdk")):
        if root and os.path.exists(os.path.join(root, "platform-tools", "adb")):
            return os.path.join(root, "platform-tools", "adb")
    found = shutil.which("adb")
    if not found:
        raise AdbError("adb not found: set ANDROID_HOME or ADB")
    return found


class Adb:
    def __init__(self, serial):
        self.serial = serial
        self.path = adb_path()
        self.env = dict(os.environ)
        # Emulators on console ports above 5584 are only discovered when the adb server was started
        # with a higher limit. Inheriting the setting is harmless when the server already runs.
        self.env.setdefault("ADB_LOCAL_TRANSPORT_MAX_PORT", "5620")

    def run(self, *args, timeout=40, check=True, binary=False):
        command = [self.path, "-s", self.serial, *map(str, args)]
        try:
            done = subprocess.run(command, capture_output=True, timeout=timeout, env=self.env)
        except subprocess.TimeoutExpired:
            raise AdbError(f"adb timed out after {timeout}s: {' '.join(map(str, args))[:160]}") from None
        if check and done.returncode != 0:
            message = (done.stderr or done.stdout).decode("utf-8", "replace").strip()
            raise AdbError(f"adb {' '.join(map(str, args))[:160]} failed: {message[:400]}")
        return done.stdout if binary else done.stdout.decode("utf-8", "replace")

    def shell(self, command, **kwargs):
        return self.run("shell", command, **kwargs)

    def emu(self, *args, **kwargs):
        """Emulator console command (geo fix, geo nmea, ...). adb handles the console auth token."""
        out = self.run("emu", *args, **kwargs)
        if "KO" in out.split():
            raise AdbError(f"emulator console refused {' '.join(map(str, args))[:120]}: {out.strip()[:200]}")
        return out

    def popen(self, *args, **kwargs):
        return subprocess.Popen([self.path, "-s", self.serial, *map(str, args)], env=self.env, **kwargs)
