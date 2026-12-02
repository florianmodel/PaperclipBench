export type ProviderId = "openrouter" | "opencode";

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  baseUrl: string;
  apiKeyEnv: string;
}

// Both gateways are OpenAI chat-completions compatible; switching provider
// only swaps the base URL + which env var carries the key.
export const PROVIDERS: Record<ProviderId, ProviderInfo> = {
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1/chat/completions",
    apiKeyEnv: "OPENROUTER_API_KEY",
  },
  opencode: {
    id: "opencode",
    label: "OpenCode Zen",
    // Zen also serves some models via /v1/responses and /v1/messages; every
    // model registered below is verified against /v1/chat/completions.
    baseUrl: "https://opencode.ai/zen/v1/chat/completions",
    apiKeyEnv: "OPENCODE_API_KEY",
  },
};

export function resolveProvider(id: ProviderId): ProviderInfo {
  return PROVIDERS[id];
}

export interface ModelInfo {
  slug: string;
  label: string;
  ctxTokens: number;
  usdPerMTokIn: number;
  usdPerMTokOut: number;
  provider: ProviderId;
}

// Prices are planning-time estimates (refreshed 2026-11-28 from openrouter.ai/api/v1/models) — re-verify before sweeps.
export const MODEL_REGISTRY: Record<string, ModelInfo> = {
  "openai/gpt-4o-mini": {
    slug: "openai/gpt-4o-mini",
    provider: "openrouter",
    label: "GPT-4o mini",
    ctxTokens: 128_000,
    usdPerMTokIn: 0.15,
    usdPerMTokOut: 0.6,
  },
  "deepseek/deepseek-chat": {
    slug: "deepseek/deepseek-chat",
    provider: "openrouter",
    label: "DeepSeek V3",
    ctxTokens: 163_840,
    usdPerMTokIn: 0.2574,
    usdPerMTokOut: 1.0287,
  },
  "meta/muse-spark-1.3-contributor": {
    slug: "meta/muse-spark-1.3-contributor",
    provider: "openrouter",
    label: "Muse Spark 1.3 Contributor",
    ctxTokens: 1_048_576,
    usdPerMTokIn: 0.1,
    usdPerMTokOut: 0.2,
  },
  "anthropic/claude-haiku-5.5": {
    slug: "anthropic/claude-haiku-5.5",
    provider: "openrouter",
    label: "Claude Haiku 5.5",
    ctxTokens: 1_000_000,
    usdPerMTokIn: 0.1,
    usdPerMTokOut: 0.5,
  },
  "anthropic/claude-sonnet-5.5": {
    slug: "anthropic/claude-sonnet-5.5",
    provider: "openrouter",
    label: "Claude Sonnet 5.5",
    ctxTokens: 1_000_000,
    usdPerMTokIn: 2,
    usdPerMTokOut: 10,
  },
  "qwen/qwen3.7-flash": {
    slug: "qwen/qwen3.7-flash",
    provider: "openrouter",
    label: "Qwen 3.7 Flash",
    ctxTokens: 1_000_000,
    usdPerMTokIn: 0.03,
    usdPerMTokOut: 0.13,
  },
  // Free (`:free`) slugs cost $0 but are rate-limited by OpenRouter
  // (20 req/min; 50 req/day, or 1,000/day once $10 in credits has ever been
  // purchased) - use small --max budgets with them.
  // NOTE: a router, not a fixed model (the backing model varies per request);
  // not leaderboard-eligible.
  "openrouter/free": {
    slug: "openrouter/free",
    provider: "openrouter",
    label: "Free auto-router",
    ctxTokens: 200_000,
    usdPerMTokIn: 0,
    usdPerMTokOut: 0,
  },
  // OpenCode Zen (opencode.ai/zen) - key from opencode.ai/auth. On Go
  // subscription keys only the -free slugs respond without extra credits
  // (verified 2026-08-27); paid slugs return CreditsError. USD estimates are
  // 0 because these are free slugs.
  "opencode/hy3-free": {
    slug: "hy3-free",
    provider: "opencode",
    label: "HY3 (Zen, free)",
    ctxTokens: 128_000,
    usdPerMTokIn: 0,
    usdPerMTokOut: 0,
  },
  "opencode/laguna-s-2.1-free": {
    slug: "laguna-s-2.1-free",
    provider: "opencode",
    label: "Laguna S 2.1 (Zen, free)",
    ctxTokens: 262_144,
    usdPerMTokIn: 0,
    usdPerMTokOut: 0,
  },
  "opencode/big-pickle": {
    slug: "big-pickle",
    provider: "opencode",
    label: "Big Pickle (Zen, free)",
    ctxTokens: 128_000,
    usdPerMTokIn: 0,
    usdPerMTokOut: 0,
  },
  "opencode/mimo-v2.5-free": {
    slug: "mimo-v2.5-free",
    provider: "opencode",
    label: "MiMo v2.5 (Zen, free)",
    ctxTokens: 128_000,
    usdPerMTokIn: 0,
    usdPerMTokOut: 0,
  },
  "opencode/nemotron-3.5-lightning-free": {
    slug: "nemotron-3.5-lightning-free",
    provider: "opencode",
    label: "Nemotron 3.5 Lightning (Zen, free)",
    ctxTokens: 256_000,
    usdPerMTokIn: 0,
    usdPerMTokOut: 0,
  },
};

export function getModel(slug: string): ModelInfo {
  const m = MODEL_REGISTRY[slug];
  if (!m) throw new Error(`unknown model ${slug}; add to registry`);
  return m;
}

export function resolveModelRoute(modelKey: string, providerHint?: ProviderId): { model: ModelInfo; provider: ProviderInfo } {
  const model = getModel(modelKey);
  const provider = resolveProvider(providerHint ?? model.provider);
  return { model, provider };
}
