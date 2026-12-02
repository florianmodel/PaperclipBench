export interface DomMapping {
  fn: string;
  selector: string;
  sampleAction: Record<string, unknown> & { type: string };
}
const btn = (fn: string): string => `button[onclick^="${fn}("]`;
const map = (id: string, fn: string): DomMapping => ({ fn, selector: btn(fn), sampleAction: { type: id } });

export const MAKE_CLIPS_EVAL = "clipClick";
// Upstream game revision installed by setup:game. Keep this in the execution
// identity so a refreshed mirror cannot reuse old results.
export const GAME_REVISION = "d1e9177d02f7460363ebc7d28fe133228db18ed5";

/**
 * Batch build actions: the quantities are exactly the game's buttons
 * (makeHarvester(1|10|100|1000), makeFarm(1|10|100), ...). make_factory has
 * no batch button and is deliberately absent.
 */
export const BATCH_QUANTITIES = {
  make_harvester: [1, 10, 100, 1000],
  make_wire_drone: [1, 10, 100, 1000],
  make_farm: [1, 10, 100],
  make_battery: [1, 10, 100],
} as const satisfies Record<string, readonly number[]>;
export type BatchActionType = keyof typeof BATCH_QUANTITIES;

export function isBatchAction(type: string): type is BatchActionType {
  return Object.prototype.hasOwnProperty.call(BATCH_QUANTITIES, type);
}

/** Selector for the exact button of a batch action, e.g. `button[onclick="makeHarvester(100)"]`. */
export function batchSelector(type: BatchActionType, n: number): string {
  return `button[onclick="${ACTION_TO_DOM[type]!.fn}(${n})"]`;
}

/** Quantity encoded in a batch button's onclick (`makeHarvester(100)` -> 100), or undefined. */
export function batchQuantityOf(onclickAttr: string): number | undefined {
  const m = onclickAttr.match(/^[a-zA-Z]+\(\s*(\d+)\s*\)$/);
  return m ? Number(m[1]) : undefined;
}

export const STRAT_PICKER_SELECTOR = "#stratPicker";

export const ACTION_TO_DOM: Record<string, DomMapping> = {
  buy_wire: map("buy_wire", "buyWire"),
  toggle_wirebuyer: map("toggle_wirebuyer", "toggleWireBuyer"),
  buy_autoclipper: map("buy_autoclipper", "makeClipper"),
  buy_megaclipper: map("buy_megaclipper", "makeMegaClipper"),
  buy_ads: map("buy_ads", "buyAds"),
  add_processor: map("add_processor", "addProc"),
  add_memory: map("add_memory", "addMem"),
  upgrade_invest_engine: map("upgrade_invest_engine", "investUpgrade"),
  make_harvester: map("make_harvester", "makeHarvester"),
  make_wire_drone: map("make_wire_drone", "makeWireDrone"),
  make_factory: map("make_factory", "makeFactory"),
  make_farm: map("make_farm", "makeFarm"),
  make_battery: map("make_battery", "makeBattery"),
  launch_probe: map("launch_probe", "makeProbe"),
  increase_max_trust: map("increase_max_trust", "increaseMaxTrust"),
  increase_probe_trust: map("increase_probe_trust", "increaseProbeTrust"),
  new_tourney: map("new_tourney", "newTourney"),
  run_tourney: map("run_tourney", "runTourney"),
  toggle_auto_tourney: map("toggle_auto_tourney", "toggleAutoTourney"),
  invest_deposit: map("invest_deposit", "investDeposit"),
  invest_withdraw: map("invest_withdraw", "investWithdraw"),
};

const FN_TO_ACTION: Record<string, string> = {};
for (const [id, m] of Object.entries(ACTION_TO_DOM)) FN_TO_ACTION[m.fn] = id;

export const PRICE_BUTTONS = { raise: btn("raisePrice"), lower: btn("lowerPrice") };

export const PROBE_STAT_BUTTONS: Record<string, { raise: string; lower: string }> = {
  speed: { raise: btn("raiseProbeSpeed"), lower: btn("lowerProbeSpeed") },
  nav: { raise: btn("raiseProbeNav"), lower: btn("lowerProbeNav") },
  rep: { raise: btn("raiseProbeRep"), lower: btn("lowerProbeRep") },
  haz: { raise: btn("raiseProbeHaz"), lower: btn("lowerProbeHaz") },
  fac: { raise: btn("raiseProbeFac"), lower: btn("lowerProbeFac") },
  harv: { raise: btn("raiseProbeHarv"), lower: btn("lowerProbeHarv") },
  wire: { raise: btn("raiseProbeWire"), lower: btn("lowerProbeWire") },
  combat: { raise: btn("raiseProbeCombat"), lower: btn("lowerProbeCombat") },
};

const STAT_BY_FN: Record<string, string> = {};
for (const [stat, pair] of Object.entries(PROBE_STAT_BUTTONS)) {
  STAT_BY_FN[`raiseProbe${cap(stat)}`] = stat;
  STAT_BY_FN[`lowerProbe${cap(stat)}`] = stat;
}
function cap(s: string): string { return s.charAt(0).toUpperCase() + s.slice(1); }

export function domToActionId(onclickAttr: string): string {
  const fn = (onclickAttr.match(/^([a-zA-Z]+)/) ?? [])[1] ?? "";
  if (fn === "clipClick") return "make_clips";
  if (fn === "raisePrice") return "raise_price";
  if (fn === "lowerPrice") return "lower_price";
  const stat = STAT_BY_FN[fn];
  if (stat) return `${fn.startsWith("raise") ? "raise" : "lower"}_probe_stat:${stat}`;
  return FN_TO_ACTION[fn] ?? "";
}

export const SAVE_KEYS = [
  "saveGame", "saveProjectsUses", "saveProjectsFlags", "saveProjectsActive", "saveStratsActive",
  "savePrestige",
  "saveGame1", "saveProjectsUses1", "saveProjectsFlags1", "saveProjectsActive1", "saveStratsActive1",
  "saveGame2", "saveProjectsUses2", "saveProjectsFlags2", "saveProjectsActive2", "saveStratsActive2",
];
