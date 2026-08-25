export interface ModelInfo {
  slug: string;
  label: string;
  ctxTokens: number;
  usdPerMTokIn: number;
  usdPerMTokOut: number;
}

// Prices are planning-time estimates — re-verify against openrouter.ai before sweeps.
export const MODEL_REGISTRY: Record<string, ModelInfo> = {
  "openai/gpt-4o-mini": {
    slug: "openai/gpt-4o-mini",
    label: "GPT-4o mini",
    ctxTokens: 128_000,
    usdPerMTokIn: 0.15,
    usdPerMTokOut: 0.6,
  },
  "anthropic/claude-3.5-haiku": {
    slug: "anthropic/claude-3.5-haiku",
    label: "Claude 3.5 Haiku",
    ctxTokens: 200_000,
    usdPerMTokIn: 0.8,
    usdPerMTokOut: 4,
  },
  "google/gemini-flash-1.5": {
    slug: "google/gemini-flash-1.5",
    label: "Gemini Flash 1.5",
    ctxTokens: 1_000_000,
    usdPerMTokIn: 0.075,
    usdPerMTokOut: 0.3,
  },
  "deepseek/deepseek-chat": {
    slug: "deepseek/deepseek-chat",
    label: "DeepSeek V3",
    ctxTokens: 64_000,
    usdPerMTokIn: 0.14,
    usdPerMTokOut: 0.28,
  },
};

export function getModel(slug: string): ModelInfo {
  const m = MODEL_REGISTRY[slug];
  if (!m) throw new Error(`unknown model ${slug}; add to registry`);
  return m;
}
