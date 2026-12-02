import { describe, it, expect } from "vitest";
import { ToolsHarness } from "../src/tools.js";
import { snapFixture } from "./fixture.js";

const h = new ToolsHarness();
const snap = snapFixture();

describe("tools harness render()", () => {
  it("matches the richer observation content", () => {
    const out = h.render(snap, { action: { type: "noop" }, result: "dom_miss" });
    expect(out).toContain("Wire 990 @ $20.00");
    expect(out).toContain("Price $0.25");
    expect(out).toContain("Stage 1");
    expect(out).toContain("Improved AutoClippers");
    expect(out).toContain("-> dom_miss");
  });
});

describe("tools harness tools()", () => {
  it("exposes more than three tool specs with function names", () => {
    const tools = h.tools(snap);
    expect(tools.length).toBeGreaterThan(3);
    const first = tools[0] as { function?: { name?: string } };
    expect(first.function?.name).toBe("make_clips");
  });
  it("never emits tool names with invalid characters (C1 regression)", () => {
    const s = {
      ...snap,
      actions: [
        { id: "make_clips", label: "Make Paperclip", enabled: true },
        { id: "raise_probe_stat:speed", label: "Probe Speed +", enabled: true },
      ],
    };
    for (const t of h.tools(s) as Array<{ function?: { name?: string } }>) {
      expect(t.function?.name).toMatch(/^[a-zA-Z0-9_-]+$/);
      expect(t.function?.name).not.toContain(":");
    }
  });
  it("includes affordable repeatable projects in the buy_project enum", () => {
    const s = {
      ...snap,
      projects: [{ id: "projectBribe", title: "Goodwill", tag: "", affordable: true, purchased: true }],
    };
    const buy = h.tools(s).find(
      (t) => (t as { function?: { name?: string } }).function?.name === "buy_project",
    ) as { function?: { parameters?: { properties?: { id?: { enum?: string[] } } } } };
    expect(buy.function?.parameters?.properties?.id?.enum).toContain("projectBribe");
  });
  it("only exposes enabled action and probe tools without duplicates", () => {
    const s = { ...snap, actions: [
      { id: "make_clips", label: "Make", enabled: true },
      { id: "raise_probe_stat:speed", label: "Speed", enabled: true },
      { id: "lower_probe_stat:nav", label: "Nav", enabled: false },
    ], strategyPicker: 10 };
    const names = h.tools(s).map((t) => (t as { function?: { name?: string } }).function?.name);
    expect(names.filter((n) => n === "make_clips")).toHaveLength(1);
    expect(names).toContain("raise_probe_speed");
    expect(names).not.toContain("lower_probe_nav");
    expect(names).toContain("pick_strat");
    expect(h.tools({ ...s, actions: s.actions.map((a) => a.id === "make_clips" ? { ...a, enabled: false } : a) })
      .map((t) => (t as { function?: { name?: string } }).function?.name)).not.toContain("make_clips");
  });
  it("offers pick_strat whenever the picker element exists", () => {
    const names = (s: ReturnType<typeof snapFixture>) =>
      h.tools(s).map((t) => (t as { function?: { name?: string } }).function?.name);
    // default fixture has strategyPicker=10 (placeholder), which still counts
    expect(names(snap)).toContain("pick_strat");
    expect(names({ ...snap, strategyPicker: -1 })).not.toContain("pick_strat");
  });
});

describe("tools harness parse", () => {
  it("maps make_clips envelope with args string", () => {
    const r = h.parse('{"name":"make_clips","args":"{\\"n\\":2}"}');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.action).toEqual({ type: "make_clips", n: 2 });
  });
  it("maps probe stat envelope to raise_probe_stat", () => {
    const r = h.parse('{"name":"raise_probe_speed","args":"{}"}');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.action).toEqual({ type: "raise_probe_stat", stat: "speed" });
  });
});

describe("tools harness batch quantities", () => {
  const batch = {
    ...snap,
    actions: [
      { id: "make_harvester", label: "Harvester Drone", enabled: true, quantities: [1, 10, 100] },
      { id: "make_factory", label: "Factory", enabled: true },
    ],
  };
  it("gives batch tools an n enum limited to clickable quantities; make_factory has none", () => {
    const specs = h.tools(batch) as Array<{ function: { name: string; parameters: { properties: Record<string, { enum?: number[] }> } } }>;
    const harv = specs.find((t) => t.function.name === "make_harvester")!;
    expect(harv.function.parameters.properties.n?.enum).toEqual([1, 10, 100]);
    const fac = specs.find((t) => t.function.name === "make_factory")!;
    expect(fac.function.parameters.properties.n).toBeUndefined();
  });
  it("parses n from tool args and keeps the default", () => {
    const r = h.parse(JSON.stringify({ name: "make_harvester", args: '{"n":100}' }));
    expect(r.ok && r.action).toEqual({ type: "make_harvester", n: 100 });
    const d = h.parse(JSON.stringify({ name: "make_harvester", args: "{}" }));
    expect(d.ok && d.action).toEqual({ type: "make_harvester" });
    expect(h.parse(JSON.stringify({ name: "make_harvester", args: '{"n":5}' })).ok).toBe(false);
  });
  it("mentions batch quantities in the system prompt", () => {
    expect(h.systemPrompt()).toContain("make_harvester");
  });
});

describe("tools harness wait", () => {
  it("parses an optional integer wait for any tool", () => {
    expect(h.parse('{"name":"make_clips","args":"{\\"n\\":2,\\"wait\\":4000}"}')).toEqual({ ok: true, action: { type: "make_clips", n: 2 }, waitTicks: 4000 });
    expect(h.parse('{"name":"raise_probe_speed","args":"{\\"wait\\":700}"}')).toEqual({ ok: true, action: { type: "raise_probe_stat", stat: "speed" }, waitTicks: 700 });
    expect(h.parse('{"name":"noop","args":"{}"}')).toEqual({ ok: true, action: { type: "noop" } });
    expect(h.parse('{"name":"noop","args":"{\\"wait\\":\\"x\\"}"}').ok).toBe(false);
  });
  it("offers wait on every tool and shows the budget", () => {
    for (const t of h.tools!(snap) as Array<{ function: { parameters: { properties: Record<string, unknown> } } }>) {
      expect(t.function.parameters.properties.wait).toBeDefined();
    }
    expect(h.render(snap, null, { decisionsUsed: 0, decisionsLeft: 400, ticksUsed: 0, ticksLeft: 3_000_000 })).toContain("Decisions: 0 used, 400 left | Game ticks: 0 used, 3,000,000 left");
  });
});
