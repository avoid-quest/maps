import type { NavigationPreparation } from './navigation';

interface NavigationPermissions {
  precise(): Promise<boolean>;
  requestPrecise(): Promise<boolean>;
  positioningAvailable(): Promise<boolean>;
  requestNotifications?(): Promise<unknown>;
}

/** Stop can win during any permission or provider check. Never open a later system prompt then. */
export async function prepareNavigation(
  options: NavigationPreparation, current: () => boolean, permissions: NavigationPermissions,
) {
  if (!current() || (options.transit && options.manualTransit)) return;
  if (!await permissions.precise()) {
    // Following an itinerary manually requires no Android permissions.
    if (options.transit || !current()) return;
    if (!await permissions.requestPrecise()) throw new Error('location-permission');
  }
  if (!current() || !options.newSession || !permissions.requestNotifications) return;
  if (options.transit && !await permissions.positioningAvailable()) return;
  if (current()) await permissions.requestNotifications();
}
