import type { Action, Snapshot } from "@pb/env";

export function scriptedDecision(s: Snapshot): Action {
  const can = (id: string) => s.actions.some((a) => a.enabled && a.id === id);

  if (s.flags.spaceFlag === 1) {
    if (s.probes.count < 1) return can("launch_probe") ? { type: "launch_probe" } : { type: "noop" };
    if (can("increase_max_trust")) return { type: "increase_max_trust" };
    if (can("increase_probe_trust")) return { type: "increase_probe_trust" };
    for (const stat of ["speed", "nav", "haz"] as const) {
      const id = `raise_probe_stat:${stat}`;
      if (s.actions.some((a) => a.enabled && a.id === id)) {
        return { type: "raise_probe_stat", stat };
      }
    }
    return { type: "noop" };
  }
  if (s.flags.humanFlag === 0) {
    if (can("make_harvester") && s.matter.available > 0) return { type: "make_harvester" };
    if (can("make_wire_drone") && s.buildings.harvesterLevel > 0) return { type: "make_wire_drone" };
    if (can("make_factory") && s.buildings.wireDroneLevel > 0) return { type: "make_factory" };
    if (can("add_processor")) return { type: "add_processor" };
    if (can("add_memory")) return { type: "add_memory" };
    return { type: "noop" };
  }

  // ---- Stage 1 ----

  // 1. Projects are one-time multipliers/unlocks (incl. end-game goodwill
  //    bribes); unspent ops are wasted capacity. Their triggers gate them to
  //    sensible moments, so always cash in whichever is affordable first.
  const project = s.projects.find((p) => p.affordable && !p.purchased);
  if (project) return { type: "buy_project", id: project.id };

  // 2. Trust-budgeted self-improvement. Before Creativity unlocks (project3
  //    triggers only when operations reach the memory ceiling EXACTLY), keep
  //    memory tiny so saturation happens fast, and spend everything else on
  //    processors. Afterwards, expand memory only when a visible unpurchased
  //    project demands more ops capacity than current - minimally, and ahead
  //    of processors, since stalled op capacity deadlocks whole chains (e.g.
  //    MegaClippers at 12k ops).
  const creativityUnlocked = s.creativity > 0;
  let memExpandTo = Infinity;
  for (const p of s.projects) {
    if (p.purchased) continue;
    const m = p.tag.match(/([\d,]+)\s*ops/);
    if (!m?.[1]) continue;
    const cost = Number(m[1].replace(/,/g, ""));
    if (cost > s.memory * 1000) {
      memExpandTo = Math.min(memExpandTo, Math.ceil(cost / 1000));
    }
  }
  if (s.trust > s.processors + s.memory + 1) {
    const budget = s.trust - 1;
    if (!creativityUnlocked) {
      if (can("add_processor")) return { type: "add_processor" };
    } else {
      const wantMemory =
        memExpandTo === Infinity ? s.memory : Math.min(Math.max(s.memory, memExpandTo), budget - 4);
      if (wantMemory > s.memory && can("add_memory")) return { type: "add_memory" };
      const wantProcessors = Math.max(4, Math.min(60, budget - s.memory));
      if (s.processors < wantProcessors && can("add_processor")) return { type: "add_processor" };
    }
  }

  // 3. Price seeks the edge of drain capacity: cut while a backlog exists
  //    (demand scales ~ m^-1.15, and sold throughput is what milestones
  //    count); allow only mild recovery, and only when there is truly
  //    nothing left to sell - otherwise price nudges starve hardware.
  const backlog = s.unsoldClips > 2500;
  if (backlog && s.margin > 0.03 && can("lower_price")) return { type: "lower_price" };
  if (!backlog && s.wire === 0 && s.unsoldClips < 500 && s.margin < 0.10 && can("raise_price")) {
    return { type: "raise_price" };
  }

  // 4. Rush AutoClippers to 75 - that unlocks MegaClippers (project22
  //    trigger), the only passive engine that outgrows manual wire dumps.
  if (
    s.buildings.clipmakerLevel < 75 && can("buy_autoclipper") &&
    s.funds >= s.wireCost * 2
  ) {
    return { type: "buy_autoclipper" };
  }

  // 5. Wire cycle - the income engine: a spool converts into 1000+ clips which
  //    sell back above cost (floor $.03 > $.02 wire cost per clip), so keep
  //    one flowing whenever stock runs low, then dump stockpiled wire into
  //    clips (milestones credit production immediately, backlog drains over
  //    time).
  if (can("buy_wire") && s.wire < 1000 && s.funds >= s.wireCost) return { type: "buy_wire" };
  if (s.wire >= 500 && s.unsoldClips < 30_000) {
    return { type: "make_clips", n: Math.max(1, Math.floor(Math.min(s.wire, 50_000))) };
  }

  // 6. Demand multipliers compound everything downstream; ad costs double per
  //    level, so purchases naturally space out as income grows.
  if (can("buy_ads") && s.funds >= 120) return { type: "buy_ads" };

  // 7. MegaClippers dominate passive production once unlocked - each one
  //    outproduces hundreds of autoclippers, so buy unconditionally when
  //    cash allows.
  if (can("buy_megaclipper") && s.funds >= s.wireCost * 3) return { type: "buy_megaclipper" };

  return { type: "noop" };
}
