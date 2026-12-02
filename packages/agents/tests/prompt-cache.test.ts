import { describe, it, expect, vi } from "vitest";
import { OpenRouterClient, toWireMessages, type ChatMessage } from "../src/openrouter.js";
import { CapsAccountant } from "../src/caps.js";
import { getModel } from "../src/registry.js";
import type { CapsConfig } from "@pb/env";

const BIG = Number.MAX_SAFE_INTEGER;
const SONNET = getModel("anthropic/claude-sonnet-5.5"); // $2 in / $10 out per M
const GPT = getModel("openai/gpt-4o-mini");
const LIMITS: CapsConfig = { maxLlmCalls: BIG, maxTotalTokens: BIG, maxUsdEstimate: BIG };

const msgs: ChatMessage[] = [
  { role: "system", content: "SYS" },
  { role: "user", content: "digest" },
  { role: "assistant", content: "a" },
  { role: "user", content: "obs" },
];

function okResponse(body: unknown) {
  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
}

describe("toWireMessages (prompt cache breakpoint)", () => {
  it("anthropic slug: marks the leading system message with an ephemeral cache_control part", () => {
    const wire = toWireMessages("anthropic/claude-sonnet-5.5", msgs) as ChatMessage[];
    expect(wire[0]).toEqual({
      role: "system",
      content: [{ type: "text", text: "SYS", cache_control: { type: "ephemeral" } }],
    });
    // Everything after the breakpoint is sent exactly as before.
    expect(wire.slice(1)).toEqual(msgs.slice(1));
  });

  it("anthropic slug with several leading system messages: breakpoint on the last of them only", () => {
    const input: ChatMessage[] = [{ role: "system", content: "A" }, { role: "system", content: "B" }, { role: "user", content: "u" }];
    const wire = toWireMessages("anthropic/claude-haiku-5.5", input) as ChatMessage[];
    expect(wire[0]).toEqual({ role: "system", content: "A" });
    expect(wire[1]).toEqual({
      role: "system",
      content: [{ type: "text", text: "B", cache_control: { type: "ephemeral" } }],
    });
    expect(wire[2]).toEqual({ role: "user", content: "u" });
  });

  it("anthropic slug with no system message or empty system text: unchanged", () => {
    const noSys: ChatMessage[] = [{ role: "user", content: "u" }];
    expect(toWireMessages("anthropic/claude-sonnet-5.5", noSys)).toBe(noSys);
    const emptySys: ChatMessage[] = [{ role: "system", content: "" }, { role: "user", content: "u" }];
    expect(toWireMessages("anthropic/claude-sonnet-5.5", emptySys)).toBe(emptySys);
  });

  it("non-anthropic slug: messages are passed through unchanged", () => {
    expect(toWireMessages("openai/gpt-4o-mini", msgs)).toBe(msgs);
    expect(toWireMessages("deepseek/deepseek-chat", msgs)).toBe(msgs);
    expect(toWireMessages("opencode/big-pickle", msgs)).toBe(msgs);
  });

  it("OpenRouterClient sends cache_control parts for anthropic and plain strings for other slugs", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      okResponse({ choices: [{ message: { content: "x" } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }),
    );
    const c = new OpenRouterClient({ apiKey: "k", fetchImpl: fetchImpl as unknown as typeof fetch });

    await c.complete({ model: "anthropic/claude-sonnet-5.5", messages: msgs });
    await c.complete({ model: "openai/gpt-4o-mini", messages: msgs });

    const anthropicBody = JSON.parse((fetchImpl.mock.calls[0] as [string, RequestInit])[1].body as string);
    const gptBody = JSON.parse((fetchImpl.mock.calls[1] as [string, RequestInit])[1].body as string);
    expect(anthropicBody.model).toBe("anthropic/claude-sonnet-5.5");
    expect(anthropicBody.messages[0].content).toEqual([
      { type: "text", text: "SYS", cache_control: { type: "ephemeral" } },
    ]);
    expect(gptBody.messages).toEqual(msgs);
  });

  it("reports cached_tokens and cache_write_tokens from prompt_tokens_details when present", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      okResponse({
        choices: [{ message: { content: "x" } }],
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 10,
          total_tokens: 1010,
          prompt_tokens_details: { cached_tokens: 800, cache_write_tokens: 0 },
        },
      }),
    );
    const c = new OpenRouterClient({ apiKey: "k", fetchImpl: fetchImpl as unknown as typeof fetch });
    const res = await c.complete({ model: "anthropic/claude-sonnet-5.5", messages: msgs });
    expect(res.usage).toEqual({ prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010, cached_tokens: 800, cache_write_tokens: 0 });
  });

  it("omits cache fields when the response does not report them", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      okResponse({ choices: [{ message: { content: "x" } }], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } }),
    );
    const c = new OpenRouterClient({ apiKey: "k", fetchImpl: fetchImpl as unknown as typeof fetch });
    const res = await c.complete({ model: "anthropic/claude-sonnet-5.5", messages: msgs });
    expect(res.usage).toEqual({ prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 });
    expect("cached_tokens" in res.usage).toBe(false);
  });
});

describe("CapsAccountant with prompt caching", () => {
  it("anthropic: cached reads at 10% and cache writes at 125% of input price", () => {
    // 1000 prompt = 200 fresh + 300 read + 500 written; 100 completion.
    // Input: 200*2 + 300*0.2 + 500*2.5 = 400 + 60 + 1250 = 1710 (per M, USD-scaled by 1e-6)
    // Output: 100*10 = 1000 => 2710e-6
    const caps = new CapsAccountant(LIMITS);
    caps.recordUsage(SONNET, 1000, 100, { cachedTokens: 300, cacheWriteTokens: 500 });
    expect(caps.used.usdEstimate).toBeCloseTo(2710e-6, 12);
  });

  it("anthropic: all-cached prompt costs 10% of the input price", () => {
    const caps = new CapsAccountant(LIMITS);
    caps.recordUsage(SONNET, 1_000_000, 0, { cachedTokens: 1_000_000 });
    expect(caps.used.usdEstimate).toBeCloseTo(0.2, 12);
  });

  it("anthropic: without cache counts, cost matches the uncached formula", () => {
    const caps = new CapsAccountant(LIMITS);
    caps.recordUsage(SONNET, 1000, 100);
    expect(caps.used.usdEstimate).toBeCloseTo(2000e-6 + 1000e-6, 12);
  });

  it("non-anthropic: cache counts are ignored for pricing", () => {
    const caps = new CapsAccountant(LIMITS);
    caps.recordUsage(GPT, 100, 20, { cachedTokens: 80, cacheWriteTokens: 0 });
    // 100/1e6*0.15 + 20/1e6*0.6
    expect(caps.used.usdEstimate).toBeCloseTo(15e-6 + 12e-6, 12);
  });

  it("token cap still counts all prompt tokens, cached or not", () => {
    const caps = new CapsAccountant({ maxLlmCalls: BIG, maxTotalTokens: 1100, maxUsdEstimate: BIG });
    caps.recordUsage(SONNET, 1000, 100, { cachedTokens: 900 });
    expect(caps.used.promptTokens).toBe(1000);
    expect(caps.used.promptTokens + caps.used.completionTokens).toBe(1100);
    expect(caps.exceeded()).toBe(false); // at the limit, not over
    caps.recordUsage(SONNET, 1, 0, { cachedTokens: 1 });
    expect(caps.exceeded()).toBe(true);
  });

  it("clamps implausible cache counts to the prompt size", () => {
    const caps = new CapsAccountant(LIMITS);
    caps.recordUsage(SONNET, 100, 0, { cachedTokens: 500, cacheWriteTokens: 500 });
    // read clamped to 100 => 100 * 0.2 = 20 => 20e-6
    expect(caps.used.usdEstimate).toBeCloseTo(20e-6, 12);
  });
});
