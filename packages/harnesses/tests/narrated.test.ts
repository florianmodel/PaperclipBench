import { describe, it, expect } from "vitest";
import { NarratedHarness } from "../src/narrated.js";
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
  it("rejects garbage without any action token", () => {
    const r = h.parse("hello world");
    expect(r.ok).toBe(false);
  });
});
