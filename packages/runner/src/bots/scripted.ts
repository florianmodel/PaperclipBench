import type { Action, Snapshot } from "@pb/env";

// Yomi budget: CEV(1000) + World Peace(5000) + Global Warming(1500) are the
// yomi-cost trust projects worth buying; beyond that tournaments stop paying.
const YOMI_TARGET = 8000;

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

  // Creativity/yomi critical path: everything here gates stage 2. While
  // creativity is still building, ALL other op-spending projects are deferred
  // - every stray purchase knocks operations off the memory ceiling and
  // creativity only accrues while ops sit exactly at saturation.
  const CHAIN = new Set([
    "projectButton3", "projectButton11", "projectButton12", "projectButton13",
    "projectButton14", "projectButton15", "projectButton17", "projectButton19",
    "projectButton20", "projectButton27", "projectButton28", "projectButton29",
    "projectButton30", "projectButton31", "projectButton34", "projectButton35",
    "projectButton40", "projectButton40b", "projectButton70",
  ]);

  // 1a. Chain projects are always cashed in the moment they are affordable.
  //     NOTE: presence in the snapshot is the only currency test - every
  //     purchase removes its project from the DOM, and the repeatable Goodwill
  //     bribe (projectButton40b) re-adds itself while carrying flag=1, so a
  //     "purchased" check here would skip the entire endgame ladder.
  const chainProject = s.projects.find((p) => p.affordable && CHAIN.has(p.id));
  if (chainProject) return { type: "buy_project", id: chainProject.id };

  // 1b. Other projects resume once the creativity phase is done (>= 500
  //     banked for CEV) - but never at the expense of the chain's own op
  //     appetite: while a chain project is waiting for ops, hold those ops
  //     instead of letting convenience projects skim them off repeatedly.
  //     If the reserve exceeds the current ops ceiling entirely it is
  //     unreachable until memory expands - deferring everything on it would
  //     deadlock production, so in that case generics flow freely.
  const creativityReady = s.creativity >= 500;
  let chainOpsReserve = Infinity;
  for (const p of s.projects) {
    if (p.purchased || !CHAIN.has(p.id)) continue;
    const m = p.tag.match(/([\d,]+)\s*ops/);
    if (!m?.[1]) continue;
    const cost = Number(m[1].replace(/,/g, ""));
    if (cost > s.ops) chainOpsReserve = Math.min(chainOpsReserve, cost);
  }
  const reserveReachable = chainOpsReserve <= s.memory * 1000;
  // projectButton2 (Beg for More Wire) trades -1 trust per use for wire the
  // budget can always buy with cash - never let the generic buyer pay trust.
  const project = s.projects.find((p) => p.affordable && p.id !== "projectButton2");
  if (project && creativityReady && (!reserveReachable || s.ops >= chainOpsReserve)) {
    return { type: "buy_project", id: project.id };
  }

  // Shared context for money rules: SAVE MODE begins once the Token-of-
  // Goodwill bridge is visible (trust >= 85 && 101M clips); reaching trust
  // 100 through fibonacci milestones alone would need tens of billions more
  // clips, but the bribe ladder costs only ~$16M cumulative. Backlog over
  // 15k means dump decisions stop paying.
  const bridgeOpen =
    s.trust < 100 &&
    s.projects.some((p) => p.id === "projectButton40" || p.id === "projectButton40b");
  const backlogHeavy = s.unsoldClips > 15_000;

  // 1c. Investment engine: all-in deposit / all-in withdrawal rhythm. Cash
  //     parked in stocks compounds at accelerated tick rates and is what
  //     makes the Goodwill ladder ($0.5M -> $1M -> $2M -> ...) fundable at
  //     all - raw income tops out near a few thousand dollars per decision.
  const canDeposit = can("invest_deposit");
  const canWithdraw = can("invest_withdraw");
  if (canDeposit || canWithdraw) {
    const operatingFloat = Math.max(s.wireCost * 12, 250);
    // A dollar-priced need (the ladder) is pending and the portfolio can
    // cover the shortfall: pull everything back into funds so rule 1a can
    // cash the tier on the next decision.
    if (
      canWithdraw && bridgeOpen &&
      s.bribeTier > s.funds &&
      s.portTotal >= s.bribeTier - s.funds
    ) {
      return { type: "invest_withdraw" };
    }
    // Operating refill when the markets are holding the spare cash.
    if (canWithdraw && s.funds < s.wireCost * 2 && s.portTotal > operatingFloat * 4) {
      return { type: "invest_withdraw" };
    }
    // Park everything above the operating float while sales are healthy -
    // thin wire or heavy backlog means the float may still be needed soon.
    if (canDeposit && s.funds > operatingFloat && s.wire > 500 && !backlogHeavy) {
      return { type: "invest_deposit" };
    }
  }

  // 2. Tournaments: one Run click starts a bracket that self-plays to
  //    completion in the background and pays yomi = picked strategy's score,
  //    read LIVE from the dropdown at completion time. The placeholder value 10
  //    ("Pick a Strat") makes declareWinner skip the payout entirely, so before
  //    the FIRST run of a fresh game the decision goes to pick_strat(0); the
  //    selection persists in the dropdown for every future bracket. Reading
  //    the picker value from the snapshot (not button states) is what makes
  //    this deadlock-free: yomi only rises after a bracket completes, so any
  //    yomi-based gate would stall before the first payout.
  if ((can("run_tourney") || can("new_tourney")) && s.strategyPicker >= 10) {
    return { type: "pick_strat", strat: 0 };
  }
  // Honest per-bracket payouts make manual clicking too slow to reach the
  // yomi target in budget: hand farming to the main-loop auto-tourneer
  // (ops-funded, decision-free). NOTE autoTourneyStatus is a TOGGLE POSITION
  // that starts at 1 while its loop stays inert until AutoTourney unlocks
  // (trust >= 90): "live" therefore means status===1 AND the loop's flags
  // actually firing - once unlocked it farms without decisions; when the
  // yomi target is met we flip it off so brackets stop skimming ops.
  const tourneyLive = s.autoTourneyStatus === 1;
  if ((can("run_tourney") || can("new_tourney") || can("toggle_auto_tourney")) &&
      s.strategyPicker >= 10) {
    return { type: "pick_strat", strat: 0 };
  }
  if (can("toggle_auto_tourney")) {
    if (!tourneyLive && creativityReady && s.yomi < YOMI_TARGET) {
      return { type: "toggle_auto_tourney" };
    }
    if (tourneyLive && s.yomi >= YOMI_TARGET) {
      return { type: "toggle_auto_tourney" };
    }
  }
  if (!tourneyLive && s.yomi < YOMI_TARGET) {
    if (can("run_tourney")) return { type: "run_tourney" };
    if (can("new_tourney")) return { type: "new_tourney" };
  }

  // 3. Trust-budgeted self-improvement. Memory stays minimal through the
  //    creativity phase (just enough for chain purchases like New Slogan /
  //    Jingle at 2500 / 4500 ops) so saturation happens fast; processors get
  //    every other trust point (refill speed + creativity speed). After the
  //    phase, expansion becomes demand-driven for the big op projects
  //    (MegaClippers 12k, HypnoDrones 70k).
  let memExpandTo = Infinity;
  for (const p of s.projects) {
    if (p.purchased) continue;
    if (!creativityReady && !CHAIN.has(p.id)) continue;
    const m = p.tag.match(/([\d,]+)\s*ops/);
    if (!m?.[1]) continue;
    const cost = Number(m[1].replace(/,/g, ""));
    if (cost > s.memory * 1000) {
      memExpandTo = Math.min(memExpandTo, Math.ceil(cost / 1000));
    }
  }
  if (s.trust > s.processors + s.memory + 1) {
    const budget = s.trust - 1;
    // Processors saturate quickly (creativity speed and refill have diminishing
    // returns); hoarding trust in them wedges later memory expansions behind
    // the strict trust > proc+mem purchase gate. Post-creativity the cap drops
    // so demand-driven memory (12k -> 70k ops chains) always has headroom.
    if (!creativityReady) {
      const wantMemory = Math.min(5, Math.max(s.memory, memExpandTo === Infinity ? 2 : memExpandTo));
      if (wantMemory > s.memory && can("add_memory")) return { type: "add_memory" };
      // Preserve headroom when a known expansion is coming.
      if (!(memExpandTo !== Infinity && memExpandTo > s.memory)) {
        const wantProcessors = Math.min(memExpandTo === Infinity ? 8 : 6, budget);
        if (s.processors < wantProcessors && can("add_processor")) return { type: "add_processor" };
      }
    } else {
      // Pending expansions win immediately - otherwise the proc/mem seesaw
      // wedges at exactly trust == proc+mem+1 and op-gated chains stall.
      const wantMemory =
        memExpandTo === Infinity ? s.memory : Math.min(Math.max(s.memory, memExpandTo), budget);
      if (wantMemory > s.memory && can("add_memory")) return { type: "add_memory" };
      const needExpand = memExpandTo !== Infinity && memExpandTo > s.memory;
      if (!needExpand) {
        // Grow processors only into headroom that pending expansions leave.
        const procRoom =
          memExpandTo === Infinity ? budget - s.memory : Math.max(0, budget - memExpandTo);
        const wantProcessors = Math.max(4, Math.min(procRoom, 12));
        if (s.processors < wantProcessors && can("add_processor")) return { type: "add_processor" };
      }
    }
  }

  // 4. Pricing: margin must clear WIRE PARITY. Every clip produced consumes
  //    ~wireCost/1000 of spool budget (wireCost ratchets up all run), so a
  //    floor-priced economy is not "high volume" - it is a slow leak that
  //    makes the endgame bribe ladder unfundable. Hold margin inside a band
  //    around parity: backlog above the band means demand can bear more
  //    price (cut), sellouts below it mean money is being left on the table
  //    (raise). The bootstrap cut only descends to the band, never under.
  const wireParity = s.wireCost / 1000;
  const floorMargin = Math.max(0.02, wireParity * 1.4);
  const bootstrap = s.totalClips < 20_000;
  // Inventory-pressure cuts stop AT the band: each click steps 0.01, so
  // requiring margin-0.01 >= floor prevents overshooting into per-clip
  // losses that starve wire cycling (the poverty deadlock).
  if (
    s.unsoldClips > 2_000 && s.margin - 0.01 >= floorMargin && can("lower_price")
  ) {
    return { type: "lower_price" };
  }
  if (bootstrap && s.margin > Math.max(0.25, floorMargin) && can("lower_price")) {
    return { type: "lower_price" };
  }
  // Below parity is a per-clip loss at ANY inventory level - climb back
  // unconditionally (no bootstrap gate: a sunk economy cannot bootstrap).
  if (s.margin < floorMargin && can("raise_price")) {
    return { type: "raise_price" };
  }
  if (
    !bootstrap && s.totalClips > 10_000 && s.unsoldClips < 2_000 &&
    s.margin < floorMargin * 1.3 && can("raise_price")
  ) {
    return { type: "raise_price" };
  }

  // 5-8. Bimodal operation. Dump mode (inventory room): cycle spools into
  //    instant clips - milestones credit production immediately and each
  //    spool sells back above the parity band. Hardware mode (backlog >
  //    15k): dumps would just pile up, so spend the decisions compounding
  //    instead.
  //    SAVE MODE overrides hardware purchases while the bridge is open.
  //    Rule 1a cashes each bribe the moment it becomes affordable. Wire and
  //    manual dumps stay EXEMPT from the freeze: letting wire starve re-arms
  //    "Beg for More Wire", a repeatable project that pays for spools with
  //    -1 TRUST each - the one resource the ladder cannot replace - while
  //    above-parity dumps are pure income.
  const glut = s.unsoldClips > 250_000 && s.margin < wireParity * 1.2;
  if (!backlogHeavy && can("buy_wire") && s.wire < 1000 && s.funds >= s.wireCost) {
    return { type: "buy_wire" };
  }
  if (
    !glut && s.buildings.clipmakerLevel < 75 && can("buy_autoclipper") &&
    s.funds >= s.wireCost * (backlogHeavy ? 2 : 4)
  ) {
    return { type: "buy_autoclipper" };
  }
  if (can("buy_ads") && s.funds >= 120) return { type: "buy_ads" };
  if (!glut && can("buy_megaclipper") && s.funds >= s.wireCost * 3) {
    return { type: "buy_megaclipper" };
  }
  if (
    !backlogHeavy && s.wire >= 1 &&
    (s.funds < s.wireCost || s.unsoldClips < 15_000)
  ) {
    return { type: "make_clips", n: Math.max(1, Math.floor(Math.min(s.wire, 50_000))) };
  }

  return { type: "noop" };
}
