"""Pixel checks on the rendered map (the map draws through MapLibre, outside the accessibility tree)."""

from .waits import poll


def live_green(r, g, b):
    """The position dot's live green in either theme."""
    return g > 80 and g > r + 50 and g > b + 20


def map_rendered(device, box, min_spread=12, dark=False):
    """The map region shows texture (streets and labels) rather than a flat or black surface."""
    mean, spread = device.region_luma(box)
    return spread >= min_spread and (mean < 110 if dark else mean > 120), (round(mean), spread)


def wait_map_rendered(device, box, timeout=40, dark=False):
    return poll(lambda: map_rendered(device, box, dark=dark)[0], "map tiles to render", timeout, interval=1.0)


def position_dot_near(device, center, radius=90):
    x, y = center
    return device.count_pixels((x - radius, y - radius, x + radius, y + radius), live_green, step=2)


def middle(box):
    left, top, right, bottom = box
    return (left + right) // 2, (top + bottom) // 2


def inner(box, margin=60):
    left, top, right, bottom = box
    return left + margin, top + margin, right - margin, bottom - margin


def find_solid_blob(device, box, dark=True, threshold=45, size=24, step=3):
    """Centre of the first fully dark (or light) square of `size` px inside box: a filled map pin, which
    thin basemap text and lines cannot fill. Returns None when there is none."""
    width, height, pixels = device.raw_frame()
    left, top, right, bottom = box
    cols = list(range(max(0, left), min(width, right), step))
    rows = list(range(max(0, top), min(height, bottom), step))
    def solid(x, y):
        i = (y * width + x) * 4
        luma = (pixels[i] * 299 + pixels[i + 1] * 587 + pixels[i + 2] * 114) // 1000
        return luma < threshold if dark else luma > 255 - threshold
    grid = [[solid(x, y) for x in cols] for y in rows]
    n = max(1, size // step)
    best = None
    for r in range(len(rows) - n):
        for c in range(len(cols) - n):
            if all(grid[r + i][c + j] for i in range(n) for j in range(n)):
                center = (cols[c] + size // 2, rows[r] + size // 2)
                cx, cy = (left + right) / 2, (top + bottom) / 2
                if best is None or (center[0] - cx) ** 2 + (center[1] - cy) ** 2 < (best[0] - cx) ** 2 + (best[1] - cy) ** 2:
                    best = center
    return best
