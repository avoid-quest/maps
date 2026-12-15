import { useEffect, useRef } from 'react';

/** Keep the previous rows on screen while the next local answer is computed,
 * so the list does not blank on every keystroke. They are marked stale and
 * give way as soon as the new answer arrives, even an empty one. */
export function useHeldRows<T>(rows: readonly T[], pending: boolean) {
  const held = useRef(rows);
  const stale = pending && !rows.length && held.current.length > 0;
  useEffect(() => {
    if (!stale) held.current = rows;
  });
  return { rows: stale ? held.current : rows, stale };
}
