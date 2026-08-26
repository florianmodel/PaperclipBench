import type { Snapshot } from "@pb/env";

// Weights v1 - sum to 1000. Version bump whenever this table changes.
export const MILESTONES: Record<string, number> = {
  first_clip: 5,
  auto_1: 15,
  projects_open: 30,
  stage2_enter: 100,
  stage2_complete: 150,
  probe_launched: 250,
  space_25: 100,
  space_50: 75,
  space_75: 75,
  endgame: 200,
};

export function detectMilestones(prev: Snapshot, curr: Snapshot): string[] {
  const out: string[] = [];
  const crossed = (cond: (s: Snapshot) => boolean) => cond(curr) && !cond(prev);
  if (crossed((s) => s.totalClips >= 1)) out.push("first_clip");
  if (crossed((s) => s.buildings.clipmakerLevel >= 1)) out.push("auto_1");
  if (crossed((s) => s.purchasedProjectCount > 0 || s.projects.some((p) => p.purchased))) out.push("projects_open");
  if (crossed((s) => s.flags.humanFlag === 0)) out.push("stage2_enter");
  if (
    crossed(
      (s) =>
        s.flags.humanFlag === 0 &&
        s.flags.spaceFlag === 1 &&
        s.matter.available <= 0 &&
        s.matter.acquired <= 0,
    )
  )
    out.push("stage2_complete");
  if (crossed((s) => s.probes.count >= 1)) out.push("probe_launched");
  if (crossed((s) => s.exploredPct >= 25)) out.push("space_25");
  if (crossed((s) => s.exploredPct >= 50)) out.push("space_50");
  if (crossed((s) => s.exploredPct >= 75)) out.push("space_75");
  if (crossed((s) => s.exploredPct >= 99.999 && s.flags.spaceFlag === 1)) out.push("endgame");
  return out;
}
