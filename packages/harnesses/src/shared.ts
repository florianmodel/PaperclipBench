import { createHash } from "node:crypto";
import { DEFAULT_ENV, DEFAULT_MAX_DECISIONS, ticksForDecisions, type Snapshot, type ProjectObs } from "@pb/env";
import type { Budget, Harness, LastAction } from "./types.js";

export function fmt(n: number): string {
  if (n !== 0 && (Math.abs(n) >= 1e7 || Math.abs(n) < 1e-3)) return n.toExponential(3);
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

// Affordable/newest-first compaction keeps prompts bounded when dozens of
// projects are active; stable tiebreak by id keeps renders deterministic.
export function compactSnapshot(s: Snapshot, maxProjects = 15): ProjectObs[] {
  const sorted = [...s.projects].sort(
    (a, b) => Number(b.affordable) - Number(a.affordable) || a.id.localeCompare(b.id),
  );
  return sorted.slice(0, maxProjects);
}

export function lastActionText(last: LastAction): string {
  const detail = last.detail && last.detail !== last.result ? ` (${last.detail})` : "";
  return `Last action: ${JSON.stringify(last.action)} -> ${last.result}${detail}`;
}

/** Prompt wording for the batch build actions; the quantities are the game's own buttons. */
export const BATCH_RULES =
  'make_harvester and make_wire_drone take an optional "n" of 1, 10, 100 or 1000; make_farm and make_battery an optional "n" of 1, 10 or 100 (default 1). A quantity works only when its button is available now (see the listed n values). Build in bulk with one action, e.g. {"type":"make_harvester","n":100}.';

/** Batch quantities currently clickable for an action entry (x1 when the snapshot predates `quantities`). */
export function batchQuantities(a: { quantities?: number[] }): number[] {
  return a.quantities && a.quantities.length > 0 ? a.quantities : [1];
}

/** Bump when any harness render template changes shape. */
export const TEMPLATE_REV = "4";

/**
 * Hash of the harness's prompt/template text; part of the run condition. It hashes the prompt for
 * the default target, so it does not depend on the run's own target (the target only changes the
 * budget numbers in the prompt, and is recorded in run_start meta).
 */
export function promptFingerprint(h: Harness): string {
  return createHash("sha256")
    .update(JSON.stringify([h.id, TEMPLATE_REV, h.systemPrompt()]))
    .digest("hex")
    .slice(0, 16);
}

export function budgetLine(b: Budget): string {
  return `Decisions: ${fmt(b.decisionsUsed)} used, ${fmt(b.decisionsLeft)} left | Game ticks: ${fmt(b.ticksUsed)} used, ${fmt(b.ticksLeft)} left`;
}

/** Budget and wait rules, shared by every harness prompt. `target` is the run's decision budget; its tick budget follows from it. */
export function waitRules(how: string, target: number = DEFAULT_MAX_DECISIONS): string {
  const e = DEFAULT_ENV;
  return `Time: each decision is one action plus how long the game then runs before your next decision. ${how} Allowed wait: ${e.minWaitTicks} to ${e.maxWaitTicks} game ticks (default ${e.cadenceTicks}; values outside the range are clamped). A wait also ends early if something important happens (a new project appears, the stage changes, wire runs out). The run ends after ${target} decisions or ${ticksForDecisions(target).toLocaleString("en-US")} game ticks in total, whichever comes first. Every observation shows decisions and ticks used and left. Long waits early on waste game time; later in the run they let you save decisions.`;
}

/**
 * Splits an optional top-level "wait" off a reply object so the rest can be
 * validated as an action. A present but non-numeric wait is an error.
 */
export function splitWait(obj: unknown): { rest: unknown; waitTicks?: number; error?: string } {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj) || !("wait" in obj)) return { rest: obj };
  const { wait, ...rest } = obj as Record<string, unknown>;
  if (wait === undefined || wait === null) return { rest };
  if (typeof wait !== "number" || !Number.isFinite(wait)) return { rest, error: '"wait" must be a number of game ticks' };
  return { rest, waitTicks: Math.round(wait) };
}
