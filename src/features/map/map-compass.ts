/** MapLibre reports clockwise bearing, so the needle turns the other way.
 * Keep movement events out of the parent map and sheet render cycle. */
export function createMapCompass() {
  let angle: number | null = null;
  let reset: (() => void) | undefined;
  const listeners = new Set<() => void>();
  return {
    subscribe(callback: () => void) {
      listeners.add(callback);
      return () => { listeners.delete(callback); };
    },
    read: () => angle,
    bind(command: () => void) {
      reset = command;
      return () => { if (reset === command) reset = undefined; };
    },
    reset() { if (angle !== null) reset?.(); },
    update(bearing: number, pitch: number) {
      if (!Number.isFinite(bearing) || !Number.isFinite(pitch)) return;
      const rotation = (Math.round(-bearing) % 360 + 360) % 360;
      const next = rotation === 0 && pitch < 0.5 ? null : rotation;
      if (next === angle) return;
      angle = next;
      for (const listener of listeners) listener();
    },
  };
}

export type MapCompass = ReturnType<typeof createMapCompass>;
