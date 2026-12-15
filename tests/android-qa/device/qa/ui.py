"""UI Automator access by accessibility label: dumps, waits, actions and layout assertions."""

import re
import time
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field

from .adb import AdbError
from .errors import Failure
from .waits import poll


@dataclass(frozen=True)
class Node:
    label: str
    text: str
    desc: str
    cls: str
    package: str
    resource_id: str
    bounds: tuple
    attrs: dict = field(repr=False, compare=False, hash=False)

    @property
    def clickable(self):
        return self.attrs.get("clickable") == "true" or self.attrs.get("long-clickable") == "true"

    @property
    def enabled(self):
        return self.attrs.get("enabled") == "true"

    @property
    def focused(self):
        return self.attrs.get("focused") == "true"

    @property
    def checked(self):
        return self.attrs.get("checked") == "true"

    @property
    def selected(self):
        return self.attrs.get("selected") == "true"

    @property
    def hint(self):
        return self.attrs.get("hint", "")

    @property
    def value(self):
        """An editable field's typed text; Android reports the hint as text while the field is empty."""
        return "" if self.text == self.hint or self.text == self.desc else self.text

    @property
    def center(self):
        left, top, right, bottom = self.bounds
        return (left + right) // 2, (top + bottom) // 2

    @property
    def height(self):
        return self.bounds[3] - self.bounds[1]

    @property
    def width(self):
        return self.bounds[2] - self.bounds[0]


class Screen:
    def __init__(self, xml, package):
        self.xml = xml
        self.package = package
        self.nodes = []
        for element in ET.fromstring(xml).iter("node"):
            bounds = tuple(map(int, re.findall(r"-?\d+", element.get("bounds", ""))))
            if len(bounds) != 4 or bounds[2] <= bounds[0] or bounds[3] <= bounds[1]:
                continue
            text, desc = element.get("text", ""), element.get("content-desc", "")
            self.nodes.append(Node(desc or text, text, desc, element.get("class", ""), element.get("package", ""),
                                   element.get("resource-id", ""), bounds, dict(element.attrib)))

    def app_nodes(self):
        return [node for node in self.nodes if node.package == self.package]

    def find_all(self, pattern, *, clickable=None, any_package=False, editable=None):
        rx = pattern if isinstance(pattern, re.Pattern) else re.compile(pattern, re.S)
        found = []
        for node in self.nodes if any_package else self.app_nodes():
            if clickable is not None and node.clickable != clickable:
                continue
            if editable is not None and (node.cls == "android.widget.EditText") != editable:
                continue
            if any(value and rx.fullmatch(value) for value in (node.label, node.text, node.desc)):
                found.append(node)
        return found

    def find(self, pattern, **kwargs):
        found = self.find_all(pattern, **kwargs)
        return found[0] if found else None

    def labels(self, limit=80):
        return [node.label for node in self.app_nodes() if node.label][:limit]


def literal(text):
    """A pattern matching text exactly."""
    return re.escape(text)


def starts(text):
    return re.escape(text) + ".*"


class UI:
    def __init__(self, device):
        self.device = device
        self.adb = device.adb
        self.package = device.package
        self.last = None
        self.actions = 0

    # ------------------------------------------------------------------ dumps
    def dump(self):
        last_error = "no hierarchy"
        for attempt in range(6):
            try:
                out = self.adb.run("exec-out", "uiautomator", "dump", "/dev/tty", timeout=30, check=False)
            except AdbError as error:
                last_error = str(error); time.sleep(0.5); continue
            match = re.search(r"<hierarchy\b.*?</hierarchy>", out, re.S)
            if match:
                try:
                    self.last = Screen(match.group(), self.package)
                    return self.last
                except ET.ParseError as error:
                    last_error = f"parse error {error}"
            else:
                last_error = out.strip()[:160] or last_error
            time.sleep(0.3 + 0.2 * attempt)
        raise Failure(f"UI Automator dump failed: {last_error}")

    def _wait_screen(self, predicate, description, timeout):
        def check():
            screen = self.dump()
            return screen if predicate(screen) else None
        return poll(check, description, timeout, interval=0.15)

    def wait(self, pattern, timeout=15, **kwargs):
        """Wait for a node whose label, text or description fully matches pattern; return it."""
        screen = self._wait_screen(lambda s: s.find(pattern, **kwargs), f"'{_short(pattern)}'", timeout)
        return screen.find(pattern, **kwargs)

    def wait_all(self, *patterns, timeout=15):
        screen = self._wait_screen(lambda s: all(s.find(p) for p in patterns),
                                   "all of " + ", ".join(f"'{_short(p)}'" for p in patterns), timeout)
        return [screen.find(p) for p in patterns]

    def wait_any(self, *patterns, timeout=15):
        screen = self._wait_screen(lambda s: any(s.find(p) for p in patterns),
                                   "any of " + ", ".join(f"'{_short(p)}'" for p in patterns), timeout)
        return next((p, screen.find(p)) for p in patterns if screen.find(p))

    def wait_gone(self, pattern, timeout=15, **kwargs):
        self._wait_screen(lambda s: not s.find(pattern, **kwargs), f"'{_short(pattern)}' to disappear", timeout)

    def wait_for(self, predicate, description, timeout=15):
        """predicate(screen) -> truthy; returns the screen."""
        return self._wait_screen(predicate, description, timeout)

    def find(self, pattern, fresh=True, **kwargs):
        screen = self.dump() if fresh or not self.last else self.last
        return screen.find(pattern, **kwargs)

    def exists(self, pattern, **kwargs):
        return self.find(pattern, **kwargs) is not None

    # ---------------------------------------------------------------- actions
    def input(self, *args):
        self.actions += 1
        self.adb.run("shell", "input", *args, timeout=30)

    def tap(self, target, timeout=15, **kwargs):
        node = target if isinstance(target, Node) else self.wait(target, timeout=timeout, **kwargs)
        x, y = node.center
        self.input("tap", x, y)
        return node

    def tap_xy(self, x, y):
        self.input("tap", int(x), int(y))

    def long_press(self, x, y, ms=900):
        self.input("swipe", int(x), int(y), int(x), int(y), ms)

    def swipe(self, x1, y1, x2, y2, ms=350):
        self.input("swipe", int(x1), int(y1), int(x2), int(y2), ms)

    def double_tap(self, x, y):
        # Two taps inside the double-tap slop and timeout, from one shell command.
        self.actions += 1
        self.adb.shell(f"input tap {int(x)} {int(y)} & sleep 0.08; input tap {int(x)} {int(y)}; wait", timeout=20)

    def type(self, text):
        """Type ASCII text into the focused field (adb input cannot send other characters)."""
        if not text.isascii():
            raise ValueError("adb input text only sends ASCII")
        escaped = text.replace("\\", "\\\\").replace(" ", "%s")
        escaped = re.sub(r"([\"'`$&|;<>()*?!#])", r"\\\1", escaped)
        self.input("text", escaped)

    def key(self, code):
        self.input("keyevent", code if str(code).isdigit() else f"KEYCODE_{code}")

    def back(self):
        self.key("BACK")

    def enter(self):
        self.key("ENTER")

    def delete_chars(self, count):
        self.actions += 1
        self.adb.run("shell", "input", "keyevent", *(["KEYCODE_DEL"] * count), timeout=30)

    def move_cursor_end(self):
        self.key("MOVE_END")

    # ------------------------------------------------------------- assertions
    def assert_absent(self, pattern, message=None, **kwargs):
        node = self.find(pattern, **kwargs)
        if node:
            raise Failure(message or f"Unexpected '{_short(pattern)}' at {node.bounds}")

    def assert_present(self, pattern, message=None, **kwargs):
        node = self.find(pattern, **kwargs)
        if not node:
            raise Failure(message or f"Missing '{_short(pattern)}'")
        return node

    def assert_reachable(self, target, what=None, min_size=40):
        """The node lies fully inside the visible window: below the status bar, above the navigation
        bar and above the soft keyboard when it is shown, with a usable touch size."""
        node = target if isinstance(target, Node) else self.assert_present(target)
        window = self.device.visible_window()
        left, top, right, bottom = node.bounds
        name = what or node.label[:60]
        if left < window[0] or top < window[1] or right > window[2] or bottom > window[3]:
            covered = " (under the keyboard)" if self.device.keyboard_shown() and bottom > window[3] else ""
            raise Failure(f"'{name}' at {node.bounds} is not fully inside the visible window {window}{covered}")
        if node.clickable and (node.width < min_size or node.height < min_size):
            raise Failure(f"'{name}' is too small to touch: {node.width}x{node.height}px")
        return node


def _short(pattern):
    text = pattern.pattern if isinstance(pattern, re.Pattern) else str(pattern)
    return text if len(text) <= 70 else text[:67] + "..."
