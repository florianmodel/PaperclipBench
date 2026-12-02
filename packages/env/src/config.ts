/** Simulated time moves only through PaperclipEnv.advanceTicks; model latency costs no game time. */
export const TIMING_POLICY = "virtual-clock-v2";
/** Ticks advanced between wake-up/milestone/endgame checks while waiting for the next decision. */
export const WAKE_CHECK_TICKS = 25;
/** A run ends as "stuck" after this many virtual ticks without any change in the progress state key. */
export const STUCK_TICKS = 6000;

export interface EnvConfig {
  seed?: number;
  /** Default wait (ticks) after a decision when the agent does not choose one. */
  cadenceTicks: number;
  /** An agent-chosen wait is clamped to [minWaitTicks, maxWaitTicks]. Part of the condition. */
  minWaitTicks: number;
  maxWaitTicks: number;
  /** Granularity (ticks) of wake-up/milestone/endgame checks between decisions. Part of the condition. */
  wakeCheckTicks: number;
  /** Virtual ticks without progress before a run is declared stuck. Part of the condition. */
  stuckTicks: number;
  wakeupTriggers: Array<"new_project_visible" | "stage_change" | "wire_exhausted">;
  checkpointEveryDecisions: number;
  headless: boolean;
}
export const DEFAULT_ENV: EnvConfig = {
  cadenceTicks: 300,
  minWaitTicks: 100,
  maxWaitTicks: 10_000,
  wakeCheckTicks: WAKE_CHECK_TICKS,
  stuckTicks: STUCK_TICKS,
  wakeupTriggers: ["new_project_visible", "stage_change", "wire_exhausted"],
  checkpointEveryDecisions: 50,
  headless: true,
};
/** The wait for a decision: the requested ticks clamped to the allowed range, or the default cadence when none was requested. */
export function resolveWaitTicks(env: Pick<EnvConfig, "cadenceTicks" | "minWaitTicks" | "maxWaitTicks">, requested?: number): number {
  if (requested === undefined || !Number.isFinite(requested)) return env.cadenceTicks;
  return Math.min(env.maxWaitTicks, Math.max(env.minWaitTicks, Math.round(requested)));
}
/** Budget checkpoints: one run is scored at each of these decision counts it reaches. Part of the condition. */
export const CHECKPOINTS: readonly number[] = [400, 1000, 3000];
/** Checkpoint N means N decisions and N x TICKS_PER_DECISION game ticks. Part of the condition. */
export const TICKS_PER_DECISION = 7500;
export function isCheckpoint(n: number): boolean {
  return CHECKPOINTS.includes(n);
}
/** Game-tick budget of a run with the given decision target. */
export function ticksForDecisions(decisions: number): number {
  return decisions * TICKS_PER_DECISION;
}
export interface CapsConfig { maxLlmCalls: number; maxTotalTokens: number; maxUsdEstimate: number; }
export const DEFAULT_MAX_DECISIONS = CHECKPOINTS[0]!;
/** Invalid-reply retries per decision; the LLM-call cap must leave room for them. */
export const DEFAULT_REPAIR_LIMIT = 2;
export const DEFAULT_CAPS: CapsConfig = { maxLlmCalls: DEFAULT_MAX_DECISIONS * (DEFAULT_REPAIR_LIMIT + 1), maxTotalTokens: 2_000_000, maxUsdEstimate: 10 };
/**
 * Caps for a given decision target. The call, token and dollar caps all scale with the target
 * (the base caps are for DEFAULT_MAX_DECISIONS), so repairs never starve decisions. Caps are
 * recorded in run_start meta, not in the condition.
 */
export function capsForDecisions(maxDecisions: number, base: CapsConfig = DEFAULT_CAPS): CapsConfig {
  const scale = Math.max(1, maxDecisions / DEFAULT_MAX_DECISIONS);
  return {
    maxLlmCalls: maxDecisions * (DEFAULT_REPAIR_LIMIT + 1),
    maxTotalTokens: Math.round(base.maxTotalTokens * scale),
    maxUsdEstimate: base.maxUsdEstimate * scale,
  };
}
export interface MatrixConfig {
  configVersion: string;
  entries: Array<{
    model: string;
    /** optional provider hint; registry default is openrouter */
    provider?: "openrouter" | "opencode";
    harness: "json" | "narrated" | "tools";
    seed: number;
  }>;
  /** The run's target: its decision budget. Its tick budget is ticksForDecisions(maxDecisions). Not part of the condition. */
  maxDecisions: number;
  env: EnvConfig;
  /** Spending caps for this run. Not part of the condition. */
  caps: CapsConfig;
}
export const DEFAULT_MATRIX: MatrixConfig = {
  configVersion: "v3",
  entries: [],
  maxDecisions: DEFAULT_MAX_DECISIONS,
  env: DEFAULT_ENV,
  caps: DEFAULT_CAPS,
};
