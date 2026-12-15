#!/usr/bin/env python3
"""Run the device scenario catalogue on a disposable emulator against the provider mock.

  python3 -B tests/android-qa/device/run.py --serial emulator-5554 [--only search,transit] [--repeat 3]

The runner installs the QA APK, starts the mock, gives every scenario its preconditions (app data,
location permission and switch, simulated GPS, mock scenario, display, text size, night mode,
airplane mode), runs it, restores the device and writes report.json and report.md.
"""

import argparse
import datetime
import json
import os
import signal
import statistics
import sys
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from qa.adb import AdbError  # noqa: E402
from qa.app import App  # noqa: E402
from qa.device import COMPACT_DISPLAY, Device  # noqa: E402
from qa.errors import Failure, Skip  # noqa: E402
from qa.gps import Gps  # noqa: E402
from qa.mock import REPO, Mock  # noqa: E402
from qa.scenario import REGISTRY, Context  # noqa: E402
from qa.ui import UI  # noqa: E402
import scenarios  # noqa: E402,F401  (registers the catalogue)

DEFAULT_APK = os.path.join(REPO, "artifacts", "avoid-maps-qa-x86_64.apk")
DEFAULT_OUT = os.path.join(REPO, ".local", "android-qa")


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--serial", required=True, help="adb serial of a disposable emulator (emulator-NNNN)")
    parser.add_argument("--only", help="comma-separated areas or scenario ids (prefix match)")
    parser.add_argument("--repeat", type=int, default=1, help="run the selection this many times")
    parser.add_argument("--apk", default=DEFAULT_APK, help="QA APK to install (default: %(default)s)")
    parser.add_argument("--no-install", action="store_true", help="use the QA build already installed")
    parser.add_argument("--port", type=int, default=8787, help="mock port; must match the QA build's endpoint")
    parser.add_argument("--out", help="report directory (default: .local/android-qa/<timestamp>)")
    parser.add_argument("--run-pending", action="store_true", help="also run scenarios marked pending")
    parser.add_argument("--list", action="store_true", help="list the catalogue and exit")
    parser.add_argument("--stop-on-failure", action="store_true", help="stop at the first failure and leave the screen as is")
    return parser.parse_args()


def select(only):
    if not only:
        return list(REGISTRY)
    keys = [key.strip() for key in only.split(",") if key.strip()]
    chosen = [spec for spec in REGISTRY if any(spec.area == key or spec.id.startswith(key) for key in keys)]
    if not chosen:
        raise SystemExit(f"No scenario matches {only!r}. Use --list.")
    return chosen


def capture_failure(ctx, device, ui, mock):
    files = {}
    try:
        files["screenshot"] = device.screenshot(ctx.artifact("failure.png"))
    except Exception:  # noqa: BLE001
        pass
    try:
        screen = ui.dump()
        path = ctx.artifact("failure-ui.xml")
        with open(path, "w") as handle:
            handle.write(screen.xml)
        files["ui_dump"] = path
    except Exception:  # noqa: BLE001
        pass
    try:
        log = device.adb.run("logcat", "-d", "-v", "time", "-t", "3000", timeout=30)
        keep = [line for line in log.splitlines() if any(tag in line for tag in
                ("ReactNativeJS", "AndroidRuntime", "AvoidNav", device.package, "MapLibre", "FATAL"))]
        path = ctx.artifact("logcat.txt")
        with open(path, "w") as handle:
            handle.write("\n".join(keep[-800:]))
        files["logcat"] = path
    except Exception:  # noqa: BLE001
        pass
    try:
        ctx.write_json("mock-state.json", mock.state())
        files["mock_state"] = ctx.artifact("mock-state.json")
    except Exception:  # noqa: BLE001
        pass
    return files


def prepare(spec, device, mock, gps):
    gps.stop()
    device.baseline()
    mock.reset()
    request = spec.mock if isinstance(spec.mock, dict) else {"name": spec.mock}
    mock.scenario(request.get("name", "normal"), request.get("modes"), request.get("slowMs"), request.get("hangMs"))
    device.force_stop()
    if spec.fresh:
        device.clear_data()
    device.set_permission(spec.permission)
    device.grant_notifications()
    if spec.display == "compact":
        device.set_display(*COMPACT_DISPLAY)
    if abs(spec.font_scale - 1.0) > 0.01:
        device.set_font_scale(spec.font_scale)
    if spec.night:
        device.set_night(True)
    if not spec.location:
        device.set_location_enabled(False)
    if spec.airplane:
        device.set_airplane(True)
    if spec.gps == "silent":
        device.silence_location()
    elif spec.gps:
        gps.hold(*spec.gps)
    device.adb.run("logcat", "-c", check=False)


def run_one(spec, device, ui, mock, gps, out, repeat):
    artifacts = os.path.join(out, f"run{repeat}", spec.id)
    app = App(device, ui)
    ctx = Context(spec=spec, device=device, ui=ui, mock=mock, gps=gps, app=app, artifacts=artifacts)
    started = time.monotonic()
    result = {"id": spec.id, "area": spec.area, "repeat": repeat, "status": "error"}
    try:
        prepare(spec, device, mock, gps)
        if spec.launch:
            with ctx.step("cold launch to map"):
                app.launch()
        spec.func(ctx)
        result["status"] = "pass"
    except Skip as skip:
        result.update(status="skip", message=str(skip))
    except (Failure, AdbError) as error:
        result.update(status="fail", message=str(error), artifacts=capture_failure(ctx, device, ui, mock))
    except Exception as error:  # noqa: BLE001 -- a broken scenario is reported, the run continues
        result.update(status="error", message=f"{type(error).__name__}: {error}",
                      traceback=traceback.format_exc(limit=6), artifacts=capture_failure(ctx, device, ui, mock))
    finally:
        gps.stop()
        try:
            device.baseline()
        except Exception as error:  # noqa: BLE001
            result.setdefault("restore_errors", []).append(str(error))
    result.update(seconds=round(time.monotonic() - started, 1), steps=ctx.steps, metrics=ctx.metrics)
    if os.path.isdir(artifacts):
        result["artifact_dir"] = artifacts
    return result


def summarize(specs, results, run_pending):
    rows = []
    for spec in specs:
        runs = [r for r in results if r["id"] == spec.id]
        if spec.pending and not run_pending:
            rows.append({"id": spec.id, "area": spec.area, "title": spec.title, "status": "pending", "reason": spec.pending})
            continue
        statuses = [r["status"] for r in runs]
        if not statuses:
            status = "not run"
        elif all(s == "pass" for s in statuses):
            status = "pass"
        elif all(s == "skip" for s in statuses):
            status = "skip"
        elif "pass" in statuses:
            status = "flaky"
        else:
            status = "fail"
        failures = [r for r in runs if r["status"] in ("fail", "error")]
        rows.append({
            "id": spec.id, "area": spec.area, "title": spec.title, "status": status, "runs": statuses,
            "median_seconds": round(statistics.median(r["seconds"] for r in runs), 1) if runs else None,
            "first_failure": failures[0].get("message") if failures else None,
            "failure_artifacts": failures[0].get("artifacts") if failures else None,
            "metrics": [r["metrics"] for r in runs if r.get("metrics")],
        })
    return rows


def write_reports(out, meta, rows, results):
    with open(os.path.join(out, "report.json"), "w") as handle:
        json.dump({"meta": meta, "scenarios": rows, "runs": results}, handle, indent=2, ensure_ascii=False)
    counts = {}
    for row in rows:
        counts[row["status"]] = counts.get(row["status"], 0) + 1
    lines = [
        "# Android QA device run", "",
        f"- Build: `{meta['apk']}` (version {meta['version']}), package `{meta['package']}`",
        f"- Emulator: Android {meta['android']}, {meta['screen']}. Emulator results are not physical-device validation.",
        f"- Started {meta['started']}, {meta['repeat']} repeat(s), {meta['minutes']} min",
        "- Totals: " + ", ".join(f"{k} {v}" for k, v in sorted(counts.items())), "",
        "| Scenario | Area | Result | Runs | Median s | Note |", "|---|---|---|---|---|---|",
    ]
    for row in rows:
        note = row.get("reason") or row.get("first_failure") or ""
        metrics = row.get("metrics") or []
        if metrics and not note:
            note = "; ".join(", ".join(f"{k}={v}" for k, v in m.items()) for m in metrics)[:300]
        runs = " ".join(row.get("runs", []))
        lines.append(f"| `{row['id']}` | {row['area']} | **{row['status']}** | {runs} | {row.get('median_seconds') or ''} | {note.replace('|', '/')[:400]} |")
    failing = [row for row in rows if row.get("failure_artifacts")]
    if failing:
        lines += ["", "## Failure evidence", ""]
        for row in failing:
            lines.append(f"- `{row['id']}`: {row['first_failure']}")
            for name, path in (row["failure_artifacts"] or {}).items():
                lines.append(f"  - {name}: `{os.path.relpath(path, out)}`")
    with open(os.path.join(out, "report.md"), "w") as handle:
        handle.write("\n".join(lines) + "\n")


def interrupt(signum, frame):
    raise KeyboardInterrupt


def main():
    # A detached run ignores SIGINT; SIGTERM stops it the same way, restoring the device and the mock.
    signal.signal(signal.SIGTERM, interrupt)
    args = parse_args()
    specs = select(args.only)
    if args.list:
        for spec in REGISTRY:
            flag = f"  [pending: {spec.pending}]" if spec.pending else ""
            print(f"{spec.area:12} {spec.id:40} {spec.title}{flag}")
        return 0
    out = args.out or os.path.join(DEFAULT_OUT, datetime.datetime.now().strftime("%Y%m%d-%H%M%S"))
    os.makedirs(out, exist_ok=True)
    device = Device(args.serial, journal_dir=os.path.join(DEFAULT_OUT))
    leftovers = device.restore()  # an interrupted earlier run may have left settings changed
    if leftovers:
        print("warning: could not restore", leftovers, file=sys.stderr)
    device.preflight()
    if not args.no_install:
        print(f"installing {os.path.relpath(args.apk, REPO)}", flush=True)
        device.install(args.apk)
    version = device.installed_version()
    if not version:
        raise SystemExit(f"{device.package} is not installed")
    mock = Mock(args.port, log_path=os.path.join(out, "mock.log"))
    mock.start()
    if not device.host_reachable(args.port):
        mock.stop()
        raise SystemExit(f"The emulator cannot reach the mock at 10.0.2.2:{args.port}")
    ui = UI(device)
    gps = Gps(device)
    width, height = device.screen_size()
    meta = {"apk": os.path.relpath(args.apk, REPO) if not args.no_install else "installed", "version": version,
            "package": device.package, "android": device.shell("getprop ro.build.version.release").strip(),
            "screen": f"{width}x{height}", "repeat": args.repeat,
            "started": datetime.datetime.now().isoformat(timespec="seconds"), "minutes": 0}
    results = []
    began = time.monotonic()
    runnable = [spec for spec in specs if args.run_pending or not spec.pending]
    try:
        for repeat in range(1, args.repeat + 1):
            for index, spec in enumerate(runnable, 1):
                print(f"[{repeat}/{args.repeat}] {index}/{len(runnable)} {spec.id} ...", end=" ", flush=True)
                result = run_one(spec, device, ui, mock, gps, out, repeat)
                results.append(result)
                print(f"{result['status']} {result['seconds']}s" + (f" -- {result.get('message', '')[:160]}" if result["status"] != "pass" else ""), flush=True)
                meta["minutes"] = round((time.monotonic() - began) / 60, 1)
                write_reports(out, meta, summarize(specs, results, args.run_pending), results)
                if args.stop_on_failure and result["status"] in ("fail", "error"):
                    raise KeyboardInterrupt
    except KeyboardInterrupt:
        print("\nstopped", file=sys.stderr)
    finally:
        gps.stop()
        mock.stop()
        if not args.stop_on_failure:
            errors = device.restore()
            if errors:
                print("warning: restore incomplete:", errors, file=sys.stderr)
        meta["minutes"] = round((time.monotonic() - began) / 60, 1)
        rows = summarize(specs, results, args.run_pending)
        write_reports(out, meta, rows, results)
    print(f"\nreport: {os.path.relpath(os.path.join(out, 'report.md'), REPO)}")
    bad = [row for row in rows if row["status"] in ("fail", "flaky")]
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
