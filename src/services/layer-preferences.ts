export const LAYER_PREFERENCES_KEY = '@avoid-maps/map-layers-v1';
/** Optional map layers. All are drawn from data already on the device, except `parking`, which asks Turin's open feed while it is on. */
export const MAP_LAYERS = ['saved', 'stops', 'water', 'toilets', 'cycleways', 'zones', 'parking', 'enforcement', 'cameras', 'sites'] as const;
export type MapLayerId = typeof MAP_LAYERS[number];
export type LayerChoices = Record<MapLayerId, boolean>;
export interface LayerPreferenceStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<unknown>;
}
export interface LayerPreferenceSnapshot {
  ready: boolean;
  layers: LayerChoices;
  storage: 'loading' | 'local' | 'unavailable';
}

/** Only the user's own places start visible: every other layer is a deliberate choice. */
export const DEFAULT_LAYERS: LayerChoices = { saved: true, stops: false, water: false, toilets: false, cycleways: false, zones: false, parking: false, enforcement: false, cameras: false, sites: false };
const NONE: LayerChoices = { saved: false, stops: false, water: false, toilets: false, cycleways: false, zones: false, parking: false, enforcement: false, cameras: false, sites: false };

/** A stored or imported choice: known layers only, anything missing keeps its default. */
export function layerChoices(value: unknown): LayerChoices | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const choices = { ...DEFAULT_LAYERS };
  for (const id of MAP_LAYERS) {
    const choice = (value as Record<string, unknown>)[id];
    if (typeof choice === 'boolean') choices[id] = choice;
    else if (choice !== undefined) return;
  }
  return choices;
}

/** Nothing optional is drawn until the saved choice is known, so a layer never flashes on at launch. */
export function createLayerPreferences() {
  let snapshot: LayerPreferenceSnapshot = { ready: false, layers: NONE, storage: 'loading' };
  let storage: LayerPreferenceStorage | undefined;
  let initialization: Promise<void> | undefined;
  let writes = Promise.resolve(true);
  const listeners = new Set<() => void>();
  function update(next: Partial<LayerPreferenceSnapshot>) {
    snapshot = { ...snapshot, ...next };
    listeners.forEach(listener => listener());
  }
  function persist(layers: LayerChoices): Promise<boolean> {
    if (!snapshot.ready || !storage) return Promise.resolve(false);
    const target = storage;
    update({ layers });
    writes = writes.then(async () => {
      try {
        await target.setItem(LAYER_PREFERENCES_KEY, JSON.stringify({ version: 1, layers }));
        update({ storage: 'local' });
        return true;
      } catch {
        update({ storage: 'unavailable' });
        return false;
      }
    });
    return writes;
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    initialize(target: LayerPreferenceStorage): Promise<void> {
      if (initialization) return initialization;
      storage = target;
      initialization = (async () => {
        try {
          const raw = await target.getItem(LAYER_PREFERENCES_KEY);
          if (raw === null) { update({ ready: true, layers: DEFAULT_LAYERS, storage: 'local' }); return; }
          if (raw.length > 1024) throw new Error('Invalid layer preference');
          const value: unknown = JSON.parse(raw);
          const layers = value && typeof value === 'object' && 'version' in value && value.version === 1 && 'layers' in value ? layerChoices(value.layers) : undefined;
          if (!layers) throw new Error('Invalid layer preference');
          update({ ready: true, layers, storage: 'local' });
        } catch {
          // An unreadable choice shows the defaults and is replaced only by the next explicit change.
          update({ ready: true, layers: DEFAULT_LAYERS, storage: 'unavailable' });
        }
      })();
      return initialization;
    },
    setLayer: (id: MapLayerId, visible: boolean) => persist({ ...snapshot.layers, [id]: visible }),
    /** Replaces every choice at once, for a restored backup. */
    replace: (layers: LayerChoices) => persist({ ...layers }),
  };
}

export const layerPreferences = createLayerPreferences();
