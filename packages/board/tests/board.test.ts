import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildBoard, buildBoardFromEntries, type BoardBest, type SubmissionEntry } from "../src/board.js";

function best(over: Partial<BoardBest>): BoardBest {
  return {
    runId: "r", github: "alice", model: "m", harness: "narrated", seed: 1, score: 100, milestones: {},
    totalClips: 0, ticks: 1000, decisions: 100, tokens: 5000, usd: 0, submittedAt: "2026-01-01T00:00:00Z", verified: true,
    ...over,
  };
}
const model = (over: Partial<BoardBest>): SubmissionEntry => ({ track: "model", best: best(over) });
const agent = (over: Partial<BoardBest>): SubmissionEntry => ({ track: "agent", best: best(over) });

describe("model track", () => {
  it("groups by (model, harness), picks the best, counts attempts and contributors", () => {
    const b = buildBoardFromEntries([
      model({ runId: "a", score: 100, github: "alice" }),
      model({ runId: "b", score: 150, github: "bob" }),
      model({ runId: "c", score: 120, github: "alice" }),
      model({ runId: "d", score: 90, harness: "tools" }),
    ]);
    expect(b.tracks.model).toHaveLength(2);
    const top = b.tracks.model[0]!;
    expect(top.best.runId).toBe("b");
    expect(top.attempts).toBe(3);
    expect(top.contributors).toEqual(["alice", "bob"]);
    expect(b.tracks.model[1]!.best.runId).toBe("d");
  });

  it("breaks ties by tokens asc then ticks asc", () => {
    const b = buildBoardFromEntries([
      model({ runId: "a", model: "x", score: 100, tokens: 900 }),
      model({ runId: "b", model: "y", score: 100, tokens: 500, ticks: 9 }),
      model({ runId: "c", model: "z", score: 100, tokens: 500, ticks: 5 }),
    ]);
    expect(b.tracks.model.map((r) => r.best.runId)).toEqual(["c", "b", "a"]);
  });

  it("within a key, equal score prefers fewer tokens", () => {
    const b = buildBoardFromEntries([model({ runId: "a", tokens: 9 }), model({ runId: "b", tokens: 3 })]);
    expect(b.tracks.model[0]!.best.runId).toBe("b");
  });
});

describe("agent track", () => {
  it("keys on (github, agentLabel) and ties on decisions then ticks", () => {
    const b = buildBoardFromEntries([
      agent({ runId: "a", github: "al", agentLabel: "Claude Code", score: 200, decisions: 80 }),
      agent({ runId: "b", github: "al", agentLabel: "Claude Code", score: 200, decisions: 60 }),
      agent({ runId: "c", github: "al", agentLabel: "Codex", score: 200, decisions: 70, ticks: 1 }),
      agent({ runId: "d", github: "bo", agentLabel: "Claude Code", score: 300 }),
    ]);
    expect(b.tracks.agent.map((r) => r.best.runId)).toEqual(["d", "b", "c"]);
    expect(b.tracks.agent[1]!.attempts).toBe(2);
    expect(b.tracks.model).toEqual([]);
  });
});

describe("buildBoard from disk", () => {
  function put(root: string, track: string, runId: string, sub: object, summary: object, events = "") {
    const d = path.join(root, track, runId);
    mkdirSync(d, { recursive: true });
    writeFileSync(path.join(d, "submission.json"), JSON.stringify(sub));
    writeFileSync(path.join(d, "summary.json"), JSON.stringify(summary));
    writeFileSync(path.join(d, "events.jsonl.gz"), gzipSync(events));
  }

  it("reads folders, skips malformed ones, counts decisions from the log", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "pb-board-"));
    writeFileSync(path.join(root, "official.json"), JSON.stringify({ configVersion: "v9", conditions: {}, seeds: [1] }));
    put(root, "model", "r1",
      { schema: 1, track: "model", github: "alice", runId: "r1", model: "m", harness: "h", seed: 1, submittedAt: "t" },
      { primaryScore: 55, tokens: { prompt: 10, completion: 5 }, ticksUsed: 7, totalClips: 3, usdEstimate: 0.1, milestones: { first_clip: 1 } },
      '{"t":"action","seq":0}\n{"t":"obs","seq":1}\n{"t":"action","seq":1}\n');
    put(root, "model", "bad", { github: "x" }, {});
    put(root, "model", "r2", { schema: 1, track: "agent", github: "x", runId: "r2" }, {}); // wrong track
    const warnings: string[] = [];
    const b = await buildBoard({ submissionsDir: root, warn: (m) => warnings.push(m) });
    expect(b.configVersion).toBe("v9");
    expect(b.tracks.model).toHaveLength(1);
    const r = b.tracks.model[0]!.best;
    expect(r).toMatchObject({ runId: "r1", score: 55, tokens: 15, ticks: 7, decisions: 2, verified: true });
    expect(warnings).toHaveLength(2);
  });

  it("drops entries that fail re-verification", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "pb-board-"));
    put(root, "model", "r1", { schema: 1, track: "model", github: "a", runId: "r1", model: "m", harness: "h" }, { primaryScore: 1 });
    const b = await buildBoard({ submissionsDir: root, verify: async () => ({ ok: false, errors: ["nope"] }), warn: () => {} });
    expect(b.tracks.model).toEqual([]);
  });

  it("handles a missing submissions directory", async () => {
    const b = await buildBoard({ submissionsDir: "/nonexistent-pb" });
    expect(b.tracks).toEqual({ model: [], agent: [] });
  });
});
