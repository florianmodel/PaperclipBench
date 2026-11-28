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
      funds: 10,
      unsoldClips: 100,
      buildings: { clipmakerLevel: 0, factoryLevel: 0 },
      probes: { count: 0 },
      trust: 5,
    };
    const t = { ...s, funds: 10, unsoldClips: 100 };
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

  it("differs when non-building progression changes", () => {
    const s = {
      funds: 10, unsoldClips: 0, buildings: { clipmakerLevel: 0 },
      probes: { count: 0 }, trust: 5, ops: 1, creativity: 2,
      matter: { available: 0, acquired: 0 }, exploredPct: 0,
    };
    expect(snapshotStateKey(s)).not.toBe(snapshotStateKey({ ...s, ops: 2 }));
    expect(snapshotStateKey(s)).not.toBe(snapshotStateKey({ ...s, creativity: 3 }));
    expect(snapshotStateKey(s)).not.toBe(
      snapshotStateKey({ ...s, matter: { available: 1, acquired: 0 } }),
    );
    expect(snapshotStateKey(s)).not.toBe(snapshotStateKey({ ...s, exploredPct: 1 }));
  });
});

import { TickStuckDetector } from "../src/earlystop.js";

describe("TickStuckDetector", () => {
  it("trips only after the key is unchanged for the whole tick window", () => {
    const d = new TickStuckDetector(100);
    expect(d.push("a", 0)).toBe(false);
    expect(d.push("a", 99)).toBe(false);
    expect(d.push("a", 100)).toBe(true);
  });
  it("resets the window when the key changes", () => {
    const d = new TickStuckDetector(100);
    d.push("a", 0);
    expect(d.push("b", 90)).toBe(false);
    expect(d.push("b", 189)).toBe(false);
    expect(d.push("b", 190)).toBe(true);
  });
});
