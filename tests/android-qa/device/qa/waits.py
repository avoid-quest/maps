"""Polling with deadlines. Waits never assert on elapsed time; they fail only when the deadline passes."""

import time

from .errors import Failure


def poll(condition, description, timeout=15.0, interval=0.25):
    """Return the first truthy value of condition() or raise Failure after timeout seconds."""
    deadline = time.monotonic() + timeout
    last_error = None
    while True:
        try:
            value = condition()
        except Failure as error:
            value, last_error = None, error
        if value:
            return value
        if time.monotonic() >= deadline:
            detail = f" ({last_error})" if last_error else ""
            raise Failure(f"Timed out after {timeout:g}s waiting for {description}{detail}")
        time.sleep(interval)


def stays(condition, description, duration, interval=0.5):
    """Require condition() to hold for the whole duration (used for "must not happen" checks)."""
    deadline = time.monotonic() + duration
    while time.monotonic() < deadline:
        if not condition():
            raise Failure(f"{description} did not hold for {duration:g}s")
        time.sleep(interval)
