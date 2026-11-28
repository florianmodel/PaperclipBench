/** Game ticks run on the game's 10 ms main interval (main.js `ticks = ticks + 1`). */
export const MS_PER_TICK = 10;

/**
 * Replace the page's timers with a virtual clock.
 *
 * Nothing in the game runs on its own: simulated time only moves when the
 * driver calls `window.__pbAdvance(ms)`, which fires every due timer
 * synchronously in (due time, creation order). Together with the seeded
 * `Math.random` patch this makes a run a pure function of (seed, actions and
 * the virtual times they were taken at), which is what replay verification
 * relies on. The game itself never reads `Date` or `performance.now`.
 */
export function buildVirtualClockPatch(): string {
  return `
(() => {
  const timers = [];          // sorted by (due, seq)
  const byId = new Map();
  let now = 0;
  let epoch = 0;             // __pbNow() reads virtual time since the epoch
  let seq = 0;
  let nextId = 1;
  let running = false;
  let errors = 0;
  const insert = (timer) => {
    let lo = 0, hi = timers.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const t = timers[mid];
      if (t.due < timer.due || (t.due === timer.due && t.seq < timer.seq)) lo = mid + 1; else hi = mid;
    }
    timers.splice(lo, 0, timer);
  };
  const remove = (timer) => {
    const i = timers.indexOf(timer);
    if (i >= 0) timers.splice(i, 1);
  };
  const register = (repeat, fn, rawDelay, args) => {
    // Every timer takes at least 1 ms so a zero-delay loop cannot stall an advance.
    const delay = Math.max(1, Math.floor(Number(rawDelay) || 0));
    const timer = { id: nextId++, seq: seq++, fn, args, repeat, delay, due: now + delay };
    byId.set(timer.id, timer);
    insert(timer);
    return timer.id;
  };
  const clear = (id) => {
    const timer = byId.get(id);
    if (!timer) return;
    byId.delete(id);
    remove(timer);
  };
  window.setInterval = (fn, delay, ...args) => register(true, fn, delay, args);
  window.setTimeout = (fn, delay, ...args) => register(false, fn, delay, args);
  window.clearInterval = clear;
  window.clearTimeout = clear;
  window.__pbNow = () => now - epoch;
  // Called once after the start-up warm-up so the run's clock reads 0 there.
  window.__pbSetEpoch = () => { epoch = now; };
  window.__pbTimerErrors = () => errors;
  window.__pbAdvance = (ms) => {
    if (running) throw new Error('__pbAdvance is not re-entrant');
    const step = Number(ms);
    if (!Number.isFinite(step) || step < 0) throw new RangeError('invalid advance: ' + ms);
    const target = now + Math.floor(step);
    running = true;
    try {
      while (timers.length && timers[0].due <= target) {
        const timer = timers.shift();
        now = timer.due;
        if (timer.repeat) {
          timer.due += timer.delay;
          timer.seq = seq++;
          insert(timer);
        } else {
          byId.delete(timer.id);
        }
        try {
          if (typeof timer.fn === 'function') timer.fn.apply(window, timer.args);
          else (0, eval)(String(timer.fn));
        } catch (e) {
          // Browsers report and carry on; so do we, but count it.
          errors++;
        }
      }
      now = target;
    } finally {
      running = false;
    }
    return now - epoch;
  };
})();`;
}
