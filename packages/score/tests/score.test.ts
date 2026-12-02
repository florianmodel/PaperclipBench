import { describe, expect, it } from "vitest";
import {
  clipBonus,
  milestonePoints,
  scoreFromMilestonesAndClips,
  summarizeLines,
  type RunSummaryInput,
} from "../src/score.js";

const INPUT: RunSummaryInput = {
  runId: "r1",
  model: "test-model",
  harness: "json",
  seed: 42,
  agent: "test-agent",
};

describe("clipBonus", () => {
  it("is 0 at 0 clips", () => expect(clipBonus(0)).toBe(0));
  it("is 16 at 9999 clips (4*log10(10000))", () => expect(clipBonus(9_999)).toBe(16));
  it("is 25 at 3M clips, far from the cap in stage 1", () => expect(clipBonus(3_000_000)).toBe(25));
  it("caps at 200 from 10^50 clips", () => {
    expect(clipBonus(1e50)).toBe(200);
    expect(clipBonus(3e55)).toBe(200);
  });
  it("clamps negative input to 0", () => expect(clipBonus(-5)).toBe(0));
});

describe("milestonePoints", () => {
  it("sums a known set of ids", () =>
    expect(milestonePoints(["first_clip", "auto_1", "endgame"])).toBe(5 + 15 + 200));
  it("ignores unknown ids", () => expect(milestonePoints(["first_clip", "bogus_id"])).toBe(5));
});

describe("scoreFromMilestonesAndClips", () => {
  it("combines milestone points and clip bonus", () => {
    expect(scoreFromMilestonesAndClips(["first_clip"], 0)).toBe(5);
    expect(scoreFromMilestonesAndClips([], 250_000)).toBe(clipBonus(250_000));
    expect(scoreFromMilestonesAndClips(["first_clip", "auto_1"], 250_000)).toBe(
      20 + clipBonus(250_000),
    );
  });
});

describe("summarizeLines", () => {
  const SYNTHETIC_LOG = [
    JSON.stringify({ t: "run_start", tsWall: 1756160000000 }),
    JSON.stringify({ t: "obs", seq: 1, ticks: 0, trigger: "decision" }),
    JSON.stringify({ t: "llm_req", seq: 1, model: "test-model" }),
    JSON.stringify({
      t: "llm_resp",
      seq: 1,
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    }),
    JSON.stringify({ t: "action", seq: 1, result: "ok", detail: "made clips" }),
    JSON.stringify({ t: "llm_req", seq: 2, model: "test-model" }),
    JSON.stringify({
      t: "llm_resp",
      seq: 2,
      usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
    }),
    JSON.stringify({ t: "milestone", id: "first_clip", ticks: 10 }),
    JSON.stringify({
      t: "run_end",
      reason: "max_decisions",
      ticks: 42,
      totals: { decisions: 7, totalClips: 250_000, usdEstimate: 0.5 },
    }),
  ];

  it("builds a full RunSummary from synthetic JSONL", () => {
    const s = summarizeLines(SYNTHETIC_LOG, INPUT);
    expect(s.runId).toBe("r1");
    expect(s.model).toBe("test-model");
    expect(s.harness).toBe("json");
    expect(s.seed).toBe(42);
    expect(s.agent).toBe("test-agent");
    expect(s.status).toBe("completed_max");
    expect(s.llmCalls).toBe(2);
    expect(s.tokens).toEqual({ prompt: 150, completion: 30 });
    expect(s.milestones).toEqual({ first_clip: 10 });
    expect(s.milestonePoints).toBe(5);
    expect(s.totalClips).toBe(250_000);
    expect(s.usdEstimate).toBe(0.5);
    expect(s.ticksUsed).toBe(42);
    // Single source of math: primaryScore must equal the shared helper.
    expect(s.primaryScore).toBe(scoreFromMilestonesAndClips(["first_clip"], 250_000));
    expect(s.primaryScore).toBe(26); // 5 + floor(4*log10(250001)) = 5 + 21
  });

  it("skips malformed lines silently", () => {
    const s = summarizeLines(
      [
        "{not json",
        "",
        "null",
        JSON.stringify({ t: "milestone", id: 123 }), // wrong types
        JSON.stringify({ t: "llm_resp", seq: 9 }), // usage missing -> 0 tokens
        JSON.stringify({ t: "milestone", id: "auto_1", ticks: 33 }),
      ],
      INPUT,
    );
    expect(s.status).toBe("incomplete");
    expect(s.milestones).toEqual({ auto_1: 33 });
    expect(s.llmCalls).toBe(1);
    expect(s.tokens).toEqual({ prompt: 0, completion: 0 });
  });

  it("defaults to incomplete status without run_end", () => {
    const s = summarizeLines(
      [JSON.stringify({ t: "obs", seq: 1, ticks: 0, trigger: "decision" })],
      INPUT,
    );
    expect(s.status).toBe("incomplete");
    expect(s.primaryScore).toBe(0);
    expect(s.totalClips).toBe(0);
    expect(s.ticksUsed).toBe(0);
    expect(s.usdEstimate).toBe(0);
  });
});
