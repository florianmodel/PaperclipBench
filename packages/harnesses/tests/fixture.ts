import type { Snapshot } from "@pb/env";

export function snapFixture(): Snapshot {
  return {
    schemaVersion: 1,
    ticks: 1234,
    clips: 10, totalClips: 10, unsoldClips: 4, clipsSold: 6,
    funds: 12.5, margin: 0.25, wire: 990, wireCost: 20,
    ops: 1000, processors: 1, memory: 1, creativity: 0,
    trust: 2, nextTrust: 3000, maxTrust: 20, yomi: 0, honor: 0,
    strategyPicker: 10, autoTourneyStatus: 0, portTotal: 0, bribeTier: 0,
    flags: { humanFlag: 1, spaceFlag: 0, battleFlag: 0, swarmStatus: 7 },
    matter: { available: 6e27, acquired: 0 },
    buildings: { clipmakerLevel: 1, megaClipperLevel: 0, factoryLevel: 0, harvesterLevel: 0, wireDroneLevel: 0, farmLevel: 0, batteryLevel: 0 },
    probes: { count: 0, lostHazards: 0, lostDrift: 0, lostCombat: 0, speed: 1, nav: 1, rep: 1, haz: 1, fac: 1, harv: 1, wire: 1, combat: 1, probeTrust: 0, probeTrustUsed: 0 },
    exploredPct: 0,
    purchasedProjectCount: 0,
    projects: [{ id: "projectButton1", title: "Improved AutoClippers", tag: "(750 ops)", affordable: false, purchased: false }],
    actions: [
      { id: "make_clips", label: "Make Paperclip", enabled: true },
      { id: "pick_strat", label: "Pick strategy", enabled: true },
      { id: "raise_probe_stat:speed", label: "Raise speed", enabled: true },
      { id: "lower_probe_stat:speed", label: "Lower speed", enabled: true },
    ],
  };
}
