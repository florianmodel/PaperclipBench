import { ActionSchema, PROBE_STATS, type Snapshot } from "@pb/env";
import { fmt } from "./shared.js";
import type { Harness, ParseResult } from "./types.js";

function fnSpec(name: string, description: string, parameters: Record<string, unknown>) {
  return { type: "function", function: { name, description, parameters } };
}

export class ToolsHarness implements Harness {
  id = "tools" as const;
  systemPrompt(): string {
    return `You maximize paperclip production in Universal Paperclips by calling exactly one action tool per turn. Prefer affordable projects; keep wire stocked; expand aggressively once probes unlock.`;
  }
  render(s: Snapshot): string {
    return `tick=${fmt(s.ticks)} totalClips=${fmt(s.totalClips)} unsold=${fmt(s.unsoldClips)} funds=${fmt(s.funds)} wire=${fmt(s.wire)} ops=${fmt(s.ops)} trust=${fmt(s.trust)}`;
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
