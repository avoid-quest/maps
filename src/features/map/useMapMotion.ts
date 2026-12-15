import { useEffect, useRef } from 'react';
import { AccessibilityInfo } from 'react-native';

/** Read at command time. Changing the system setting must never replay a
 * camera move, cancel a gesture or invalidate a completed frame. */
export function useMapMotion() {
  const reduced = useRef(false);
  useEffect(() => {
    let pending = true;
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', value => {
      pending = false;
      reduced.current = value;
    });
    void AccessibilityInfo.isReduceMotionEnabled().then(value => {
      if (pending) reduced.current = value;
    }).catch(() => { /* Keep the native default. */ });
    return () => { pending = false; subscription.remove(); };
  }, []);
  return reduced;
}
