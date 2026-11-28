import { describe, it, expect, vi, beforeEach } from "vitest";
import { OpenRouterClient, DEFAULT_MAX_TOKENS, DEFAULT_TEMPERATURE } from "../src/openrouter.js";
import { CapsAccountant } from "../src/caps.js";
import { getModel, resolveModelRoute } from "../src/registry.js";
import type { CapsConfig } from "@pb/env";

function okResponse(body: unknown) {
  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function errResponse(status: number, text = "boom") {
  return {
    ok: false,
    status,
    json: async () => ({}),
    text: async () => text,
  };
}

const GPT = getModel("openai/gpt-4o-mini");

describe("OpenRouterClient", () => {
  let fetchImpl: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchImpl = vi.fn();
  });

  function makeClient(baseBackoffMs = 1) {
    return new OpenRouterClient({
      apiKey: "k",
      baseBackoffMs,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
  }

  it("returns message + usage on ok", async () => {
    fetchImpl.mockResolvedValue(
      okResponse({
        choices: [{ message: { role: "assistant", content: "hi" } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      }),
    );
    const c = makeClient();
    const res = await c.complete({ model: "openai/gpt-4o-mini", messages: [{ role: "user", content: "hello" }] });
    expect(res.content).toBe("hi");
    expect(res.toolCalls).toBeNull();
    expect(res.usage).toEqual({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer k");
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe("openai/gpt-4o-mini");
    expect(body.temperature).toBe(0.2);
    expect(body.max_tokens).toBe(DEFAULT_MAX_TOKENS);
    expect(body.temperature).toBe(DEFAULT_TEMPERATURE);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(body.tools).toBeUndefined();
  });

  it("backs off on 429 then succeeds on retry", async () => {
    fetchImpl
      .mockResolvedValueOnce(errResponse(429))
      .mockResolvedValueOnce(
        okResponse({
          choices: [{ message: { role: "assistant", content: "recovered" } }],
          usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
        }),
      );
    const c = makeClient();
    const res = await c.complete({ model: "openai/gpt-4o-mini", messages: [] });
    expect(res.content).toBe("recovered");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("retries when a 200 response fails to parse, then succeeds", async () => {
    fetchImpl
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError("Unexpected end of JSON input");
        },
        text: async () => "",
      })
      .mockResolvedValueOnce(
        okResponse({
          choices: [{ message: { role: "assistant", content: "parsed" } }],
          usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
        }),
      );
    const c = makeClient();
    const res = await c.complete({ model: "openai/gpt-4o-mini", messages: [] });
    expect(res.content).toBe("parsed");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("throws normalized /failed \\(200\\)/i after 3 unparseable 200s", async () => {
    fetchImpl.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("x");
      },
      text: async () => "",
    });
    const c = makeClient();
    await expect(c.complete({ model: "openai/gpt-4o-mini", messages: [] })).rejects.toThrow(
      /failed \(200\)/i,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("throws /failed/i after 3 attempts on persistent 500", async () => {
    fetchImpl.mockResolvedValue(errResponse(500));
    const c = makeClient();
    await expect(c.complete({ model: "openai/gpt-4o-mini", messages: [] })).rejects.toThrow(/failed/i);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("non-retryable status (400) throws immediately", async () => {
    fetchImpl.mockResolvedValue(errResponse(400, "bad request"));
    const c = makeClient();
    await expect(c.complete({ model: "openai/gpt-4o-mini", messages: [] })).rejects.toThrow(/failed \(400\)/i);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries thrown fetch errors then succeeds", async () => {
    fetchImpl
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(
        okResponse({
          choices: [{ message: { role: "assistant", content: "ok" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    const res = await makeClient().complete({ model: "m", messages: [] });
    expect(res.content).toBe("ok");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("throws after 3 persistent fetch errors (e.g. timeouts)", async () => {
    fetchImpl.mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    await expect(makeClient().complete({ model: "m", messages: [] })).rejects.toThrow(/failed.*timed out/i);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("passes a timeout signal that aborts after timeoutMs", async () => {
    fetchImpl.mockResolvedValue(
      okResponse({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }),
    );
    const c = new OpenRouterClient({ apiKey: "k", timeoutMs: 5, fetchImpl: fetchImpl as unknown as typeof fetch });
    await c.complete({ model: "m", messages: [] });
    const signal = (fetchImpl.mock.calls[0] as [string, RequestInit])[1].signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    await new Promise((r) => setTimeout(r, 30));
    expect(signal.aborted).toBe(true);
  });

  it("throws when usage is missing instead of reporting 0 tokens", async () => {
    fetchImpl.mockResolvedValue(okResponse({ choices: [{ message: { role: "assistant", content: "hi" } }] }));
    await expect(makeClient().complete({ model: "m", messages: [] })).rejects.toThrow(/missing usage/i);
  });

  it("maps tool_calls to {name,args} array", async () => {
    fetchImpl.mockResolvedValue(
      okResponse({
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                { id: "t1", type: "function", function: { name: "click", arguments: '{"x":1}' } },
                { id: "t2", type: "function", function: { name: "type", arguments: '"hi"' } },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 7, completion_tokens: 9, total_tokens: 16 },
      }),
    );
    const c = makeClient();
    const res = await c.complete({
      model: "openai/gpt-4o-mini",
      messages: [],
      tools: [{ type: "function", function: { name: "click" } }],
    });
    expect(res.content).toBe("");
    expect(res.toolCalls).toEqual([
      { name: "click", args: '{"x":1}' },
      { name: "type", args: '"hi"' },
    ]);
    const body = JSON.parse((fetchImpl.mock.calls[0] as [string, RequestInit])[1].body as string);
    expect(body.tools).toHaveLength(1);
    expect(body.tool_choice).toBe("auto");
  });
});

const BIG = Number.MAX_SAFE_INTEGER;

describe("CapsAccountant", () => {
  it("starts with carried usage", () => {
    const caps = new CapsAccountant({ maxLlmCalls: 3, maxTotalTokens: BIG, maxUsdEstimate: BIG }, { calls: 2, promptTokens: 4, completionTokens: 5, usdEstimate: 1 });
    expect(caps.used.calls).toBe(2);
    expect(caps.exceeded()).toBe(false);
    caps.recordUsage(GPT, 1, 1);
    expect(caps.exceeded()).toBe(false); // 3 of 3 calls allowed
    caps.recordUsage(GPT, 1, 1);
    expect(caps.exceeded()).toBe(true);
  });
  it("accumulates tokens and usd correctly for a known model", () => {
    const caps = new CapsAccountant({
      maxLlmCalls: BIG,
      maxTotalTokens: BIG,
      maxUsdEstimate: BIG,
    });
    caps.recordUsage(GPT, 100, 20);
    caps.recordUsage(GPT, 50, 30);
    expect(caps.used.calls).toBe(2);
    expect(caps.used.promptTokens).toBe(150);
    expect(caps.used.completionTokens).toBe(50);
    // 150/1e6*0.15 + 50/1e6*0.6 = 22.5e-6 + 30e-6
    expect(caps.used.usdEstimate).toBeCloseTo(52.5e-6, 12);
    expect(caps.exceeded()).toBe(false);
  });

  it.each([
    ["maxLlmCalls", { maxLlmCalls: 2, maxTotalTokens: BIG, maxUsdEstimate: BIG }],
    ["maxTotalTokens", { maxLlmCalls: BIG, maxTotalTokens: 60, maxUsdEstimate: BIG }],
    ["maxUsdEstimate", { maxLlmCalls: BIG, maxTotalTokens: BIG, maxUsdEstimate: 22.5e-6 }],
  ] as Array<[string, CapsConfig]>)("exceeded() trips on %s individually", (_name, limits) => {
    const caps = new CapsAccountant(limits);
    caps.recordUsage(GPT, 15, 15); // 30 tokens, 11.25e-6 usd per call
    caps.recordUsage(GPT, 15, 15);
    expect(caps.exceeded()).toBe(false); // at (not over) the limit
    caps.recordUsage(GPT, 15, 15);
    expect(caps.exceeded()).toBe(true);
  });
});

describe("model routing", () => {
  it("uses provider slug while preserving inferred provider", () => {
    const route = resolveModelRoute("opencode/big-pickle");
    expect(route.model.slug).toBe("big-pickle");
    expect(route.provider.apiKeyEnv).toBe("OPENCODE_API_KEY");
  });
});
