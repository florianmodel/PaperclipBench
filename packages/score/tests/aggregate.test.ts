import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { conditionId, mergeResults, type ResultsFile } from "../src/aggregate.js";
import type { RunSummary } from "../src/score.js";

function fakeSummary(runId: string, primaryScore: number): RunSummary {
  return {
    runId,
    model: "test-model",
    harness: "json",
    seed: 1,
    agent: "test-agent",
    status: "completed_max",
    primaryScore,
    milestones: { first_clip: 10 },
    milestonePoints: 5,
    totalClips: 100,
    ticksUsed: 500,
    tokens: { prompt: 10, completion: 5 },
    usdEstimate: 0.01,
    llmCalls: 2,
    checkpoints: { "400": { score: primaryScore, milestonePoints: 5, milestones: { first_clip: 10 }, totalClips: 100, ticks: 500, decisions: 2 } },
    condition: {
      configVersion: "v1-test",
      checkpoints: [400, 1000, 3000],
      ticksPerDecision: 7500,
      env: { cadenceTicks: 300, minWaitTicks: 100, maxWaitTicks: 10000, wakeCheckTicks: 25, stuckTicks: 6000, wakeupTriggers: [], checkpointEveryDecisions: 50, headless: true },
      gameRevision: "game-1",
      timingPolicy: "virtual-clock-v2",
      agent: "test-agent",
      harness: "json",
      temperature: 0.2,
      maxTokens: 4096,
      repairLimit: 2,
      promptHash: "abc123",
    },
  };
}

const tempRoots: string[] = [];

async function makeTempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "pb-score-aggregate-"));
  tempRoots.push(root);
  return root;
}

afterAll(async () => {
  await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })));
});

async function seedRun(runsDir: string, id: string, summary: unknown): Promise<void> {
  const dir = path.join(runsDir, id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "summary.json"), JSON.stringify(summary));
}

describe("mergeResults", () => {
  it("merges summaries sorted desc by primaryScore, skipping corrupt dirs", async () => {
    const root = await makeTempRoot();
    const runsDir = path.join(root, "runs");
    await seedRun(runsDir, "run-low", fakeSummary("run-low", 100));
    await seedRun(runsDir, "run-high", fakeSummary("run-high", 300));
    // Incomplete dir: no summary.json.
    await mkdir(path.join(runsDir, "run-empty"), { recursive: true });
    // Corrupt dir: unparsable summary.json.
    const corruptDir = path.join(runsDir, "run-corrupt");
    await mkdir(corruptDir, { recursive: true });
    await writeFile(path.join(corruptDir, "summary.json"), "{oops");

    const dest = await mergeResults(root, "v1-test");
    expect(dest).toBe(path.join(root, "results.json"));

    const parsed = JSON.parse(await readFile(dest, "utf8")) as ResultsFile;
    expect(parsed.configVersion).toBe("v1-test");
    expect(typeof parsed.generatedAt).toBe("string");
    expect(Number.isNaN(Date.parse(parsed.generatedAt))).toBe(false);
    expect(parsed.runs.map((r) => r.runId)).toEqual(["run-high", "run-low"]);
    expect(parsed.runs.map((r) => r.primaryScore)).toEqual([300, 100]);
    expect(parsed.excluded).toEqual({ legacy: 0, invalid: 1, mismatched: 0, crashed: 0 });
  });

  it("breaks score ties by fewer ticks, then fewer decisions; tokens do not matter", async () => {
    const root = await makeTempRoot();
    const runsDir = path.join(root, "runs");
    const mk = (id: string, ticks: number, decisions: number, tokens: number) =>
      ({ ...fakeSummary(id, 100), ticksUsed: ticks, decisions, tokens: { prompt: tokens, completion: 0 } });
    await seedRun(runsDir, "slow", mk("slow", 900, 10, 1));
    await seedRun(runsDir, "fast-many", mk("fast-many", 500, 20, 1));
    await seedRun(runsDir, "fast-few-costly", mk("fast-few-costly", 500, 10, 99999));
    const parsed = JSON.parse(await readFile(await mergeResults(root), "utf8")) as ResultsFile;
    expect(parsed.runs.map((r) => r.runId)).toEqual(["fast-few-costly", "fast-many", "slow"]);
  });

  it("counts crashed runs as excluded instead of ranking them", async () => {
    const root = await makeTempRoot();
    const runsDir = path.join(root, "runs");
    await seedRun(runsDir, "ok", fakeSummary("ok", 100));
    await seedRun(runsDir, "boom", { ...fakeSummary("boom", 0), status: "crashed" });
    const parsed = JSON.parse(await readFile(await mergeResults(root), "utf8")) as ResultsFile;
    expect(parsed.runs.map((r) => r.runId)).toEqual(["ok"]);
    expect(parsed.excluded.crashed).toBe(1);
  });

  it("defaults configVersion to v1 and creates runs dir if missing", async () => {
    const root = await makeTempRoot();
    const dest = await mergeResults(root);
    const parsed = JSON.parse(await readFile(dest, "utf8")) as ResultsFile;
    expect(parsed.configVersion).toBe("v1");
    expect(parsed.runs).toEqual([]);
    expect(parsed.excluded).toEqual({ legacy: 0, invalid: 0, mismatched: 0, crashed: 0 });
  });

  it("rejects mixed condition cohorts unless explicitly selected", async () => {
    const root = await makeTempRoot();
    const runsDir = path.join(root, "runs");
    const a = fakeSummary("a", 100);
    const b = fakeSummary("b", 200);
    b.condition = { ...b.condition!, ticksPerDecision: 5000 };
    await seedRun(runsDir, "a", a);
    await seedRun(runsDir, "b", b);
    await expect(mergeResults(root)).rejects.toThrow("incompatible condition cohorts");
    const selected = await mergeResults(root, { conditionId: conditionId(a) });
    const parsed = JSON.parse(await readFile(selected, "utf8")) as ResultsFile;
    expect(parsed.runs.map((r) => r.runId)).toEqual(["a"]);
    expect(parsed.excluded.mismatched).toBe(1);
  });

  it("excludes legacy summaries and reports them", async () => {
    const root = await makeTempRoot();
    await seedRun(path.join(root, "runs"), "legacy", { runId: "legacy", primaryScore: 10 });
    const dest = await mergeResults(root);
    const parsed = JSON.parse(await readFile(dest, "utf8")) as ResultsFile;
    expect(parsed.runs).toEqual([]);
    expect(parsed.excluded.legacy).toBe(1);
  });

  it("rejects malformed provenance and ranking fields", async () => {
    const root = await makeTempRoot();
    const malformed = fakeSummary("bad", 10);
    malformed.condition = { ...malformed.condition!, env: null };
    malformed.tokens = { prompt: Number.NaN, completion: 1 };
    await seedRun(path.join(root, "runs"), "bad", malformed);
    const dest = await mergeResults(root);
    const parsed = JSON.parse(await readFile(dest, "utf8")) as ResultsFile;
    expect(parsed.runs).toEqual([]);
    expect(parsed.excluded).toEqual({ legacy: 0, invalid: 1, mismatched: 0, crashed: 0 });
  });
});

describe("computeConditionId sampling provenance", () => {
  it("includes new fields and treats pre-provenance conditions as invalid without throwing", async () => {
    const { computeConditionId } = await import("../src/aggregate.js");
    const cond = fakeSummary("a", 1).condition!;
    const id = computeConditionId(cond);
    expect(id).toBeTruthy();
    expect(computeConditionId({ ...cond, temperature: 0.7 })).not.toBe(id);
    expect(computeConditionId({ ...cond, promptHash: "other" })).not.toBe(id);
    expect(computeConditionId({ ...cond, maxTokens: 1 })).not.toBe(id);
    expect(computeConditionId({ ...cond, repairLimit: 0 })).not.toBe(id);
    const { temperature: _t, maxTokens: _m, repairLimit: _r, promptHash: _p, ...legacy } = cond;
    expect(computeConditionId(legacy as never)).toBeUndefined();
  });
});
