import { ActionSchema, PROBE_STATS, stageOf, type Snapshot } from "@pb/env";
import { compactSnapshot, fmt, lastActionText } from "./shared.js";
import type { Harness, LastAction, ParseResult } from "./types.js";

function fnSpec(name: string, description: string, parameters: Record<string, unknown>) {
  return { type: "function", function: { name, description, parameters } };
}

export class ToolsHarness implements Harness {
  id = "tools" as const;
  systemPrompt(): string {
    return `You maximize paperclip production in Universal Paperclips by calling exactly one action tool per turn. Prefer affordable projects; keep wire stocked; expand aggressively once probes unlock.`;
  }
  render(s: Snapshot, last?: LastAction | null): string {
    const stage = stageOf(s);
    const lines: string[] = [];
    lines.push(`Stage ${stage} | game-tick ${fmt(s.ticks)}`);
    lines.push(
      `Paperclips: ${fmt(s.totalClips)} total, ${fmt(s.unsoldClips)} unsold | Funds $${fmt(s.funds)} | Price $${s.margin.toFixed(2)} | Wire ${fmt(s.wire)} @ $${s.wireCost.toFixed(2)}`,
    );
    let opsLine =
      `Ops ${fmt(s.ops)} | Proc ${fmt(s.processors)} | Mem ${fmt(s.memory)} | Creativity ${fmt(s.creativity)}` +
      ` | Trust ${fmt(s.trust)}/${fmt(s.nextTrust)}`;
    if (s.yomi) opsLine += ` | Yomi ${fmt(s.yomi)}`;
    if (s.honor) opsLine += ` | Honor ${fmt(s.honor)}`;
    lines.push(opsLine);
    if (stage >= 2) lines.push(`Matter: ${fmt(s.matter.available)} available, ${fmt(s.matter.acquired)} acquired`);
    if (stage >= 3)
      lines.push(`Probes: ${fmt(s.probes.count)} alive | Universe explored ${s.exploredPct.toFixed(6)}%`);
    lines.push(`Visible projects:`);
    for (const p of compactSnapshot(s)) {
      lines.push(`  - [${p.id}] "${p.title}" ${p.tag} ${p.affordable ? "AFFORDABLE" : "not affordable yet"}`);
    }
    if (last) lines.push(lastActionText(last));
    lines.push(`Call exactly one action tool.`);
    return lines.join("\n");
  }
  tools(s: Snapshot): unknown[] {
    const specs: unknown[] = [];
    if (s.actions.some((a) => a.id === "make_clips" && a.enabled)) specs.push(fnSpec("make_clips", "Convert wire into paperclips.", {
        type: "object",
        properties: { n: { type: "integer", minimum: 1, description: "Number of clips to make" } },
        required: ["n"],
      }));
    const seen = new Set<string>(["make_clips", "buy_project", "pick_strat"]);
    for (const a of s.actions) {
      if (!a.enabled || seen.has(a.id)) continue;
      // Compound probe ids ("raise_probe_stat:speed") are invalid OpenAI tool
      // names and already covered by the dedicated raise/lower_probe_* tools.
      if (/^(raise|lower)_probe_stat:/.test(a.id)) continue;
      seen.add(a.id);
      specs.push(fnSpec(a.id, a.label, { type: "object", properties: {} }));
    }
    if (s.strategyPicker >= 0) {
      specs.push(
        fnSpec("pick_strat", "Choose a tournament strategy slot (0-9).", {
          type: "object",
          properties: { strat: { type: "integer", minimum: 0, maximum: 9 } },
          required: ["strat"],
        }),
      );
    }
    const affordableIds = s.projects
      .filter((p) => p.affordable)
      .map((p) => p.id);
    if (affordableIds.length > 0) {
      specs.push(
        fnSpec("buy_project", "Purchase an available project by id.", {
          type: "object",
          properties: { id: { type: "string", enum: affordableIds } },
          required: ["id"],
        }),
      );
    }
    for (const stat of PROBE_STATS) {
      if (s.actions.some((a) => a.id === `raise_probe_stat:${stat}` && a.enabled)) specs.push(fnSpec(`raise_probe_${stat}`, `Raise the ${stat} trust allocation of probes by 1.`, {
        type: "object",
        properties: {},
      }));
      if (s.actions.some((a) => a.id === `lower_probe_stat:${stat}` && a.enabled)) specs.push(fnSpec(`lower_probe_${stat}`, `Lower the ${stat} trust allocation of probes by 1.`, {
        type: "object",
        properties: {},
      }));
    }
    return specs;
  }
  parse(envelopeJson: string): ParseResult {
    let env: { name?: unknown; args?: unknown };
    try {
      env = JSON.parse(envelopeJson);
    } catch {
      return { ok: false, error: "envelope is not valid JSON" };
    }
    if (typeof env?.name !== "string" || env.name === "") {
      return { ok: false, error: "missing tool name in envelope" };
    }
    let candidate: Record<string, unknown>;
    const probeMatch = env.name.match(/^(raise|lower)_probe_(speed|nav|rep|haz|fac|harv|wire|combat)$/);
    if (probeMatch) {
      candidate = { type: `${probeMatch[1]}_probe_stat`, stat: probeMatch[2] };
    } else {
      const rawArgs = typeof env.args === "string" ? env.args.trim() : "";
      let args: object | undefined;
      if (rawArgs !== "" && rawArgs !== "{}") {
        try {
          const parsed: unknown = JSON.parse(rawArgs);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed;
        } catch {
          // treat unparseable args as absent
        }
      }
      candidate = args ? { type: env.name, ...args } : { type: env.name };
    }
    const r = ActionSchema.safeParse(candidate);
    return r.success ? { ok: true, action: r.data } : { ok: false, error: `action failed schema validation` };
  }
}
