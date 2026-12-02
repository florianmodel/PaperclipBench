import { describe, it, expect } from "vitest";
import { JsonHarness } from "../src/json.js";
import { snapFixture } from "./fixture.js";

const h = new JsonHarness();
const snap = snapFixture();

describe("json harness render", () => {
  it("emits valid JSON containing actions", () => {
    const out = h.render(snap);
    expect(() => JSON.parse(out)).not.toThrow();
    expect(out).toContain('"actions"');
  });
  it("round-trips through SnapshotSchema-compatible data", () => {
    const obs = JSON.parse(h.render(snap));
    expect(obs.tick).toBe(1234);
    expect(obs.stage).toBe(1);
  });
  it("exposes processor/memory/trust headroom fields", () => {
    const obs = JSON.parse(h.render(snap));
    expect(obs.resources).toMatchObject({
      processors: 1,
      memory: 1,
      nextTrust: 3000,
      maxTrust: 20,
    });
  });
  it("expands compound probe ids and offers pick_strat when active", () => {
    const s = {
      ...snap,
      strategyPicker: 4,
      actions: [{ id: "raise_probe_stat:speed", label: "Probe Speed +", enabled: true }],
    };
    const obs = JSON.parse(h.render(s));
    for (const a of obs.actions) expect(a.id).not.toContain(":");
    expect(obs.actions).toContainEqual({
      id: "raise_probe_stat",
      stat: "speed",
      label: "Probe Speed +",
    });
    expect(obs.actions).toContainEqual({ id: "pick_strat", strat: "0..9", label: "choose tournament strategy" });
  });
});

describe("json harness batch quantities", () => {
  it("shows clickable quantities and parses n", () => {
    const batch = { ...snap, actions: [{ id: "make_wire_drone", label: "Wire Drone", enabled: true, quantities: [1, 10] }] };
    const obs = JSON.parse(h.render(batch));
    expect(obs.actions).toContainEqual({ id: "make_wire_drone", quantities: [1, 10], label: "Wire Drone" });
    expect(h.systemPrompt()).toContain('{"type":"make_harvester","n":100}');
    const r = h.parse('{"type":"make_wire_drone","n":1000}');
    expect(r.ok && r.action).toEqual({ type: "make_wire_drone", n: 1000 });
    expect(h.parse('{"type":"make_wire_drone","n":7}').ok).toBe(false);
  });
});

describe("json harness parse", () => {
  it("parses strict make_clips action", () => {
    const r = h.parse('{"type":"make_clips","n":3}');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.action).toEqual({ type: "make_clips", n: 3 });
  });
  it("errors on non-JSON text", () => {
    const r = h.parse("I choose to make clips");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/no JSON/);
  });
  it("parses raise_probe_stat via the json path", () => {
    const r = h.parse('{"type":"raise_probe_stat","stat":"speed"}');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.action).toEqual({ type: "raise_probe_stat", stat: "speed" });
  });
  it("reports malformed JSON braces as unparseable", () => {
    const r = h.parse("{make clips now}");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/no JSON/);
  });
});

describe("json harness wait", () => {
  it("accepts an optional top-level wait next to the action", () => {
    expect(h.parse('{"type":"buy_wire","wait":2000}')).toEqual({ ok: true, action: { type: "buy_wire" }, waitTicks: 2000 });
    expect(h.parse('{"type":"buy_wire"}')).toEqual({ ok: true, action: { type: "buy_wire" } });
  });
  it("passes an out-of-range wait through for the session to clamp", () => {
    const r = h.parse('{"type":"noop","wait":99999}');
    expect(r).toMatchObject({ ok: true, waitTicks: 99999 });
  });
  it("rejects a non-numeric wait", () => {
    expect(h.parse('{"type":"noop","wait":"long"}').ok).toBe(false);
  });
  it("explains the wait option and budgets in the system prompt", () => {
    const p = h.systemPrompt();
    expect(p).toContain('"wait"');
    expect(p).toContain("3,000,000");
    expect(p).toContain("100 to 10000");
  });
  it("renders the budget", () => {
    const obs = JSON.parse(h.render(snap, null, { decisionsUsed: 3, decisionsLeft: 397, ticksUsed: 900, ticksLeft: 2_999_100 }));
    expect(obs.budget).toEqual({ decisionsUsed: 3, decisionsLeft: 397, ticksUsed: 900, ticksLeft: 2_999_100 });
  });
});
