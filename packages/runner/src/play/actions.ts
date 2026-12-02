import { ActionSchema, DEFAULT_ENV, isBatchAction, type Action, type Snapshot } from "@pb/env";

export const ACTION_TYPES: string[] = ActionSchema.options.map((o) => o.shape.type.value);

export type ParsedAction = { ok: true; action: Action; waitTicks?: number } | { ok: false; error: string };

const MAX_CLIPS_N = 50_000;

export function defaultClipsN(snap: Snapshot | undefined): number {
  return Math.max(1, Math.floor(Math.min(snap?.wire ?? 1, MAX_CLIPS_N)));
}

/**
 * Parse what the agent typed: an action JSON object, or a bare action type
 * (`make_clips`). `make_clips` without `n` uses all wire (capped).
 * Nothing here touches the game, so an invalid input costs no decision.
 */
export function parseActionInput(input: string, snap?: Snapshot): ParsedAction {
  const text = input.trim();
  if (text === "") return { ok: false, error: "empty action" };
  let value: unknown;
  if (text.startsWith("{")) {
    try {
      value = JSON.parse(text);
    } catch (e) {
      return { ok: false, error: `not valid JSON (${e instanceof Error ? e.message : String(e)}). Quote the JSON for the shell: pnpm play act '{"type":"buy_wire"}'` };
    }
  } else if (/^[a-z_]+$/.test(text)) {
    value = { type: text };
  } else {
    return { ok: false, error: `expected a JSON object like {"type":"buy_wire"} or a bare action type, got: ${text.slice(0, 80)}` };
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const v = value as Record<string, unknown>;
    if (v.type === "make_clips" && v.n === undefined) value = { ...v, n: defaultClipsN(snap) };
  }
  let waitTicks: number | undefined;
  if (value !== null && typeof value === "object" && !Array.isArray(value) && "wait" in value) {
    const { wait, ...rest } = value as Record<string, unknown>;
    value = rest;
    if (wait !== undefined && wait !== null) {
      if (typeof wait !== "number" || !Number.isFinite(wait)) return { ok: false, error: '"wait" must be a number of game ticks' };
      waitTicks = Math.round(wait);
    }
  }
  const t = (value as { type?: unknown } | null)?.type;
  if (typeof t !== "string" || !ACTION_TYPES.includes(t)) {
    return { ok: false, error: `unknown action type ${JSON.stringify(t ?? null)}. Valid types: ${ACTION_TYPES.join(", ")}` };
  }
  const r = ActionSchema.safeParse(value);
  if (!r.success) {
    const issues = r.error.issues.map((i) => `${i.path.join(".") || "type"}: ${i.message}`).join("; ").slice(0, 300);
    return { ok: false, error: `invalid action: ${issues}. Valid types: ${ACTION_TYPES.join(", ")}` };
  }
  return { ok: true, action: r.data, ...(waitTicks !== undefined && { waitTicks }) };
}

export interface LegalAction {
  json: string;
  note?: string;
}

/** Paste-ready action objects for what is enabled right now. */
export function legalActions(snap: Snapshot): LegalAction[] {
  const out: LegalAction[] = [];
  for (const a of snap.actions) {
    if (!a.enabled) continue;
    if (a.id === "make_clips") {
      out.push({ json: JSON.stringify({ type: "make_clips", n: defaultClipsN(snap) }), note: "n = clicks, at most your wire" });
    } else if (isBatchAction(a.id)) {
      const qs = a.quantities && a.quantities.length > 0 ? a.quantities : [1];
      for (const n of qs) out.push({ json: JSON.stringify({ type: a.id, n }), ...(n === qs[0] && { note: `n = how many to build; available now: ${qs.join(", ")}` }) });
    } else if (a.id.includes(":")) {
      const [type, stat] = a.id.split(":");
      out.push({ json: JSON.stringify({ type, stat }) });
    } else {
      out.push({ json: JSON.stringify({ type: a.id }) });
    }
  }
  for (const p of snap.projects) {
    if (!p.purchased && p.affordable) out.push({ json: JSON.stringify({ type: "buy_project", id: p.id }), note: p.title });
  }
  if (snap.strategyPicker !== -1) {
    out.push({ json: JSON.stringify({ type: "pick_strat", strat: 3 }), note: "strat is 0..9" });
  }
  out.push({ json: JSON.stringify({ type: "noop" }), note: "wait one decision" });
  return out;
}

export function renderLegal(snap: Snapshot): string {
  const lines = legalActions(snap).map((l) => (l.note ? `${l.json}  # ${l.note}` : l.json));
  return `Legal actions (pnpm play act '<json>' [--wait=<ticks>]; a bare type like make_clips also works):\n${lines.join("\n")}\nWait: ${DEFAULT_ENV.minWaitTicks}-${DEFAULT_ENV.maxWaitTicks} ticks per decision (default ${DEFAULT_ENV.cadenceTicks}), via --wait=<ticks> or "wait" in the JSON.`;
}
