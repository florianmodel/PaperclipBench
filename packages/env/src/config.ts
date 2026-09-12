export const MODEL_TIME_POLICY = "pause-during-model-calls-v1";

export interface EnvConfig {
  seed?: number;
  tickFactor: number;
  cadenceTicks: number;
  wakeupTriggers: Array<"new_project_visible" | "stage_change" | "wire_exhausted">;
  checkpointEveryDecisions: number;
  headless: boolean;
}
export const DEFAULT_ENV: EnvConfig = {
  tickFactor: 20,
  cadenceTicks: 300,
  wakeupTriggers: ["new_project_visible", "stage_change", "wire_exhausted"],
  checkpointEveryDecisions: 50,
  headless: true,
};
export interface CapsConfig { maxLlmCalls: number; maxTotalTokens: number; maxUsdEstimate: number; }
export const DEFAULT_CAPS: CapsConfig = { maxLlmCalls: 400, maxTotalTokens: 2_000_000, maxUsdEstimate: 10 };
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
  configVersion: "v1",
  entries: [],
  maxDecisions: 400,
  env: DEFAULT_ENV,
  caps: DEFAULT_CAPS,
};
