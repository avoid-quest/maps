"""Scenario registry, preconditions and the context a scenario runs with."""

import json
import os
import re
import time
from contextlib import contextmanager
from dataclasses import dataclass, field

from .errors import Failure

PORTA_NUOVA = (45.0615, 7.6772)      # in front of the station, public square
PIAZZA_CASTELLO = (45.0712, 7.6857)
VIA_NIZZA_224 = (45.035138, 7.668207)


@dataclass
class Spec:
    id: str
    area: str
    title: str
    func: object
    permission: str = "denied"          # precise | approximate | denied | unasked
    location: bool = True               # Android location switch
    gps: object = None                  # (lat, lon) held by a background feed; "silent": providers never report
    mock: object = "normal"             # preset name or {"name": ..., "modes": ..., "slowMs": ...}
    fresh: bool = True                  # clear app data before the scenario
    launch: bool = True                 # cold-launch the app and wait for the map
    font_scale: float = 1.0
    display: str = None                 # None or "compact" (720x1440 at 320 dpi)
    night: bool = False
    airplane: bool = False
    pending: str = None                 # reason; the scenario is listed, not run
    timeout: float = 420.0


REGISTRY = []


def scenario(id, area, title, **options):
    def register(func):
        if any(spec.id == id for spec in REGISTRY):
            raise ValueError(f"Duplicate scenario {id}")
        REGISTRY.append(Spec(id=id, area=area, title=title, func=func, **options))
        return func
    return register


def pending(id, area, title, reason, **options):
    """Register a scenario that is written down but deliberately not run yet."""
    def noop(ctx):
        return None
    REGISTRY.append(Spec(id=id, area=area, title=title, func=noop, pending=reason, **options))


@dataclass
class Context:
    spec: Spec
    device: object
    ui: object
    mock: object
    gps: object
    app: object
    artifacts: str
    metrics: dict = field(default_factory=dict)
    steps: list = field(default_factory=list)
    started: float = field(default_factory=time.monotonic)

    @contextmanager
    def step(self, name):
        began = time.monotonic()
        entry = {"step": name}
        self.steps.append(entry)
        try:
            yield
        finally:
            entry["seconds"] = round(time.monotonic() - began, 2)

    def artifact(self, name):
        os.makedirs(self.artifacts, exist_ok=True)
        return os.path.join(self.artifacts, re.sub(r"[^\w.-]+", "-", name))

    def shot(self, name):
        try:
            return self.device.screenshot(self.artifact(name + ".png"))
        except Exception:  # evidence is best effort
            return None

    def metric(self, name, value):
        self.metrics[name] = value

    def check(self, condition, message):
        if not condition:
            raise Failure(message)
        return condition

    def write_json(self, name, data):
        with open(self.artifact(name), "w") as handle:
            json.dump(data, handle, indent=2, ensure_ascii=False)
