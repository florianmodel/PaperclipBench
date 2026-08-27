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

// Prices are planning-time estimates — re-verify against openrouter.ai before sweeps.
export const MODEL_REGISTRY: Record<string, ModelInfo> = {
  "openai/gpt-4o-mini": {
    slug: "openai/gpt-4o-mini",
    provider: "openrouter",
    label: "GPT-4o mini",
    ctxTokens: 128_000,
    usdPerMTokIn: 0.15,
    usdPerMTokOut: 0.6,
  },
  "anthropic/claude-3.5-haiku": {
    slug: "anthropic/claude-3.5-haiku",
    provider: "openrouter",
    label: "Claude 3.5 Haiku",
    ctxTokens: 200_000,
    usdPerMTokIn: 0.8,
    usdPerMTokOut: 4,
  },
  "google/gemini-flash-1.5": {
    slug: "google/gemini-flash-1.5",
    provider: "openrouter",
    label: "Gemini Flash 1.5",
    ctxTokens: 1_000_000,
    usdPerMTokIn: 0.075,
    usdPerMTokOut: 0.3,
  },
  "deepseek/deepseek-chat": {
    slug: "deepseek/deepseek-chat",
    provider: "openrouter",
    label: "DeepSeek V3",
    ctxTokens: 64_000,
    usdPerMTokIn: 0.14,
    usdPerMTokOut: 0.28,
  },
  // Free (`:free`) slugs cost $0 but are rate-limited by OpenRouter
  // (20 req/min; 50 req/day, or 1,000/day once $10 in credits has ever been
  // purchased) - use small --max budgets with them.
  "openrouter/free": {
    slug: "openrouter/free",
    provider: "openrouter",
    label: "Free auto-router",
    ctxTokens: 200_000,
    usdPerMTokIn: 0,
    usdPerMTokOut: 0,
  },
  "z-ai/glm-5.2:free": {
    slug: "z-ai/glm-5.2:free",
    provider: "openrouter",
    label: "GLM 5.2 (free)",
    ctxTokens: 256_000,
    usdPerMTokIn: 0,
    usdPerMTokOut: 0,
  },
  "nvidia/nemotron-3-super-120b-a12b:free": {
    slug: "nvidia/nemotron-3-super-120b-a12b:free",
    provider: "openrouter",
    label: "Nemotron 3 Super (free)",
    ctxTokens: 262_144,
    usdPerMTokIn: 0,
    usdPerMTokOut: 0,
  },
  // OpenCode Zen (opencode.ai/zen) - key from opencode.ai/auth, billed per
  // request via credits; some models free for limited periods. USD estimates
  // are 0 because Zen pricing is per-request credit based - treat cost
  // figures as unavailable for these entries.
  "opencode/glm-5.2": {
    slug: "glm-5.2",
    provider: "opencode",
    label: "GLM 5.2 (Zen)",
    ctxTokens: 200_000,
    usdPerMTokIn: 0,
    usdPerMTokOut: 0,
  },
  "opencode/kimi-k2.6": {
    slug: "kimi-k2.6",
    provider: "opencode",
    label: "Kimi K2.6 (Zen)",
    ctxTokens: 262_144,
    usdPerMTokIn: 0,
    usdPerMTokOut: 0,
  },
  "opencode/minimax-m3": {
    slug: "minimax-m3",
    provider: "opencode",
    label: "MiniMax M3 (Zen)",
    ctxTokens: 200_000,
    usdPerMTokIn: 0,
    usdPerMTokOut: 0,
  },
  "opencode/deepseek-v4-flash-free": {
    slug: "deepseek-v4-flash-free",
    provider: "opencode",
    label: "DeepSeek V4 Flash (Zen, free)",
    ctxTokens: 128_000,
    usdPerMTokIn: 0,
    usdPerMTokOut: 0,
  },
  "opencode/grok-4.5": {
    slug: "grok-4.5",
    provider: "opencode",
    label: "Grok 4.5 (Zen)",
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
