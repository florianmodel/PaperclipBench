import { describe, expect, it } from "vitest";
import { scoreFromMilestonesAndClips, summarizeLines, type RunCondition } from "../src/score.js";

const condition = { configVersion: "v3", checkpoints: [400, 1000, 3000], ticksPerDecision: 7500 } as unknown as RunCondition;
const input = { runId: "r", model: "m", harness: "json", seed: 1, agent: "external", condition };

const start = (target: number) => ({ t: "run_start", tsWall: 0, meta: { target, condition } });
const action = (seq: number) => ({ t: "action", seq, clockMs: seq * 1000, waitTicks: 100, result: "ok" });
const milestone = (id: string, ticks: number) => ({ t: "milestone", id, ticks });
const checkpoint = (n: number, seq: number, clockMs: number, totalClips: number) => ({ t: "checkpoint", n, seq, clockMs, totalClips, snapHash: "a".repeat(64) });
const end = (reason: string, decisions: number, clockMs: number, totalClips: number) => ({ t: "run_end", reason, ticks: clockMs / 10 + 1, clockMs, finalSnapHash: "b".repeat(64), totals: { decisions, totalClips } });
const lines = (...evs: unknown[]) => evs.map((e) => JSON.stringify(e));

describe("summary checkpoints", () => {
  it('always has "400": the final state when the run ended earlier', () => {
    const s = summarizeLines(lines(start(400), action(1), milestone("first_clip", 1), action(2), end("stuck", 2, 5000, 100)), input);
    expect(Object.keys(s.checkpoints)).toEqual(["400"]);
    expect(s.checkpoints["400"]).toEqual({
      score: scoreFromMilestonesAndClips(["first_clip"], 100), milestonePoints: 5, milestones: { first_clip: 1 }, totalClips: 100, ticks: 500, decisions: 2,
    });
    expect(s.primaryScore).toBe(s.checkpoints["400"]!.score);
  });

  it("uses the checkpoint event and only the milestones reached before it", () => {
    const s = summarizeLines(lines(
      start(1000),
      action(1), milestone("first_clip", 1),
      action(399), milestone("auto_1", 4000),
      action(400), milestone("projects_open", 5000), checkpoint(400, 400, 4_000_000, 1e6),
      action(401), milestone("stage2_enter", 6000),
      end("agent_stopped", 401, 4_500_000, 5e6),
    ), input);
    expect(Object.keys(s.checkpoints)).toEqual(["400"]);
    const c = s.checkpoints["400"]!;
    expect(c).toMatchObject({ milestones: { first_clip: 1, auto_1: 4000, projects_open: 5000 }, totalClips: 1e6, ticks: 400_000, decisions: 400 });
    expect(c.score).toBe(scoreFromMilestonesAndClips(["first_clip", "auto_1", "projects_open"], 1e6));
    // 1000 was not reached, so primaryScore is the 400 score even though the run went further
    expect(s.primaryScore).toBe(c.score);
    expect(s.totalClips).toBe(5e6);
  });

  it("includes larger checkpoints only when reached; primaryScore is the largest", () => {
    const s = summarizeLines(lines(
      start(3000),
      action(1), milestone("first_clip", 1),
      checkpoint(400, 400, 100, 10),
      milestone("auto_1", 90_000),
      checkpoint(1000, 1000, 200, 1e9),
      end("agent_stopped", 1200, 300, 1e12),
    ), input);
    expect(Object.keys(s.checkpoints)).toEqual(["400", "1000"]);
    expect(Object.keys(s.checkpoints["400"]!.milestones)).toEqual(["first_clip"]);
    expect(Object.keys(s.checkpoints["1000"]!.milestones)).toEqual(["first_clip", "auto_1"]);
    expect(s.primaryScore).toBe(s.checkpoints["1000"]!.score);
  });

  it("endgame: larger checkpoints within the target use the final state", () => {
    const evs = (target: number) => lines(
      start(target), action(1), milestone("endgame", 99), end("endgame", 700, 2_000_000, 1e50),
    );
    const s = summarizeLines(evs(3000), input);
    expect(Object.keys(s.checkpoints)).toEqual(["400", "1000", "3000"]);
    for (const c of Object.values(s.checkpoints)) expect(c).toMatchObject({ totalClips: 1e50, decisions: 700, ticks: 200_000 });
    expect(s.primaryScore).toBe(scoreFromMilestonesAndClips(["endgame"], 1e50));
    expect(Object.keys(summarizeLines(evs(1000), input).checkpoints)).toEqual(["400", "1000"]);
    expect(Object.keys(summarizeLines(evs(400), input).checkpoints)).toEqual(["400"]);
  });

  it("ignores the legacy periodic checkpoint event that has no n", () => {
    const s = summarizeLines(lines(start(400), { t: "checkpoint", ticks: 5 }, action(1), end("max_decisions", 1, 100, 1)), input);
    expect(Object.keys(s.checkpoints)).toEqual(["400"]);
  });
});
