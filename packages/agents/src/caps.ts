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

  /**
   * `cache` carries prompt-cache counts from the response. They are used only for
   * anthropic/ slugs: cached reads are billed at 10% of the input price and cache
   * writes at 125%. promptTokens is counted in full toward the token cap either way.
   */
  recordUsage(
    m: ModelInfo,
    promptTokens: number,
    completionTokens: number,
    cache?: { cachedTokens?: number; cacheWriteTokens?: number },
  ): void {
    this.used.calls += 1;
    this.used.promptTokens += promptTokens;
    this.used.completionTokens += completionTokens;
    const clamp = (n: number | undefined, max: number) =>
      m.slug.startsWith("anthropic/") && n ? Math.min(Math.max(0, n), max) : 0;
    const read = clamp(cache?.cachedTokens, promptTokens);
    const write = clamp(cache?.cacheWriteTokens, promptTokens - read);
    const promptUsd =
      read || write
        ? ((promptTokens - read - write) / 1e6) * m.usdPerMTokIn +
          ((read * 0.1) / 1e6) * m.usdPerMTokIn +
          ((write * 1.25) / 1e6) * m.usdPerMTokIn
        : (promptTokens / 1e6) * m.usdPerMTokIn;
    this.used.usdEstimate += promptUsd + (completionTokens / 1e6) * m.usdPerMTokOut;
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
