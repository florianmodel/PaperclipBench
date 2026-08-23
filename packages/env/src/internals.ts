export interface DomMapping {
  selector: string;
  sampleAction: Record<string, unknown> & { type: string };
}
const btn = (fn: string): string => `button[onclick^="${fn}"]`;

export const MAKE_CLIPS_EVAL = "clipClick";

export const ACTION_TO_DOM: Record<string, DomMapping> = {
  buy_wire: { selector: btn("buyWire"), sampleAction: { type: "buy_wire" } },
  toggle_wirebuyer: { selector: btn("toggleWireBuyer"), sampleAction: { type: "toggle_wirebuyer" } },
  buy_autoclipper: { selector: btn("makeClipper"), sampleAction: { type: "buy_autoclipper" } },
  buy_megaclipper: { selector: btn("makeMegaClipper"), sampleAction: { type: "buy_megaclipper" } },
  buy_ads: { selector: btn("buyAds"), sampleAction: { type: "buy_ads" } },
  add_processor: { selector: btn("addProc"), sampleAction: { type: "add_processor" } },
  add_memory: { selector: btn("addMem"), sampleAction: { type: "add_memory" } },
  upgrade_invest_engine: { selector: btn("investUpgrade"), sampleAction: { type: "upgrade_invest_engine" } },
  make_harvester: { selector: btn("makeHarvester"), sampleAction: { type: "make_harvester" } },
  make_wire_drone: { selector: btn("makeWireDrone"), sampleAction: { type: "make_wire_drone" } },
  make_factory: { selector: btn("makeFactory"), sampleAction: { type: "make_factory" } },
  make_farm: { selector: btn("makeFarm"), sampleAction: { type: "make_farm" } },
  make_battery: { selector: btn("makeBattery"), sampleAction: { type: "make_battery" } },
  launch_probe: { selector: btn("makeProbe"), sampleAction: { type: "launch_probe" } },
  increase_max_trust: { selector: btn("increaseMaxTrust"), sampleAction: { type: "increase_max_trust" } },
  increase_probe_trust: { selector: btn("increaseProbeTrust"), sampleAction: { type: "increase_probe_trust" } },
  new_tourney: { selector: btn("newTourney"), sampleAction: { type: "new_tourney" } },
  run_tourney: { selector: btn("runTourney"), sampleAction: { type: "run_tourney" } },
};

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
  for (const [id, m] of Object.entries(ACTION_TO_DOM)) {
    if (m.selector.includes(`"${fn}"`)) return id;
  }
  return "";
}

export const SAVE_KEYS = [
  "saveGame", "saveProjectsUses", "saveProjectsFlags", "saveProjectsActive", "saveStratsActive",
];
