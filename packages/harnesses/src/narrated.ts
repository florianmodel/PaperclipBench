import { ActionSchema, isBatchAction, stageOf, type Action, type Snapshot } from "@pb/env";
import { BATCH_RULES, batchQuantities, budgetLine, compactSnapshot, fmt, lastActionText, splitWait, waitRules } from "./shared.js";
import type { Budget, Harness, LastAction, ParseResult } from "./types.js";

export const narratedSystemPrompt = (target?: number): string => `You are playing "Universal Paperclips", an incremental optimization game. Goal: maximize total paperclips; progress through manufacturing, then global matter conversion, then universal von Neumann probe expansion. Each turn you receive the current situation and a list of available actions. Reply with ONE action as a JSON object like {"type":"make_clips","n":10}, {"type":"buy_project","id":"projectButton7"}, or {"type":"raise_probe_stat","stat":"speed"}. Action types you may use are exactly those listed. ${BATCH_RULES} Prefer buying affordable projects; keep wire stocked; expand aggressively. ${waitRules('Optionally add a "wait" number (game ticks) to the same JSON object, e.g. {"type":"buy_wire","wait":2000}.', target)}`;
export const SYSTEM_PROMPT = narratedSystemPrompt();

const NEGATIONS = new Set(["not", "dont", "don't", "never", "avoid", "no", "without", "cannot", "can't", "shouldn't", "wont", "won't"]);

export class NarratedHarness implements Harness {
  id = "narrated" as const;
  systemPrompt(target?: number): string {
    return narratedSystemPrompt(target);
  }
  render(s: Snapshot, last?: LastAction | null, budget?: Budget): string {
    const lines: string[] = [];
    lines.push(`Stage ${stageOf(s)} | game-tick ${fmt(s.ticks)}`);
    if (budget) lines.push(budgetLine(budget));
    lines.push(
      `Paperclips: ${fmt(s.totalClips)} total, ${fmt(s.unsoldClips)} unsold | Funds $${fmt(s.funds)} | Price $${s.margin.toFixed(2)} | Wire ${fmt(s.wire)} @ $${s.wireCost.toFixed(2)}`,
    );
    let opsLine =
      `Ops ${fmt(s.ops)} | Proc ${fmt(s.processors)} | Mem ${fmt(s.memory)} | Creativity ${fmt(s.creativity)}` +
      ` | Trust ${fmt(s.trust)}/${fmt(s.nextTrust)}`;
    if (s.yomi) opsLine += ` | Yomi ${fmt(s.yomi)}`;
    if (s.honor) opsLine += ` | Honor ${fmt(s.honor)}`;
    lines.push(opsLine);
    const stage = stageOf(s);
    if (stage >= 2) lines.push(`Matter: ${fmt(s.matter.available)} available, ${fmt(s.matter.acquired)} acquired`);
    if (stage >= 3)
      lines.push(`Probes: ${fmt(s.probes.count)} alive | Universe explored ${s.exploredPct.toFixed(6)}%`);
    const projects = compactSnapshot(s);
    lines.push(`Visible projects:`);
    for (const p of projects) {
      lines.push(`  - [${p.id}] "${p.title}" ${p.tag} ${p.affordable ? "AFFORDABLE" : "not affordable yet"}`);
    }
    const enabled = s.actions.filter((a) => a.enabled && (a.id !== "pick_strat" || s.strategyPicker >= 0));
    lines.push(`Available actions:`);
    const probeSplit = /^(raise|lower)_probe_stat:(\w+)$/;
    for (const a of enabled) {
      // Pre-split compound ids so the listed type is directly parseable.
      const m = a.id.match(probeSplit);
      if (m) lines.push(`  - ${m[1]}_probe_stat stat=${m[2]} — ${a.label}`);
      else if (isBatchAction(a.id)) lines.push(`  - ${a.id} n=${batchQuantities(a).join("|")} — ${a.label}`);
      else lines.push(`  - ${a.id} — ${a.label}`);
    }
    if (s.strategyPicker >= 0) {
      lines.push(`  - pick_strat strat=0..9 — choose tournament strategy`);
    }
    if (last) lines.push(lastActionText(last));
    lines.push(`Reply with ONE JSON action object (optionally with "wait": ticks).`);
    return lines.join("\n");
  }
  parse(text: string): ParseResult {
    const m = text.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        const obj: unknown = JSON.parse(m[0]);
        const w = splitWait(obj);
        if (w.error) return { ok: false, error: w.error };
        const r = ActionSchema.safeParse(w.rest);
        if (r.success) return { ok: true, action: r.data, ...(w.waitTicks !== undefined && { waitTicks: w.waitTicks }) };
      } catch {
        // fall through to word scan
      }
    }
    // Prose fallback is deliberately strict: a negated or ambiguous mention
    // ("don't buy_wire", "either noop or ...") must not trigger an action.
    const tokens = text.toLowerCase().match(/[a-z_']+/g) ?? [];
    const negated = tokens.some((t) => NEGATIONS.has(t));
    const found = new Map<string, Action>();
    for (const tok of tokens) {
      const r = ActionSchema.safeParse({ type: tok });
      if (r.success) found.set(tok, r.data);
    }
    if (found.size === 1 && !negated) return { ok: true, action: [...found.values()][0]! };
    return { ok: false, error: `could not parse any action from reply; expected a single JSON action object` };
  }
}
