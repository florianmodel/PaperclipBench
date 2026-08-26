import { describe, expect, it } from "vitest";
import { MILESTONES, detectMilestones } from "../src/milestones.js";
import { snapFixture, withOverrides } from "./fixtures.js";

describe("MILESTONES weights", () => {
  it("sum to exactly 1000", () => {
    const total = Object.values(MILESTONES).reduce((a, b) => a + b, 0);
    expect(total).toBe(1000);
  });
  it("contains exactly the v1 key/weight table", () => {
    expect(MILESTONES).toEqual({
      first_clip: 5,
      auto_1: 15,
      projects_open: 30,
      stage2_enter: 100,
      stage2_complete: 150,
      probe_launched: 250,
      space_25: 100,
      space_50: 75,
      space_75: 75,
      endgame: 200,
    });
  });
});

describe("detectMilestones", () => {
  it("detects first_clip and auto_1 when crossing thresholds upward", () => {
    const base = snapFixture();
    const prev = withOverrides({ totalClips: 0, buildings: { ...base.buildings, clipmakerLevel: 0 } });
    const curr = withOverrides({ totalClips: 7, buildings: { ...base.buildings, clipmakerLevel: 2 } });
    expect(detectMilestones(prev, curr)).toEqual(["first_clip", "auto_1"]);
  });

  it("emits nothing when already past thresholds (no duplicates)", () => {
    const base = snapFixture();
    const s = withOverrides({
      totalClips: 500,
      projects: [{ id: "p1", title: "t", tag: "", affordable: true, purchased: true }],
      probes: { ...base.probes, count: 9 },
      exploredPct: 80,
    });
    expect(detectMilestones(s, s)).toEqual([]);
  });

  it("projects_open fires on first purchase only", () => {
    const prev = snapFixture();
    const curr = withOverrides({
      projects: [{ id: "p1", title: "t", tag: "", affordable: true, purchased: true }],
    });
    expect(detectMilestones(prev, curr)).toContain("projects_open");
  });
  it("projects_open uses durable purchase count when active list is empty", () => {
    const prev = withOverrides({ purchasedProjectCount: 0, projects: [] });
    const curr = withOverrides({ purchasedProjectCount: 1, projects: [] });
    expect(detectMilestones(prev, curr)).toContain("projects_open");
  });

  it("stage2_enter fires only on humanFlag flip 1 -> 0", () => {
    const before = snapFixture();
    const after = withOverrides({ flags: { ...before.flags, humanFlag: 0 } });
    expect(detectMilestones(before, after)).toContain("stage2_enter");
    expect(detectMilestones(after, before)).toEqual([]);
  });

  it("probe_launched fires on probe count 0 -> 3", () => {
    const base = snapFixture();
    const prev = withOverrides({ probes: { ...base.probes, count: 0 } });
    const curr = withOverrides({ probes: { ...base.probes, count: 3 } });
    expect(detectMilestones(prev, curr)).toEqual(["probe_launched"]);
  });

  it("space_25 and space_50 both fire on an exploredPct jump 10 -> 51", () => {
    const prev = withOverrides({ exploredPct: 10 });
    const curr = withOverrides({ exploredPct: 51 });
    expect(detectMilestones(prev, curr)).toEqual(["space_25", "space_50"]);
  });

  it("stage2_complete fires only on the full compound gate", () => {
    const prev = withOverrides({ flags: { humanFlag: 1, spaceFlag: 0, battleFlag: 0, swarmStatus: 7 }, matter: { available: 6e27, acquired: 0 } });
    const human = withOverrides({ flags: { humanFlag: 0, spaceFlag: 0, battleFlag: 0, swarmStatus: 7 }, matter: { available: 6e27, acquired: 5 } });
    const spaceOnly = withOverrides({ flags: { humanFlag: 0, spaceFlag: 1, battleFlag: 0, swarmStatus: 7 }, matter: { available: 6e27, acquired: 5 } });
    const full = withOverrides({ flags: { humanFlag: 0, spaceFlag: 1, battleFlag: 0, swarmStatus: 7 }, matter: { available: 0, acquired: 0 } });
    expect(detectMilestones(prev, human)).not.toContain("stage2_complete");
    expect(detectMilestones(prev, spaceOnly)).not.toContain("stage2_complete");
    expect(detectMilestones(human, full)).toContain("stage2_complete");
    expect(detectMilestones(full, full)).toEqual([]);
  });

  it("space_75 fires crossing 75 and never refires after regression", () => {
    const prev = withOverrides({ exploredPct: 70 });
    const curr = withOverrides({ exploredPct: 80 });
    expect(detectMilestones(prev, curr)).toEqual(["space_75"]);
    expect(detectMilestones(curr, curr)).toEqual([]);
  });

  it("endgame requires spaceFlag === 1 AND exploredPct >= 99.999", () => {
    const base = snapFixture();
    // Fully explored but still stage 1 (humanFlag=1): no endgame.
    const noSpace = withOverrides({ exploredPct: 100 });
    const preNoSpace = withOverrides({ exploredPct: 90 });
    expect(detectMilestones(preNoSpace, noSpace)).not.toContain("endgame");
    // In space and crossing the exploration threshold: endgame fires.
    const inSpace = withOverrides({ exploredPct: 100, flags: { ...base.flags, spaceFlag: 1 } });
    const preInSpace = withOverrides({ exploredPct: 99, flags: { ...base.flags, spaceFlag: 1 } });
    expect(detectMilestones(preInSpace, inSpace)).toContain("endgame");
    expect(detectMilestones(inSpace, inSpace)).not.toContain("endgame");
  });
});
