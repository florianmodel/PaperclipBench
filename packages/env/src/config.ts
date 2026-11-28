/** Simulated time moves only through PaperclipEnv.advanceTicks; model latency costs no game time. */
export const TIMING_POLICY = "virtual-clock-v1";
/** Ticks advanced between wake-up/milestone/endgame checks while waiting for the next decision. */
export const WAKE_CHECK_TICKS = 25;
/** A run ends as "stuck" after this many virtual ticks without any change in the progress state key. */
export const STUCK_TICKS = 6000;

export interface EnvConfig {
  seed?: number;
  cadenceTicks: number;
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
  wakeCheckTicks: WAKE_CHECK_TICKS,
  stuckTicks: STUCK_TICKS,
  wakeupTriggers: ["new_project_visible", "stage_change", "wire_exhausted"],
  checkpointEveryDecisions: 50,
  headless: true,
};
export interface CapsConfig { maxLlmCalls: number; maxTotalTokens: number; maxUsdEstimate: number; }
export const DEFAULT_MAX_DECISIONS = 400;
/** Invalid-reply retries per decision; the LLM-call cap must leave room for them. */
export const DEFAULT_REPAIR_LIMIT = 2;
export const DEFAULT_CAPS: CapsConfig = { maxLlmCalls: DEFAULT_MAX_DECISIONS * (DEFAULT_REPAIR_LIMIT + 1), maxTotalTokens: 2_000_000, maxUsdEstimate: 10 };
/** Caps for a given decision budget: the LLM-call cap scales so repairs never starve decisions. */
export function capsForDecisions(maxDecisions: number, base: CapsConfig = DEFAULT_CAPS): CapsConfig {
  return { ...base, maxLlmCalls: maxDecisions * (DEFAULT_REPAIR_LIMIT + 1) };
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
