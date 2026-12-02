import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { checkIntegrity, checkOfficial, checkSummary, loadOfficial, verifySubmissionDir } from "../src/index.js";
import { clone, idOf, makeCondition, makeLog } from "./fixtures.js";

const has = (errs: string[], s: string) => expect(errs.some((e) => e.includes(s)), `${s} in\n${errs.join("\n")}`).toBe(true);

describe("integrity", () => {
  it("accepts a valid model-track log", () => {
    const { events, summary } = makeLog();
    expect(checkIntegrity(events, summary, "model")).toEqual([]);
  });
  it("rejects wrong schema, clock decrease, non multiple of 10, mismatched obs/action", () => {
    const { events, summary } = makeLog();
    const e = clone(events);
    e[0]!.meta.eventSchema = 1;
    has(checkIntegrity(e, summary, "model"), "eventSchema");
    const d = clone(events);
    d[10]!.clockMs = 100; d[5]!.clockMs = 305;
    const errs = checkIntegrity(d, summary, "model");
    has(errs, "decreases"); has(errs, "multiple of 10"); has(errs, "obs.clockMs");
  });
  it("requires run_end with final hash and one action per obs", () => {
    const { events, summary } = makeLog();
    has(checkIntegrity(events.slice(0, -1), summary, "model"), "run_end");
    const e = clone(events); delete e[11]!.finalSnapHash;
    has(checkIntegrity(e, summary, "model"), "finalSnapHash");
    has(checkIntegrity(events.filter((x) => !(x.t === "action" && x.seq === 2)), summary, "model"), "no action");
  });
  it("rejects scripted source and wrong meta", () => {
    const { events, summary } = makeLog();
    const e = clone(events); e[4]!.source = "scripted";
    has(checkIntegrity(e, summary, "model"), "scripted");
    const m = clone(events); m[0]!.meta.seed = 9;
    has(checkIntegrity(m, summary, "model"), "meta.seed");
  });
  it("enforces call and token caps", () => {
    // caps are the run's own declaration (run_start meta), not part of the condition
    const { events, summary } = makeLog();
    events[0]!.meta.caps = { maxLlmCalls: 2, maxTotalTokens: 20, maxUsdEstimate: 10 };
    const errs = checkIntegrity(events, summary, "model");
    has(errs, "maxLlmCalls"); has(errs, "maxTotalTokens");
  });
  it("detects missing llm_resp", () => {
    const { events, summary } = makeLog();
    has(checkIntegrity(events.filter((x) => !(x.t === "llm_resp" && x.seq === 1)), summary, "model"), "no llm_resp");
  });
});

describe("wait checks", () => {
  it("accepts a valid log and a shorter-than-wait gap", () => {
    const { events, summary } = makeLog();
    const e = clone(events); e[5]!.clockMs = 200; e[4]!.waitTicks = 300; e[10]!.clockMs = 200;
    expect(checkIntegrity(e, summary, "model").filter((x) => x.startsWith("wait:"))).toEqual([]);
  });
  it("requires waitTicks as an integer within the condition's range", () => {
    const { events, summary } = makeLog();
    const missing = clone(events); delete missing[4]!.waitTicks;
    has(checkIntegrity(missing, summary, "model"), "waitTicks undefined");
    const low = clone(events); low[4]!.waitTicks = 99;
    has(checkIntegrity(low, summary, "model"), "waitTicks 99");
    const high = clone(events); high[10]!.waitTicks = 10_001;
    has(checkIntegrity(high, summary, "model"), "waitTicks 10001");
    const frac = clone(events); frac[4]!.waitTicks = 300.5;
    has(checkIntegrity(frac, summary, "model"), "waitTicks 300.5");
  });
  it("rejects a gap longer than the declared wait, and total ticks over maxTicks", () => {
    const { events, summary } = makeLog();
    const e = clone(events); e[4]!.waitTicks = 20;
    has(checkIntegrity(e, summary, "model"), "longer than its waitTicks 20");
    const end = clone(events); end[11]!.clockMs = 3_000_010 * 10; end[10]!.waitTicks = 10_000;
    has(checkIntegrity(end, summary, "model"), "over maxTicks");
  });
  it("model track: the logged wait must match the re-parsed reply, clamped, default when absent", () => {
    const { events, summary } = makeLog();
    const e = clone(events);
    e[3]!.content = '{"type":"noop","wait":1000}'; e[4]!.waitTicks = 1000; e[5]!.clockMs = 10_000;
    e[10]!.clockMs = 10_000; e[11]!.clockMs = 10_600;
    expect(checkIntegrity(e, summary, "model")).toEqual([]);
    const lie = clone(e); lie[4]!.waitTicks = 300;
    has(checkIntegrity(lie, summary, "model"), "logged waitTicks 300 != parsed 1000");
    const clamp = clone(e); clamp[3]!.content = '{"type":"noop","wait":50000}'; clamp[4]!.waitTicks = 10_000;
    clamp[5]!.clockMs = 100_000; clamp[10]!.clockMs = 100_000; clamp[11]!.clockMs = 100_600;
    expect(checkIntegrity(clamp, summary, "model")).toEqual([]);
    const unclamped = clone(clamp); unclamped[4]!.waitTicks = 50_000;
    has(checkIntegrity(unclamped, summary, "model"), "not an integer in");
    const dflt = clone(events); dflt[4]!.waitTicks = 1000; dflt[5]!.clockMs = 10_000; dflt[10]!.clockMs = 10_000; dflt[11]!.clockMs = 10_600;
    has(checkIntegrity(dflt, summary, "model"), "logged waitTicks 1000 != parsed 300");
  });
});

describe("parse check", () => {
  it("rejects an action that differs from the parsed reply", () => {
    const { events, summary } = makeLog();
    const e = clone(events); e[4]!.action = { type: "buy_wire" };
    has(checkIntegrity(e, summary, "model"), "!= parsed");
  });
  it("rejects fromAttempt pointing at an unparseable reply and skipped valid attempts", () => {
    const { events, summary } = makeLog();
    const e = clone(events); e[10]!.fromAttempt = 0;
    has(checkIntegrity(e, summary, "model"), "does not parse");
    const f = clone(events); f[7]!.content = '{"type":"noop"}';
    has(checkIntegrity(f, summary, "model"), "was valid but a later attempt");
  });
  it("fallback_noop only when every attempt fails", () => {
    const { events, summary } = makeLog();
    const e = clone(events); e[10]!.source = "fallback_noop"; e[10]!.fromAttempt = null;
    has(checkIntegrity(e, summary, "model"), "fallback_noop but attempt 1 parses");
    e[9]!.content = "bad";
    expect(checkIntegrity(e, summary, "model")).toEqual([]);
    e[10]!.action = { type: "buy_wire" };
    has(checkIntegrity(e, summary, "model"), 'not {type:"noop"}');
  });
  it("tools harness reads toolCalls", () => {
    const c = makeCondition({ harness: "tools" });
    const { events, summary } = makeLog(c);
    // json-style content with no toolCalls does not satisfy the tools harness
    has(checkIntegrity(events, summary, "model"), "no tool call");
    const e = clone(events);
    for (const x of e) if (x.t === "llm_resp" && x.content === '{"type":"noop"}') x.toolCalls = [{ name: "noop", args: "{}" }];
    for (const x of e) if (x.t === "llm_resp" && x.content === "garbage") x.toolCalls = null;
    expect(checkIntegrity(e, summary, "model")).toEqual([]);
  });
});

describe("official condition", () => {
  const c = makeCondition();
  const official = { configVersion: "v2", conditions: { [idOf(c)]: { track: "model" as const, harness: "json" } }, seeds: [1, 2] };
  const { summary } = makeLog(c);
  it("accepts a listed condition", () => expect(checkOfficial(summary, official, "model")).toEqual([]));
  it("rejects unlisted condition, wrong track, wrong seed, wrong version", () => {
    has(checkOfficial(summary, { ...official, conditions: {} }, "model"), "not listed");
    has(checkOfficial(summary, official, "agent"), "listed for track");
    has(checkOfficial({ ...summary, seed: 7 }, official, "model"), "seed 7");
    has(checkOfficial(summary, { ...official, configVersion: "v3" }, "model"), "configVersion");
    has(checkOfficial(summary, { ...official, conditions: { [idOf(c)]: { track: "model", harness: "tools" } } }, "model"), "harness");
  });
});

describe("summary recompute", () => {
  it("matches, and flags mismatches", () => {
    const { events, summary } = makeLog();
    const lines = events.map((e) => JSON.stringify(e));
    expect(checkSummary(lines, summary).errors).toEqual([]);
    const bad = { ...summary, primaryScore: 50, tokens: { prompt: 1, completion: 15 }, status: "stuck" };
    const errs = checkSummary(lines, bad).errors;
    has(errs, "primaryScore"); has(errs, "tokens.prompt"); has(errs, "status");
  });
});

describe("submission structure", () => {
  function make(files: Record<string, string | Buffer>, name = "run1") {
    const dir = path.join(mkdtempSync(path.join(tmpdir(), "vfy-")), "model", name);
    mkdirSync(dir, { recursive: true });
    for (const [k, v] of Object.entries(files)) writeFileSync(path.join(dir, k), v);
    return dir;
  }
  const { events, summary } = makeLog();
  const sub = { schema: 1, track: "model", github: "Alice", runId: "run1", model: "m", harness: "json", seed: 1, submittedAt: "2026-01-01", tool: { version: "0.1.0", commit: "abc" } };
  const good = () => ({
    "submission.json": JSON.stringify(sub), "summary.json": JSON.stringify(summary),
    "events.jsonl.gz": gzipSync(events.map((e) => JSON.stringify(e)).join("\n") + "\n"),
  });
  it("passes structure with github case-insensitive (replay skipped)", async () => {
    const r = await verifySubmissionDir(make(good()), { skipReplay: true, github: "alice" });
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.track).toBe("model");
  });
  it("rejects extra files, missing files, wrong github, mismatched ids", async () => {
    has((await verifySubmissionDir(make({ ...good(), "x.js": "1" }), { skipReplay: true })).errors, "unexpected entry");
    const { "events.jsonl.gz": _, ...rest } = good();
    has((await verifySubmissionDir(make(rest), { skipReplay: true })).errors, "missing events.jsonl.gz");
    has((await verifySubmissionDir(make(good()), { skipReplay: true, github: "bob" })).errors, "PR author");
    has((await verifySubmissionDir(make({ ...good(), "submission.json": JSON.stringify({ ...sub, seed: 2 }) }), { skipReplay: true })).errors, "seed");
    has((await verifySubmissionDir(make({ ...good(), "summary.json": "x".repeat(70_000) }), { skipReplay: true })).errors, "over the limit");
  });
  it("rejects scripted runs", async () => {
    const c = makeCondition({ agent: "scripted" });
    const l = makeLog(c);
    const f = { ...good(), "summary.json": JSON.stringify(l.summary), "events.jsonl.gz": gzipSync(l.events.map((e) => JSON.stringify(e)).join("\n")) };
    has((await verifySubmissionDir(make(f), { skipReplay: true })).errors, "not accepted");
  });
});

it("loadOfficial validates", () => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), "off-")), "o.json");
  writeFileSync(f, JSON.stringify({ configVersion: "v2", conditions: { a: { track: "model" } }, seeds: [1] }));
  expect(loadOfficial(f).seeds).toEqual([1]);
  writeFileSync(f, JSON.stringify({ configVersion: "v2", conditions: { a: { track: "x" } }, seeds: [1] }));
  expect(() => loadOfficial(f)).toThrow();
});

describe("provider refusal", () => {
  it("accepts an unanswered llm_req only when a matching provider_refused follows it", () => {
    const { events, summary } = makeLog();
    const at = events.findIndex((e) => e.t === "run_end");
    const seq = Math.max(...events.filter((e) => e.t === "llm_req").map((e) => e.seq as number));
    const dangling = { t: "llm_req", seq, attempt: 9, model: "m", reqHash: "x" };
    const withReq = clone(events); withReq.splice(at, 0, dangling);
    expect(checkIntegrity(withReq, summary, "model").some((m) => m.includes("has no llm_resp"))).toBe(true);
    const refused = clone(withReq); refused.splice(at + 1, 0, { t: "provider_refused", seq, attempt: 9, status: 403, message: "Key limit exceeded" });
    expect(checkIntegrity(refused, summary, "model").some((m) => m.includes("llm_req") || m.includes("provider_refused"))).toBe(false);
    const stray = clone(events); stray.splice(at, 0, { t: "provider_refused", seq: 1, attempt: 7, status: 403, message: "x" });
    expect(checkIntegrity(stray, summary, "model").some((m) => m.includes("provider_refused"))).toBe(true);
  });
});
