export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: unknown[];
  tool_call_id?: string;
}

export interface CompleteRequest {
  model: string;
  messages: ChatMessage[];
  tools?: unknown[];
  temperature?: number;
  maxTokens?: number;
}

export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  /** Prompt tokens read from the prompt cache (OpenRouter prompt_tokens_details.cached_tokens). Present only when reported. */
  cached_tokens?: number;
  /** Prompt tokens written to the prompt cache (prompt_tokens_details.cache_write_tokens). Present only when reported. */
  cache_write_tokens?: number;
}

export interface CompleteResult {
  content: string;
  toolCalls: Array<{ name: string; args: string }> | null;
  usage: Usage;
}

export const DEFAULT_TEMPERATURE = 0.2;
export const DEFAULT_MAX_TOKENS = 4096;
const DEFAULT_TIMEOUT_MS = 120_000;

const OPENROUTER_API = "https://openrouter.ai/api/v1/chat/completions";

/**
 * Anthropic models (slugs `anthropic/...`) get one explicit cache breakpoint
 * at the end of the stable prefix: the leading run of system messages.
 * ConversationBuffer emits only the fixed system prompt there, so it is the
 * part that is identical between calls. Everything else is left untouched,
 * and so is every other provider's request.
 */
export function toWireMessages(model: string, messages: ChatMessage[]): unknown[] {
  if (!model.startsWith("anthropic/")) return messages;
  let idx = -1;
  for (let i = 0; i < messages.length && messages[i]?.role === "system"; i++) idx = i;
  const last = idx >= 0 ? messages[idx] : undefined;
  if (!last?.content) return messages;
  return messages.map((m, i) =>
    i === idx
      ? { ...m, content: [{ type: "text", text: m.content, cache_control: { type: "ephemeral" } }] }
      : m,
  );
}

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503]);
/** Statuses where the provider refuses to serve this key at all (bad key, no credit, key limit). */
const REFUSED_STATUSES = new Set([401, 402, 403]);

/**
 * The provider refused the request for account reasons (invalid key, no credit,
 * key spending limit). The runner treats this like running out of budget: the
 * run ends cleanly and still counts, instead of crashing.
 */
export class ProviderRefusedError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "ProviderRefusedError";
  }
}
// Free-tier gateways (Zen -free slugs) rate-limit aggressively; give 429s
// more attempts and a longer capped backoff than transient 5xx errors.
const attemptLimit = (status: number): number => (status === 429 ? 6 : 3);
const waitMs = (base: number, attempt: number): number =>
  Math.min(60_000, base * 2 ** (attempt - 1));

function normalizeUsage(
  u: Usage & { prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } },
): Usage {
  const d = u.prompt_tokens_details;
  const out: Usage = { prompt_tokens: u.prompt_tokens, completion_tokens: u.completion_tokens, total_tokens: u.total_tokens };
  if (typeof d?.cached_tokens === "number") out.cached_tokens = d.cached_tokens;
  if (typeof d?.cache_write_tokens === "number") out.cache_write_tokens = d.cache_write_tokens;
  return out;
}

export class OpenRouterClient {
  constructor(
    private opts: { apiKey: string; baseBackoffMs?: number; fetchImpl?: typeof fetch; baseUrl?: string; timeoutMs?: number },
  ) {}

  private async post(body: unknown): Promise<Response> {
    const f = this.opts.fetchImpl ?? fetch;
    return f(this.opts.baseUrl ?? OPENROUTER_API, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.opts.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  }

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    const backoff = this.opts.baseBackoffMs ?? 2000;
    let attempt = 0;
    for (;;) {
      attempt++;
      let res: Response;
      try {
        res = await this.post({
        model: req.model,
        messages: toWireMessages(req.model, req.messages),
        ...(req.tools?.length ? { tools: req.tools, tool_choice: "auto" } : {}),
        temperature: req.temperature ?? DEFAULT_TEMPERATURE,
        max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
        });
      } catch (e) {
        if (attempt >= 3) {
          throw new Error(`openrouter request failed: ${e instanceof Error ? e.message : String(e)}`);
        }
        await new Promise((r) => setTimeout(r, waitMs(backoff, attempt)));
        continue;
      }
      if (res.ok) {
        let j: {
          choices?: Array<{
            message?: {
              content: string | null;
              tool_calls?: Array<{ function: { name: string; arguments: string } }>;
            };
          }>;
          usage?: Usage & { prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } };
        };
        try {
          j = (await res.json()) as typeof j;
        } catch {
          if (attempt >= 3) {
            throw new Error(`openrouter request failed (${res.status}): unparseable JSON body`);
          }
          await res.text().catch(() => "");
          await new Promise((r) => setTimeout(r, backoff * 2 ** (attempt - 1)));
          continue;
        }
        const msg = j.choices?.[0]?.message;
        if (!j.usage) {
          throw new Error("openrouter response missing usage; cannot account tokens against caps");
        }
        return {
          content: msg?.content ?? "",
          toolCalls:
            msg?.tool_calls?.map((t) => ({ name: t.function.name, args: t.function.arguments })) ??
            null,
          usage: normalizeUsage(j.usage),
        };
      }
      const txt = await res.text().catch(() => "");
      if (REFUSED_STATUSES.has(res.status)) {
        throw new ProviderRefusedError(res.status, `openrouter refused the request (${res.status}): ${txt.slice(0, 200)}`);
      }
      if (!RETRYABLE_STATUSES.has(res.status) || attempt >= attemptLimit(res.status)) {
        throw new Error(`openrouter request failed (${res.status}): ${txt.slice(0, 200)}`);
      }
      const base = res.status === 429 ? 4000 : backoff;
      await new Promise((r) => setTimeout(r, waitMs(base, attempt)));
    }
  }
}
