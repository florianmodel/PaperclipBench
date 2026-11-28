import { createHash } from "node:crypto";
import type { Snapshot, ProjectObs } from "@pb/env";
import type { Harness, LastAction } from "./types.js";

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

/** Bump when any harness render template changes shape. */
export const TEMPLATE_REV = "2";

/** Hash of the harness's prompt/template text; part of the run condition. */
export function promptFingerprint(h: Harness): string {
  return createHash("sha256")
    .update(JSON.stringify([h.id, TEMPLATE_REV, h.systemPrompt()]))
    .digest("hex")
    .slice(0, 16);
}
