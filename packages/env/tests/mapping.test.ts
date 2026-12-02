import { describe, it, expect } from "vitest";
import vm from "node:vm";
import { SnapshotSchema, ActionSchema, hashSnapshot, stageOf, type Snapshot } from "../src/schema.js";
import { ACTION_TO_DOM, BATCH_QUANTITIES, batchQuantityOf, batchSelector, isBatchAction, PROBE_STAT_BUTTONS, SAVE_KEYS, domToActionId } from "../src/internals.js";
import { buildSeededRandomPatch, createSeededRandom } from "../src/random.js";
import { snapFixture } from "./snapfixture.js";

const snap: Snapshot = snapFixture;
describe("schema", () => {
  it("round-trips a snapshot", () => {
    const parsed = SnapshotSchema.parse(JSON.parse(JSON.stringify(snap)));
    expect(parsed.ticks).toBe(1234);
  });
  it("rejects unknown action types", () => {
    expect(ActionSchema.safeParse({ type: "nuke_everything" }).success).toBe(false);
  });
  it("accepts pick_strat with a valid strategy index", () => {
    expect(ActionSchema.safeParse({ type: "pick_strat", strat: 0 }).success).toBe(true);
    expect(ActionSchema.safeParse({ type: "pick_strat", strat: 9 }).success).toBe(true);
  });
  it("rejects pick_strat with out-of-range or non-integer strategy index", () => {
    expect(ActionSchema.safeParse({ type: "pick_strat", strat: 10 }).success).toBe(false);
    expect(ActionSchema.safeParse({ type: "pick_strat", strat: -1 }).success).toBe(false);
    expect(ActionSchema.safeParse({ type: "pick_strat", strat: 1.5 }).success).toBe(false);
    expect(ActionSchema.safeParse({ type: "pick_strat" }).success).toBe(false);
  });
  it("accepts investment engine actions and strips unknown extras", () => {
    expect(ActionSchema.safeParse({ type: "invest_deposit" }).success).toBe(true);
    expect(ActionSchema.safeParse({ type: "invest_withdraw" }).success).toBe(true);
    const stripped = ActionSchema.safeParse({ type: "invest_deposit", amount: 5 });
    expect(stripped.success).toBe(true);
    if (stripped.success) expect("amount" in stripped.data).toBe(false);
  });
  it("classifies stages from flags", () => {
    expect(stageOf(snap)).toBe(1);
    expect(stageOf({ ...snap, flags: { humanFlag: 0, spaceFlag: 0, battleFlag: 0, swarmStatus: 7 } })).toBe(2);
    expect(stageOf({ ...snap, flags: { humanFlag: 0, spaceFlag: 1, battleFlag: 0, swarmStatus: 7 } })).toBe(3);
  });
});
describe("internals mapping", () => {
  it("covers all stage save slots and prestige", () => {
    expect(SAVE_KEYS).toEqual(expect.arrayContaining(["savePrestige", "saveGame", "saveGame1", "saveGame2", "saveProjectsUses2", "saveStratsActive2"]));
  });
  it("seeded random is repeatable and seed-sensitive", () => {
    const a = createSeededRandom(7); const b = createSeededRandom(7); const c = createSeededRandom(8);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    expect(a()).not.toBe(c());
  });
  it("browser random patch produces the same sequence as the tested generator", () => {
    const math = Object.create(Math) as Math;
    vm.runInNewContext(buildSeededRandomPatch(7), { Math: math });
    const expected = createSeededRandom(7);
    expect([math.random(), math.random(), math.random()]).toEqual([
      expected(), expected(), expected(),
    ]);
  });
  it("maps every non-price action to a DOM mapping", () => {
    for (const a of [
      "buy_wire","toggle_wirebuyer","buy_autoclipper","buy_megaclipper","buy_ads",
      "add_processor","add_memory","upgrade_invest_engine","make_harvester","make_wire_drone",
      "make_factory","make_farm","make_battery","launch_probe","increase_max_trust",
      "increase_probe_trust","new_tourney","run_tourney","invest_deposit","invest_withdraw",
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
    expect(domToActionId("investDeposit()")).toBe("invest_deposit");
    expect(domToActionId("investWithdraw()")).toBe("invest_withdraw");
  });
  it("unknown or cheat handlers map to empty string", () => {
    expect(domToActionId("cheatMoney(9999)")).toBe("");
    expect(domToActionId("reset()")).toBe("");
    expect(domToActionId("")).toBe("");
  });
});

describe("batch build quantities", () => {
  it("accepts exactly the game's buttons and defaults to none (x1)", () => {
    for (const [type, qs] of Object.entries(BATCH_QUANTITIES)) {
      expect(ActionSchema.safeParse({ type }).success).toBe(true);
      for (const n of qs) expect(ActionSchema.safeParse({ type, n }).success, `${type} ${n}`).toBe(true);
    }
    expect(ActionSchema.safeParse({ type: "make_farm", n: 1000 }).success).toBe(false);
    expect(ActionSchema.safeParse({ type: "make_battery", n: 1000 }).success).toBe(false);
    for (const bad of [0, 2, 5, 50, 10000, -10, 1.5, "10"]) {
      expect(ActionSchema.safeParse({ type: "make_harvester", n: bad }).success, String(bad)).toBe(false);
    }
  });
  it("leaves make_factory without a quantity", () => {
    expect(isBatchAction("make_factory")).toBe(false);
    const r = ActionSchema.safeParse({ type: "make_factory", n: 10 });
    expect(r.success).toBe(true);
    if (r.success) expect("n" in r.data).toBe(false);
  });
  it("builds the exact selector for each n", () => {
    expect(batchSelector("make_harvester", 100)).toBe('button[onclick="makeHarvester(100)"]');
    expect(batchSelector("make_wire_drone", 1000)).toBe('button[onclick="makeWireDrone(1000)"]');
    expect(batchSelector("make_farm", 10)).toBe('button[onclick="makeFarm(10)"]');
    expect(batchSelector("make_battery", 1)).toBe('button[onclick="makeBattery(1)"]');
    expect(batchSelector("make_harvester", 1)).not.toContain("^=");
  });
  it("reads the quantity back from an onclick attribute", () => {
    expect(batchQuantityOf("makeHarvester(100)")).toBe(100);
    expect(batchQuantityOf("makeFarm(1)")).toBe(1);
    expect(batchQuantityOf("clipClick(1)x")).toBeUndefined();
    expect(domToActionId("makeBattery(10)")).toBe("make_battery");
  });
  it("hashSnapshot ignores action quantities so earlier logs still replay", () => {
    const base = { ...snap, actions: [{ id: "make_harvester", label: "Harvester", enabled: true }] };
    const withQ = { ...snap, actions: [{ id: "make_harvester", label: "Harvester", enabled: true, quantities: [1, 10] }] };
    expect(hashSnapshot(withQ)).toBe(hashSnapshot(base));
  });
});
