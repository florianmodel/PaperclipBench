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
