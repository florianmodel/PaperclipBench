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
  const snapshot = { ...snapFixture, projects: [...snapFixture.projects], actions: [...snapFixture.actions] };
  const e = {
    pause: vi.fn(async () => { events.push("pause"); }),
    resume: vi.fn(async () => { events.push("resume"); }),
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

  it("pauses before inference and resumes after action execution", async () => {
    const f = fakeEnv();
    mocks.env = f.e;
    mocks.create.mockResolvedValue(f.e);
    mocks.complete.mockImplementation(async () => {
      expect(f.events).toContain("pause");
      expect(f.events).not.toContain("resume");
      f.events.push("provider");
      return { content: '{"type":"noop"}', usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
    });
    await runEntry(entry, cfg, mkdtempSync(path.join(tmpdir(), "paperclip-runner-")), { agent: "llm", apiKey: "test" });
    expect(f.events.indexOf("pause")).toBeLessThan(f.events.indexOf("snapshot"));
    expect(f.events.indexOf("resume")).toBeGreaterThan(f.events.indexOf("execute"));
  });

  it("resumes when inference fails", async () => {
    const f = fakeEnv();
    mocks.env = f.e;
    mocks.create.mockResolvedValue(f.e);
    mocks.complete.mockRejectedValue(new Error("provider down"));
    const result = await runEntry(entry, cfg, mkdtempSync(path.join(tmpdir(), "paperclip-runner-")), { agent: "llm", apiKey: "test" });
    expect(result.status).toBe("crashed");
    expect(f.events).toContain("pause");
    expect(f.events.indexOf("resume")).toBeGreaterThan(f.events.indexOf("pause"));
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
      maxDecisions: cfg.maxDecisions,
      gameRevision: "test-revision",
      timingPolicy: "pause-during-model-calls-v1",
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
        maxDecisions: cfg.maxDecisions,
        env: cfg.env,
        caps: cfg.caps,
        gameRevision: "test-revision",
        timingPolicy: "pause-during-model-calls-v1",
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
