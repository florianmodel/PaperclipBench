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
});
