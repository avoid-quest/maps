import type { DataPack } from './data-pack-names';
import { preloadPack } from './data-packs';

/**
 * A single iterator serves both scheduled app startup and synchronous dataset validation.
 * Publish a value only when the entire input has passed validation. A synchronous read
 * during preparation finishes the same iterator instead of building a second copy.
 * Yielding a `DataPack` name asks `prepareInSlices` to read its file off the JS thread first.
 */
export function deferredSearchData<T extends object>(build: () => Generator<DataPack | void, T>) {
  let iterator: Generator<DataPack | void, T> | undefined;
  let ready: T | undefined;

  function* prepare(): Generator<DataPack | void, T> {
    while (!ready) {
      iterator ??= build();
      try {
        const current = iterator.next();
        if (current.done) ready = current.value;
        else yield current.value;
      } catch (failure) {
        iterator = undefined;
        throw failure;
      }
    }
    return ready;
  }

  return {
    prepare,
    ready: () => !!ready,
    read(): T {
      if (ready) return ready;
      const steps = prepare();
      let next = steps.next();
      while (!next.done) next = steps.next();
      return next.value;
    },
  };
}

/** Let React Native schedule work after pending input instead of waiting a whole
 * Choreographer frame per timer. Bound the work even on an idle JS thread, and
 * offload yielded data-pack asset reads before parsing them. */
export async function prepareInSlices(steps: Generator<DataPack | void, unknown>) {
  do {
    const idle = await new Promise<IdleDeadline | undefined>(resolve => {
      if (typeof requestIdleCallback === 'function') requestIdleCallback(resolve, { timeout: 100 });
      else setTimeout(resolve, 0);
    });
    const deadline = performance.now() + 5;
    do {
      const next = steps.next();
      if (next.done) return;
      if (typeof next.value === 'string') {
        await preloadPack(next.value);
        break;
      }
    } while (performance.now() < deadline && (!idle || idle.timeRemaining() > 1));
  } while (true);
}
