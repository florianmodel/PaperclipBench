import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildBoard, buildBoardFromEntries, type BoardBest, type SubmissionEntry } from "../src/board.js";

function best(over: Partial<BoardBest>): BoardBest {
  return {
    runId: "r", github: "alice", model: "m", harness: "narrated", seed: 1, score: 100, milestones: {},
    totalClips: 0, ticks: 1000, decisions: 100, tokens: 5000 as number | null, usd: 0, submittedAt: "2026-01-01T00:00:00Z", verified: true,
    ...over,
  };
}
const model = (over: Partial<BoardBest>): SubmissionEntry => ({ track: "model", best: best(over) });
const agent = (over: Partial<BoardBest>): SubmissionEntry => ({ track: "agent", best: best(over) });

describe("single leaderboard", () => {
  it("groups model rows by (model, harness), picks the best, counts attempts and contributors", () => {
    const b = buildBoardFromEntries([
      model({ runId: "a", score: 100, github: "alice" }),
      model({ runId: "b", score: 150, github: "bob" }),
      model({ runId: "c", score: 120, github: "alice" }),
      model({ runId: "d", score: 90, harness: "tools" }),
    ]);
    expect(b.rows).toHaveLength(2);
    const top = b.rows[0]!;
    expect(top).toMatchObject({ key: "m | narrated", track: "model", model: "m", setup: "narrated", modelSelfReported: false, attempts: { "400": 3 } });
    expect(top.bests["400"]!.runId).toBe("b");
    expect(top.contributors).toEqual(["alice", "bob"]);
    expect(b.rows[1]!.bests["400"]!.runId).toBe("d");
  });

  it("ticks decide a score tie, then decisions; tokens are ignored", () => {
    const b = buildBoardFromEntries([
      model({ runId: "a", model: "x", score: 100, ticks: 9, tokens: 1 }),
      model({ runId: "b", model: "y", score: 100, ticks: 5, decisions: 50, tokens: 900 }),
      model({ runId: "c", model: "z", score: 100, ticks: 5, decisions: 40, tokens: 900 }),
    ]);
    expect(b.rows.map((r) => r.bests["400"]!.runId)).toEqual(["c", "b", "a"]);
  });

  it("within a key, picks by score, ticks, decisions", () => {
    const b = buildBoardFromEntries([
      model({ runId: "a", ticks: 9 }), model({ runId: "b", ticks: 3, decisions: 9 }), model({ runId: "c", ticks: 3, decisions: 2 }),
    ]);
    expect(b.rows[0]!.bests["400"]!.runId).toBe("c");
  });

  it("keeps a model row and an agent row with the same model separate", () => {
    const b = buildBoardFromEntries([
      model({ runId: "m1", model: "claude", score: 100 }),
      agent({ runId: "a1", model: "claude", agentLabel: "Claude Code", score: 200, tokens: null }),
      agent({ runId: "a2", model: "claude", agentLabel: "Claude Code", score: 150, github: "bo", tokens: null }),
      agent({ runId: "a3", model: "claude", agentLabel: "Codex", score: 10, tokens: null }),
    ]);
    expect(b.rows.map((r) => r.key)).toEqual(["claude | agent:Claude Code", "claude | narrated", "claude | agent:Codex"]);
    const [ag, mo] = b.rows;
    expect(ag).toMatchObject({ track: "agent", modelSelfReported: true, setup: "agent:Claude Code", attempts: { "400": 2 }, contributors: ["alice", "bo"] });
    expect(ag!.bests["400"]!.tokens).toBeNull();
    expect(mo).toMatchObject({ track: "model", modelSelfReported: false });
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
    expect(b.rows).toHaveLength(1);
    const r = b.rows[0]!.bests["400"]!;
    expect(r).toMatchObject({ runId: "r1", score: 55, tokens: 15, ticks: 7, decisions: 2, verified: true });
    expect(warnings).toHaveLength(2);
  });

  it("agent rows: self-declared model, legacy 'external' becomes unknown, tokens null", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "pb-board-"));
    put(root, "agent", "a1", { schema: 1, track: "agent", github: "a", runId: "a1", agentLabel: "CC" }, { model: "external", primaryScore: 1, tokens: { prompt: 5, completion: 5 } });
    put(root, "agent", "a2", { schema: 1, track: "agent", github: "a", runId: "a2", agentLabel: "CC" }, { model: "opus", primaryScore: 2 });
    const b = await buildBoard({ submissionsDir: root, warn: () => {} });
    expect(b.rows.map((r) => r.key)).toEqual(["opus | agent:CC", "unknown | agent:CC"]);
    expect(b.rows[1]!.bests["400"]!.tokens).toBeNull();
  });

  it("drops entries that fail re-verification", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "pb-board-"));
    put(root, "model", "r1", { schema: 1, track: "model", github: "a", runId: "r1", model: "m", harness: "h" }, { primaryScore: 1 });
    const b = await buildBoard({ submissionsDir: root, verify: async () => ({ ok: false, errors: ["nope"] }), warn: () => {} });
    expect(b.rows).toEqual([]);
  });

  it("handles a missing submissions directory", async () => {
    const b = await buildBoard({ submissionsDir: "/nonexistent-pb" });
    expect(b.rows).toEqual([]);
  });
});

describe("budget checkpoints", () => {
  const withCp = (e: SubmissionEntry, cps: Record<string, Partial<BoardBest>>): SubmissionEntry => ({
    ...e,
    checkpoints: Object.fromEntries(Object.entries(cps).map(([k, v]) => [k, { ...e.best, ...v }])),
  });

  it("keeps the best run and an attempts count per checkpoint", () => {
    const b = buildBoardFromEntries([
      withCp(model({ runId: "a" }), { "400": { score: 80 }, "1000": { score: 200 } }),
      withCp(model({ runId: "b" }), { "400": { score: 90 } }),
      withCp(model({ runId: "c" }), { "400": { score: 70 }, "1000": { score: 150 }, "3000": { score: 300 } }),
    ]);
    expect(b.checkpoints).toEqual([400, 1000, 3000]);
    const r = b.rows[0]!;
    expect(r.attempts).toEqual({ "400": 3, "1000": 2, "3000": 1 });
    expect(r.bests["400"]!.runId).toBe("b");
    expect(r.bests["1000"]!.runId).toBe("a");
    expect(r.bests["3000"]!.runId).toBe("c");
  });

  it("picks within a checkpoint by score, then ticks, then decisions", () => {
    const b = buildBoardFromEntries([
      withCp(model({ runId: "a" }), { "1000": { score: 5, ticks: 9 } }),
      withCp(model({ runId: "b" }), { "1000": { score: 5, ticks: 4, decisions: 8 } }),
      withCp(model({ runId: "c" }), { "1000": { score: 5, ticks: 4, decisions: 3 } }),
      withCp(model({ runId: "d" }), { "1000": { score: 4, ticks: 1, decisions: 1 } }),
    ]);
    expect(b.rows[0]!.bests["1000"]!.runId).toBe("c");
    expect(b.rows[0]!.attempts["1000"]).toBe(4);
  });

  it("reads v3 checkpoints and treats a v2 summary as only 400", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "pb-board-"));
    const put = (runId: string, summary: object) => {
      const d = path.join(root, "model", runId);
      mkdirSync(d, { recursive: true });
      writeFileSync(path.join(d, "submission.json"), JSON.stringify({ schema: 1, track: "model", github: "a", runId, model: "m", harness: "h", seed: 1, submittedAt: "t" }));
      writeFileSync(path.join(d, "summary.json"), JSON.stringify(summary));
    };
    put("v3", {
      primaryScore: 300, ticksUsed: 99, decisions: 3000,
      checkpoints: {
        "400": { score: 76, milestonePoints: 50, milestones: { first_clip: 1 }, totalClips: 10, ticks: 343476, decisions: 400 },
        "3000": { score: 300, milestones: {}, totalClips: 99, ticks: 99, decisions: 3000 },
      },
    });
    put("v2", { primaryScore: 60, ticksUsed: 5, decisions: 12, totalClips: 7, milestones: { auto_1: 2 } });
    const b = await buildBoard({ submissionsDir: root });
    const row = b.rows[0]!;
    expect(row.bests["400"]).toMatchObject({ runId: "v3", score: 76, ticks: 343476, decisions: 400, totalClips: 10 });
    expect(row.bests["3000"]).toMatchObject({ runId: "v3", score: 300 });
    expect(row.bests["1000"]).toBeUndefined();
    expect(row.attempts).toEqual({ "400": 2, "3000": 1 });
    const only = await buildBoard({ submissionsDir: root, verify: async (dir) => ({ ok: dir.endsWith("v2"), errors: [] }) });
    const v2 = only.rows[0]!;
    expect(v2.bests["400"]).toMatchObject({ runId: "v2", score: 60, ticks: 5, decisions: 12, totalClips: 7, milestones: { auto_1: 2 } });
    expect(Object.keys(v2.bests)).toEqual(["400"]);
  });
});
