import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DEFAULT_MATRIX } from "@pb/env";
import { snapFixture } from "../../env/tests/snapfixture.js";
import { runEntry, runIdConfig, TEMPERATURE, MAX_TOKENS } from "../src/runner.js";
import { computeRunId } from "../src/runid.js";

const mocks = vi.hoisted(() => ({
  env: null as any,
  create: vi.fn(),
  complete: vi.fn(),
}));

vi.mock("@pb/env", async () => {
  const actual = await vi.importActual<typeof import("@pb/env")>("@pb/env");
  class FakePaperclipEnv {
    static create = mocks.create;
  }
  return { ...actual, PaperclipEnv: FakePaperclipEnv, resolveGameIdentity: vi.fn(() => "test-revision") };
});

vi.mock("@pb/agents", async () => {
  const actual = await vi.importActual<typeof import("@pb/agents")>("@pb/agents");
  return { ...actual, OpenRouterClient: vi.fn(function () { return { complete: mocks.complete }; }) };
});

const entry = { model: "openai/gpt-4o-mini", harness: "json" as const, seed: 1 };
const cfg = {
  ...DEFAULT_MATRIX,
  maxDecisions: 1,
  env: { ...DEFAULT_MATRIX.env, cadenceTicks: 0 },
  entries: [],
};

function fakeEnv() {
  const events: string[] = [];
  let ticks = 0;
  const snapshot = { ...snapFixture, projects: [...snapFixture.projects], actions: [...snapFixture.actions] };
  const e = {
    advanceTicks: vi.fn(async (n: number) => { ticks += n; events.push("advance"); }),
    clock: vi.fn(async () => ({ nowMs: ticks * 10, timerErrors: 0 })),
    snapshot: vi.fn(async () => { events.push("snapshot"); return snapshot; }),
    execute: vi.fn(async () => { events.push("execute"); return { ok: true, detail: "ok" }; }),
    newRun: vi.fn(async () => { events.push("newRun"); }),
    restore: vi.fn(async () => { events.push("restore"); }),
    checkpoint: vi.fn(async () => ({})),
    close: vi.fn(async () => { events.push("close"); }),
  };
  return { e, events };
}

describe("runner model-time and recovery contracts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const f = fakeEnv();
    mocks.env = f.e;
    mocks.create.mockResolvedValue(f.e);
    mocks.complete.mockResolvedValue({ content: '{"type":"make_clips","n":1}', usage: { prompt_tokens: 1, completion_tokens: 1 } });
  });

  it("never advances game time while waiting on the provider", async () => {
    const f = fakeEnv();
    mocks.create.mockResolvedValue(f.e);
    mocks.complete.mockImplementation(async () => {
      f.events.push("provider");
      return { content: '{"type":"noop"}', usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
    });
    const timed = { ...cfg, maxDecisions: 2, env: { ...cfg.env, cadenceTicks: 100, wakeCheckTicks: 25 } };
    await runEntry(entry, timed, mkdtempSync(path.join(tmpdir(), "paperclip-runner-")), { agent: "llm", apiKey: "test" });
    const firstProvider = f.events.indexOf("provider");
    expect(f.events.slice(0, firstProvider)).not.toContain("advance");
    // cadence 100 in chunks of 25 after each decision, the final one included
    expect(f.e.advanceTicks.mock.calls.map((c: number[]) => c[0])).toEqual([25, 25, 25, 25, 25, 25, 25, 25]);
  });

  it("logs schema-2 events with matching seq/ticks/clockMs on obs and action", async () => {
    const f = fakeEnv();
    mocks.create.mockResolvedValue(f.e);
    const timed = { ...cfg, maxDecisions: 2, env: { ...cfg.env, cadenceTicks: 50 } };
    const root = mkdtempSync(path.join(tmpdir(), "paperclip-runner-"));
    const result = await runEntry(entry, timed, root, { agent: "llm", apiKey: "test" });
    const file = path.join(root, "runs", result.runId, `${result.runId}.jsonl`);
    const ev = (await readFile(file, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(ev[0].meta).toMatchObject({ eventSchema: 2, agent: "llm" });
    const obs = ev.filter((e) => e.t === "obs");
    const act = ev.filter((e) => e.t === "action");
    expect(obs).toHaveLength(2);
    expect(act).toHaveLength(2);
    for (let i = 0; i < 2; i++) {
      expect(act[i]).toMatchObject({ seq: obs[i].seq, ticks: obs[i].ticks, clockMs: obs[i].clockMs, source: "llm", fromAttempt: 0 });
      expect(obs[i].snapHash).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(obs[1].clockMs).toBe(500);
    const req = ev.find((e) => e.t === "llm_req");
    expect(req).toMatchObject({ attempt: 0 });
    expect(req.reqHash).toMatch(/^[0-9a-f]{64}$/);
    expect(ev.find((e) => e.t === "llm_resp")).toMatchObject({ attempt: 0, content: '{"type":"make_clips","n":1}', toolCalls: null });
    const end = ev[ev.length - 1];
    // the final decision still gets its cadence, so the run ends one cadence later
    expect(end).toMatchObject({ t: "run_end", clockMs: 1000 });
    expect(end.finalSnapHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("honours and clamps the agent's wait, logs it, and ends with tick_budget", async () => {
    const f = fakeEnv();
    mocks.create.mockResolvedValue(f.e);
    const replies = ['{"type":"noop","wait":50}', '{"type":"noop","wait":99999}', '{"type":"noop","wait":99999}', '{"type":"noop","wait":99999}', '{"type":"noop","wait":99999}'];
    mocks.complete.mockImplementation(async () => ({ content: replies.shift() ?? '{"type":"noop"}', usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    // 5 decisions = 37,500 ticks of budget
    const timed = { ...cfg, maxDecisions: 5, env: { ...cfg.env, cadenceTicks: 300, stuckTicks: 10_000_000 } };
    const root = mkdtempSync(path.join(tmpdir(), "paperclip-runner-"));
    const result = await runEntry(entry, timed, root, { agent: "llm", apiKey: "test" });
    expect(result.status).toBe("completed_ticks");
    const file = path.join(root, "runs", result.runId, `${result.runId}.jsonl`);
    const ev = (await readFile(file, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const act = ev.filter((e) => e.t === "action");
    expect(act.map((a) => a.waitTicks)).toEqual([100, 10_000, 10_000, 10_000, 10_000]);
    expect(act.map((a) => a.clockMs)).toEqual([0, 1_000, 101_000, 201_000, 301_000]);
    expect(ev[ev.length - 1]).toMatchObject({ t: "run_end", reason: "tick_budget", clockMs: 375_000 });
    const obs = ev.filter((e) => e.t === "obs");
    expect(obs).toHaveLength(5);
    expect(obs[4].trigger).toBe("cadence");
  });

  it("marks a decision without a valid reply as fallback_noop", async () => {
    const f = fakeEnv();
    mocks.create.mockResolvedValue(f.e);
    mocks.complete.mockResolvedValue({ content: "garbage", usage: { prompt_tokens: 1, completion_tokens: 1 } });
    const root = mkdtempSync(path.join(tmpdir(), "paperclip-runner-"));
    const result = await runEntry(entry, cfg, root, { agent: "llm", apiKey: "test" });
    const file = path.join(root, "runs", result.runId, `${result.runId}.jsonl`);
    const act = (await readFile(file, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.t === "action");
    expect(act).toMatchObject({ source: "fallback_noop", fromAttempt: null, action: { type: "noop" } });
  });

  it("closes the environment when inference fails", async () => {
    const f = fakeEnv();
    mocks.create.mockResolvedValue(f.e);
    mocks.complete.mockRejectedValue(new Error("provider down"));
    const result = await runEntry(entry, cfg, mkdtempSync(path.join(tmpdir(), "paperclip-runner-")), { agent: "llm", apiKey: "test" });
    expect(result.status).toBe("crashed");
    expect(f.e.close).toHaveBeenCalled();
  });

  it("uses the reply of the last allowed call and completes cleanly", async () => {
    const f = fakeEnv();
    mocks.create.mockResolvedValue(f.e);
    const capped = { ...cfg, caps: { ...cfg.caps, maxLlmCalls: 1 } };
    const result = await runEntry(entry, capped, mkdtempSync(path.join(tmpdir(), "paperclip-runner-")), { agent: "llm", apiKey: "test" });
    expect(result.status).toBe("completed_max");
    expect(mocks.complete).toHaveBeenCalledTimes(1);
    expect(f.e.execute).toHaveBeenCalledTimes(1);
    expect(mocks.complete.mock.calls[0]![0]).toMatchObject({ temperature: TEMPERATURE, maxTokens: MAX_TOKENS });
  });

  it("checks the cap before calling: no call and no action once exhausted", async () => {
    const f = fakeEnv();
    mocks.create.mockResolvedValue(f.e);
    const capped = { ...cfg, maxDecisions: 2, caps: { ...cfg.caps, maxLlmCalls: 1 } };
    const result = await runEntry(entry, capped, mkdtempSync(path.join(tmpdir(), "paperclip-runner-")), { agent: "llm", apiKey: "test" });
    expect(result.status).toBe("budget_exhausted");
    expect(mocks.complete).toHaveBeenCalledTimes(1);
    expect(f.e.execute).toHaveBeenCalledTimes(1);
  });

  it("a provider refusal (key limit, no credit) ends the run as budget_exhausted, not crashed", async () => {
    const { ProviderRefusedError } = await import("@pb/agents");
    const { checkIntegrity, checkSummary } = await import("@pb/verify");
    const f = fakeEnv();
    mocks.create.mockResolvedValue(f.e);
    mocks.complete
      .mockResolvedValueOnce({ content: '{"type":"noop"}', usage: { prompt_tokens: 1, completion_tokens: 1 } })
      .mockRejectedValueOnce(new ProviderRefusedError(403, "Key limit exceeded"));
    const root = mkdtempSync(path.join(tmpdir(), "paperclip-runner-"));
    const result = await runEntry(entry, { ...cfg, maxDecisions: 3 }, root, { agent: "llm", apiKey: "test" });
    expect(result.status).toBe("budget_exhausted");
    expect(mocks.complete).toHaveBeenCalledTimes(2);
    const events = (await readFile(path.join(root, "runs", result.runId, `${result.runId}.jsonl`), "utf8"))
      .trim().split("\n").map((l) => JSON.parse(l));
    expect(events.find((e) => e.t === "provider_refused")).toMatchObject({ seq: 2, attempt: 0, status: 403 });
    // The refused decision is closed with the fallback noop, so the log stays well-formed.
    expect(events.filter((e) => e.t === "action").map((e) => e.source)).toEqual(["llm", "fallback_noop"]);
    const summary = JSON.parse(await readFile(path.join(root, "runs", result.runId, "summary.json"), "utf8"));
    // This test's config uses a non-checkpoint target and zero waits; ignore those, check the log shape.
    expect(checkIntegrity(events, summary, "model").filter((m) => !/is not a checkpoint|waitTicks/.test(m))).toEqual([]);
    expect(checkSummary(events.map((e) => JSON.stringify(e)), summary).errors).toEqual([]);
  });

  it("default caps leave room for repairs so a clean run ends completed_max", async () => {
    const f = fakeEnv();
    mocks.create.mockResolvedValue(f.e);
    mocks.complete
      .mockResolvedValueOnce({ content: "garbage", usage: { prompt_tokens: 1, completion_tokens: 1 } })
      .mockResolvedValueOnce({ content: "garbage", usage: { prompt_tokens: 1, completion_tokens: 1 } })
      .mockResolvedValue({ content: '{"type":"noop"}', usage: { prompt_tokens: 1, completion_tokens: 1 } });
    const two = { ...cfg, maxDecisions: 2 };
    const result = await runEntry(entry, two, mkdtempSync(path.join(tmpdir(), "paperclip-runner-")), { agent: "llm", apiKey: "test" });
    expect(result.status).toBe("completed_max");
    expect(mocks.complete).toHaveBeenCalledTimes(4);
    expect(f.e.execute).toHaveBeenCalledTimes(2);
  });

  it("feeds the last action result into the next observation", async () => {
    const f = fakeEnv();
    f.e.execute.mockResolvedValueOnce({ ok: false, reason: "not_enabled", detail: "x" } as never);
    mocks.create.mockResolvedValue(f.e);
    await runEntry(entry, { ...cfg, maxDecisions: 2 }, mkdtempSync(path.join(tmpdir(), "paperclip-runner-")), { agent: "llm", apiKey: "test" });
    const msgs = mocks.complete.mock.calls[1]![0].messages;
    expect(JSON.stringify(msgs)).toContain("not_enabled");
  });

  it("preserves a crashed summary and refuses to spend again under its identity", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "paperclip-runner-"));
    mocks.complete.mockRejectedValue(new Error("provider down"));
    const first = await runEntry(entry, cfg, root, { agent: "llm", apiKey: "test" });
    const file = path.join(root, "runs", first.runId, "summary.json");
    const before = await readFile(file, "utf8");
    await expect(runEntry(entry, cfg, root, { agent: "llm", apiKey: "test" })).rejects.toThrow(/automatic resume is disabled/);
    expect(await readFile(file, "utf8")).toBe(before);
    expect(mocks.complete).toHaveBeenCalledTimes(1);
  });

  it("writes condition provenance to summaries", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "paperclip-runner-"));
    await runEntry(entry, cfg, root, { agent: "llm", apiKey: "test" });
    const runId = computeRunId(entry, cfg.configVersion, "2", runIdConfig(entry, cfg, "test-revision", "llm"));
    const summary = JSON.parse(await readFile(path.join(root, "runs", runId, "summary.json"), "utf8"));
    expect(summary.condition).toMatchObject({
      configVersion: cfg.configVersion,
      checkpoints: [400, 1000, 3000],
      ticksPerDecision: 7500,
      gameRevision: "test-revision",
      timingPolicy: "virtual-clock-v2",
      agent: "llm",
      harness: "json",
      temperature: TEMPERATURE,
      maxTokens: MAX_TOKENS,
      repairLimit: 2,
    });
    expect(typeof summary.condition.promptHash).toBe("string");
  });

  it("uses a cached terminal summary without creating an environment", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "paperclip-runner-"));
    const runId = computeRunId(entry, cfg.configVersion, "2", runIdConfig(entry, cfg, "test-revision", "llm"));
    const dir = path.join(root, "runs", runId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "summary.json"), JSON.stringify({
      runId,
      status: "completed_max",
      primaryScore: 9,
      condition: {
        configVersion: cfg.configVersion,
        checkpoints: [400, 1000, 3000],
        ticksPerDecision: 7500,
        env: cfg.env,
        gameRevision: "test-revision",
        timingPolicy: "virtual-clock-v2",
        agent: "llm",
        harness: "json",
        temperature: TEMPERATURE,
        maxTokens: MAX_TOKENS,
        repairLimit: 2,
        promptHash: runIdConfig(entry, cfg, "x", "llm").sampling.promptHash,
      },
    }));
    const result = await runEntry(entry, cfg, root, { agent: "llm", apiKey: "test" });
    expect(result).toEqual({ runId, status: "completed_max", primaryScore: 9 });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("fails closed for an interrupted run without calling the provider", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "paperclip-runner-"));
    const runId = computeRunId(entry, cfg.configVersion, "2", runIdConfig(entry, cfg, "test-revision", "llm"));
    const dir = path.join(root, "runs", runId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${runId}.jsonl`), JSON.stringify({ t: "run_start" }) + "\n");
    await expect(runEntry(entry, cfg, root, { agent: "llm", apiKey: "test" })).rejects.toThrow(/automatic resume is disabled/);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.complete).not.toHaveBeenCalled();
  });
});
