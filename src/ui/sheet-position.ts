/** Owned by one task page. The scroller registers only for its mounted lifetime. */
export interface SheetPosition {
  current: number;
  key?: string;
  section?: number;
  /** true follows the results section. A form or a specific row has a one-time target. */
  reveal?: boolean | { offset?: number; path?: string[] };
  /** Nested row positions relative to their parent, held only while mounted. */
  offsets?: Map<string, number>;
  expanded?: boolean;
  move?: (offset: number) => void;
}

/** A tap expands an inline form. The request starts now so a drag, closing
 * the sheet or a newer tap can cancel it before the layout event arrives. */
export function requestMeasuredOffset(position: SheetPosition, schedule: (jump: () => void) => void = requestAnimationFrame) {
  const pending = {};
  position.reveal = pending;
  return (offset?: number) => {
    if (position.reveal !== pending) return;
    position.reveal = offset === undefined ? false : { offset };
    settleSection(position, schedule);
  };
}

/** A sheet expansion can move both the form and the row. Read their final
 * positions together when the scroller unlocks, never at the time of the tap. */
export function recordSectionOffset(position: SheetPosition, key: string, value: number) {
  (position.offsets ??= new Map()).set(key, value);
  if (typeof position.reveal === 'object' && position.reveal.path) settleSection(position);
}

function revealTarget({ reveal, section, offsets }: SheetPosition) {
  if (typeof reveal !== 'object') return reveal ? section : undefined;
  if (!reveal.path) return reveal.offset;
  if (section === undefined) return;
  let target = section;
  for (const key of reveal.path) {
    const offset = offsets?.get(key);
    if (offset === undefined) return;
    target += offset;
  }
  return target;
}

/** Once a detail sheet locks, a leftover scroll offset can put every primary action
 * above the viewport. Move before locking, and cancel any delayed reveal. */
export function showSummary(position: SheetPosition) {
  position.reveal = false;
  position.current = 0;
  position.move?.(0);
}

/**
 * Android can acknowledge contentOffset before the sheet has unlocked, then snap
 * the list straight back to zero. Restore only after the actual scroller unlocks.
 * A virtual list may need several layout passes before the target exists.
 */
export function createScrollRestore(position: SheetPosition, key: string, move: (offset: number) => void,
  schedule: (jump: () => void) => void = requestAnimationFrame) {
  // A reclaimed Android task carries only the offset for this page. Bind
  // it to its first mounted list, then reset normally on query/area changes.
  let pending = position.key === undefined || position.key === key ? position.current : 0;
  let mounted = false;
  let unlocked = false;
  let measured = false;
  let scheduled = false;
  function restore() {
    if (!pending || !mounted || !unlocked || !measured || scheduled) return;
    scheduled = true;
    schedule(() => {
      scheduled = false;
      if (mounted && unlocked && pending) move(pending);
    });
  }
  function reveal(y: number) {
    pending = 0;
    move(y);
  }
  function ready() {
    position.expanded = unlocked;
    if (position.reveal) settleSection(position, schedule);
    else restore();
  }
  return {
    attach() {
      mounted = true;
      position.move = reveal;
      position.key = key;
      position.current = pending;
      ready();
      return () => {
        mounted = false;
        if (position.move !== reveal) return;
        delete position.move;
        delete position.expanded;
        delete position.reveal;
        delete position.section;
        delete position.offsets;
      };
    },
    setUnlocked(value: boolean) { unlocked = value; if (mounted) ready(); },
    layout() { measured = true; restore(); },
    drag() {
      pending = 0;
      if (mounted) position.reveal = false;
    },
    record(y: number) {
      if (!mounted || (pending && (!unlocked || Math.abs(y - pending) > 1))) return;
      pending = 0;
      position.current = Math.max(0, y);
    },
  };
}

/**
 * Expansion, measurement and mounting can finish in any order. Gorhom keeps the
 * scroll view locked until after the change callback. Consume the request only
 * when all three are ready and the same page still owns it on the next frame.
 */
export function settleSection(position: SheetPosition, schedule: (jump: () => void) => void = requestAnimationFrame) {
  const { move } = position;
  if (!position.expanded || !move || revealTarget(position) === undefined) return;
  schedule(() => {
    const target = revealTarget(position);
    if (target !== undefined && position.expanded && position.move === move) {
      position.reveal = false;
      move(target);
    }
  });
}
