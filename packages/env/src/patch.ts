export function buildTickPatch(tickFactor: number): string {
  if (!Number.isFinite(tickFactor) || tickFactor <= 0) throw new RangeError(`invalid tickFactor: ${tickFactor}`);
  return `
(() => {
  const FACTOR = ${JSON.stringify(tickFactor)};
  const orig = window.setInterval.bind(window);
  window.setInterval = (fn, delay, ...args) => {
    if (typeof delay === "number" && delay > 4) delay = Math.max(1, Math.round(delay / FACTOR));
    return orig(fn, delay, ...args);
  };
})();`;
}
