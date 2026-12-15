import type { Coordinate, RouteLeg, RoutePlan, TravelMode } from './types';
import fixPolicy from '../../modules/avoid-navigation/android/src/main/assets/road-guidance-policy.json';

/** Same packaged policy as native fix admission; a replanning origin must meet the walking start bound. */
export const navigationFixPolicy = {
  maximumFixAgeMillis: fixPolicy.maximumFixAgeMillis,
  originAccuracyMeters: fixPolicy.walk.startAccuracyMeters,
} as const;

export type RoadMode = 'walk' | 'bicycle' | 'car';
export type NavigationStatus = 'idle' | 'waiting-for-fix' | 'routing' | 'navigating' | 'location-degraded' | 'off-route' | 'rerouting' | 'arrived' | 'stopped' | 'interrupted' | 'error';
export type CheckpointLeg = Omit<RouteLeg, 'id' | 'steps' | 'intermediateStops' | 'realTime'>;
export interface NavigationSnapshot {
  revision: number;
  sessionId: string | null;
  status: NavigationStatus;
  mode: TravelMode | null;
  destination?: Coordinate;
  voice: 'initializing' | 'ready' | 'muted' | 'unavailable';
  notificationGranted: boolean;
  /** App-only transit. No positioning, background service or speech. */
  manualTransit?: boolean;
  /** Independent of retained route/admission errors: only a current accepted fix is usable. */
  locationUsable?: boolean;
  /** Sustained movement behind the start of a straight walking route. No turn is implied. */
  walkingAway?: boolean;
  /** The current position does not support a turn countdown. No detour has been confirmed. */
  projectionUncertain?: boolean;
  location?: NavigationFix;
  instruction?: string;
  nextInstruction?: string;
  distanceToManeuverMeters?: number;
  distanceRemainingMeters?: number;
  durationRemainingSeconds?: number;
  destinationDistanceMeters?: number;
  /** Planned road endpoint on arrival. It can differ from the selected destination. */
  routeEnd?: Coordinate;
  routeRevision?: number;
  /** The next maneuver (Ferrostar's remainingSteps[1]); `instruction` is its Italian text. */
  upcomingManeuver?: GuidanceManeuver;
  /** The maneuver after it (`nextInstruction`), with the distance/time separating the two. */
  followingManeuver?: FollowingManeuver;
  /** Snapped progress measured on the bridged route geometry, for the traveled/remaining split. */
  routeProgress?: RouteProgress;
  /** Ferrostar's route-snapped position; credible only while `alignment` is `aligned`. */
  snappedLocation?: Coordinate;
  alignment?: 'aligned' | 'deviating' | 'unknown';
  /** Events omit an unchanged route; null or a terminal session clears it. Reads include the full route. */
  route?: { geometry: Coordinate[]; source: string; fetchedAt: number; transitLegs?: CheckpointLeg[] } | null;
  problem?: 'location-permission' | 'location-disabled' | 'location-stale' | 'location-inaccurate' | 'location-unavailable'
    | 'route-unavailable' | 'route-invalid' | 'route-network' | 'route-timeout' | 'route-not-started' | 'rate-limit' | 'reroute-limit'
    | 'native-error' | 'transit-replan-needed' | 'engine-unavailable' | 'service-unavailable';
  /** Wall-clock start of the current position wait (road modes). */
  waitingSinceMs?: number;
  /** Latest received fix, accepted or not: accuracy and provider only, never coordinates. */
  lastFixAccuracyMeters?: number;
  fixProvider?: 'gps' | 'fused' | 'network' | 'other';
  /** Accuracy the session currently needs (start bound while waiting, guidance bound afterwards). */
  requiredAccuracyMeters?: number;
  /** Set once the start wait settled without a usable fix; Retry and Stop stay available. */
  startTimedOut?: boolean;
  bestRejectedAccuracyMeters?: number;
  /** Walking started from a fix outside the normal start bound; shown, never hidden. */
  reducedAccuracyStartMeters?: number;
  /** Latest accepted guidance fix is worse than the mode's normal accuracy (guidance continues up to 50 m). */
  reducedPrecisionMeters?: number;
  transit?: {
    phase: 'walk' | 'board' | 'ride' | 'alight' | 'transfer' | 'complete';
    legIndex: number; legCount: number; line?: string; headsign?: string; from?: string; to?: string;
    departureAt?: number; arrivalAt?: number; timingStatus: 'scheduled' | 'prediction' | 'cancelled' | 'unknown'; fetchedAt: number;
    canConfirmWalking: boolean; canConfirmBoarding: boolean; canConfirmAlighting: boolean;
    sourceLegIndices?: number[]; proximityAvailable?: boolean;
    /** Planned end of the whole journey and the next boarding still ahead (while aboard: the next connection). */
    journeyArrivalAt?: number; nextBoardingAt?: number;
    confirmation?: TransitConfirmation;
    canUndo?: boolean;
  };
  canRetry: boolean;
}
/** An accepted fix. Kinematics are present only when the platform supplied finite values. */
export interface NavigationFix extends Coordinate {
  accuracyMeters: number;
  /** Course while moving at 1 m/s or more (legacy field kept for older consumers). */
  bearing?: number;
  /** Provider sample time (ms). GNSS time can differ from the device clock: never age it against Date.now(). */
  timestamp: number;
  /** Device clock when the interface first received this fix. Set by the navigation controller. */
  receivedAt?: number;
  speedMps?: number;
  speedAccuracyMps?: number;
  /** Course over ground in [0, 360), with its 68% accuracy when the platform reports one. */
  course?: number;
  courseAccuracyDegrees?: number;
  /** Monotonic sample time (Android elapsed realtime, ms): intervals, never wall time. */
  elapsedMs?: number;
}
export type ManeuverModifier = 'uturn' | 'sharp right' | 'right' | 'slight right' | 'straight' | 'slight left' | 'left' | 'sharp left';
/** Raw OSRM maneuver facts; `id` is stable for one route revision and changes on every reroute. */
export interface GuidanceManeuver {
  id: string;
  stepIndex: number;
  /** Index of the maneuver point in the immutable route geometry of the same revision. */
  geometryIndex: number;
  /** OSRM maneuver type, passed through unchanged; unknown values must not be guessed into turns. */
  type: string;
  modifier?: ManeuverModifier;
  exit?: number;
  name?: string;
  ref?: string;
  instruction: string;
  latitude?: number;
  longitude?: number;
  bearingBefore?: number;
  bearingAfter?: number;
  drivingSide?: 'left' | 'right';
}
export interface FollowingManeuver extends GuidanceManeuver {
  afterUpcomingMeters: number;
  afterUpcomingSeconds: number;
}
export interface RouteProgress {
  traveledMeters: number;
  routeLengthMeters: number;
  /** Route-geometry segment holding the snapped position. */
  segmentIndex: number;
  stepIndex: number;
}
export interface NavigationStart { destination: Coordinate; mode: RoadMode }
export interface TransitNavigationStart { plan: RoutePlan; origin: Coordinate; destination: Coordinate }
export type TransitConfirmation = 'board' | 'alight' | 'walk-complete';
export type TransitAction = TransitConfirmation | 'undo';
export interface NavigationPreparation { transit: boolean; newSession: boolean; manualTransit: boolean }
/** Native owns the session; attaching the interface never starts positioning or routing. */
export interface NavigationPlatform {
  supported: boolean;
  prepareStart(options: NavigationPreparation, current: () => boolean): Promise<void>;
  startNavigation(options: NavigationStart): Promise<NavigationSnapshot>;
  startTransitNavigation(options: TransitNavigationStart): Promise<NavigationSnapshot>;
  confirmTransitStep(sessionId: string, action: TransitAction): Promise<NavigationSnapshot>;
  stopNavigation(sessionId: string | null): Promise<NavigationSnapshot>;
  retryNavigation(sessionId: string): Promise<NavigationSnapshot>;
  setMuted(sessionId: string, muted: boolean): Promise<NavigationSnapshot>;
  getSnapshot(): Promise<NavigationSnapshot>;
  subscribe(listener: (snapshot: NavigationSnapshot) => void): () => void;
}
export const idleNavigation: NavigationSnapshot = {
  revision: 0, sessionId: null, status: 'idle', mode: null,
  voice: 'unavailable', notificationGranted: false, locationUsable: false, canRetry: false,
};
export function navigationVisible(snapshot: NavigationSnapshot): boolean {
  return snapshot.status !== 'idle' && snapshot.status !== 'stopped';
}
/** One sample: a re-read or re-published snapshot carries the same fix again. */
function sameFix(a: NavigationFix, b: NavigationFix): boolean {
  return a.timestamp === b.timestamp && a.elapsedMs === b.elapsedMs
    && a.latitude === b.latitude && a.longitude === b.longitude && a.accuracyMeters === b.accuracyMeters;
}

/** Stamps a fix the interface has not seen before with the device clock; a known fix keeps its first receipt. */
export function receivedFix(next: NavigationFix | undefined, previous: NavigationFix | undefined, now: number): NavigationFix | undefined {
  if (!next) return next;
  const first = previous && previous.receivedAt !== undefined && sameFix(next, previous) ? previous.receivedAt : now;
  return next.receivedAt === first ? next : { ...next, receivedAt: first };
}

/**
 * Whether the interface may still rely on native's verdict that the fix was current. Native judges
 * fix age on its monotonic clock. Here only the device clock is used: GNSS time can run seconds
 * ahead of or behind it. A clock stepped back since receipt cannot be measured and waits for the next fix.
 */
function heldWithin(location: NavigationFix, now: number, maximumMs: number): boolean {
  if (location.receivedAt === undefined) return true;
  const held = now - location.receivedAt;
  return Number.isFinite(held) && held >= 0 && held <= maximumMs;
}

const LIVE_STATUSES = new Set<NavigationStatus>(['navigating', 'off-route', 'rerouting', 'routing']);
/** A resumed interface can render before the native watchdog publishes its next state.
 * A retained position must not revive obsolete turns, proximity cues or automatic camera moves.
 */
export function liveNavigationPosition(snapshot: NavigationSnapshot, now: number): boolean {
  if (!snapshot.location || !snapshot.locationUsable || snapshot.manualTransit || !LIVE_STATUSES.has(snapshot.status)) return false;
  const maximumAge = snapshot.mode === 'transit' ? fixPolicy.transit.maximumFixAgeMillis : navigationFixPolicy.maximumFixAgeMillis;
  return heldWithin(snapshot.location, now, maximumAge);
}

/** A retained dot is not a usable origin after the native session reports a lost or poor fix. */
export function navigationLocationForReplan(snapshot: NavigationSnapshot, now = Date.now()): Coordinate | null {
  const location = snapshot.location;
  if (!location || snapshot.locationUsable !== true || snapshot.status === 'location-degraded'
    || (snapshot.problem && snapshot.problem !== 'transit-replan-needed')) return null;
  if (!heldWithin(location, now, navigationFixPolicy.maximumFixAgeMillis)
    || !Number.isFinite(location.accuracyMeters) || location.accuracyMeters <= 0 || location.accuracyMeters > navigationFixPolicy.originAccuracyMeters
    || !Number.isFinite(location.latitude) || Math.abs(location.latitude) > 90
    || !Number.isFinite(location.longitude) || Math.abs(location.longitude) > 180) return null;
  return { latitude: location.latitude, longitude: location.longitude };
}

const statuses: Record<NavigationStatus, string> = {
  idle: 'Preparazione', 'waiting-for-fix': 'Cerco la posizione', routing: 'Calcolo percorso',
  navigating: 'Navigazione', 'location-degraded': 'Guida in pausa', 'off-route': 'Fuori percorso', rerouting: 'Ricalcolo',
  arrived: 'Sei arrivato', stopped: 'Navigazione terminata', interrupted: 'Guida interrotta', error: 'Guida non disponibile',
};
const problems: Record<NonNullable<NavigationSnapshot['problem']>, string> = {
  'location-permission': 'La posizione precisa non è autorizzata. Abilitala nelle impostazioni dell’app.',
  'location-disabled': 'La posizione del dispositivo è disattivata. Riattivala per proseguire.',
  'location-stale': 'In attesa di una posizione aggiornata.',
  'location-inaccurate': 'Posizione poco precisa.',
  'location-unavailable': 'Nessuna posizione ricevuta. Spostati all’aperto, controlla che la posizione sia attiva e riprova.',
  'route-unavailable': 'Servizio di percorso non disponibile. Riprova più tardi.',
  'route-invalid': 'Il percorso ricevuto non è utilizzabile. Riprova.',
  'route-network': 'Calcolo non riuscito. Controlla la rete e riprova.',
  'route-timeout': 'Il servizio di percorso non ha risposto in tempo. Riprova.',
  'route-not-started': 'Il percorso ricevuto non può essere seguito. Riprova.',
  'rate-limit': 'Troppe richieste. Riprova più tardi.',
  'reroute-limit': 'Ricalcolo automatico sospeso. Controlla la posizione e riprova.',
  'native-error': 'La navigazione si è interrotta. Riprova dalla tua posizione attuale.',
  'transit-replan-needed': 'Viaggio da aggiornare. Scegli un nuovo percorso.',
  'engine-unavailable': 'Il motore di navigazione non è disponibile. Interrompi la sessione e riapri l’app.',
  'service-unavailable': 'Android non ha avviato il servizio di navigazione. Mantieni l’app visibile e riprova.',
};
const meters = (value: number) => value < 1000 ? `${Math.round(value)} m` : `${(value / 1000).toFixed(1).replace('.', ',')} km`;
const elapsed = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
};
/** Grace before a planned time counts as passed; provider times are minute-granular. */
const TRANSIT_TIME_GRACE_MS = 60_000;

export interface NavigationPresentation {
  header: string; instruction: string; quality: string;
  retryLabel: 'Riprendi' | 'Ricalcola' | 'Riprova' | null;
  /** Elapsed wait and current vs required accuracy; accuracy only, never coordinates. */
  signal: string | null;
  /** Reduced-start or reduced-precision label while guidance continues. */
  precision: string | null;
  /** Expired journey or missed boarding: shown at once with a replanning action. */
  transitWarning: string | null;
  guiding: boolean; paused: boolean; searching: boolean; terminal: boolean;
}

/** All navigation panel wording, derived from the native snapshot alone so it is unit-testable. */
/** [starting]: a Start command is in flight (permission prompt, service promotion) before any session snapshot. */
export function navigationPresentation(snapshot: NavigationSnapshot, now: number, arrival: string | null = null, starting = false): NavigationPresentation {
  const terminal = snapshot.status === 'arrived' || snapshot.status === 'interrupted' || snapshot.status === 'error';
  const transitMode = snapshot.mode === 'transit';
  const cues = liveNavigationPosition(snapshot, now);
  // Manual transit following does not need GPS; only its advisory proximity cues do.
  const walkingAway = snapshot.mode === 'walk' && snapshot.status === 'navigating' && cues && snapshot.walkingAway === true;
  const uncertain = !transitMode && snapshot.status === 'navigating' && cues && snapshot.projectionUncertain === true;
  const weakSignal = (snapshot.location?.accuracyMeters ?? Infinity) > fixPolicy.deviationAccuracyMeters;
  const guiding = snapshot.status === 'navigating' && (transitMode || cues) && !walkingAway && !uncertain;
  // Only a location loss pauses road guidance; routing, off-route and rerouting keep their own headers.
  const paused = !terminal && !transitMode && !!snapshot.location && (snapshot.status === 'location-degraded'
    || (snapshot.status === 'navigating' && !cues));
  const neverLocated = !snapshot.location;
  const notFound = !transitMode && !terminal && (snapshot.startTimedOut === true || (snapshot.status === 'location-degraded' && neverLocated));
  const searching = !transitMode && !terminal && (snapshot.status === 'waiting-for-fix' || notFound);
  const retryLabel = !snapshot.canRetry ? null
    : snapshot.status === 'interrupted' ? 'Riprendi'
      : uncertain && !weakSignal ? 'Ricalcola'
        : snapshot.problem || snapshot.status === 'off-route' || searching ? 'Riprova' : null;
  const required = snapshot.requiredAccuracyMeters;
  const accuracy = snapshot.lastFixAccuracyMeters;
  const needs = required != null ? `, serve ±${Math.round(required)} m` : '';
  const current = accuracy != null ? `Segnale ±${Math.round(accuracy)} m${needs}` : 'Nessun segnale ricevuto';

  let header: string;
  if (walkingAway) header = 'Controlla la direzione';
  else if (uncertain) header = weakSignal ? 'Posizione incerta' : 'Verifica la posizione';
  else if (paused) header = snapshot.instruction && !snapshot.projectionUncertain ? 'Guida in pausa · Ultima indicazione' : 'Guida in pausa';
  else if (guiding && !transitMode && snapshot.distanceToManeuverMeters != null) header = `Tra ${meters(snapshot.distanceToManeuverMeters)}`;
  else if (notFound) header = 'Posizione non trovata';
  else if (starting && !navigationVisible(snapshot)) header = 'Preparazione';
  else if (snapshot.status === 'arrived' && (snapshot.destinationDistanceMeters ?? 0) > 30) header = 'Fine del percorso';
  else if (transitMode && snapshot.status === 'waiting-for-fix') header = 'Avvio del viaggio';
  else header = statuses[snapshot.status];

  // Routing already has an accepted fix: only the position wait (or a Start in flight) asks to wait for it.
  const fallback = notFound ? 'Riprova o interrompi la navigazione'
    : snapshot.status === 'waiting-for-fix' || (starting && !navigationVisible(snapshot)) ? 'Attendi la posizione precisa'
      : snapshot.status === 'routing' ? 'Partenza dalla tua posizione attuale'
        : snapshot.status === 'rerouting' ? 'Attendi le nuove indicazioni'
          : snapshot.status === 'off-route' ? 'Indicazioni sospese. Verifica la posizione.' : 'In attesa di indicazioni';
  let instruction = fallback;
  if (walkingAway) instruction = 'Ti stai allontanando dal percorso.';
  else if (uncertain) instruction = weakSignal ? 'Attendi un segnale migliore.' : 'Indicazioni sospese.';
  else if (paused && snapshot.projectionUncertain) instruction = 'Attendi un segnale migliore.';
  else if (snapshot.status === 'arrived' && snapshot.destinationDistanceMeters != null && snapshot.destinationDistanceMeters > 30) {
    instruction = `Destinazione a ${meters(snapshot.destinationDistanceMeters)} dalla fine del percorso, in linea d’aria.`;
  } else if (snapshot.status === 'arrived' || guiding || paused) instruction = snapshot.instruction ?? (terminal ? header : fallback);
  else if (snapshot.status === 'interrupted') instruction = transitMode ? 'Riprendi dall’ultimo passaggio confermato.' : 'Riprendi dalla posizione attuale.';
  else if (snapshot.status === 'error') instruction = snapshot.canRetry ? 'Riprova o chiudi la navigazione.' : 'Chiudi la navigazione e riprova.';
  else if (terminal) instruction = statuses[snapshot.status];

  let quality: string;
  const best = snapshot.bestRejectedAccuracyMeters ?? accuracy;
  if (notFound && snapshot.problem === 'location-inaccurate' && best != null) {
    quality = `Segnale troppo debole ±${Math.round(best)} m${required != null ? ` (serve ±${Math.round(required)} m)` : ''}. Spostati all’aperto e riprova.`;
  } else if (notFound && (snapshot.problem === 'location-unavailable' || snapshot.problem == null || (neverLocated && snapshot.problem === 'location-stale'))) {
    quality = 'Posizione non trovata: nessun segnale ricevuto. Spostati all’aperto, controlla che la posizione sia attiva e riprova.';
  } else if (snapshot.problem) quality = problems[snapshot.problem];
  else if (retryLabel === 'Ricalcola') quality = 'Nuovo percorso dalla posizione attuale';
  else if (guiding) quality = arrival ? `Arrivo stimato ${arrival}` : transitMode && !cues ? 'Segui il viaggio e conferma ogni passaggio' : 'Posizione valida';
  else quality = header;

  let signal: string | null = null;
  if (searching) signal = `${snapshot.waitingSinceMs != null ? `Ricerca da ${elapsed(now - snapshot.waitingSinceMs)} · ` : ''}${current}`;
  else if (paused && !transitMode && accuracy != null) signal = current;

  const reduced = snapshot.reducedPrecisionMeters ?? snapshot.reducedAccuracyStartMeters;
  const precision = (!guiding && !uncertain) || reduced == null ? null
    : `${snapshot.reducedAccuracyStartMeters != null ? 'Avvio con precisione ridotta' : 'Precisione ridotta'} ±${Math.round(reduced)} m`;

  let transitWarning: string | null = null;
  const transit = snapshot.transit;
  if (transit && !terminal) {
    if (transit.journeyArrivalAt != null && transit.journeyArrivalAt < now - TRANSIT_TIME_GRACE_MS) {
      transitWarning = 'L’orario di questo viaggio è già concluso: le indicazioni potrebbero non essere più valide. Aggiorna il viaggio.';
    } else {
      const boarding = transit.nextBoardingAt ?? (transit.phase === 'board' ? transit.departureAt : undefined);
      if (boarding != null && boarding < now - TRANSIT_TIME_GRACE_MS) transitWarning = 'L’orario previsto di partenza è passato. Verifica alla fermata o aggiorna il viaggio.';
    }
  }
  return { header, instruction, quality, retryLabel, signal, precision, transitWarning, guiding, paused, searching, terminal };
}
