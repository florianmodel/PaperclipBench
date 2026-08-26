export function buildTickPatch(tickFactor: number): string {
  if (!Number.isFinite(tickFactor) || tickFactor <= 0) throw new RangeError(`invalid tickFactor: ${tickFactor}`);
  return `
(() => {
  const FACTOR = ${JSON.stringify(tickFactor)};
  // Browsers clamp timer delays to >=4ms once nesting deepens, which would cap
  // acceleration at ~2.5x no matter how small the compressed delay gets.
  // Compensate: compress the requested delay, assume the 4ms floor when it
  // binds, and invoke the callback enough times per firing to preserve the
  // original period in accelerated time (game advances FACTOR x wall clock).
  const origInterval = window.setInterval.bind(window);
  const origTimeout = window.setTimeout.bind(window);
  const plan = (delay) => {
    const compressed = Math.max(1, Math.round(delay / FACTOR));
    const effective = Math.max(compressed, 4);
    // Each firing must advance this timer by its original period in game-ms.
    // A firing lands every ~effective wall-ms and game time runs FACTOR x
    // wall time, so one firing covers FACTOR*effective game-ms:
    // runs = FACTOR*effective / delay.
    return { compressed, runs: Math.max(1, Math.min(64, Math.round((FACTOR * effective) / delay))) };
  };
  const repeat = (fn, args, runs) => () => {
    for (let i = 0; i < runs; i++) {
      try { fn(...args); } catch (_) {}
    }
  };
  window.setInterval = (fn, delay, ...args) => {
    if (typeof fn !== "function" || typeof delay !== "number") {
      return origInterval(fn, delay, ...args);
    }
    if (delay > 4) {
      const { compressed, runs } = plan(delay);
      if (runs === 1) return origInterval(fn, compressed, ...args);
      return origInterval(repeat(fn, args, runs), compressed);
    }
    return origInterval(fn, delay, ...args);
  };
  window.setTimeout = (fn, delay, ...args) => {
    if (typeof fn !== "function" || typeof delay !== "number") {
      return origTimeout(fn, delay, ...args);
    }
    if (delay > 4) {
      const { compressed, runs } = plan(delay);
      if (runs === 1) return origTimeout(fn, compressed, ...args);
      let done = false;
      return origTimeout(
        (() => {
          if (done) return;
          done = true;
          for (let i = 0; i < runs; i++) {
            try { fn(...args); } catch (_) {}
          }
        }),
        compressed,
      );
    }
    return origTimeout(fn, delay, ...args);
  };
})();`;
}
