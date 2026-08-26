import { describe, it, expect } from "vitest";
import { snapshotStateKey, StuckDetector } from "../src/earlystop.js";

describe("StuckDetector", () => {
  it("does not trip before the window of identical keys", () => {
    const d = new StuckDetector(3);
    expect(d.push("a")).toBe(false);
    expect(d.push("a")).toBe(false);
    expect(d.count).toBe(2);
    expect(d.stuck).toBe(false);
  });

  it("trips after the window of identical keys", () => {
    const d = new StuckDetector(3);
    d.push("a");
    d.push("a");
    expect(d.push("a")).toBe(true);
    expect(d.stuck).toBe(true);
  });

  it("resets the count when the key changes", () => {
    const d = new StuckDetector(3);
    d.push("a");
    d.push("a");
    expect(d.push("b")).toBe(false);
    expect(d.count).toBe(1);
    expect(d.lastKey).toBe("b");
    d.push("b");
    expect(d.push("b")).toBe(true);
  });
});

describe("snapshotStateKey", () => {
  it("is stable across equal rounded states", () => {
    const s = {
      funds: 10.4,
      unsoldClips: 99.6,
      buildings: { clipmakerLevel: 0, factoryLevel: 0 },
      probes: { count: 0 },
      trust: 5,
    };
    const t = { ...s, funds: 10.2, unsoldClips: 100.4 };
    expect(snapshotStateKey(s)).toBe(snapshotStateKey(t));
  });

  it("differs when meaningful state changes", () => {
    const s = {
      funds: 10,
      unsoldClips: 0,
      buildings: { clipmakerLevel: 0 },
      probes: { count: 0 },
      trust: 5,
    };
    expect(snapshotStateKey(s)).not.toBe(snapshotStateKey({ ...s, trust: 6 }));
    expect(snapshotStateKey(s)).not.toBe(snapshotStateKey({ ...s, probes: { count: 1 } }));
    expect(snapshotStateKey(s)).not.toBe(
      snapshotStateKey({ ...s, buildings: { clipmakerLevel: 1 } }),
    );
  });
});
