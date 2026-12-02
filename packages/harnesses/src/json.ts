import { ActionSchema, isBatchAction, stageOf, type Snapshot } from "@pb/env";
import { batchQuantities, budgetLine, compactSnapshot, splitWait, waitRules } from "./shared.js";
import type { Budget, Harness, LastAction, ParseResult } from "./types.js";

export class JsonHarness implements Harness {
  id = "json" as const;
  systemPrompt(target?: number): string {
    return `You control an AI maximizing paperclip production (Universal Paperclips). You receive a JSON observation. Respond with EXACTLY one JSON object describing one action, chosen from "actions[].id" (use {"type": "<id>", ...params}); params: make_clips takes n:int; buy_project takes id:string; raise_probe_stat/lower_probe_stat take stat in speed|nav|rep|haz|fac|harv|wire|combat; raise_price/lower_price take optional n:int clicks; make_harvester/make_wire_drone take optional n in 1|10|100|1000 and make_farm/make_battery optional n in 1|10|100 (default 1; only the quantities listed in the action's "quantities" are available now), e.g. {"type":"make_harvester","n":100}; pick_strat takes strat:int 0..9 when offered. ${waitRules('Optionally add a top-level "wait" number (game ticks) to the same object, e.g. {"type":"buy_wire","wait":2000}.', target)} No prose.`;
  }
  render(s: Snapshot, last?: LastAction | null, budget?: Budget): string {
    const obs: Record<string, unknown> = {
      tick: s.ticks,
      ...(budget && { budget }),
      stage: stageOf(s),
      resources: {
        totalClips: s.totalClips,
        unsoldClips: s.unsoldClips,
        funds: s.funds,
        price: s.margin,
        wire: s.wire,
        wireCost: s.wireCost,
        ops: s.ops,
        trust: s.trust,
        nextTrust: s.nextTrust,
        maxTrust: s.maxTrust,
        processors: s.processors,
        memory: s.memory,
        creativity: s.creativity,
        yomi: s.yomi,
        honor: s.honor,
      },
      buildings: s.buildings,
      projects: compactSnapshot(s),
      actions: [
        ...s.actions
          .filter((a) => a.enabled && (a.id !== "pick_strat" || s.strategyPicker >= 0))
          .map((a) => {
            // Expand compound probe ids so listed types are directly usable.
            const m = a.id.match(/^(raise|lower)_probe_stat:(\w+)$/);
            return m ? { id: `${m[1]}_probe_stat`, stat: m[2], label: a.label } : isBatchAction(a.id) ? { id: a.id, quantities: batchQuantities(a), label: a.label } : { id: a.id, label: a.label };
          }),
        ...(s.strategyPicker >= 0
          ? [{ id: "pick_strat", strat: "0..9", label: "choose tournament strategy" }]
          : []),
      ],
    };
    if (last) obs.lastAction = { action: last.action, result: last.result, ...(last.detail ? { detail: last.detail } : {}) };
    if (stageOf(s) >= 2) obs.matter = s.matter;
    if (stageOf(s) >= 3) {
      obs.probes = s.probes;
      obs.exploredPct = s.exploredPct;
    }
    return JSON.stringify(obs);
  }
  parse(text: string): ParseResult {
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return { ok: false, error: "no JSON object in reply" };
    let obj: unknown;
    try {
      obj = JSON.parse(m[0]);
    } catch {
      return { ok: false, error: "no JSON object could be parsed from reply" };
    }
    const w = splitWait(obj);
    if (w.error) return { ok: false, error: w.error };
    const r = ActionSchema.safeParse(w.rest);
    return r.success
      ? { ok: true, action: r.data, ...(w.waitTicks !== undefined && { waitTicks: w.waitTicks }) }
      : { ok: false, error: `action failed schema validation` };
  }
}
