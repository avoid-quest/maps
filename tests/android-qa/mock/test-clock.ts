/**
 * The app's provider request queues are module singletons spaced on `performance.now()` (one Photon
 * request per second, one MATO plan per two seconds). Contract tests jump that monotonic clock forward
 * so each scenario starts at once. It is never rewound: a restored clock would leave queue deadlines
 * in its future and stall later test files, which instead see only a constant offset.
 */
let offset = 0;
let installed = false;

export function advanceMonotonicClock(ms = 3_600_000): void {
  if (!installed) {
    const original = performance.now.bind(performance);
    performance.now = () => original() + offset;
    installed = true;
  }
  offset += ms;
}
