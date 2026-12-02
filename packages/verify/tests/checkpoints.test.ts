import { describe, expect, it } from "vitest";
import { checkCheckpoints, checkIntegrity, checkSummary, verifyRunDir } from "../src/index.js";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { clone, HASH, makeCondition, makeLog } from "./fixtures.js";
import type { Ev } from "../src/util.js";

const has = (errs: string[], s: string) => expect(errs.some((e) => e.includes(s)), `${s} in\n${errs.join("\n")}`).toBe(true);
const actMap = (events: Ev[]) => new Map(events.filter((e) => e.t === "action").map((e) => [e.seq, e] as [number, Ev]));
const cp = (n: number, seq: number, clockMs: number): Ev => ({ t: "checkpoint", n, seq, clockMs, totalClips: 0, snapHash: HASH });
// The fixture log has 2 decisions (clock 0 and 300 ms) and ends at 600 ms (max_decisions).
// tpd = 30: checkpoint 2 is 60 ticks = 600 ms.
const small = (tpd: number, list = [2, 5]) => makeCondition({ checkpoints: list, ticksPerDecision: tpd });
const withEvents = (extra: Ev[]) => {
  const { events } = makeLog();
  const e = clone(events);
  e.splice(e.length - 1, 0, ...extra);
  return e;
};

describe("checkpoint events", () => {
  it("accept a checkpoint reached by ticks at the end of the run", () => {
    const e = withEvents([cp(2, 2, 600)]);
    expect(checkCheckpoints(e, actMap(e), small(30), 5)).toEqual([]);
  });
  it("accept a checkpoint taken mid-run when the tick budget lands exactly in an earlier wait", () => {
    const e = withEvents([cp(2, 1, 300)]);
    expect(checkCheckpoints(e, actMap(e), small(15), 5)).toEqual([]);
  });
  it("accept a checkpoint reached by decisions, at the end of the N-th wait", () => {
    const e = withEvents([cp(2, 2, 600)]);
    expect(checkCheckpoints(e, actMap(e), small(100), 5)).toEqual([]);
  });
  it("require an event for every checkpoint the run reached", () => {
    const e = withEvents([]);
    has(checkCheckpoints(e, actMap(e), small(30), 5), "checkpoint 2 was reached");
    has(checkCheckpoints(e, actMap(e), small(100), 5), "checkpoint 2 was reached"); // 2 decisions used
    expect(checkCheckpoints(e, actMap(e), small(30, [3, 5]), 5)).toEqual([]); // 3 decisions / 90 ticks never reached
  });
  it("reject a checkpoint taken at the wrong moment", () => {
    const early = withEvents([cp(2, 2, 500)]);
    has(checkCheckpoints(early, actMap(early), small(100), 5), "neither at");
    const wrongSeq = withEvents([cp(2, 1, 300)]);
    has(checkCheckpoints(wrongSeq, actMap(wrongSeq), small(100), 5), "neither at");
    const outside = withEvents([cp(2, 1, 400)]);
    has(checkCheckpoints(outside, actMap(outside), small(40), 5), "outside the wait of decision 1");
  });
  it("reject unknown, duplicate, out-of-range and malformed events", () => {
    const e = withEvents([cp(3, 2, 600), cp(2, 2, 600), cp(2, 2, 600)]);
    const errs = checkCheckpoints(e, actMap(e), small(30), 5);
    has(errs, "checkpoint 3 is not a checkpoint"); has(errs, "duplicate checkpoint 2");
    const big = withEvents([cp(5, 2, 600)]);
    has(checkCheckpoints(big, actMap(big), small(30), 2), "within the target 2");
    const bad = withEvents([{ ...cp(2, 2, 600), snapHash: "xyz", totalClips: "many" }]);
    const errs2 = checkCheckpoints(bad, actMap(bad), small(30), 5);
    has(errs2, "snapHash"); has(errs2, "totalClips");
  });
  it("ignore the legacy periodic checkpoint event (no n)", () => {
    const e = withEvents([{ t: "checkpoint", ticks: 5 }]);
    expect(checkCheckpoints(e, actMap(e), small(30, [5]), 5)).toEqual([]);
  });
});

describe("target and summary checkpoints", () => {
  it("requires meta.target to be one of the condition's checkpoints, and decisions within it", () => {
    const { events, summary } = makeLog();
    const e = clone(events);
    e[0]!.meta.target = 500;
    has(checkIntegrity(e, summary, "model"), "not a checkpoint");
    const f = clone(makeLog(makeCondition({ checkpoints: [1, 3] })).events);
    f[0]!.meta.target = 1;
    has(checkIntegrity(f, makeLog(makeCondition({ checkpoints: [1, 3] })).summary, "model"), "exceed the target 1");
  });
  it("bounds total ticks by target x ticksPerDecision", () => {
    // target 2 x 10 ticks per decision = 20 ticks, but the fixture run used 60
    const { events, summary } = makeLog(makeCondition({ checkpoints: [2, 400], ticksPerDecision: 10 }));
    const e = clone(events);
    e[0]!.meta.target = 2;
    has(checkIntegrity(e, summary, "model"), "over maxTicks 20");
  });
  it("flags a summary whose checkpoints differ from the log, are missing, or lack 400", () => {
    const { events, summary } = makeLog();
    const lines = events.map((e) => JSON.stringify(e));
    expect(checkSummary(lines, summary).errors).toEqual([]);
    const score = { ...summary, checkpoints: { "400": { ...summary.checkpoints["400"], score: 99 } } };
    has(checkSummary(lines, score).errors, 'checkpoints["400"] differs');
    const none = { ...summary, checkpoints: {} };
    const errs = checkSummary(lines, none).errors;
    has(errs, 'must include "400"'); has(errs, 'checkpoints["400"] is missing');
    const extra = { ...summary, checkpoints: { ...summary.checkpoints, "1000": summary.checkpoints["400"] } };
    has(checkSummary(lines, extra).errors, 'checkpoints["1000"] is in summary.json');
  });
  it("rejects crashed runs and accepts clean stops", async () => {
    const run = async (status: string) => {
      const { events, summary } = makeLog();
      const dir = mkdtempSync(path.join(tmpdir(), "vfy-run-"));
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "summary.json"), JSON.stringify({ ...summary, status }));
      writeFileSync(path.join(dir, "run1.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
      return (await verifyRunDir(dir, { skipReplay: true })).errors.filter((x) => x.startsWith("status:"));
    };
    expect(await run("crashed")).toHaveLength(1);
    for (const ok of ["completed_endgame", "completed_max", "completed_ticks", "stuck", "budget_exhausted", "stopped_by_agent"]) expect(await run(ok)).toEqual([]);
  });
});
