import { createHash } from "node:crypto";
import { z } from "zod";

export const PROBE_STATS = ["speed", "nav", "rep", "haz", "fac", "harv", "wire", "combat"] as const;
export type ProbeStat = (typeof PROBE_STATS)[number];

const num = z.number().finite();

export const AvailableActionSchema = z.object({
  id: z.string(),
  label: z.string(),
  enabled: z.boolean(),
  // Batch build actions only: the n values whose button is clickable right
  // now. Not part of hashSnapshot (see below), so older logs still replay.
  quantities: z.array(z.number().int().positive()).optional(),
});
export type AvailableAction = z.infer<typeof AvailableActionSchema>;

export const ProjectObsSchema = z.object({
  id: z.string(),
  title: z.string(),
  tag: z.string(),
  affordable: z.boolean(),
  purchased: z.boolean(),
});
export type ProjectObs = z.infer<typeof ProjectObsSchema>;

export const SnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  ticks: num,
  clips: num, totalClips: num, unsoldClips: num, clipsSold: num,
  funds: num, margin: num, wire: num, wireCost: num,
  ops: num, processors: num, memory: num, creativity: num,
  trust: num, nextTrust: num, maxTrust: num, yomi: num, honor: num,
  // Numeric value of #stratPicker: 10 = "Pick a Strat" placeholder (never
  // chosen), 0..9 = a strategy slot is selected, -1 = element absent.
  strategyPicker: num,
  // 1 when the auto-tournament loop (main-loop driven, ops-funded) is on.
  autoTourneyStatus: num,
  // Investment engine: total portfolio value (bankroll + stock positions)
  // and the current Goodwill bribe tier price in dollars.
  portTotal: num,
  bribeTier: num,
  flags: z.object({ humanFlag: num, spaceFlag: num, battleFlag: num, swarmStatus: num }),
  matter: z.object({ available: num, acquired: num }),
  buildings: z.object({
    clipmakerLevel: num, megaClipperLevel: num, factoryLevel: num,
    harvesterLevel: num, wireDroneLevel: num, farmLevel: num, batteryLevel: num,
  }),
  probes: z.object({
    count: num, lostHazards: num, lostDrift: num, lostCombat: num,
    speed: num, nav: num, rep: num, haz: num, fac: num, harv: num, wire: num, combat: num,
    probeTrust: num, probeTrustUsed: num,
  }),
  exploredPct: num,
  purchasedProjectCount: num.default(0),
  projects: z.array(ProjectObsSchema),
  actions: z.array(AvailableActionSchema),
});
export type Snapshot = z.infer<typeof SnapshotSchema>;

const ProbeStatSchema = z.enum(PROBE_STATS);

export const ActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("make_clips"), n: z.number().int().min(1) }),
  z.object({ type: z.literal("raise_price"), n: z.number().int().min(1).max(500).optional() }),
  z.object({ type: z.literal("lower_price"), n: z.number().int().min(1).max(500).optional() }),
  z.object({ type: z.literal("buy_wire") }),
  z.object({ type: z.literal("toggle_wirebuyer") }),
  z.object({ type: z.literal("buy_autoclipper") }),
  z.object({ type: z.literal("buy_megaclipper") }),
  z.object({ type: z.literal("buy_ads") }),
  z.object({ type: z.literal("add_processor") }),
  z.object({ type: z.literal("add_memory") }),
  z.object({ type: z.literal("upgrade_invest_engine") }),
  z.object({ type: z.literal("buy_project"), id: z.string() }),
  z.object({ type: z.literal("make_harvester"), n: z.union([z.literal(1), z.literal(10), z.literal(100), z.literal(1000)]).optional() }),
  z.object({ type: z.literal("make_wire_drone"), n: z.union([z.literal(1), z.literal(10), z.literal(100), z.literal(1000)]).optional() }),
  z.object({ type: z.literal("make_factory") }),
  z.object({ type: z.literal("make_farm"), n: z.union([z.literal(1), z.literal(10), z.literal(100)]).optional() }),
  z.object({ type: z.literal("make_battery"), n: z.union([z.literal(1), z.literal(10), z.literal(100)]).optional() }),
  z.object({ type: z.literal("launch_probe") }),
  z.object({ type: z.literal("raise_probe_stat"), stat: ProbeStatSchema }),
  z.object({ type: z.literal("lower_probe_stat"), stat: ProbeStatSchema }),
  z.object({ type: z.literal("increase_max_trust") }),
  z.object({ type: z.literal("increase_probe_trust") }),
  z.object({ type: z.literal("new_tourney") }),
  z.object({ type: z.literal("run_tourney") }),
  z.object({ type: z.literal("toggle_auto_tourney") }),
  z.object({ type: z.literal("invest_deposit") }),
  z.object({ type: z.literal("invest_withdraw") }),
  z.object({ type: z.literal("pick_strat"), strat: z.number().int().min(0).max(9) }),
  z.object({ type: z.literal("noop") }),
]);
export type Action = z.infer<typeof ActionSchema>;

export function stageOf(s: Snapshot): 1 | 2 | 3 {
  if (s.flags.spaceFlag === 1) return 3;
  if (s.flags.humanFlag === 0) return 2;
  return 1;
}

/**
 * Canonical fingerprint of a snapshot (sha256 hex of its JSON). Logged at
 * every decision so a replay can prove it reached the identical game state.
 */
export function hashSnapshot(s: Snapshot): string {
  // `quantities` is derived display data added after logs existed; leaving it
  // out keeps the hash of every earlier snapshot unchanged.
  const canonical = { ...s, actions: s.actions.map(({ quantities: _q, ...a }) => a) };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}
