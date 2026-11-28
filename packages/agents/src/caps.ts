import type { CapsConfig } from "@pb/env";
import type { ModelInfo } from "./registry.js";

export interface UsageTotals {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  usdEstimate: number;
}

export class CapsAccountant {
  readonly limits: CapsConfig;
  used: UsageTotals = { calls: 0, promptTokens: 0, completionTokens: 0, usdEstimate: 0 };

  constructor(limits: CapsConfig, initial?: Partial<UsageTotals>) {
    this.limits = limits;
    this.used = { ...this.used, ...initial };
  }

  recordUsage(m: ModelInfo, promptTokens: number, completionTokens: number): void {
    this.used.calls += 1;
    this.used.promptTokens += promptTokens;
    this.used.completionTokens += completionTokens;
    this.used.usdEstimate +=
      (promptTokens / 1e6) * m.usdPerMTokIn + (completionTokens / 1e6) * m.usdPerMTokOut;
  }

  /** True once usage is strictly over a limit: maxLlmCalls calls are allowed, the next is not. */
  exceeded(): boolean {
    return (
      this.used.calls > this.limits.maxLlmCalls ||
      this.used.promptTokens + this.used.completionTokens > this.limits.maxTotalTokens ||
      this.used.usdEstimate > this.limits.maxUsdEstimate
    );
  }
}
