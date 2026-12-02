import { describe, it, expect } from "vitest";
import { NarratedHarness, SYSTEM_PROMPT } from "../src/narrated.js";
import { snapFixture } from "./fixture.js";

const h = new NarratedHarness();
const snap = snapFixture();

describe("narrated harness render", () => {
  it("contains stage and action id lines", () => {
    const out = h.render(snap);
    expect(out).toContain("Stage 1");
    expect(out).toContain("make_clips");
  });
  it("is deterministic", () => {
    expect(h.render(snap)).toBe(h.render(snap));
  });
  it("pre-splits compound probe-stat ids", () => {
    const s = { ...snap, actions: [{ id: "raise_probe_stat:speed", label: "Probe Speed +", enabled: true }] };
    const out = h.render(s);
    expect(out).toContain("- raise_probe_stat stat=speed — Probe Speed +");
    expect(out).not.toContain("raise_probe_stat:speed");
  });
  it("offers pick_strat whenever the picker element exists", () => {
    expect(h.render({ ...snap, strategyPicker: 2 })).toContain(
      "- pick_strat strat=0..9 — choose tournament strategy",
    );
    // 10 = placeholder slot present; -1 = element absent entirely
    expect(h.render(snap)).toContain("pick_strat");
    expect(h.render({ ...snap, strategyPicker: -1 })).not.toContain("pick_strat");
  });
  it("marks affordable repeatables as AFFORDABLE even when purchased", () => {
    const s = {
      ...snap,
      projects: [{ id: "pBribe", title: "Goodwill", tag: "", affordable: true, purchased: true }],
    };
    const line = h.render(s)
      .split("\n")
      .find((l) => l.includes("pBribe"));
    expect(line).toContain("AFFORDABLE");
    expect(line).not.toContain("done");
  });
  it("documents the probe-stat action shape in the system prompt", () => {
    expect(SYSTEM_PROMPT).toContain('"raise_probe_stat","stat":"speed"');
  });
});

describe("narrated harness batch quantities", () => {
  const batch = {
    ...snap,
    actions: [{ id: "make_harvester", label: "Harvester Drone", enabled: true, quantities: [1, 10, 100] }],
  };
  it("lists the clickable n values and documents n in the system prompt", () => {
    expect(h.render(batch)).toContain("make_harvester n=1|10|100 — Harvester Drone");
    expect(h.systemPrompt()).toContain('{"type":"make_harvester","n":100}');
  });
  it("parses n and keeps the default", () => {
    const r = h.parse('{"type":"make_harvester","n":100}');
    expect(r.ok && r.action).toEqual({ type: "make_harvester", n: 100 });
    const d = h.parse('{"type":"make_farm"}');
    expect(d.ok && d.action).toEqual({ type: "make_farm" });
    // an out-of-vocabulary n is never passed through as the action's n
    const bad = h.parse('{"type":"make_farm","n":1000}');
    expect(bad.ok && (bad.action as { n?: number }).n).not.toBe(1000);
  });
});

describe("narrated harness parse", () => {
  it("parses a valid JSON action", () => {
    const r = h.parse('{"type":"make_clips","n":10}');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.action).toEqual({ type: "make_clips", n: 10 });
  });
  it("rejects bare numeric reply with a JSON-related error", () => {
    const r = h.parse("2");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/JSON/);
  });
  it("falls back to word scan for param-less actions", () => {
    const r = h.parse("noop");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.action).toEqual({ type: "noop" });
  });
  it("does not act on negated or ambiguous prose", () => {
    expect(h.parse("I will not noop here").ok).toBe(false);
    expect(h.parse("don't noop").ok).toBe(false);
    expect(h.parse("either noop or lower_price").ok).toBe(false);
  });
  it("labels unaffordable projects as not affordable yet", () => {
    const line = h.render(snap).split("\n").find((l) => l.includes("projectButton1"));
    expect(line).toContain("not affordable yet");
    expect(line).not.toContain("done");
  });
  it("includes the last action result", () => {
    expect(h.render(snap, { action: { type: "noop" }, result: "not_enabled" })).toContain("-> not_enabled");
  });
  it("rejects garbage without any action token", () => {
    const r = h.parse("hello world");
    expect(r.ok).toBe(false);
  });
});

describe("narrated harness wait", () => {
  it("accepts an optional wait in the JSON reply, with or without prose around it", () => {
    expect(h.parse('Waiting for wire. {"type":"noop","wait":5000}')).toEqual({ ok: true, action: { type: "noop" }, waitTicks: 5000 });
    expect(h.parse('{"type":"noop"}')).toEqual({ ok: true, action: { type: "noop" } });
    expect(h.parse("noop")).toEqual({ ok: true, action: { type: "noop" } });
  });
  it("rejects a non-numeric wait", () => {
    expect(h.parse('{"type":"noop","wait":"x"}').ok).toBe(false);
  });
  it("shows the budget line and explains waits in the prompt", () => {
    const out = h.render(snapFixture(), null, { decisionsUsed: 3, decisionsLeft: 397, ticksUsed: 900, ticksLeft: 2_999_100 });
    expect(out).toContain("Decisions: 3 used, 397 left | Game ticks: 900 used, 2,999,100 left");
    expect(h.systemPrompt()).toContain('"wait"');
  });
});
