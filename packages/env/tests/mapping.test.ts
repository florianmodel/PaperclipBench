import { describe, it, expect } from "vitest";
import { SnapshotSchema, ActionSchema, stageOf, type Snapshot } from "../src/schema.js";
import { ACTION_TO_DOM, PROBE_STAT_BUTTONS, domToActionId } from "../src/internals.js";

const snap: Snapshot = {
  schemaVersion: 1,
  ticks: 1234,
  clips: 10, totalClips: 10, unsoldClips: 4, clipsSold: 6,
  funds: 12.5, margin: 0.25, wire: 990, wireCost: 20,
  ops: 1000, processors: 1, memory: 1, creativity: 0,
  trust: 2, nextTrust: 3000, maxTrust: 20, yomi: 0, honor: 0,
  flags: { humanFlag: 1, spaceFlag: 0, battleFlag: 0, swarmStatus: 7 },
  matter: { available: 6e27, acquired: 0 },
  buildings: { clipmakerLevel: 1, megaClipperLevel: 0, factoryLevel: 0, harvesterLevel: 0, wireDroneLevel: 0, farmLevel: 0, batteryLevel: 0 },
  probes: { count: 0, lostHazards: 0, lostDrift: 0, lostCombat: 0, speed: 1, nav: 1, rep: 1, haz: 1, fac: 1, harv: 1, wire: 1, combat: 1, probeTrust: 0, probeTrustUsed: 0 },
  exploredPct: 0,
  projects: [{ id: "projectButton1", title: "Improved AutoClippers", tag: "(750 ops)", affordable: false, purchased: false }],
  actions: [{ id: "make_clips", label: "Make Paperclip", enabled: true }],
};
describe("schema", () => {
  it("round-trips a snapshot", () => {
    const parsed = SnapshotSchema.parse(JSON.parse(JSON.stringify(snap)));
    expect(parsed.ticks).toBe(1234);
  });
  it("rejects unknown action types", () => {
    expect(ActionSchema.safeParse({ type: "nuke_everything" }).success).toBe(false);
  });
  it("classifies stages from flags", () => {
    expect(stageOf(snap)).toBe(1);
    expect(stageOf({ ...snap, flags: { humanFlag: 0, spaceFlag: 0, battleFlag: 0, swarmStatus: 7 } })).toBe(2);
    expect(stageOf({ ...snap, flags: { humanFlag: 0, spaceFlag: 1, battleFlag: 0, swarmStatus: 7 } })).toBe(3);
  });
});
describe("internals mapping", () => {
  it("maps every non-price action to a DOM mapping", () => {
    for (const a of [
      "buy_wire","toggle_wirebuyer","buy_autoclipper","buy_megaclipper","buy_ads",
      "add_processor","add_memory","upgrade_invest_engine","make_harvester","make_wire_drone",
      "make_factory","make_farm","make_battery","launch_probe","increase_max_trust",
      "increase_probe_trust","new_tourney","run_tourney",
    ]) expect(ACTION_TO_DOM[a]).toBeTruthy();
  });
  it("every mapped sample action parses as an Action", () => {
    for (const m of Object.values(ACTION_TO_DOM)) {
      expect(ActionSchema.safeParse(m.sampleAction).success).toBe(true);
    }
  });
  it("maps probe stat handlers to compound ids", () => {
    expect(domToActionId("raiseProbeSpeed(1)")).toBe("raise_probe_stat:speed");
    expect(domToActionId("lowerProbeCombat(1)")).toBe("lower_probe_stat:combat");
  });
  it("probe stat buttons round-trip through domToActionId both directions", () => {
    for (const [stat, pair] of Object.entries(PROBE_STAT_BUTTONS)) {
      const raiseFn = pair.raise.match(/onclick\^="([a-zA-Z]+)\("/)?.[1];
      const lowerFn = pair.lower.match(/onclick\^="([a-zA-Z]+)\("/)?.[1];
      if (!raiseFn || !lowerFn) throw new Error(`no handler fn in selectors for ${stat}`);
      expect(domToActionId(`${raiseFn}(1)`)).toBe(`raise_probe_stat:${stat}`);
      expect(domToActionId(`${lowerFn}(1)`)).toBe(`lower_probe_stat:${stat}`);
    }
  });
  it("selectors are anchored to the open paren and cannot over-match", () => {
    const buyWire = ACTION_TO_DOM["buy_wire"];
    if (!buyWire) throw new Error("buy_wire mapping missing");
    expect(buyWire.selector).toBe('button[onclick^="buyWire("]');
    expect(domToActionId("buyWireExt(1)")).toBe("");
  });
  it("maps core handlers", () => {
    expect(domToActionId("buyWire(1000)")).toBe("buy_wire");
    expect(domToActionId("makeClipper(1)")).toBe("buy_autoclipper");
    expect(domToActionId("toggleWireBuyer()")).toBe("toggle_wirebuyer");
    expect(domToActionId("clipClick(1)")).toBe("make_clips");
    expect(domToActionId("raisePrice()")).toBe("raise_price");
    expect(domToActionId("lowerPrice()")).toBe("lower_price");
  });
  it("unknown or cheat handlers map to empty string", () => {
    expect(domToActionId("cheatMoney(9999)")).toBe("");
    expect(domToActionId("reset()")).toBe("");
    expect(domToActionId("")).toBe("");
  });
});
