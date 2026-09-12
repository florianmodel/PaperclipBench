/** Accelerate game timers while allowing inference to suspend simulation time. */
export function buildTickPatch(tickFactor: number): string {
  if (!Number.isFinite(tickFactor) || tickFactor <= 0) throw new RangeError(`invalid tickFactor: ${tickFactor}`);
  return `
(() => {
  const FACTOR = ${JSON.stringify(tickFactor)};
  const nativeTimeout = window.setTimeout.bind(window);
  const nativeClear = window.clearTimeout.bind(window);
  const now = () => performance.now();
  const timers = new Map();
  let nextId = -1;
  let paused = false;
  const plan = (delay) => {
    const compressed = Math.max(1, Math.round(delay / FACTOR));
    const effective = Math.max(compressed, 4);
    return { delay: effective, runs: Math.max(1, Math.min(64, Math.round((FACTOR * effective) / delay))) };
  };
  const arm = (timer) => {
    timer.due = now() + timer.remaining;
    timer.native = nativeTimeout(() => {
      if (paused || !timers.has(timer.id)) return;
      if (!timer.repeat) timers.delete(timer.id);
      try {
        for (let i = 0; i < timer.runs; i++) {
          if (timer.repeat && !timers.has(timer.id)) break;
          if (typeof timer.fn === 'function') timer.fn.apply(window, timer.args);
          else (0, eval)(String(timer.fn));
        }
      } finally {
        if (timer.repeat && timers.has(timer.id)) {
          timer.remaining = timer.delay;
          if (!paused) arm(timer);
        }
      }
    }, timer.remaining);
  };
  const register = (repeat, fn, rawDelay, args) => {
    const delay = Math.max(0, Number(rawDelay) || 0);
    const scaled = delay > 4 ? plan(delay) : { delay: Math.max(4, delay), runs: 1 };
    const timer = {
      id: nextId--, fn, args, repeat,
      delay: scaled.delay, remaining: scaled.delay,
      // A timeout is one event, even when interval acceleration needs batching.
      runs: repeat ? scaled.runs : 1, native: undefined, due: 0,
    };
    timers.set(timer.id, timer);
    if (!paused) arm(timer);
    return timer.id;
  };
  window.setInterval = (fn, delay, ...args) => register(true, fn, delay, args);
  window.setTimeout = (fn, delay, ...args) => register(false, fn, delay, args);
  const clear = (id) => {
    const timer = timers.get(id);
    if (!timer) { nativeClear(id); return; }
    nativeClear(timer.native);
    timers.delete(id);
  };
  window.clearInterval = clear;
  window.clearTimeout = clear;
  window.__pbPauseTimers = () => {
    if (paused) return;
    paused = true;
    const time = now();
    for (const timer of timers.values()) {
      timer.remaining = Math.max(0, timer.due - time);
      nativeClear(timer.native);
    }
  };
  window.__pbResumeTimers = () => {
    if (!paused) return;
    paused = false;
    for (const timer of timers.values()) arm(timer);
  };
})();`;
}
