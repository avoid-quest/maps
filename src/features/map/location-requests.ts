import type { BrowsingFix } from './browsing-fix';
import { LocationError } from '../../platform/location-request';
import { createRecenterIntent } from './recenter-intent';

export type LocationOutcome = BrowsingFix | { error: unknown };

const NOT_AUTHORIZED = 'Posizione non autorizzata. Puoi comunque cercare sulla mappa.';

interface Dependencies {
  /** `precise`: a route origin needs street-level precision and may ask Android to upgrade an approximate grant. */
  locate(options?: { precise?: boolean }): Promise<BrowsingFix>;
  now(): number;
  record(fix: BrowsingFix | null): void;
  center(fix: BrowsingFix): void;
  adopt(fix: BrowsingFix): void;
  setLocating(locating: boolean): void;
  /** Ends a planner's `locating` step; not sent while a suspended Locate still waits for its fix. */
  cancelled(): void;
}

/**
 * Coordinates browsing-location requests. An explicit Locate owns its outcome until the first fix
 * it leads to, including one delivered by the foreground acquisition after Android's permission
 * dialog suspended the request; it resolves `null` only when a user choice or a newer request
 * superseded it, so a planner Locate can still settle its origin.
 */
export function createLocationRequests(deps: Dependencies, intent = createRecenterIntent()) {
  let request = 0;
  // Panning or typing withdraws camera intent, but a passive fix from
  // this foreground session is still useful for distances and “vicino a me”.
  // A new explicit lookup or suspension supersedes the sample itself.
  let passiveSince = 0;
  let owner: { id: number; resolve(outcome: LocationOutcome | null): void } | null = null;
  const settle = (outcome: LocationOutcome | null, id?: number) => {
    if (!owner || (id !== undefined && owner.id !== id)) return;
    const { resolve } = owner;
    owner = null;
    resolve(outcome);
  };
  /** A long pause can expire the pending origin as well as its camera move. */
  const place = (fix: BrowsingFix) => {
    if (intent.take(deps.now()) === 'center') deps.center(fix);
    else if (owner) { settle(null); deps.cancelled(); }
    else deps.adopt(fix);
  };
  const halt = (notify: boolean) => {
    request += 1;
    deps.setLocating(false);
    if (notify) deps.cancelled();
  };

  return {
    current: () => request,
    /** Lifecycle suspension: stops the request but keeps an explicit Locate's intent and outcome. */
    suspend() { halt(owner === null); passiveSince = request; },
    /** A user choice supersedes any pending request, including a planner origin request and a pending Locate centre. */
    cancel() {
      intent.withdraw();
      settle(null);
      halt(true);
    },
    async acquire(options?: { recenter?: boolean; precise?: boolean }): Promise<LocationOutcome | null> {
      const id = ++request;
      passiveSince = id;
      settle(null);
      deps.setLocating(true);
      if (!options?.recenter) {
        intent.withdraw();
        try {
          const next = await deps.locate({ precise: !!options?.precise });
          if (id !== request) return null;
          deps.record(next);
          return next;
        } catch (error) {
          if (id === request && error instanceof LocationError && error.code === 'denied') deps.record(null);
          return id === request ? { error } : null;
        } finally {
          if (id === request) deps.setLocating(false);
        }
      }
      intent.request(id, deps.now());
      const outcome = new Promise<LocationOutcome | null>(resolve => { owner = { id, resolve }; });
      void deps.locate({ precise: !!options?.precise }).then(next => {
        // After suspension only the new foreground permission check may
        // supply a fix. An old callback cannot consume a newer Locate.
        if (id !== request) return;
        deps.record(next);
        place(next);
        settle(next, id);
      }, (error: unknown) => {
        // A denial, or a precise-location upgrade refused, ends a pending Locate even after the dialog
        // suspended the request; an interruption by the lifecycle does not (the foreground
        // acquisition on return still brings a fix).
        const denied = error instanceof LocationError && error.code === 'denied';
        const imprecise = error instanceof LocationError && error.code === 'imprecise';
        if (id !== request && !denied && !imprecise) return;
        if (id === request && denied) deps.record(null);
        const answered = owner?.id === id;
        intent.failed(id);
        settle({ error }, id);
        // The browsing check that resumed behind the dialog keeps waiting for an approximate fix; its
        // late timeout must not replace this answer. A passive fix it brings still informs distances.
        if (imprecise && answered && id !== request) halt(false);
      }).finally(() => { if (id === request) deps.setLocating(false); });
      // Settles as soon as a user choice or newer request supersedes it, without waiting for the fix.
      return outcome;
    },
    /** The foreground acquisition that started at `startedAt` delivered a fix. */
    foregroundFix(fix: BrowsingFix, startedAt: number) {
      if (startedAt < passiveSince) return;
      deps.record(fix);
      if (startedAt !== request) return;
      place(fix);
      settle(fix);
    },
    /** The foreground check that started at `startedAt` found no permission or failed. */
    foregroundFailed(startedAt: number, error?: unknown) {
      if (startedAt !== request) return;
      intent.notAuthorized();
      deps.record(null);
      settle({ error: error ?? new LocationError('denied', NOT_AUTHORIZED) });
    },
  };
}
