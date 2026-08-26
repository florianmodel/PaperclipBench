import type { Snapshot, ProjectObs } from "@pb/env";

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
