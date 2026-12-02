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
  /** Total game-time budget (ticks); the run ends with "tick_budget" when it is used up. Part of the condition. */
  maxTicks: number;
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
  maxTicks: 3_000_000,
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
export interface CapsConfig { maxLlmCalls: number; maxTotalTokens: number; maxUsdEstimate: number; }
export const DEFAULT_MAX_DECISIONS = 400;
/** Invalid-reply retries per decision; the LLM-call cap must leave room for them. */
export const DEFAULT_REPAIR_LIMIT = 2;
export const DEFAULT_CAPS: CapsConfig = { maxLlmCalls: DEFAULT_MAX_DECISIONS * (DEFAULT_REPAIR_LIMIT + 1), maxTotalTokens: 2_000_000, maxUsdEstimate: 10 };
/** Token and spend allowance per decision; at 400 decisions they equal the base caps (2M tokens, $10). */
const TOKENS_PER_DECISION = 5_000;
const USD_PER_DECISION = 0.025;
/**
 * Caps for a given decision budget. The LLM-call cap scales so repairs never
 * starve decisions; the token and spend caps grow with larger budgets (never
 * below the base) so a bigger budget is not silently cut short by them.
 */
export function capsForDecisions(maxDecisions: number, base: CapsConfig = DEFAULT_CAPS): CapsConfig {
  return {
    maxLlmCalls: maxDecisions * (DEFAULT_REPAIR_LIMIT + 1),
    maxTotalTokens: Math.max(base.maxTotalTokens, maxDecisions * TOKENS_PER_DECISION),
    maxUsdEstimate: Math.max(base.maxUsdEstimate, Math.round(maxDecisions * USD_PER_DECISION * 100) / 100),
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
  maxDecisions: number;
  env: EnvConfig;
  caps: CapsConfig;
}
export const DEFAULT_MATRIX: MatrixConfig = {
  configVersion: "v2",
  entries: [],
  maxDecisions: DEFAULT_MAX_DECISIONS,
  env: DEFAULT_ENV,
  caps: DEFAULT_CAPS,
};
