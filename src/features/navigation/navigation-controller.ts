import { idleNavigation, navigationVisible, receivedFix, type NavigationPlatform, type NavigationSnapshot, type NavigationStart, type TransitAction, type TransitNavigationStart } from '../../domain/navigation';
import { restoredTransitPlan } from '../../domain/navigation-payload';
import type { RoutePlan } from '../../domain/types';
import type { DiagnosticInput } from '../../services/diagnostics';

type NavigationDiagnostic = Extract<DiagnosticInput, { type: 'navigation' }>['state'];
const diagnosticStatuses: Partial<Record<NavigationSnapshot['status'], NavigationDiagnostic>> = {
  'waiting-for-fix': 'waiting-for-fix', routing: 'routing', navigating: 'active', 'location-degraded': 'degraded', 'off-route': 'off-route', rerouting: 'rerouting', arrived: 'arrived', stopped: 'stopped', interrupted: 'interrupted',
};
const diagnosticProblems: Partial<Record<NonNullable<NavigationSnapshot['problem']>, NavigationDiagnostic>> = {
  'location-permission': 'denied', 'location-disabled': 'location-disabled', 'engine-unavailable': 'engine-unavailable', 'service-unavailable': 'service-unavailable',
  'location-inaccurate': 'location-inaccurate', 'location-stale': 'location-stale', 'location-unavailable': 'location-unavailable',
  'route-unavailable': 'route-unavailable', 'route-invalid': 'route-invalid', 'route-network': 'route-network', 'route-timeout': 'route-timeout', 'route-not-started': 'route-not-started', 'rate-limit': 'rate-limit', 'reroute-limit': 'reroute-limit', 'transit-replan-needed': 'transit-replan-needed', 'native-error': 'native-error',
};
const keepsRoute = (snapshot: NavigationSnapshot) => navigationVisible(snapshot)
  && snapshot.status !== 'arrived' && snapshot.status !== 'interrupted'
  && (snapshot.status !== 'error' || snapshot.canRetry);
const unavailableStateMessage = 'Stato della navigazione non disponibile. Riapri l’app per controllarlo.';
function errorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') return error.code;
  return error instanceof Error ? error.message : '';
}

export interface NavigationState {
  snapshot: NavigationSnapshot;
  ready: boolean;
  busy: 'start' | 'stop' | 'retry' | 'confirm' | null;
  error: string | null;
  /** Kind of the latest submitted Start, so the interface shows the right screen before the first session event. */
  startKind: 'road' | 'transit' | null;
  /**
   * The submitted transit plan, or its reduced checkpoint after a remount. The interface
   * requires the same retrieval time and leg count as the active session.
   */
  transitPlan: RoutePlan | null;
}
const commandDiagnostics: Partial<Record<string, NavigationDiagnostic>> = {
  'location-permission': 'denied', 'navigation-unavailable': 'service-unavailable', 'service-unavailable': 'service-unavailable',
  'engine-unavailable': 'engine-unavailable', 'foreground-required': 'foreground-required', invalid: 'invalid',
  ERR_UNEXPECTED: 'bridge-error',
};
/** Only short fixed identifiers are ever shown; raw native messages never are. */
const SAFE_CODE = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
function failureMessage(error: unknown): string {
  if (errorCode(error) === 'foreground-required') return 'Avvio non riuscito perché l’app non era in primo piano. Tienila aperta e riprova.';
  if (errorCode(error) === 'invalid') return 'Destinazione o viaggio non validi. Scegli di nuovo il percorso.';
  if (errorCode(error) === 'location-permission') return 'Per avviare serve la posizione precisa. Abilitala nelle impostazioni dell’app e riprova.';
  if (errorCode(error) === 'navigation-unavailable') return 'La navigazione richiede la versione Android con il modulo di navigazione.';
  if (errorCode(error) === 'engine-unavailable') return 'Il motore di navigazione non è disponibile. Interrompi la sessione e riapri l’app.';
  if (errorCode(error) === 'service-unavailable') return 'Android non ha avviato il servizio di navigazione. Mantieni l’app visibile e riprova.';
  // Expo Modules rejects a call it cannot convert or an unexpected native failure with this code.
  if (errorCode(error) === 'ERR_UNEXPECTED') return 'Il viaggio non è stato passato al modulo di navigazione (errore interno dell’app). Riprova; se si ripete, condividi la Diagnostica locale.';
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && SAFE_CODE.test(error.code) ? error.code : null;
  return `Operazione non riuscita${code ? ` (codice ${code})` : ''}. Controlla lo stato della navigazione e riprova.`;
}
/**
 * Commands and native events meet here, including events arriving before command responses.
 * [now] is monotonic and paces commands; [wallClock] dates when each fix first reached the interface.
 */
export function createNavigationController(platform: NavigationPlatform, record: (state: NavigationDiagnostic) => void = () => {},
  now: () => number = () => performance.now(), wallClock: () => number = () => Date.now()) {
  let state: NavigationState = { snapshot: idleNavigation, ready: !platform.supported, busy: null, error: null, startKind: null, transitPlan: null };
  let operation = 0;
  let attachment = 0;
  let latestRead = 0;
  let accepted = 0;
  let lastConfirmation: { sessionId: string; at: number } | null = null;
  let pendingStart: { submitted: boolean; previousSessionId: string | null } | null = null;
  const listeners = new Set<() => void>();
  const publish = (next: NavigationState) => { state = next; for (const listener of listeners) listener(); };
  const accept = (snapshot: NavigationSnapshot) => {
    if (!Number.isFinite(snapshot.revision)) return;
    // Location ticks carry the same geometry. Keep its object identity for native map layers.
    const previous = state.snapshot;
    const sameRoute = snapshot.sessionId === previous.sessionId && snapshot.routeRevision !== undefined && snapshot.routeRevision === previous.routeRevision;
    if (snapshot.revision < previous.revision) {
      // A full initial read may finish after the first location event carrying only the route revision.
      if (sameRoute && previous.route === undefined && snapshot.route && keepsRoute(previous)) {
        const filled = { ...previous, route: snapshot.route };
        publish({ ...state, snapshot: filled, transitPlan: state.transitPlan ?? restoredTransitPlan(filled) });
      }
      return;
    }
    const status = diagnosticStatuses[snapshot.status];
    const problem = snapshot.problem ? diagnosticProblems[snapshot.problem] : undefined;
    if (status && snapshot.status !== previous.status) record(status);
    if (problem && snapshot.problem !== previous.problem) record(problem);
    if (snapshot.startTimedOut === true && previous.startTimedOut !== true) record('start-timeout');
    const keepRoute = sameRoute && keepsRoute(snapshot);
    if (keepRoute && !Object.hasOwn(snapshot, 'route')) snapshot = { ...snapshot, route: previous.route };
    else if (snapshot.route && previous.route && keepRoute) snapshot = { ...snapshot, route: previous.route };
    // A snapshot re-read on resume repeats the last fix: it keeps its original receipt and cannot look current.
    const location = receivedFix(snapshot.location, previous.location, wallClock());
    if (location !== snapshot.location) snapshot = { ...snapshot, location };
    accepted++;
    const transitSession = snapshot.mode === 'transit' && navigationVisible(snapshot) && snapshot.status !== 'arrived';
    const currentPlan = state.busy === 'start' || previous.sessionId === snapshot.sessionId ? state.transitPlan : null;
    const transitPlan = transitSession ? currentPlan ?? restoredTransitPlan(snapshot) : state.busy === 'start' ? currentPlan : null;
    publish({ ...state, snapshot, ready: true, transitPlan,
      error: state.error === unavailableStateMessage ? null : state.error });
  };
  const refresh = async () => {
    const read = ++latestRead;
    const owner = attachment;
    const before = accepted;
    try {
      const snapshot = await platform.getSnapshot();
      if (attachment === owner) accept(snapshot);
    } catch {
      // A native event or newer read settled the state while this read was in flight.
      if (attachment !== owner || read !== latestRead || before !== accepted) return;
      record('service-unavailable'); publish({ ...state, ready: false, error: unavailableStateMessage });
    }
  };
  const command = async (kind: NavigationState['busy'], action: (current: () => boolean) => Promise<NavigationSnapshot | undefined>) => {
    const id = ++operation;
    publish({ ...state, busy: kind, error: null });
    try { const snapshot = await action(() => operation === id); if (snapshot && operation === id) accept(snapshot); }
    catch (error) {
      if (operation === id) {
        const code = errorCode(error);
        record(commandDiagnostics[code] ?? 'native-error');
        publish({ ...state, error: failureMessage(error) });
      }
    }
    finally {
      if (operation === id) publish({ ...state, busy: null,
        transitPlan: navigationVisible(state.snapshot) && state.snapshot.status !== 'arrived' ? state.transitPlan : null });
    }
  };
  const prepareSessionCommand = (kind: 'start' | 'retry', action: () => Promise<NavigationSnapshot>, replacesSession: boolean) => {
    const owner = attachment;
    const previousSessionId = state.snapshot.sessionId;
    const pending = replacesSession ? { submitted: false, previousSessionId } : null;
    if (pending) pendingStart = pending;
    return command(kind, async current => {
      try {
        const preparing = () => current() && owner === attachment && state.snapshot.sessionId === previousSessionId
          && (kind === 'start' ? !navigationVisible(state.snapshot) : state.snapshot.canRetry);
        const transit = kind === 'start' ? state.startKind === 'transit' : state.snapshot.mode === 'transit';
        await platform.prepareStart({ transit, newSession: replacesSession,
          manualTransit: kind === 'retry' && state.snapshot.manualTransit === true }, preparing);
        if (!preparing()) return undefined;
        if (pending) pending.submitted = true;
        return await action();
      } finally { if (pendingStart === pending) pendingStart = null; }
    });
  };
  const start = (action: () => Promise<NavigationSnapshot>, transitPlan: RoutePlan | null) => {
    // A Start that cannot be submitted is recorded, so a device report shows it never reached native.
    if (state.busy || !state.ready || navigationVisible(state.snapshot)) { record('start-ignored'); return Promise.resolve(); }
    record('start-requested');
    publish({ ...state, startKind: transitPlan ? 'transit' : 'road', transitPlan });
    return prepareSessionCommand('start', action, true);
  };
  const stop = async () => {
    const permissionOnly = pendingStart?.submitted === false && !navigationVisible(state.snapshot);
    const submittedWithoutSession = pendingStart?.submitted && state.snapshot.sessionId === pendingStart.previousSessionId;
    const sessionId = permissionOnly || submittedWithoutSession ? null : state.snapshot.sessionId;
    pendingStart = null;
    // Permission-only Start cancellation needs no native command; cancelling Resume still
    // closes its interrupted checkpoint by ID. Only a submitted Start/Resume lacking its
    // new session event/response needs a wildcard.
    await command('stop', () => sessionId !== null || submittedWithoutSession ? platform.stopNavigation(sessionId) : Promise.resolve(undefined));
    return state.snapshot.status === 'stopped' || state.snapshot.status === 'idle';
  };
  return {
    supported: platform.supported,
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    connect() {
      const id = ++attachment;
      const remove = platform.subscribe(snapshot => { if (attachment === id) accept(snapshot); });
      void refresh();
      return () => { if (attachment === id) attachment += 1; remove(); };
    },
    refresh,
    /** The planner changed: an earlier command failure no longer describes what is on screen. */
    dismissError() { if (state.error && !state.busy && state.error !== unavailableStateMessage) publish({ ...state, error: null }); },
    start: (options: NavigationStart) => start(() => platform.startNavigation(options), null),
    startTransit: (options: TransitNavigationStart) => start(() => platform.startTransitNavigation(options), options.plan),
    stop,
    back(confirm: (stop: () => void) => void) {
      if (state.busy === 'stop') return true;
      if (state.busy === 'start' || ['arrived', 'error', 'interrupted'].includes(state.snapshot.status)) { void stop(); return true; }
      if (!navigationVisible(state.snapshot)) return false;
      const sessionId = state.snapshot.sessionId;
      const requestedOperation = operation;
      const requestedAttachment = attachment;
      confirm(() => {
        if (attachment === requestedAttachment && operation === requestedOperation && state.snapshot.sessionId === sessionId) void stop();
      });
      return true;
    },
    confirmTransit(action: TransitAction) {
      const sessionId = state.snapshot.sessionId;
      if (!sessionId || state.snapshot.mode !== 'transit' || state.busy) return Promise.resolve();
      // One physical tap target changes from boarding to alighting. Protect against a double
      // tap crossing the render boundary even when a native confirmation returns immediately.
      const at = now();
      if (action !== 'undo' && lastConfirmation?.sessionId === sessionId && at - lastConfirmation.at < 450) return Promise.resolve();
      lastConfirmation = action === 'undo' ? null : { sessionId, at };
      return command('confirm', () => platform.confirmTransitStep(sessionId, action));
    },
    retry() {
      const sessionId = state.snapshot.sessionId;
      if (!sessionId || !state.snapshot.canRetry || state.busy) return Promise.resolve();
      return prepareSessionCommand('retry', () => platform.retryNavigation(sessionId), state.snapshot.status === 'interrupted');
    },
    toggleMuted() {
      const { sessionId, voice } = state.snapshot;
      if (!sessionId || state.busy) return Promise.resolve();
      return command(null, () => platform.setMuted(sessionId, voice !== 'muted'));
    },
  };
}
