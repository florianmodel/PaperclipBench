import { describe, it, expect } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { EventLog } from "../src/eventlog.js";
import { carriedTotals } from "../src/runner.js";
import type { RunEvent } from "@pb/score";

describe("EventLog", () => {
  it("flushes appended events as parseable JSONL lines", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "pb-eventlog-"));
    try {
      const log = new EventLog(dir, "runabc123");
      const events: RunEvent[] = [
        { t: "run_start", tsWall: 1, meta: { agent: "scripted" } },
        { t: "milestone", id: "first_clip", ticks: 42 },
        { t: "action", seq: 1, ticks: 0, clockMs: 0, waitTicks: 300, result: "ok", detail: "", action: { type: "noop" }, source: "scripted", fromAttempt: null },
        { t: "run_end", reason: "max_decisions", ticks: 100, clockMs: 1000, finalSnapHash: "h", totals: { decisions: 1 } },
      ];
      for (const e of events) log.append(e);
      await log.flush();

      const lines = await log.readAll();
      expect(lines).toHaveLength(events.length);
      expect(lines.map((l) => JSON.parse(l))).toEqual(events);
      expect(log.file.endsWith("runabc123.jsonl")).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("splits buffered appends across flushes without losing lines", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "pb-eventlog-"));
    try {
      const log = new EventLog(dir, "r1");
      log.append({ t: "obs", seq: 1, ticks: 1, clockMs: 10, trigger: "cadence", snapHash: "a" });
      await log.flush();
      log.append({ t: "obs", seq: 2, ticks: 2, clockMs: 20, trigger: "wakeup", snapHash: "b" });
      await log.flush();
      const lines = await log.readAll();
      expect(lines).toHaveLength(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("no-ops on flush with an empty buffer", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "pb-eventlog-"));
    try {
      const log = new EventLog(dir, "empty");
      await log.flush();
      expect(await log.readAll()).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("readAll returns [] when no file exists", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "pb-eventlog-"));
    try {
      const log = new EventLog(dir, "missing");
      expect(await log.readAll()).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("carriedTotals", () => {
  it("uses cumulative accounting from the latest valid run_end", () => {
    const lines = [
      JSON.stringify({
        t: "run_end",
        totals: { decisions: 2, calls: 3, promptTokens: 4, completionTokens: 5, usdEstimate: 0.1 },
      }),
      "not json",
      JSON.stringify({
        t: "run_end",
        totals: { decisions: 7, calls: 8, promptTokens: 9, completionTokens: 10, usdEstimate: 0.25 },
      }),
    ];

    expect(carriedTotals(lines)).toEqual({
      decisions: 7,
      calls: 8,
      promptTokens: 9,
      completionTokens: 10,
      usdEstimate: 0.25,
    });
  });

  it("recovers a provider call durably recorded before an interrupted response", () => {
    const lines = [
      JSON.stringify({ t: "accounting", totals: { decisions: 2, calls: 2, promptTokens: 10, completionTokens: 4, usdEstimate: 0.2 } }),
      JSON.stringify({ t: "llm_req", seq: 3, attempt: 0, model: "test", reqHash: "x" }),
    ];
    expect(carriedTotals(lines)).toEqual({
      decisions: 2, calls: 3, promptTokens: 10, completionTokens: 4, usdEstimate: 0.2,
    });
  });
});
