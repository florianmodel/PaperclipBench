import { describe, it, expect } from "vitest";
import { ToolsHarness } from "../src/tools.js";
import { snapFixture } from "./fixture.js";

const h = new ToolsHarness();
const snap = snapFixture();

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
