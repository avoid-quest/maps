"""Start, stop and steer the provider mock (tests/android-qa/mock/server.ts) and assert on its request log."""

import glob
import json
import os
import shutil
import socket
import subprocess
import time
import urllib.error
import urllib.request

from .errors import Failure
from .waits import poll

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
SERVER = os.path.join(REPO, "tests", "android-qa", "mock", "server.ts")


def bun_path():
    if os.environ.get("BUN"):
        return os.environ["BUN"]
    found = shutil.which("bun")
    if found:
        return found
    candidates = sorted(glob.glob(os.path.expanduser("~/.local/share/mise/installs/bun/*/bin/bun")))
    if candidates:
        return candidates[-1]
    raise Failure("bun not found: put it on PATH or set BUN")


def port_in_use(port):
    with socket.socket() as probe:
        probe.settimeout(0.5)
        return probe.connect_ex(("127.0.0.1", port)) == 0


class Mock:
    def __init__(self, port=8787, log_path=None):
        self.port = port
        self.url = f"http://127.0.0.1:{port}"
        self.log_path = log_path
        self.process = None
        self._log = None

    # ------------------------------------------------------------- lifecycle
    def start(self, slow_ms=None, hang_ms=None):
        if port_in_use(self.port):
            raise Failure(f"Port {self.port} is already in use. The suite starts its own mock; stop the other "
                          "listener or build the QA APK for another port (AVOID_MAPS_QA_ENDPOINT) and pass --port.")
        args = [bun_path(), SERVER, "--port", str(self.port)]
        if slow_ms is not None:
            args += ["--slow-ms", str(slow_ms)]
        if hang_ms is not None:
            args += ["--hang-ms", str(hang_ms)]
        self._log = open(self.log_path, "a") if self.log_path else subprocess.DEVNULL
        self.process = subprocess.Popen(args, cwd=REPO, stdout=self._log, stderr=subprocess.STDOUT)
        poll(self.healthy, "provider mock to start", 20)

    def healthy(self):
        if self.process and self.process.poll() is not None:
            raise Failure(f"Provider mock exited with {self.process.returncode}")
        try:
            return self._call("GET", "/__health").get("ok") is True
        except (urllib.error.URLError, OSError, ValueError):
            return False

    def stop(self):
        if self.process and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.process.kill()
        self.process = None
        if self._log not in (None, subprocess.DEVNULL):
            self._log.close()

    # --------------------------------------------------------------- control
    def _call(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(self.url + path, data=data, method=method,
                                         headers={"Content-Type": "application/json"} if data else {})
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return json.loads(response.read().decode())
        except urllib.error.HTTPError as error:
            detail = error.read().decode("utf-8", "replace")
            raise Failure(f"Mock {method} {path} answered {error.code}: {detail[:200]}") from None

    def reset(self):
        return self._call("POST", "/__reset")

    def scenario(self, name="normal", modes=None, slow_ms=None, hang_ms=None):
        body = {"name": name}
        if modes:
            body["modes"] = modes
        if slow_ms is not None:
            body["slowMs"] = slow_ms
        if hang_ms is not None:
            body["hangMs"] = hang_ms
        return self._call("POST", "/__scenario", body)

    def state(self):
        return self._call("GET", "/__state")

    def requests(self, provider=None, since=0, operation=None):
        path = "/__requests" + (f"?provider={provider}" if provider else "")
        entries = [entry for entry in self._call("GET", path) if entry["seq"] > since]
        if operation:
            entries = [entry for entry in entries if operation in (entry.get("operations") or [])]
        return entries

    def mark(self):
        """The sequence number of the latest logged request; pass it as `since`."""
        entries = self._call("GET", "/__requests")
        return entries[-1]["seq"] if entries else 0

    # ------------------------------------------------------------ assertions
    def wait_request(self, provider, since=0, operation=None, status=None, timeout=20):
        def found():
            entries = self.requests(provider, since, operation)
            if status is not None:
                entries = [entry for entry in entries if entry["status"] == status]
            return entries
        what = provider + (f" {operation}" if operation else "") + (f" with status {status}" if status is not None else "")
        return poll(found, f"a {what} request to the mock", timeout, interval=0.3)

    def assert_not_called(self, provider, since=0, operation=None, why=""):
        entries = self.requests(provider, since, operation)
        if entries:
            paths = ", ".join(f"{e['path']}{e['query'][:60]}" for e in entries[:3])
            raise Failure(f"{provider} was called{(' ' + why) if why else ''}: {paths}")

    def count(self, provider, since=0, operation=None):
        return len(self.requests(provider, since, operation))

    def unknown_fields(self):
        return self.state().get("unknownFields", [])


def wait_quiet(mock, provider, since, settle=2.0, timeout=20):
    """Wait until the provider has had no new request for `settle` seconds."""
    deadline = time.monotonic() + timeout
    count = mock.count(provider, since)
    quiet_since = time.monotonic()
    while time.monotonic() < deadline:
        time.sleep(0.4)
        now = mock.count(provider, since)
        if now != count:
            count, quiet_since = now, time.monotonic()
        elif time.monotonic() - quiet_since >= settle:
            return count
    raise Failure(f"{provider} kept receiving requests for {timeout}s")
