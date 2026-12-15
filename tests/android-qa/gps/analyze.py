#!/usr/bin/env python3
"""Jitter metrics for one guidance_replay.py output directory (or several, as a table).

  python3 -B tests/android-qa/gps/analyze.py RUN_DIR [RUN_DIR ...] [--json]

Inputs: ``trace.json`` (with ground truth), ``events.json`` and ``logcat.txt`` with ``[guidance-trace]``
rows (QA builds only) and ``AvoidNav`` codes. The rendered puck is the camera centre while following
(the puck is drawn at the camera anchor) and the map puck otherwise.

Metrics per minute of playback:
  jumps      rendered-puck steps that side-step (>4 m lateral change), go backwards (>3 m) or leap
             (along-route step differing from the true step by more than max(8 m, 60%))
  heading    camera rotations >25 degrees in one fix on a road followed straight for 5 s before and 3 s after
  shake      mean absolute camera rotation per fix on straight road (degrees)
  zoomFlips  zoom direction reversals (steps >= 0.05)
  lateral    rendered puck offset from the true road (median / p95 / max, metres)
  raw        the same for the accepted fixes, for comparison with the input noise
Counts: off-route entries, reroutes, pauses (location-degraded), uncertain-projection entries,
maneuver reverts (an earlier upcoming maneuver comes back), instruction blinks (an instruction
disappears and returns within 10 s), countdown rises (>15 m for the same maneuver), arrival.
"""

import json
import math
import os
import re
import sys

R = 6_371_000


def xy(origin_lat, lat, lon, lon0, lat0):
    k = math.cos(math.radians(origin_lat))
    return (math.radians(lon - lon0) * R * k, math.radians(lat - lat0) * R)


class Road:
    def __init__(self, coordinates):
        self.lat0, self.lon0 = coordinates[0][1], coordinates[0][0]
        self.points = [xy(self.lat0, lat, lon, self.lon0, self.lat0) for lon, lat in coordinates]
        self.cumulative = [0.0]
        for a, b in zip(self.points, self.points[1:]):
            self.cumulative.append(self.cumulative[-1] + math.dist(a, b))

    def project(self, lat, lon, near=None, window=150.0):
        p = xy(self.lat0, lat, lon, self.lon0, self.lat0)
        best = (float("inf"), 0.0, 0.0)
        for i, (a, b) in enumerate(zip(self.points, self.points[1:])):
            if near is not None and (self.cumulative[i + 1] < near - window or self.cumulative[i] > near + window):
                continue
            dx, dy = b[0] - a[0], b[1] - a[1]
            length2 = dx * dx + dy * dy
            t = 0.0 if length2 == 0 else max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2))
            q = (a[0] + t * dx, a[1] + t * dy)
            distance = math.dist(p, q)
            if distance < best[0]:
                side = math.copysign(1, dx * (p[1] - a[1]) - dy * (p[0] - a[0])) if distance > 0 else 1
                best = (distance, self.cumulative[i] + t * math.sqrt(length2), side * distance)
        return {"offset": best[0], "along": best[1], "signed": best[2]}


def angle(a, b):
    return (b - a + 540) % 360 - 180


def percentile(values, q):
    if not values:
        return None
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(round(q * (len(ordered) - 1))))]


def load(run):
    trace = json.load(open(os.path.join(run, "trace.json")))
    events = json.load(open(os.path.join(run, "events.json")))
    rows, native = [], []
    for line in open(os.path.join(run, "logcat.txt"), errors="replace"):
        match = re.search(r"\[guidance-trace\] (\{.*\})\s*$", line)
        if match:
            rows.append(json.loads(match.group(1)))
        elif "AvoidNav" in line:
            stamp = re.match(r"\s*(\d+\.\d+)", line)
            native.append((float(stamp.group(1)) if stamp else 0.0, line.split("AvoidNav:", 1)[-1].strip()))
    return trace, events, rows, native


def analyze(run):
    trace, events, rows, native = load(run)
    play_at = next((e["wall"] for e in events if e["event"] == "play"), None)
    played_at = next((e["wall"] for e in events if e["event"] == "played"), None)
    if play_at is None:
        return {"run": run, "error": "no playback"}
    fixture = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "routes", f"{trace['mode']}.json")))
    road = Road(fixture["routes"][0]["geometry"]["coordinates"])
    truth = {(round(f["latitude"], 5), round(f["longitude"], 5)): f for f in trace["fixes"]}

    by_t = {f["t"]: f for f in trace["fixes"]}
    delivered = [(e["wall"], e["t"]) for e in events if e["event"] == "fix"]

    # The device publishes a sample some time after it was taken, longer when the emulator is busy.
    # Sample times (`el`, monotonic) plus the smallest publication delay put each sample on the
    # host clock, where the player recorded when it delivered each trace fix.
    offsets = [r["at"] - r["fix"]["el"] for r in rows if r.get("fix") and r["fix"].get("el")]
    clock = min(offsets) if offsets else None

    def truth_of(fix, at):
        """The trace fix behind a row: the same coordinates (a raw GPS fix), else the GPS fix delivered
        when the sample was taken (a filtered estimate, a network fix or a prediction)."""
        if fix:
            hit = truth.get((round(fix["lat"], 5), round(fix["lon"], 5)))
            if hit:
                return hit
        if fix and fix.get("el") and clock is not None and delivered:
            sampled = (fix["el"] + clock) / 1000
            wall, t = min(delivered, key=lambda item: abs(item[0] - sampled))
            if abs(wall - sampled) < 0.7:
                return by_t.get(t)
        before = [t for wall, t in delivered if wall <= at / 1000 + 0.05]
        return by_t.get(before[-1]) if before else None

    moving = [r for r in rows if r["at"] / 1000 >= play_at - 0.5 and (played_at is None or r["at"] / 1000 <= played_at + 15)]
    minutes = max(1e-6, ((played_at or moving[-1]["at"] / 1000 if moving else play_at) - play_at) / 60)

    # Rendered puck per distinct frame (follow) or per distinct puck (other intents).
    samples, seen = [], set()
    for row in moving:
        follow = row.get("intent") == "follow" and row.get("frame") and row.get("puck", {}).get("kind") != "retained"
        where = row["frame"] if follow else row.get("puck")
        if not where:
            continue
        key = (row.get("frame") or {}).get("key") if follow else (where["lat"], where["lon"])
        if key in seen:
            continue
        seen.add(key)
        samples.append({"row": row, "lat": where["lat"], "lon": where["lon"], "lead": (row.get("frame") or {}).get("lead", 0) if follow else 0,
                        "bearing": (row.get("frame") or {}).get("bearing"), "zoom": (row.get("frame") or {}).get("zoom"), "truth": truth_of(row.get("fix"), row["at"])})

    lateral, raw_lateral, along_error = [], [], []
    jumps = side_steps = back_steps = leaps = 0
    heading_flips = 0
    shake = []
    zoom_flips, zoom_direction = 0, 0
    previous = None
    for sample in samples:
        t = sample["truth"]
        near = t["truth"]["along"] if t else None
        projected = road.project(sample["lat"], sample["lon"], near)
        sample["projected"] = projected
        lateral.append(projected["offset"])
        fix = sample["row"].get("fix")
        if fix:
            raw_lateral.append(road.project(fix["lat"], fix["lon"], near)["offset"])
        if t:
            along_error.append(abs(projected["along"] - sample["lead"] - t["truth"]["along"]))
        if previous and t and previous["truth"]:
            dt_truth = t["truth"]["along"] - previous["truth"]["truth"]["along"]
            step = projected["along"] - previous["projected"]["along"]
            side = abs(projected["signed"] - previous["projected"]["signed"]) > 4
            back = step < -3 and dt_truth > -1
            leap = abs(step - dt_truth) > max(8, 0.6 * abs(dt_truth))
            side_steps += side
            back_steps += back
            leaps += leap
            jumps += side or back or leap
            course_change = abs(angle(previous["truth"]["truth"]["course"], t["truth"]["course"]))
            if sample["bearing"] is not None and previous["bearing"] is not None:
                rotation = abs(angle(previous["bearing"], sample["bearing"]))
                # A flip: the map turns >25 degrees in one fix on a road followed straight from five
                # seconds before to three after (a junction may be anticipated or caught up with).
                window = [by_t.get(t["t"] + k) for k in range(-5, 4)]
                straight = all(w and w["truth"]["speed"] > 0.5 and abs(angle(w["truth"]["course"], t["truth"]["course"])) < 15 for w in window)
                if rotation > 25 and straight:
                    heading_flips += 1
                if course_change < 5 and t["truth"]["speed"] > 0.5:
                    shake.append(rotation)
            if sample["zoom"] is not None and previous["zoom"] is not None:
                delta = sample["zoom"] - previous["zoom"]
                if abs(delta) >= 0.05:
                    direction = 1 if delta > 0 else -1
                    zoom_flips += zoom_direction != 0 and direction != zoom_direction
                    zoom_direction = direction
        previous = sample

    statuses = [r["status"] for r in moving]
    def entries(value):
        return sum(1 for a, b in zip(statuses, statuses[1:]) if b == value and a != value)
    reroutes = sum(1 for _, line in native if "route request replacing=true" in line)
    uncertain = sum(1 for a, b in zip(moving, moving[1:]) if b.get("uncertain") and not a.get("uncertain"))
    reverts, history, last_up = 0, [], None
    blinks, gone_at, rises = 0, None, 0
    previous_row = None
    for row in moving:
        up = (row.get("up") or {}).get("id")
        if up and up != last_up:
            if up in history:
                reverts += 1
            history.append(up)
            last_up = up
        has = bool(row.get("instruction")) and row["status"] == "navigating"
        if not has and gone_at is None and previous_row is not None and previous_row.get("instruction"):
            gone_at = row["at"]
        if has and gone_at is not None:
            if row["at"] - gone_at <= 10_000:
                blinks += 1
            gone_at = None
        if previous_row and up and (previous_row.get("up") or {}).get("id") == up and row.get("dist") is not None and previous_row.get("dist") is not None:
            if row["dist"] - previous_row["dist"] > 15:
                rises += 1
        previous_row = row
    arrived = any(r["status"] == "arrived" for r in rows)

    # After each long gap (an outage): seconds from the first resumed fix to guidance with an
    # instruction, and until the last off-route or pause entry after it (0 when none follows).
    recoveries = []
    for gap in trace.get("gaps", []):
        if gap["to"] - gap["from"] < 20:
            continue
        resumed = next((wall for wall, t in delivered if t >= gap["to"]), None)
        if resumed is None:
            continue
        after = [r for r in rows if r["at"] / 1000 >= resumed]
        guided = next((r["at"] / 1000 for r in after if r["status"] == "navigating" and r.get("instruction") and r.get("usable")), None)
        unsettled = [b["at"] / 1000 for a, b in zip(after, after[1:]) if b["status"] in ("off-route", "location-degraded") and b["status"] != a["status"]]
        recoveries.append({"guidedAfter": round(guided - resumed, 1) if guided else None,
                           "unsettledFor": round(max(unsettled) - resumed, 1) if unsettled else 0, "relapses": len(unsettled)})

    def stats(values):
        return {"p50": round(percentile(values, 0.5), 1), "p95": round(percentile(values, 0.95), 1), "max": round(max(values), 1)} if values else None

    return {
        "run": os.path.basename(os.path.normpath(run)), "mode": trace["mode"], "seed": trace["seed"], "minutes": round(minutes, 2),
        "rows": len(moving), "frames": len(samples),
        "jumpsPerMin": round(jumps / minutes, 2), "sideSteps": side_steps, "backSteps": back_steps, "leaps": leaps,
        "headingFlipsPerMin": round(heading_flips / minutes, 2), "shakeDegPerFix": round(sum(shake) / len(shake), 2) if shake else None,
        "zoomFlips": zoom_flips, "lateral": stats(lateral), "rawLateral": stats(raw_lateral), "alongError": stats(along_error),
        "offRoute": entries("off-route"), "reroutes": reroutes, "pauses": entries("location-degraded"), "uncertain": uncertain,
        "maneuverReverts": reverts, "instructionBlinks": blinks, "countdownRises": rises, "arrived": arrived, "outages": recoveries,
    }


def main():
    runs = [a for a in sys.argv[1:] if not a.startswith("--")]
    results = [analyze(run) for run in runs]
    if "--json" in sys.argv:
        print(json.dumps(results, indent=1))
        return
    keys = ["run", "minutes", "jumpsPerMin", "sideSteps", "backSteps", "leaps", "headingFlipsPerMin", "shakeDegPerFix", "zoomFlips",
            "offRoute", "reroutes", "pauses", "uncertain", "maneuverReverts", "instructionBlinks", "countdownRises", "arrived", "outages"]
    for result in results:
        print(" ".join(f"{k}={result.get(k)}" for k in keys))
        print("   lateral", result.get("lateral"), "raw", result.get("rawLateral"), "along", result.get("alongError"))


if __name__ == "__main__":
    main()
