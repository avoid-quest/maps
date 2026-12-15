import { useEffect } from 'react';
import Constants from 'expo-constants';
import type { NavigationSnapshot } from '../../domain/navigation';
import type { GuidanceMapState } from './useGuidanceCamera';

/**
 * Emulator QA diagnostic: one `[guidance-trace]` logcat row per native snapshot with the accepted
 * fix, the snap, the maneuver and the camera frame, so synthetic GPS replays can be measured.
 * It contains coordinates, so it exists only in QA builds made with AVOID_MAPS_GUIDANCE_TRACE=1
 * (see tests/android-qa/gps); release builds never enable it.
 */
export const guidanceTraceEnabled = Constants.expoConfig?.extra?.guidanceTrace === true;

const fixed = (value: number | undefined, digits: number) => value === undefined ? undefined : Math.round(value * 10 ** digits) / 10 ** digits;

export function guidanceTraceRow(snapshot: NavigationSnapshot, guidance: GuidanceMapState | null, now: number) {
  const { location: fix, snappedLocation: snap, upcomingManeuver: up, routeProgress: progress } = snapshot;
  const frame = guidance?.frame;
  const puck = guidance?.puck;
  return {
    at: now, rev: snapshot.revision, status: snapshot.status, problem: snapshot.problem, usable: snapshot.locationUsable,
    align: snapshot.alignment, uncertain: snapshot.projectionUncertain, routeRev: snapshot.routeRevision,
    fix: fix && { lat: fixed(fix.latitude, 7), lon: fixed(fix.longitude, 7), acc: fixed(fix.accuracyMeters, 1), spd: fix.speedMps, crs: fix.course, el: fix.elapsedMs },
    snap: snap && { lat: fixed(snap.latitude, 7), lon: fixed(snap.longitude, 7) },
    traveled: progress?.traveledMeters, step: progress?.stepIndex,
    up: up && { id: up.id, type: up.type, mod: up.modifier, gi: up.geometryIndex }, dist: fixed(snapshot.distanceToManeuverMeters, 1), instruction: snapshot.instruction,
    then: snapshot.followingManeuver && { id: snapshot.followingManeuver.id, gi: snapshot.followingManeuver.geometryIndex, m: snapshot.followingManeuver.afterUpcomingMeters },
    northUp: guidance?.frame ? guidance.frame.bearing === 0 && guidance.frame.pitch === 0 : undefined, remain: fixed(snapshot.distanceRemainingMeters, 0), eta: fixed(snapshot.durationRemainingSeconds, 0),
    intent: guidance?.intent,
    frame: frame && {
      key: frame.key.split(':')[0], lat: fixed(frame.center.latitude, 7), lon: fixed(frame.center.longitude, 7),
      bearing: fixed(frame.bearing, 1), zoom: frame.zoom, pitch: frame.pitch, ms: frame.durationMs, lead: frame.leadMeters,
    },
    puck: puck && { lat: fixed(puck.coordinate.latitude, 7), lon: fixed(puck.coordinate.longitude, 7), heading: fixed(puck.heading ?? undefined, 1), kind: puck.kind },
  };
}

/** Logs one row per snapshot revision while the QA flag is compiled in; otherwise does nothing. */
export function useGuidanceTrace(snapshot: NavigationSnapshot, guidance: GuidanceMapState | null) {
  const row = guidanceTraceEnabled && snapshot.sessionId ? guidanceTraceRow(snapshot, guidance, Date.now()) : null;
  const key = row ? `${snapshot.revision}:${guidance?.frame?.key ?? ''}:${guidance?.intent ?? ''}` : '';
  useEffect(() => {
    if (row) console.log(`[guidance-trace] ${JSON.stringify(row)}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one row per snapshot revision and frame
  }, [key]);
}
