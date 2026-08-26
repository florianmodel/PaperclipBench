import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { mergeResults, type ResultsFile } from "../src/aggregate.js";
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
  });

  it("defaults configVersion to v1 and creates runs dir if missing", async () => {
    const root = await makeTempRoot();
    const dest = await mergeResults(root);
    const parsed = JSON.parse(await readFile(dest, "utf8")) as ResultsFile;
    expect(parsed.configVersion).toBe("v1");
    expect(parsed.runs).toEqual([]);
  });
});
