import { liveNavigationPosition, navigationPresentation, type NavigationSnapshot, type TransitConfirmation } from '../../domain/navigation';
import type { RouteLeg, RoutePlan } from '../../domain/types';
import type { GttBoardRow } from '../../transit-data/board-model';
import { DEFAULT_WINDOW } from '../../transit-data/scheduled-board';
import { departedRow, departureDay, rowPresentation, rowStatusLines, visibleRows } from '../transit/departure-status';
import { journeyDate, journeyTime } from '../planner/journey-presentation';
import { boardingPlatformHint, changeWindow, legProvenance, PLAN_FRESH_MS, walkDetails } from '../planner/transit-journey';

/**
 * The transit following screen, derived from the native snapshot (the session's source of truth)
 * and, when it is the same journey, the plan the session was started with. GPS cues stay advisory:
 * every transition needs the rider's confirmation.
 */
export type FollowStage = 'starting' | 'access-walk' | 'waiting' | 'riding' | 'transfer' | 'final-walk' | 'arrived' | 'ended';

export interface FollowAction { confirm: TransitConfirmation; label: string }
export interface FollowBoarding {
  /** The plan leg, when the started plan matches the session. */
  leg: RouteLeg | null;
  line?: string;
  headsign?: string;
  stopName?: string;
  stopCode?: string;
  platform?: string;
  platformHint?: string;
  provenance?: string;
  changeTime?: string;
  /** Planned departure (MATO's expected time). */
  departureAt?: number;
  /** The selected departure before boarding, the next connection while aboard. */
  role: 'next' | 'connection';
}
export interface TransitFollowModel {
  stage: FollowStage;
  title: string;
  instruction: string;
  action: FollowAction | null;
  boarding: FollowBoarding | null;
  walk?: ReturnType<typeof walkDetails>;
  /** Where to get off while riding. */
  alighting: { stopName?: string; arrivalAt?: number; provenance?: string } | null;
  /** "Viaggio consultato alle 12:01 · 7 min fa". */
  age: string;
  stale: boolean;
  /** Passed or missed planned times, from the native journeyEnd/nextBoarding fields. */
  warning: string | null;
  /** Straight-line GPS distance or why it is missing; never a confirmation. */
  proximity: string | null;
  livePosition: boolean;
  progress: string;
}

const STAGE_TITLES: Record<FollowStage, string> = {
  starting: 'Avvio del viaggio', 'access-walk': 'Raggiungi la fermata', waiting: 'Attendi alla fermata', riding: 'A bordo',
  transfer: 'Cambio', 'final-walk': 'Verso la destinazione', arrived: 'Sei arrivato', ended: 'Viaggio interrotto',
};

/** Leave long directions and platform information in the scrollable boarding card. */
export function followHeadline(model: TransitFollowModel): string {
  const stop = model.boarding?.stopName;
  switch (model.stage) {
    case 'transfer':
    case 'access-walk': return stop ? `A piedi fino a ${stop}` : model.instruction;
    case 'waiting':
      return model.boarding?.line && stop ? `Linea ${model.boarding.line} · ${stop}` : model.instruction;
    case 'riding':
      return model.alighting?.stopName && !model.livePosition ? `Discesa · ${model.alighting.stopName}` : model.instruction;
    case 'final-walk': return 'Ultimo tratto a piedi';
    default: return model.instruction;
  }
}
const ACTION_LABELS: Record<TransitConfirmation, Partial<Record<FollowStage, string>>> = {
  'walk-complete': { 'access-walk': 'Sono alla fermata', transfer: 'Sono alla fermata', 'final-walk': 'Sono arrivato' },
  board: { waiting: 'Sono a bordo' },
  alight: { riding: 'Sono sceso' },
};

/** The started plan describes this session only when its retrieval time and leg count agree. */
export function sessionPlan(snapshot: NavigationSnapshot, plan: RoutePlan | null): RoutePlan | null {
  const transit = snapshot.transit;
  if (!plan || !transit || snapshot.mode !== 'transit') return null;
  return plan.fetchedAt === transit.fetchedAt && plan.legs.length === transit.legCount ? plan : null;
}

function currentLegs(snapshot: NavigationSnapshot): number[] {
  const transit = snapshot.transit!;
  return transit.sourceLegIndices?.length ? transit.sourceLegIndices : [transit.legIndex];
}

function stageOf(snapshot: NavigationSnapshot, plan: RoutePlan | null): FollowStage {
  const transit = snapshot.transit;
  if (snapshot.status === 'arrived' || transit?.phase === 'complete') return 'arrived';
  if (snapshot.status === 'interrupted' || snapshot.status === 'error') return 'ended';
  if (!transit) return 'starting';
  switch (transit.phase) {
    case 'board': return 'waiting';
    case 'ride': case 'alight': return 'riding';
    case 'transfer': return 'transfer';
    case 'walk': {
      const last = Math.max(...currentLegs(snapshot));
      const transitAhead = plan ? plan.legs.slice(last + 1).some(leg => leg.transitLeg) : transit.nextBoardingAt != null;
      return transitAhead ? 'access-walk' : 'final-walk';
    }
    default: return 'starting';
  }
}

function boardingFor(stage: FollowStage, snapshot: NavigationSnapshot, plan: RoutePlan | null): FollowBoarding | null {
  const transit = snapshot.transit;
  if (!transit || stage === 'arrived' || stage === 'ended' || stage === 'starting' || stage === 'final-walk') return null;
  const legs = currentLegs(snapshot);
  const role: FollowBoarding['role'] = stage === 'riding' ? 'connection' : 'next';
  if (plan) {
    const from = stage === 'waiting' ? legs[0]! : Math.max(...legs) + 1;
    // While aboard, the next connection is the next boarding after this vehicle (not a same-vehicle continuation).
    const leg = plan.legs.slice(from).find(item => item.transitLeg && (stage === 'waiting' || !item.interlineWithPreviousLeg)) ?? null;
    if (!leg) return null;
    return {
      leg, line: leg.line, headsign: leg.headsign, stopName: leg.fromStop?.name ?? leg.from, stopCode: leg.fromStop?.code,
      platform: leg.fromStop?.platformCode, platformHint: boardingPlatformHint(leg), departureAt: leg.departureAt, role,
    };
  }
  if (stage === 'waiting') return { leg: null, line: transit.line, headsign: transit.headsign, stopName: transit.from, departureAt: transit.departureAt, role };
  return transit.nextBoardingAt != null ? { leg: null, departureAt: transit.nextBoardingAt, role } : null;
}

/** The next boarding of the followed journey, without time-dependent wording (for the live board). */
export function followBoarding(snapshot: NavigationSnapshot, startedPlan: RoutePlan | null): FollowBoarding | null {
  const plan = sessionPlan(snapshot, startedPlan);
  return boardingFor(stageOf(snapshot, plan), snapshot, plan);
}

const minutesAgo = (ms: number) => Math.max(0, Math.floor(ms / 60_000));

export function transitFollowModel(snapshot: NavigationSnapshot, startedPlan: RoutePlan | null, now: number): TransitFollowModel {
  const plan = sessionPlan(snapshot, startedPlan);
  const stage = stageOf(snapshot, plan);
  const transit = snapshot.transit;
  const presentation = navigationPresentation(snapshot, now);
  const confirm = transit?.confirmation
    ?? (transit?.canConfirmWalking ? 'walk-complete' : transit?.canConfirmBoarding ? 'board' : transit?.canConfirmAlighting ? 'alight' : undefined);
  const label = confirm ? ACTION_LABELS[confirm][stage] : undefined;
  const action = confirm && label ? { confirm, label } : null;
  const fetchedAt = transit?.fetchedAt ?? plan?.fetchedAt;
  const ageMs = fetchedAt != null ? now - fetchedAt : 0;
  const stale = ageMs >= PLAN_FRESH_MS;
  const age = fetchedAt == null ? 'Consultazione del viaggio non disponibile'
    : departureDay(fetchedAt, now) || ageMs >= 3_600_000 ? `Viaggio consultato il ${journeyDate(fetchedAt)} alle ${journeyTime(fetchedAt)}`
    : `Viaggio consultato alle ${journeyTime(fetchedAt)} · ${minutesAgo(ageMs) < 1 ? 'meno di 1 min fa' : `${minutesAgo(ageMs)} min fa`}`;
  const alightingLeg = plan && transit && stage === 'riding' ? plan.legs[Math.max(...currentLegs(snapshot))] : undefined;
  const alighting = stage === 'riding' ? {
    stopName: alightingLeg?.toStop?.name ?? alightingLeg?.to ?? transit?.to, arrivalAt: alightingLeg?.arrivalAt ?? transit?.arrivalAt,
    provenance: alightingLeg ? legProvenance(alightingLeg, stale).label : undefined,
  } : null;
  const boarding = boardingFor(stage, snapshot, plan);
  if (boarding?.leg && plan) {
    boarding.provenance = legProvenance(boarding.leg, stale).label;
    if (stage === 'riding') boarding.changeTime = changeWindow(plan, boarding.leg, stale)?.detail;
  }
  const walkLeg = transit && (stage === 'access-walk' || stage === 'transfer' || stage === 'final-walk') ? plan?.legs[transit.legIndex] : undefined;
  const livePosition = liveNavigationPosition(snapshot, now);
  const manualAlighting = alighting?.stopName
    ? `Discesa prevista a ${alighting.stopName}. Verifica gli annunci del mezzo e conferma dopo essere sceso.`
    : 'Verifica la fermata e conferma dopo essere sceso.';
  let proximity: string | null = null;
  if (transit && stage !== 'arrived' && stage !== 'ended') {
    if (snapshot.manualTransit) proximity = 'Viaggio manuale · senza GPS, voce o avvisi in background.';
    else if (livePosition && transit.proximityAvailable !== false && snapshot.distanceToManeuverMeters != null) {
      const meters = snapshot.distanceToManeuverMeters;
      proximity = `Circa ${meters < 1000 ? `${Math.round(meters / 10) * 10} m` : `${(meters / 1000).toFixed(1).replace('.', ',')} km`} in linea d’aria · solo indicativo`;
    } else if (transit.proximityAvailable === false) proximity = 'Vicinanza non disponibile per questa tratta: conferma manualmente.';
    else proximity = 'Posizione non disponibile: conferma ogni passaggio manualmente.';
  }
  return {
    stage, title: STAGE_TITLES[stage],
    instruction: snapshot.status === 'interrupted' ? presentation.instruction : stage === 'ended' ? presentation.quality
      : alighting && !livePosition ? manualAlighting : snapshot.instruction ?? (stage === 'starting' ? 'Preparazione del viaggio' : presentation.instruction),
    action, boarding, alighting, age, stale, walk: walkLeg?.mode === 'walk' ? walkDetails(walkLeg) : undefined,
    warning: presentation.transitWarning, proximity, livePosition,
    progress: transit ? (transit.sourceLegIndices && transit.sourceLegIndices.length > 1
      ? `Tratte ${transit.legIndex + 1}–${Math.max(...transit.sourceLegIndices) + 1} di ${transit.legCount}`
      : `Tratta ${transit.legIndex + 1} di ${transit.legCount}`) : '',
  };
}

// ---------------------------------------------------------------------------------------------
// Live departure for the next boarding, from the stop's GTT board

const normalizedDestination = (name?: string) => name?.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

function compatibleService(row: GttBoardRow, leg: RouteLeg) {
  if (leg.serviceDate && row.gtt.serviceDate && row.gtt.serviceDate !== leg.serviceDate) return false;
  if (leg.line && row.line && leg.line.trim().toUpperCase() !== row.line.trim().toUpperCase()) return false;
  const expected = normalizedDestination(leg.headsign);
  const actual = normalizedDestination(row.headsign ?? row.destination);
  return !expected || !actual || expected === actual;
}

export interface BoardingMatch { row: GttBoardRow; method: 'trip' | 'schedule' }

/**
 * Joins the selected service to a GTT board row: by GTT trip ID (and service date), else by the same
 * line with the same scheduled departure at this stop when exactly one row qualifies. Anything else
 * is unmatched; the rider sees "Corsa non confermata" rather than a guessed vehicle.
 */
export function matchBoardingRow(rows: readonly GttBoardRow[], leg: RouteLeg): BoardingMatch | null {
  const eligible = rows.filter(row => !row.gtt.frequency && compatibleService(row, leg));
  const trip = /^mato:gtt:([A-Za-z0-9_.-]+)$/.exec(leg.tripId ?? '')?.[1];
  // One trip ID can run every day. Frequency templates do not identify a vehicle.
  if (trip && leg.serviceDate) {
    const exact = eligible.filter(row => row.gtt.tripId === trip && row.gtt.serviceDate === leg.serviceDate);
    if (exact.length === 1) return { row: exact[0]!, method: 'trip' };
  }
  // Only a known timetable time can identify a service: a scheduled leg's own time, or a prediction's
  // supplied timetable time. A predicted time without one would match whatever is scheduled then.
  const scheduled = leg.scheduledDepartureAt ?? (leg.timingStatus === 'scheduled' ? leg.departureAt : undefined);
  const line = leg.line?.trim().toUpperCase();
  if (scheduled == null || !line) return null;
  // 08:04:59 and 08:05:00 are near each other but are different timetable minutes.
  const candidates = eligible.filter(row => row.event === 'departure' && row.line?.trim().toUpperCase() === line && row.scheduledAt != null
    && Math.floor(row.scheduledAt / 60_000) === Math.floor(scheduled / 60_000));
  return candidates.length === 1 ? { row: candidates[0]!, method: 'schedule' } : null;
}

export interface LiveBoarding {
  state: 'matched' | 'unconfirmed' | 'unavailable' | 'loading';
  /** Time to show, from the board row when matched. */
  timeText?: string;
  day?: string;
  event?: GttBoardRow['event'];
  sourceUpdatedAt?: number;
  live: boolean;
  status?: string;
  provenance: string;
  note?: string;
  tone: 'live' | 'scheduled' | 'caution' | 'disruption' | 'neutral';
  /** When the selected service is unconfirmed: the line's next passages at this stop, never presented as that service. */
  sameLine?: { id: string; time: string; provenance: string; live: boolean; headsign?: string }[];
}

/** Key of the timeline step being followed, matching `journeyTimeline` keys. */
export function currentStepKey(snapshot: NavigationSnapshot, plan: RoutePlan | null): string | undefined {
  const transit = snapshot.transit;
  if (!plan || !transit) return undefined;
  const legs = currentLegs(snapshot);
  const leg = plan.legs[legs[0]!];
  if (!leg) return undefined;
  if (transit.phase === 'board') return `board:${leg.id}`;
  if (transit.phase === 'ride' || transit.phase === 'alight') return `ride:${leg.id}`;
  if (transit.phase === 'walk' || transit.phase === 'transfer') return `walk:${leg.id}`;
  return undefined;
}

/** A departure outside the normal GTT window cannot be disproved by today's board. */
export function boardingCheckAt(leg: RouteLeg | null): number | undefined {
  const expected = leg?.departureAt;
  const scheduled = leg?.scheduledDepartureAt;
  const first = expected == null ? scheduled : scheduled == null ? expected : Math.min(expected, scheduled);
  return first === undefined ? undefined : first - DEFAULT_WINDOW.horizonMs;
}

export function liveBoarding(input: { leg: RouteLeg | null; rows: readonly GttBoardRow[] | null; boardAvailable: boolean; loading: boolean; error?: string; now: number }): LiveBoarding {
  if (!input.leg || !input.boardAvailable) return { state: 'unavailable', live: false, provenance: 'Partenze dal vivo non disponibili per questa fermata', tone: 'neutral' };
  const checkAt = boardingCheckAt(input.leg);
  if (checkAt !== undefined && checkAt > input.now) {
    return { state: 'unavailable', live: false, provenance: 'È presto per la verifica alla fermata. Controlla le partenze più tardi.', tone: 'neutral' };
  }
  if (!input.rows) return input.loading
    ? { state: 'loading', live: false, provenance: 'Cerco la partenza alla fermata…', tone: 'neutral' }
    : { state: 'unavailable', live: false, provenance: input.error || 'Partenze della fermata non disponibili', tone: 'caution' };
  const rows = visibleRows(input.rows, input.now);
  const match = matchBoardingRow(rows, input.leg);
  if (!match) {
    const line = input.leg.line?.trim().toUpperCase();
    const leg = input.leg;
    const sameLine = line ? rows.filter(row => row.line?.trim().toUpperCase() === line && compatibleService(row, leg)).slice(0, 2).map(row => {
      const view = rowPresentation(row, input.now);
      return { id: row.id, headsign: row.headsign ?? row.destination, time: view.timeText, provenance: view.statusText === view.provenance ? view.provenance : `${view.statusText} · ${view.provenance}`, live: view.live };
    }) : [];
    // The latest board still lists the trip, but its time and grace have passed. GTT did
    // not drop it: say that the time passed rather than that the trip is missing.
    const passed = matchBoardingRow(input.rows, input.leg);
    const missing = passed && departedRow(passed.row, input.now)
      ? { status: 'Orario superato', provenance: 'L’orario GTT di questa corsa è passato. Verifica alla fermata.' }
      : { status: 'Corsa non confermata', provenance: 'La corsa scelta non risulta tra le partenze GTT della fermata' };
    return { state: 'unconfirmed', live: false, ...missing, tone: 'caution', ...(sameLine.length ? { sameLine } : {}) };
  }
  const view = rowPresentation(match.row, input.now);
  const cancelled = view.row.realtimeState === 'cancelled';
  // As on the board, an old estimate leaves the timetable time in front and states its own age.
  const stale = view.row.gtt.realtime === 'stale' && !view.scheduledHeadline;
  return {
    state: 'matched', timeText: view.timeText, live: view.live, ...rowStatusLines(view),
    day: departureDay(view.at, input.now), event: view.row.event,
    sourceUpdatedAt: view.scheduledHeadline ? undefined : view.row.sourceUpdatedAt,
    note: [match.method === 'schedule' ? 'Corsa abbinata per linea e orario programmato' : undefined, view.note].filter(Boolean).join(' · ') || undefined,
    tone: cancelled ? 'disruption' : view.live ? 'live' : stale ? 'caution' : 'scheduled',
  };
}

export interface VoiceControl {
  visible: boolean;
  enabled: boolean;
  /** Accessible name: the action when available, otherwise why it is not. */
  label: string;
  icon: 'volume-high-outline' | 'volume-mute-outline';
  muted: boolean;
}
/**
 * Mute for spoken transit announcements, as in road guidance: shown for a live session, disabled
 * while the offline Italian voice is being prepared or when none is installed.
 */
export function voiceControl(snapshot: Pick<NavigationSnapshot, 'sessionId' | 'status' | 'voice' | 'manualTransit'>, busy: boolean): VoiceControl {
  const terminal = snapshot.status === 'arrived' || snapshot.status === 'interrupted' || snapshot.status === 'error' || snapshot.status === 'stopped' || snapshot.status === 'idle';
  const muted = snapshot.voice === 'muted';
  const available = snapshot.voice === 'ready' || muted;
  return {
    visible: !!snapshot.sessionId && !terminal && !snapshot.manualTransit, enabled: available && !busy, muted,
    label: muted ? 'Attiva voce' : snapshot.voice === 'ready' ? 'Disattiva voce' : snapshot.voice === 'initializing' ? 'Preparazione voce' : 'Voce non disponibile',
    icon: muted ? 'volume-mute-outline' : 'volume-high-outline',
  };
}
