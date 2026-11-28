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
  totalClips?: number;
  unsoldClips: number;
  buildings: Record<string, number>;
  probes: { count: number };
  trust: number;
  ops?: number;
  processors?: number;
  memory?: number;
  creativity?: number;
  matter?: { available: number; acquired: number };
  exploredPct?: number;
  flags?: Record<string, number>;
  portTotal?: number;
  bribeTier?: number;
  strategyPicker?: number;
  autoTourneyStatus?: number;
  purchasedProjectCount?: number;
  yomi?: number;
  honor?: number;
  wire?: number;
}): string {
  // Research, exploration, investments, and automation can all progress
  // while the polling loop waits, so they must participate in stall detection.
  return JSON.stringify([
    s.funds,
    s.totalClips ?? 0,
    s.unsoldClips,
    s.ops ?? 0,
    s.processors ?? 0,
    s.memory ?? 0,
    s.creativity ?? 0,
    s.probes.count,
    s.trust,
    s.matter ? [s.matter.available, s.matter.acquired] : [0, 0],
    s.exploredPct ?? 0,
    s.flags ? Object.keys(s.flags).sort().map((k) => s.flags?.[k] ?? 0) : [],
    s.portTotal ?? 0,
    s.bribeTier ?? 0,
    s.strategyPicker ?? -1,
    s.autoTourneyStatus ?? 0,
    s.purchasedProjectCount ?? 0,
    s.yomi ?? 0,
    s.honor ?? 0,
    s.wire ?? 0,
    Object.values(s.buildings),
  ]);
}

/**
 * Deterministic, tick-based stall detection: tripped when the progress state
 * key has not changed for `windowTicks` virtual ticks. Checked at every
 * snapshot the session takes, so the verdict depends only on the simulation.
 */
export class TickStuckDetector {
  private lastKey: string | null = null;
  private lastChangeTick = 0;

  constructor(private windowTicks: number) {}

  push(stateKey: string, tick: number): boolean {
    if (stateKey !== this.lastKey) {
      this.lastKey = stateKey;
      this.lastChangeTick = tick;
      return false;
    }
    return tick - this.lastChangeTick >= this.windowTicks;
  }
}
