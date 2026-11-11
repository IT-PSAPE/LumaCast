/** Runs `fn` at most once per `intervalMs`; calls inside the window are dropped. */
export function throttle(fn: () => void, intervalMs: number, now: () => number = Date.now) {
  let last = Number.NEGATIVE_INFINITY;
  return () => {
    const time = now();
    if (time - last < intervalMs) return;
    last = time;
    fn();
  };
}
