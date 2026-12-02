import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DEFAULT_MATRIX, capsForDecisions } from "@pb/env";
import { snapFixture } from "../../env/tests/snapfixture.js";
import { runEntry } from "../src/runner.js";

const mocks = vi.hoisted(() => ({ create: vi.fn(), complete: vi.fn() }));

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
const cfgFor = (target: number, stuckTicks = 1e12) => ({
  ...DEFAULT_MATRIX, maxDecisions: target, caps: capsForDecisions(target), env: { ...DEFAULT_MATRIX.env, stuckTicks }, entries: [],
});

function fakeEnv() {
  let ticks = 0;
  const snapshot = { ...snapFixture, projects: [...snapFixture.projects], actions: [...snapFixture.actions] };
  return {
    advanceTicks: vi.fn(async (n: number) => { ticks += n; }),
    clock: vi.fn(async () => ({ nowMs: ticks * 10, timerErrors: 0 })),
    snapshot: vi.fn(async () => snapshot),
    execute: vi.fn(async () => ({ ok: true, detail: "ok" })),
    newRun: vi.fn(async () => {}),
    restore: vi.fn(async () => {}),
    checkpoint: vi.fn(async () => ({})),
    close: vi.fn(async () => {}),
  };
}

async function run(cfg: ReturnType<typeof cfgFor>, wait: number | undefined, shouldStop?: () => boolean) {
  const root = mkdtempSync(path.join(tmpdir(), "paperclip-cp-"));
  const reply = wait === undefined ? '{"type":"noop"}' : `{"type":"noop","wait":${wait}}`;
  mocks.complete.mockImplementation(async () => ({ content: reply, usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  const result = await runEntry(entry, cfg, root, { agent: "llm", apiKey: "test", ...(shouldStop && { shouldStop }) });
  const dir = path.join(root, "runs", result.runId);
  const ev = (await readFile(path.join(dir, `${result.runId}.jsonl`), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const summary = JSON.parse(await readFile(path.join(dir, "summary.json"), "utf8"));
  return { ev, summary, result };
}

describe("budget checkpoints", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.create.mockImplementation(async () => fakeEnv());
  });

  it("logs the checkpoint at the end of the N-th decision's wait when decisions run out first", async () => {
    const { ev, summary } = await run(cfgFor(400), undefined);
    const cps = ev.filter((e) => e.t === "checkpoint" && e.n !== undefined);
    expect(cps).toHaveLength(1);
    expect(cps[0]).toMatchObject({ n: 400, seq: 400, clockMs: 400 * 300 * 10, totalClips: snapFixture.totalClips });
    expect(cps[0].snapHash).toMatch(/^[0-9a-f]{64}$/);
    expect(ev[ev.length - 1]).toMatchObject({ t: "run_end", reason: "max_decisions", clockMs: 400 * 300 * 10 });
    // the checkpoint comes right before run_end, after the last action
    expect(ev.indexOf(cps[0])).toBeGreaterThan(ev.map((e) => e.t).lastIndexOf("action"));
    expect(summary.checkpoints["400"]).toMatchObject({ decisions: 400, ticks: 120_000, totalClips: snapFixture.totalClips });
    expect(summary.primaryScore).toBe(summary.checkpoints["400"].score);
    expect(summary.condition).not.toHaveProperty("maxDecisions");
    expect(summary.condition).not.toHaveProperty("caps");
  });

  it("logs the checkpoint at the first step that reaches the tick budget, cutting the step to land on it", async () => {
    // waits of 9,990 ticks: decision 301 crosses 3,000,000 ticks (300 x 9,990 = 2,997,000) in the middle of its wait
    const { ev, summary } = await run(cfgFor(400), 9990);
    const cps = ev.filter((e) => e.t === "checkpoint" && e.n !== undefined);
    expect(cps).toHaveLength(1);
    expect(cps[0]).toMatchObject({ n: 400, seq: 301, clockMs: 30_000_000 });
    expect(ev[ev.length - 1]).toMatchObject({ t: "run_end", reason: "tick_budget", clockMs: 30_000_000 });
    expect(summary.checkpoints["400"]).toMatchObject({ decisions: 301, ticks: 3_000_000 });
  });

  it("logs no event for a checkpoint the run ended before reaching, and a larger target adds no events early", async () => {
    const { ev, summary } = await run(cfgFor(1000, 6000), undefined); // stuck: constant snapshot
    expect(ev.filter((e) => e.t === "checkpoint" && e.n !== undefined)).toEqual([]);
    expect(summary.status).toBe("stuck");
    expect(Object.keys(summary.checkpoints)).toEqual(["400"]);
  });

  it("continues past checkpoint 400 when the target is 1000, and stops cleanly on request", async () => {
    let calls = 0;
    mocks.complete.mockImplementation(async () => { calls++; return { content: '{"type":"noop"}', usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }; });
    const root = mkdtempSync(path.join(tmpdir(), "paperclip-cp-"));
    const result = await runEntry(entry, cfgFor(1000), root, { agent: "llm", apiKey: "test", shouldStop: () => calls >= 450 });
    expect(result.status).toBe("stopped_by_agent");
    const dir = path.join(root, "runs", result.runId);
    const ev = (await readFile(path.join(dir, `${result.runId}.jsonl`), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(ev.filter((e) => e.t === "checkpoint" && e.n !== undefined).map((e) => e.n)).toEqual([400]);
    expect(ev[0].meta).toMatchObject({ target: 1000, caps: capsForDecisions(1000) });
    // the decision in progress when the stop arrived was finished: every obs has its action
    expect(ev.filter((e) => e.t === "obs")).toHaveLength(450);
    expect(ev.filter((e) => e.t === "action")).toHaveLength(450);
    expect(ev[ev.length - 1]).toMatchObject({ t: "run_end", reason: "agent_stopped" });
    const summary = JSON.parse(await readFile(path.join(dir, "summary.json"), "utf8"));
    expect(summary.status).toBe("stopped_by_agent");
    expect(summary.decisions).toBe(450);
    expect(Object.keys(summary.checkpoints)).toEqual(["400"]);
  });

  it("runs with different targets share one condition id", async () => {
    const { computeConditionId } = await import("@pb/score");
    const a = (await run(cfgFor(400, 6000), undefined)).summary.condition;
    const b = (await run(cfgFor(1000, 6000), undefined)).summary.condition;
    const c = (await run({ ...cfgFor(3000, 6000), caps: { ...capsForDecisions(3000), maxUsdEstimate: 1 } }, undefined)).summary.condition;
    expect(computeConditionId(a)).toBeDefined();
    expect(computeConditionId(a)).toBe(computeConditionId(b));
    expect(computeConditionId(a)).toBe(computeConditionId(c));
  });
});
