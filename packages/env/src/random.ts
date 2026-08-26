export function createSeededRandom(seed: number): () => number {
  let state = Math.trunc(seed) >>> 0;
  return () => {
    state = (Math.imul(1664525, state || 1) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

export function buildSeededRandomPatch(seed: number): string {
  const initial = Math.trunc(seed) >>> 0;
  return `(() => { let state = ${initial || 1}; Math.random = () => { state = (Math.imul(1664525, state || 1) + 1013904223) >>> 0; return state / 0x100000000; }; })();`;
}
