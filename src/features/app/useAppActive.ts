import { useLayoutEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { subscribeAppActive } from './app-active';

/** Suspend request controllers in onActiveChange(false), before React updates the view. */
export function useAppActive(onActiveChange?: (active: boolean) => void): boolean {
  const [active, setActive] = useState(() => AppState.currentState === 'active');
  const requested = useRef(active);
  const committed = useRef(active);
  const callback = useRef(onActiveChange);
  useLayoutEffect(() => { callback.current = onActiveChange; });
  useLayoutEffect(() => {
    committed.current = active;
    // A rapid switch can deliver both events in one React batch. First commit
    // the suspension, then let every visible consumer restart its own work.
    if (!active && requested.current) setActive(true);
  }, [active]);
  useLayoutEffect(() => subscribeAppActive(AppState, next => {
    requested.current = next;
    callback.current?.(next);
    if (!next || !committed.current) setActive(next);
  }), []);
  return active;
}
