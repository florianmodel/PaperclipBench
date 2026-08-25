import { describe, it, expect } from "vitest";
import { compactSnapshot, fmt } from "../src/shared.js";
import type { Snapshot } from "@pb/env";
import { snapFixture } from "./fixture.js";

function snapWithProjects(projects: Snapshot["projects"]): Snapshot {
  return { ...snapFixture(), projects };
}

describe("fmt", () => {
  it("uses plain formatting for mid-range numbers", () => {
    expect(fmt(1234)).toBe("1,234");
    expect(fmt(0)).toBe("0");
    expect(fmt(12.5)).toBe("12.5");
  });
  it("switches to exponential at extremes", () => {
    expect(fmt(2e7)).toMatch(/e\+7/);
    expect(fmt(5e-4)).toMatch(/e-4/);
  });
});

describe("compactSnapshot", () => {
  it("puts affordable projects first with stable id tiebreak", () => {
    const snap = snapWithProjects([
      { id: "p3", title: "C", tag: "", affordable: false, purchased: false },
      { id: "p1", title: "A", tag: "", affordable: true, purchased: false },
      { id: "p2", title: "B", tag: "", affordable: true, purchased: false },
    ]);
    expect(compactSnapshot(snap).map((p) => p.id)).toEqual(["p1", "p2", "p3"]);
  });
  it("caps output at maxProjects", () => {
    const snap = snapWithProjects(
      Array.from({ length: 30 }, (_, i) => ({
        id: `p${i}`,
        title: `t${i}`,
        tag: "",
        affordable: false,
        purchased: false,
      })),
    );
    expect(compactSnapshot(snap, 15)).toHaveLength(15);
  });
});
