/**
 * A single iterator serves both scheduled app startup and synchronous dataset validation.
 * Publish a value only when the entire input has passed validation. A synchronous read
 * during preparation finishes the same iterator instead of building a second copy.
 */
export function deferredSearchData<T extends object>(build: () => Generator<void, T>) {
  let iterator: Generator<void, T> | undefined;
  let ready: T | undefined;

  function* prepare(): Generator<void, T> {
    while (!ready) {
      iterator ??= build();
      try {
        const current = iterator.next();
        if (current.done) ready = current.value;
        else yield;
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
 * Choreographer frame per timer. Bound the work even on an idle JS thread. */
export async function prepareInSlices(steps: Generator<void, unknown>) {
  do {
    const idle = await new Promise<IdleDeadline | undefined>(resolve => {
      if (typeof requestIdleCallback === 'function') requestIdleCallback(resolve, { timeout: 100 });
      else setTimeout(resolve, 0);
    });
    const deadline = performance.now() + 5;
    do {
      if (steps.next().done) return;
    } while (performance.now() < deadline && (!idle || idle.timeRemaining() > 1));
  } while (true);
}
