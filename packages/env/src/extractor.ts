import type { Page } from "playwright";
import { SnapshotSchema, type Snapshot, type AvailableAction } from "./schema.js";
import { domToActionId } from "./internals.js";

export interface RawDomAction { onclick: string; label: string; }

async function scanDomActions(page: Page): Promise<RawDomAction[]> {
  return page.evaluate(() => {
    const out: Array<{ onclick: string; label: string }> = [];
    for (const b of Array.from(document.querySelectorAll("button[onclick]"))) {
      const el = b as HTMLButtonElement;
      if (el.disabled || el.offsetParent === null) continue;
      out.push({ onclick: el.getAttribute("onclick") ?? "", label: (el.textContent ?? "").trim().slice(0, 60) });
    }
    return out;
  });
}

interface ExtractedRaw {
  ticks: number; clips: number; totalClips: number; unsoldClips: number; clipsSold: number;
  funds: number; margin: number; wire: number; wireCost: number;
  ops: number; processors: number; memory: number; creativity: number;
  trust: number; nextTrust: number; maxTrust: number; yomi: number; honor: number;
  humanFlag: number; spaceFlag: number; battleFlag: number; swarmStatus: number;
  availableMatter: number; acquiredMatter: number;
  clipmakerLevel: number; megaClipperLevel: number; factoryLevel: number;
  harvesterLevel: number; wireDroneLevel: number; farmLevel: number; batteryLevel: number;
  probeCount: number; probesLostHaz: number; probesLostDrift: number; probesLostCombat: number;
  probeSpeed: number; probeNav: number; probeRep: number; probeHaz: number; probeFac: number;
  probeHarv: number; probeWire: number; probeCombat: number; probeTrust: number; probeTrustUsed: number;
  totalMatter: number; foundMatter: number;
  projects: Array<{ id: string; title: string; tag: string; affordable: boolean; purchased: boolean }>;
}

export async function extractSnapshot(page: Page): Promise<Snapshot> {
  const raw = await page.evaluate((): ExtractedRaw => {
    const g = globalThis as Record<string, unknown>;
    const n = (k: string): number => {
      const v = g[k];
      return typeof v === "number" && Number.isFinite(v) ? v : 0;
    };
    const flag01 = (k: string): number => (n(k) > 0 ? 1 : 0);
    const projects: ExtractedRaw["projects"] = [];
    const prj = g.activeProjects as Array<{
      id?: unknown; title?: unknown; priceTag?: unknown; cost?: unknown; flag?: unknown;
    }> | undefined;
    if (Array.isArray(prj)) {
      for (const p of prj) {
        let affordable = false;
        try { affordable = typeof p.cost === "function" ? !!(p.cost as () => boolean)() : false; } catch { affordable = false; }
        const id = String(p.id ?? "");
        projects.push({
          id,
          title: typeof p.title === "string" ? p.title.trim() : id,
          tag: typeof p.priceTag === "string" ? p.priceTag : "",
          affordable,
          purchased: p.flag === 1,
        });
      }
    }
    // NOTE: the vanilla mirror has no separate cumulative-total global — its `clips`
    // is the running total ever produced (headline counter). Same for probe trust
    // usage: the real global is `probeUsedTrust` (no probeTrustUsedDisp exists).
    const clipsTotal = n("clips");
    return {
      ticks: n("ticks"),
      clips: clipsTotal,
      totalClips: clipsTotal,
      unsoldClips: n("unsoldClips"),
      clipsSold: n("clipsSold"),
      funds: n("funds"), margin: n("margin"), wire: n("wire"), wireCost: n("wireCost"),
      ops: n("standardOps"), processors: n("processors"), memory: n("memory"), creativity: n("creativity"),
      trust: n("trust"), nextTrust: n("nextTrust"), maxTrust: n("maxTrust"), yomi: n("yomi"), honor: n("honor"),
      humanFlag: flag01("humanFlag"), spaceFlag: n("spaceFlag"), battleFlag: n("battleFlag"), swarmStatus: n("swarmStatus"),
      availableMatter: n("availableMatter"), acquiredMatter: n("acquiredMatter"),
      clipmakerLevel: n("clipmakerLevel"), megaClipperLevel: n("megaClipperLevel"), factoryLevel: n("factoryLevel"),
      harvesterLevel: n("harvesterLevel"), wireDroneLevel: n("wireDroneLevel"), farmLevel: n("farmLevel"), batteryLevel: n("batteryLevel"),
      probeCount: n("probeCount"), probesLostHaz: n("probesLostHaz"), probesLostDrift: n("probesLostDrift"), probesLostCombat: n("probesLostCombat"),
      probeSpeed: n("probeSpeed"), probeNav: n("probeNav"), probeRep: n("probeRep"), probeHaz: n("probeHaz"), probeFac: n("probeFac"),
      probeHarv: n("probeHarv"), probeWire: n("probeWire"), probeCombat: n("probeCombat"),
      probeTrust: n("probeTrust"),
      probeTrustUsed: typeof g.probeUsedTrust === "number" && Number.isFinite(g.probeUsedTrust) ? g.probeUsedTrust : 0,
      totalMatter: n("totalMatter"), foundMatter: n("foundMatter"),
      projects,
    };
  });
  const domActions = await scanDomActions(page);
  const actions: AvailableAction[] = [];
  const seen = new Set<string>();
  for (const d of domActions) {
    const id = domToActionId(d.onclick);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    actions.push({ id, label: d.label, enabled: true });
  }
  return SnapshotSchema.parse({
    schemaVersion: 1,
    ticks: raw.ticks,
    clips: raw.clips, totalClips: raw.totalClips, unsoldClips: raw.unsoldClips, clipsSold: raw.clipsSold,
    funds: raw.funds, margin: raw.margin, wire: raw.wire, wireCost: raw.wireCost,
    ops: raw.ops, processors: raw.processors, memory: raw.memory, creativity: raw.creativity,
    trust: raw.trust, nextTrust: raw.nextTrust, maxTrust: raw.maxTrust, yomi: raw.yomi, honor: raw.honor,
    flags: { humanFlag: raw.humanFlag, spaceFlag: raw.spaceFlag, battleFlag: raw.battleFlag, swarmStatus: raw.swarmStatus },
    matter: { available: raw.availableMatter, acquired: raw.acquiredMatter },
    buildings: {
      clipmakerLevel: raw.clipmakerLevel, megaClipperLevel: raw.megaClipperLevel, factoryLevel: raw.factoryLevel,
      harvesterLevel: raw.harvesterLevel, wireDroneLevel: raw.wireDroneLevel, farmLevel: raw.farmLevel, batteryLevel: raw.batteryLevel,
    },
    probes: {
      count: raw.probeCount, lostHazards: raw.probesLostHaz, lostDrift: raw.probesLostDrift, lostCombat: raw.probesLostCombat,
      speed: raw.probeSpeed, nav: raw.probeNav, rep: raw.probeRep, haz: raw.probeHaz, fac: raw.probeFac,
      harv: raw.probeHarv, wire: raw.probeWire, combat: raw.probeCombat,
      probeTrust: raw.probeTrust, probeTrustUsed: raw.probeTrustUsed,
    },
    exploredPct: raw.totalMatter > 0 ? (100 * raw.foundMatter) / raw.totalMatter : 0,
    projects: [...raw.projects].sort((a, b) => a.id.localeCompare(b.id)),
    actions,
  });
}
