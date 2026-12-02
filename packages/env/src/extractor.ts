import type { Page } from "playwright";
import { SnapshotSchema, type Snapshot, type AvailableAction } from "./schema.js";
import { batchQuantityOf, domToActionId, isBatchAction } from "./internals.js";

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

export async function extractSnapshot(page: Page): Promise<Snapshot> {
  // NOTE vs vanilla globals: the mirror has no separate cumulative-total global —
  // its `clips` IS the running total ever produced (headline counter). Probe trust
  // usage lives in `probeUsedTrust` (no probeTrustUsedDisp exists).
  const { snap: extracted, missingGlobals } = await page.evaluate(() => {
    const g = globalThis as Record<string, unknown>;
    const probed = new Set<string>();
    const n = (k: string): number => {
      probed.add(k);
      const v = g[k];
      return typeof v === "number" && Number.isFinite(v) ? v : 0;
    };
    const flag01 = (k: string): number => (n(k) > 0 ? 1 : 0);
    probed.add("activeProjects");
    probed.add("projects");
    probed.add("probeUsedTrust");
    const projects: Snapshot["projects"] = [];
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
    const all = g.projects as Array<{ flag?: unknown }> | undefined;
    const purchasedProjectCount = Array.isArray(all) ? all.filter((p) => p.flag === 1).length : 0;
    const clipsTotal = n("clips");
    const totalMatter = n("totalMatter");
    const foundMatter = n("foundMatter");
    const ptuRaw = g.probeUsedTrust;
    const pickerEl = document.getElementById("stratPicker") as HTMLSelectElement | null;
    const strategyPicker = pickerEl ? Number(pickerEl.value) : -1;
    const snap = {
      schemaVersion: 1 as const,
      ticks: n("ticks"),
      clips: clipsTotal,
      totalClips: clipsTotal,
      unsoldClips: n("unsoldClips"),
      clipsSold: n("clipsSold"),
      funds: n("funds"),
      margin: n("margin"),
      wire: n("wire"),
      wireCost: n("wireCost"),
      ops: n("standardOps"),
      processors: n("processors"),
      memory: n("memory"),
      creativity: n("creativity"),
      trust: n("trust"),
      nextTrust: n("nextTrust"),
      maxTrust: n("maxTrust"),
      yomi: n("yomi"),
      honor: n("honor"),
      strategyPicker,
      autoTourneyStatus: n("autoTourneyStatus"),
      portTotal: n("portTotal"),
      bribeTier: n("bribe"),
      flags: {
        humanFlag: flag01("humanFlag"),
        spaceFlag: n("spaceFlag"),
        battleFlag: n("battleFlag"),
        swarmStatus: n("swarmStatus"),
      },
      matter: { available: n("availableMatter"), acquired: n("acquiredMatter") },
      buildings: {
        clipmakerLevel: n("clipmakerLevel"),
        megaClipperLevel: n("megaClipperLevel"),
        factoryLevel: n("factoryLevel"),
        harvesterLevel: n("harvesterLevel"),
        wireDroneLevel: n("wireDroneLevel"),
        farmLevel: n("farmLevel"),
        batteryLevel: n("batteryLevel"),
      },
      probes: {
        count: n("probeCount"),
        lostHazards: n("probesLostHaz"),
        lostDrift: n("probesLostDrift"),
        lostCombat: n("probesLostCombat"),
        speed: n("probeSpeed"),
        nav: n("probeNav"),
        rep: n("probeRep"),
        haz: n("probeHaz"),
        fac: n("probeFac"),
        harv: n("probeHarv"),
        wire: n("probeWire"),
        combat: n("probeCombat"),
        probeTrust: n("probeTrust"),
        probeTrustUsed: typeof ptuRaw === "number" && Number.isFinite(ptuRaw) ? ptuRaw : 0,
      },
      exploredPct: totalMatter > 0 ? (100 * foundMatter) / totalMatter : 0,
      purchasedProjectCount,
      projects,
    };
    const missingGlobals = Array.from(probed).filter((k) => typeof g[k] === "undefined");
    return { snap, missingGlobals };
  });
  if (missingGlobals.length > 0) {
    throw new Error(`game globals missing: ${missingGlobals.join(", ")}`);
  }
  extracted.projects.sort((a, b) => a.id.localeCompare(b.id));
  const domActions = await scanDomActions(page);
  const actions: AvailableAction[] = [];
  const byId = new Map<string, AvailableAction>();
  for (const d of domActions) {
    const id = domToActionId(d.onclick);
    if (!id) continue;
    const q = isBatchAction(id) ? batchQuantityOf(d.onclick) : undefined;
    const prev = byId.get(id);
    if (!prev) {
      const a: AvailableAction = { id, label: d.label, enabled: true };
      if (q !== undefined) a.quantities = [q];
      byId.set(id, a);
      actions.push(a);
    } else if (q !== undefined) {
      // One entry per action id; the visible batch buttons become data.
      prev.quantities = [...(prev.quantities ?? []), q].sort((x, y) => x - y);
      if (q === 1) prev.label = d.label;
    }
  }
  return SnapshotSchema.parse({ ...extracted, actions });
}
