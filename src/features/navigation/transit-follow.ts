import { liveNavigationPosition, navigationPresentation, type NavigationSnapshot, type TransitConfirmation } from '../../domain/navigation';
import type { RouteLeg, RoutePlan } from '../../domain/types';
import { boardDepartures, type Departure, type StopBoard } from '../../services/mato-transit';
import { boardStale, departedRow, departureDay, departureView, visibleDepartures } from '../transit/departure-status';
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
// The next boarding on its stop's MATO board

/** The stop board is checked from this long before the planned departure. */
export const FOLLOW_CHECK_MS = 60 * 60_000;

/**
 * The planned trip on its stop board: the same MATO trip on the same service date. Planner and
 * board come from the same MATO data, so nothing is matched by line or destination. A trip can pass
 * the stop twice (a loop line): a known timetable time must then be the visit's own, to the minute.
 */
export function matchBoardingDeparture(departures: readonly Departure[], leg: RouteLeg): Departure | null {
  const trip = /^mato:([A-Za-z0-9]{1,16}:[A-Za-z0-9_.-]{1,64})$/.exec(leg.tripId ?? '')?.[1];
  if (!trip || !leg.serviceDate) return null;
  const scheduled = leg.scheduledDepartureAt ?? (leg.timingStatus === 'prediction' ? undefined : leg.departureAt);
  const minute = (at: number) => Math.floor(at / 60_000);
  const matches = departures.filter(item => item.tripId === trip && item.serviceDate === leg.serviceDate
    && (scheduled === undefined || minute(item.scheduledAt) === minute(scheduled)));
  return matches.length === 1 ? matches[0]! : null;
}

export interface LiveBoarding {
  state: 'matched' | 'unconfirmed' | 'unavailable' | 'loading';
  /** Time to show, from the board row when matched. */
  timeText?: string;
  day?: string;
  /** A current prediction within the hour, in whole minutes. */
  countdown?: number;
  status?: string;
  provenance: string;
  tone: 'prediction' | 'scheduled' | 'caution' | 'disruption' | 'neutral';
  /** When the selected trip is unconfirmed: the line's next departures here, never presented as that trip. */
  sameLine?: { id: string; time: string; label: string; headsign?: string }[];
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

/** A departure far ahead cannot be confirmed or disproved by the stop's next departures. */
export function boardingCheckAt(leg: RouteLeg | null): number | undefined {
  const expected = leg?.departureAt;
  const scheduled = leg?.scheduledDepartureAt;
  const first = expected == null ? scheduled : scheduled == null ? expected : Math.min(expected, scheduled);
  return first === undefined ? undefined : first - FOLLOW_CHECK_MS;
}

export function liveBoarding(input: { leg: RouteLeg | null; board: StopBoard | null; boardAvailable: boolean; loading: boolean; error?: string; now: number }): LiveBoarding {
  const { leg, board, now } = input;
  if (!leg || !input.boardAvailable) return { state: 'unavailable', provenance: 'Partenze della fermata non disponibili per questa tratta', tone: 'neutral' };
  const checkAt = boardingCheckAt(leg);
  if (checkAt !== undefined && checkAt > now) {
    return { state: 'unavailable', provenance: 'È presto per la verifica alla fermata. Controlla le partenze più tardi.', tone: 'neutral' };
  }
  if (!board) return input.loading
    ? { state: 'loading', provenance: 'Cerco la partenza alla fermata…', tone: 'neutral' }
    : { state: 'unavailable', provenance: input.error || 'Partenze della fermata non disponibili', tone: 'caution' };
  const stale = boardStale(board, now);
  const match = matchBoardingDeparture(board.departures, leg);
  if (match && !departedRow(match, now)) {
    const view = departureView(match, now, stale);
    return {
      state: 'matched', timeText: view.time, day: departureDay(view.at, now), status: view.label,
      ...(view.countdown !== undefined ? { countdown: view.countdown } : {}),
      provenance: [view.detail, `MATO · aggiornato alle ${journeyTime(board.fetchedAt)}`].filter(Boolean).join(' · '),
      tone: view.tone === 'cancelled' ? 'disruption' : view.tone === 'stale' ? 'caution' : view.tone,
    };
  }
  if (match) return { state: 'unconfirmed', status: 'Orario superato', provenance: 'L’orario di questa corsa è passato. Verifica alla fermata.', tone: 'caution' };
  // Past the last listed departure of this line, the board says nothing about the trip yet.
  const line = leg.line?.trim();
  const listed = line ? boardDepartures(board, line) : [];
  const planned = leg.scheduledDepartureAt ?? leg.departureAt;
  if (line && planned !== undefined && !listed.some(item => item.scheduledAt >= planned) && board.patterns.some(item => item.line === line && item.full)) {
    return { state: 'unavailable', provenance: 'La corsa non è ancora tra le prossime partenze della fermata.', tone: 'neutral' };
  }
  const sameLine = line ? visibleDepartures(board, now, line).slice(0, 2).map(item => {
    const view = departureView(item, now, stale);
    return { id: item.id, time: view.time, label: view.label, ...(item.headsign ? { headsign: item.headsign } : {}) };
  }) : [];
  return {
    state: 'unconfirmed', status: 'Corsa non confermata', provenance: 'La corsa scelta non risulta tra le partenze MATO della fermata',
    tone: 'caution', ...(sameLine.length ? { sameLine } : {}),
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
