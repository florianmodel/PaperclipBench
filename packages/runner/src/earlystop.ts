export class StuckDetector {
  count = 0;
  lastKey: string | null = null;
  stuck = false;

  constructor(private window: number) {}

  push(stateKey: string): boolean {
    if (stateKey === this.lastKey) this.count++;
    else {
      this.lastKey = stateKey;
      this.count = 1;
    }
    this.stuck = this.count >= this.window;
    return this.stuck;
  }
}

export function snapshotStateKey(s: {
  funds: number;
  unsoldClips: number;
  buildings: Record<string, number>;
  probes: { count: number };
  trust: number;
}): string {
  return JSON.stringify([
    Math.round(s.funds),
    Math.round(s.unsoldClips),
    s.probes.count,
    s.trust,
    Object.values(s.buildings).map((v) => Math.round(v)),
  ]);
}
