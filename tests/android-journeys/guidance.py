#!/usr/bin/env python3
"""Opt-in connectivity and simulated walking guidance on a disposable Android AVD."""

import argparse
import re
import signal
import time
from contextlib import contextmanager

from run import ADDRESS, ADDRESS_ROW, CLOSE, MAP, PACKAGE, ROUTE, Emulator, Failure, require


ORIGIN = r"Partenza: La tua posizione\. Cambia partenza"
DESTINATION = rf"Destinazione: {ADDRESS}\. Cambia destinazione"
ETA = "Arrivo stimato alle .*"
STOP = "Interrompi navigazione"
CLOSE_GUIDANCE = "Chiudi navigazione"
RECENTER = "Ricentra sulla mia posizione"
FIT_TARGET = "Mostra la destinazione sulla mappa"
TARGET_NAME = rf".*Destinazione · {ADDRESS}"
CONFIRM = r"Interrompere la navigazione\?"


def until(condition, message, timeout=10):
    deadline = time.monotonic() + timeout
    while not condition():
        if time.monotonic() >= deadline:
            raise Failure(message)
        time.sleep(0.25)


class GuidanceAVD(Emulator):
    def airplane(self):
        return self.adb("shell", "cmd", "connectivity", "airplane-mode")

    def location(self):
        return self.adb("shell", "cmd", "location", "is-location-enabled")

    def connected(self):
        output = self.adb("shell", "dumpsys connectivity | grep -m1 'Active default network:'")
        status = require(re.fullmatch(r"Active default network: (\d+|none|null|-1)", output),
                         "Cannot determine default network")
        return status[1].isdigit()

    def services(self):
        return self.adb("shell", "dumpsys", "activity", "services", PACKAGE)

    def foreground_guidance(self):
        output = self.services()
        return "NavigationService" in output and "isForeground=true" in output

    def using_location(self):
        # AOSP also lists historical registrations. Only inspect the live provider section.
        output = self.adb("shell", "dumpsys", "location")
        providers = re.search(r"Location Providers:(.*?)Historical Aggregate Location Provider Data:", output, re.S)
        require(providers, "Cannot identify active AOSP location providers")
        return PACKAGE in providers[1]

    def preflight(self):
        # Fail closed before any gesture, geo injection, launch or settings change.
        for key in ("ro.kernel.qemu", "ro.boot.qemu"):
            require(self.adb("shell", "getprop", key) == "1", "An Android emulator is required")
        require(self.adb("emu", "avd", "name").endswith("OK"), "Cannot verify an Android AVD")
        users = self.adb("shell", "pm list users | grep -c 'UserInfo{'")
        accounts = self.adb("shell", "dumpsys account | grep -m1 'Accounts:'")
        packages = self.adb("shell", "pm", "list", "packages", "-3")
        require(users == "1" and accounts == "Accounts: 0" and packages == "package:" + PACKAGE,
                "Use an isolated AVD with only Avoid Maps installed and no accounts")
        package = self.adb("shell", "dumpsys", "package", PACKAGE)
        for permission in ("ACCESS_FINE_LOCATION", "ACCESS_COARSE_LOCATION", "POST_NOTIFICATIONS"):
            require(f"android.permission.{permission}: granted=true" in package,
                    "Grant precise location and notifications on the test AVD first")
        require("ServiceRecord{" not in self.services(), "Stop any app service before running")
        self.using_location()
        self.check_settings()

    def check_settings(self):
        require(self.location() == "true", "Location must be enabled")
        require(self.airplane() == "disabled" and self.connected(), "An active network is required")

    def fix(self):
        result = self.adb("emu", "geo", "fix", "7.66863", "45.0358")
        require(result == "OK", "Simulator rejected the public Turin fixture")

    @contextmanager
    def offline(self):
        self.check_settings()
        try:
            self.adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
            until(lambda: self.airplane() == "enabled" and not self.connected(),
                  "Airplane mode did not disconnect the AVD")
            yield
        finally:
            self.adb("shell", "cmd", "connectivity", "airplane-mode", "disable")
            until(lambda: self.airplane() == "disabled" and self.connected(),
                  "Check airplane mode and connectivity on the test AVD", 20)

    @contextmanager
    def location_off(self):
        require(self.location() == "true", "Location must be enabled")
        try:
            self.adb("shell", "cmd", "location", "set-location-enabled", "false")
            until(lambda: self.location() == "false", "Location remained enabled")
            yield
        finally:
            self.adb("shell", "cmd", "location", "set-location-enabled", "true")
            until(lambda: self.location() == "true", "Check location settings on the test AVD")

    def active(self):
        self.wait("active walking guidance", lambda: self.find(ETA, button=True) and self.find(STOP, button=True)
                  and self.find("Via Nizza") and self.find("Tra .+ metr.*"), 24)
        require(self.foreground_guidance(), "Navigation service is not in the foreground")
        require(self.using_location(), "No active guidance location request")

    def pan_guidance(self):
        left, top, right, bottom = self.button(MAP).bounds
        margin = (right - left) // 4
        y = (top + bottom) // 2
        self.input("swipe", left + margin, y, right - margin, y, 500)

    def stop_after_failure(self):
        # Never kill the process. Use only the dedicated navigation controls.
        if "NavigationService" not in self.services():
            if self.find(CLOSE_GUIDANCE, button=True):
                self.tap(CLOSE_GUIDANCE)
            return
        self.launch()
        self.wait("guidance stop control", lambda: self.find(STOP, button=True) or self.find(CONFIRM))
        self.tap("INTERROMPI" if self.find(CONFIRM) else STOP)
        until(lambda: "NavigationService" not in self.services(), "Use Stop to finish the test session")


def recover_route(app):
    with app.journey("10_public_address"):
        app.search(ADDRESS)
        # Refuse to route from a stale or unrelated location on the AVD. This
        # public fixture is roughly 80 m from the bundled address.
        app.wait("Via Nizza near the simulated fix", lambda: (row := app.find(ADDRESS_ROW, button=True))
                 and re.search(r", a (?:[6-9]\d|10\d) m da te,", row.label))
        app.tap(ADDRESS_ROW)
        app.expect("address details", ADDRESS, "Indicazioni")

    with app.journey("10_offline_planning"):
        with app.offline():
            app.fix()
            app.tap("Indicazioni")
            app.expect("offline error and retained endpoints", ORIGIN, DESTINATION,
                       r"Percorso non disponibile, Controlla la connessione, \d+ m in linea d’aria",
                       "Mostra partenza e destinazione", "Riprova")
            retries = [node for node in app.nodes if node.clickable and node.label == "Riprova"]
            require(len(retries) == 1, "The offline planner must expose a single retry")
            require(not app.connected() and not app.find("Avvia"), "Expected unavailable offline routing")

    with app.journey("10_retry_walking_plan"):
        app.fix()
        app.tap("Riprova")
        app.expect("recovered walk from the same origin", ORIGIN, DESTINATION, ROUTE, "Avvia")
        require(app.button("A piedi").attributes.get("checked") == "true", "Expected walking mode")


def exercise_guidance(app):
    with app.journey("11_offline_guidance_start"):
        with app.offline():
            app.fix()
            app.tap("Avvia")
            time.sleep(0.7)
            app.fix()
            app.expect("offline guidance recovery", "Calcolo non riuscito.*", TARGET_NAME, "Riprova", CLOSE_GUIDANCE)
            require(not app.find(ETA), "Failed route still has an arrival estimate")
            until(lambda: "NavigationService" not in app.services() and not app.using_location(),
                  "Failed guidance kept its service or location listener running")
            app.pan_guidance()
            app.expect("offline destination recenter", FIT_TARGET, "Riprova")
            app.tap(FIT_TARGET)
            app.wait("offline destination restored", lambda: app.find("Riprova") and not app.find(FIT_TARGET))
            app.fix()

    with app.journey("11_retry_guidance_at_simulated_fix"):
        app.expect("explicit guidance retry after reconnecting", "Riprova", CLOSE_GUIDANCE)
        require("NavigationService" not in app.services() and not app.using_location(),
                "Guidance restarted before an explicit retry")
        app.fix()
        app.tap("Riprova")
        time.sleep(0.7)
        app.fix()
        app.active()

    with app.journey("11_overview_and_restore_follow"):
        require(app.find("Tra .+ metr.*Partenza verso sud.*"), "Expected the departure direction on Via Nizza")
        app.tap("Panoramica del percorso")
        app.expect("explicit overview", RECENTER, STOP)
        app.fix()
        app.expect("overview after a fix", RECENTER, STOP)
        app.tap(RECENTER)
        app.wait("return from overview", lambda: app.find(ETA) and not app.find(RECENTER))

    with app.journey("11_pan_recenter_and_inspect"):
        app.pan_guidance()
        app.expect("recenter after pan", RECENTER, STOP)
        app.fix()
        app.expect("pan respected after another fix", RECENTER, STOP)
        app.tap(RECENTER)
        app.wait("follow resumed", lambda: app.find(ETA) and not app.find(RECENTER))
        app.tap(ETA)
        app.expect("maneuver details and source", "Dettagli navigazione", TARGET_NAME, "Ultima posizione accettata.*",
                   "FOSSGIS / OpenStreetMap.*", "Chiudi dettagli")
        app.metrics["visual_only_notice"] = bool(app.find("Solo indicazioni visive.*"))
        app.back()
        app.active()

    with app.journey("12_home_and_resume_guidance"):
        app.input("keyevent", "HOME")
        time.sleep(1)
        require(app.foreground_guidance(), "Navigation service stopped after Home")
        app.fix()
        app.launch()
        app.active()

    with app.journey("11_pause_and_restore_location"):
        with app.location_off():
            app.expect("paused guidance without an estimate", "Guida in pausa", "Stima sospesa.*",
                       "Posizione disattivata", "Apri impostazioni posizione", STOP)
            require(not app.find(ETA) and not app.find("Tra .+ metr.*"), "Live estimate or turn without location")
        # A first fix can win the race with accessibility polling. Until it arrives
        # the previous direction must stay paused without obsolete settings advice.
        app.wait("provider restored", lambda: app.find(ETA) or
                 (app.find("Stima sospesa.*") and app.find("Attendo la posizione")))
        require(not app.find("Apri impostazioni posizione"), "Still asking to enable location")
        app.metrics["waiting_for_new_fix"] = bool(app.find("Stima sospesa.*"))
        app.fix()
        app.active()

    with app.journey("11_stop_and_restore_planner"):
        app.back()
        app.expect("navigation exit confirmation", CONFIRM, "CONTINUA", "INTERROMPI")
        app.tap("INTERROMPI")
        app.expect("planner after stopping", r"Partenza: Posizione iniziale\. Cambia partenza",
                   DESTINATION, ROUTE, "Avvia dalla tua posizione")
        until(lambda: "NavigationService" not in app.services(), "Navigation service still running")
        app.tap(CLOSE)
        app.browse()
        app.check_settings()


def interrupted(_signum, _frame):
    raise Failure("Test interrupted")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True, help="adb serial of a disposable emulator")
    parser.add_argument("--live", action="store_true", required=True, help="allow live app requests")
    parser.add_argument("--disposable-test-avd", action="store_true", required=True,
                        help="confirm only public test data and allow geo, airplane and location changes")
    args = parser.parse_args()
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    try:
        app = GuidanceAVD(args.serial)
        with app.journey("10_isolated_avd"):
            app.preflight()
            app.fix()
            app.launch()
            app.browse()
        recover_route(app)
        try:
            exercise_guidance(app)
        except Failure:
            app.stop_after_failure()
            raise
    except Failure as error:
        raise SystemExit(str(error)) from None


if __name__ == "__main__":
    main()
