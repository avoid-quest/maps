"""Android lifecycle: warm resume without black frames, process death restoring the task."""

import time

from qa.app import DIRECTIONS, MAP, MUSEO, SHEET
from qa.checks import inner
from qa.film import Recording, dark_frames, frame_stats, summary
from qa.scenario import scenario
from qa.ui import literal
from qa.waits import poll


@scenario("lifecycle.warm_resume_film", "lifecycle", "Film: returning from Home redraws the map without black frames")
def warm_resume_film(ctx):
    ui, app, device = ctx.ui, ctx.app, ctx.device
    app.open_place(*MUSEO)
    screen = ui.dump()
    box = inner(app.map_free_area(screen), 40)
    poll(lambda: device.region_luma(box)[1] >= 12, "map tiles drawn before leaving", 40, interval=1.0)
    device.home()
    poll(lambda: device.foreground_package() != device.package, "the launcher in front", 10)
    time.sleep(5)
    path = ctx.artifact("warm-resume.mp4")
    with Recording(device, path, limit=10):
        time.sleep(0.8)
        start = time.monotonic()
        device.launch()
        ctx.metric("relaunch_command_ms", round((time.monotonic() - start) * 1000))
        time.sleep(4)
    rows = frame_stats(path, box)
    ctx.write_json("frames.json", rows)
    # Frames from the moment the app's window replaces the launcher: the first frame whose map region
    # differs from the launcher's wallpaper is the app's first frame.
    home = rows[0]
    first = next((row for row in rows if abs(row[1] - home[1]) > 8 or abs(row[2] - home[2]) > 8), None)
    ctx.check(first is not None, "The app never appeared in the film")
    dark = dark_frames(rows, after=first[0])
    ctx.metric("frames_after_resume", len([row for row in rows if row[0] >= first[0]]))
    ctx.check(not dark, f"{len(dark)} dark map frames after resume: {summary(dark)}")
    ui.wait_all(literal(DIRECTIONS), literal("Museo Egizio"), timeout=15)


@scenario("lifecycle.process_death_restores_task", "lifecycle", "Killed in the background, the app reopens the same place task")
def process_death(ctx):
    ui, app, device = ctx.ui, ctx.app, ctx.device
    app.open_place(*MUSEO)
    before = device.pid()
    device.home()
    poll(lambda: device.foreground_package() != device.package, "the launcher in front", 10)
    time.sleep(2)
    device.kill_in_background()
    poll(lambda: device.pid() is None, "the process to die", 15)
    ctx.check(device.app_task_alive(), "Android dropped the task, so there is nothing to restore")
    device.launch()
    ui.wait_all(literal(DIRECTIONS), literal("Museo Egizio"), SHEET, MAP, timeout=40)
    ctx.check(device.pid() not in (None, before), "The process was not recreated")
    ui.back()
    ui.wait(MUSEO[1], timeout=20)  # the result list beneath the place survived too
