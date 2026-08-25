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

  // 1c. Investment engine exists for ONE purpose: compounding the bribe
  //     ladder (~$16M cumulative) once the Token-of-Goodwill bridge opens.
  //     Before that, every spare dollar belongs in hardware and wire -
  //     clip volume drives fibonacci trust, which is the other half of the
  //     path to trust 100. Deposits are all-in and leave zero liquid funds,
  //     so early investing starves wire cycling outright.
  const canDeposit = can("invest_deposit") && bridgeOpen;
  const canWithdraw = can("invest_withdraw");
  if (canDeposit && s.funds > Math.max(s.wireCost * 60, 2500) && s.wire > 500) {
    return { type: "invest_deposit" };
  }
  if (canWithdraw) {
    const dollarGap = ((): number => {
      for (const p of s.projects) {
        if (p.purchased || p.affordable) continue;
        const m = p.tag.match(/\$([\d,]+)/);
        if (!m?.[1]) continue;
        const price = Number(m[1].replace(/,/g, ""));
        const shortfall = price - s.funds;
        if (shortfall > 0 && s.portTotal >= shortfall) return shortfall;
      }
      return 0;
    })();
    const bribeShortfall =
      bridgeOpen && s.bribeTier > s.funds ? s.bribeTier - s.funds : 0;
    const purpose = Math.max(dollarGap, bribeShortfall);
    if (purpose > 0 && s.portTotal >= purpose) {
      return { type: "invest_withdraw" };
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
  // Tournaments. autoTourneyStatus is a TOGGLE POSITION that boots at 1
  // while the auto loop stays inert until the AutoTourney project unlocks
  // (trust >= 90). Manual brackets are therefore the ONLY yomi source in
  // the reachable window and must run whenever the panel exists - gating
  // them on !status starves yomi to zero forever.
  const tourneyVisible = can("run_tourney") || can("new_tourney");
  if (tourneyVisible && s.strategyPicker >= 10) {
    return { type: "pick_strat", strat: 0 };
  }
  if (can("toggle_auto_tourney")) {
    if (s.autoTourneyStatus === 1 && s.yomi >= YOMI_TARGET) {
      return { type: "toggle_auto_tourney" };
    }
    if (s.autoTourneyStatus === 0 && s.yomi < YOMI_TARGET) {
      return { type: "toggle_auto_tourney" };
    }
  }
  if (!can("toggle_auto_tourney") && s.yomi < YOMI_TARGET) {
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
  // Trust is the win condition: past 92, stop converting it into hardware.
  if (s.trust < 92 && s.trust > s.processors + s.memory + 1) {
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
  //    around parity. Price clicks step a FIXED $0.01 while the band itself
  //    scales with wireCost, so corrections are issued in scaled CLICK
  //    COUNTS - one-decision-per-cent can never recover a $10 overshoot.
  const wireParity = s.wireCost / 1000;
  const floorMargin = Math.max(0.02, wireParity * 1.4);
  const topMargin = Math.max(0.25, floorMargin * 1.3);
  const clicksTo = (target: number): { type: "raise_price" | "lower_price"; n: number } | null => {
    const delta = target - s.margin;
    if (Math.abs(delta) < 0.005) return null;
    const n = Math.min(500, Math.max(1, Math.ceil(Math.abs(delta) / 0.01)));
    return { type: delta > 0 ? "raise_price" : "lower_price", n };
  };
  const backlogPressure = s.unsoldClips > 2_000;
  const sellout = s.unsoldClips < 2_000 && s.totalClips > 10_000;
  if (backlogPressure && s.margin > floorMargin) {
    const fix = clicksTo(floorMargin * 1.1);
    if (fix && can(fix.type)) return fix;
  }
  if (s.margin < floorMargin) {
    const fix = clicksTo(floorMargin);
    if (fix && can(fix.type)) return fix;
  }
  if (!backlogPressure && s.totalClips > 10_000 && s.margin > topMargin) {
    const fix = clicksTo(topMargin);
    if (fix && can(fix.type)) return fix;
  }
  if (sellout && s.margin < topMargin) {
    const fix = clicksTo(topMargin);
    if (fix && can(fix.type)) return fix;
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
  // Wire-cost guard: every purchase ratchets wireCost +$0.05 permanently.
  // Mega-scale production would otherwise spam thousands of purchases,
  // dragging the parity band (and thus margin) into dollars where demand
  // collapses and the whole economy freezes. Past the threshold only
  // emergency top-ups remain; income shifts to inventory sold at band
  // prices plus portfolio compounding.
  // Backlog note: dumps and wire purchases stay live under heavy backlog -
  // the scaled pricing band already throttles demand-side damage, while a
  // frozen production line freezes BOTH passive income and the fib-milestone
  // clip counter (the two engines of the final trust climb).
  const wireCostSane = s.wireCost <= 300;
  if (
    can("buy_wire") && s.wire < 1000 &&
    ((wireCostSane && s.funds >= s.wireCost) || (s.wire < 50 && s.funds >= s.wireCost * 3))
  ) {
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
    s.wire >= 1 &&
    (s.margin >= floorMargin || s.funds < s.wireCost || s.unsoldClips < 15_000)
  ) {
    return { type: "make_clips", n: Math.max(1, Math.floor(Math.min(s.wire, 50_000))) };
  }

  return { type: "noop" };
}
