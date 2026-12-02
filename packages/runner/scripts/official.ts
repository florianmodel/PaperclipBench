// Print (or write) submissions/official.json for the current code: the
// condition ids of every accepted (track, harness) pair under the default
// configuration. Usage: pnpm tsx packages/runner/scripts/official.ts [--write]
import { writeFileSync } from "node:fs";
import path from "node:path";
import { CHECKPOINTS, DEFAULT_MATRIX, GAME_REVISION, TICKS_PER_DECISION, resolveGameIdentity } from "@pb/env";
import { computeConditionId } from "@pb/score";
import { buildCondition } from "../src/runner.js";

const HARNESSES = ["narrated", "json", "tools"] as const;
const root = path.resolve(import.meta.dirname, "../../..");
const gameRevision = resolveGameIdentity(path.join(root, "packages/env/game"), GAME_REVISION);
const conditions: Record<string, { track: "model" | "agent"; harness: string; note: string }> = {};
for (const [track, agent] of [["model", "llm"], ["agent", "external"]] as const) {
  for (const harness of HARNESSES) {
    const id = computeConditionId(buildCondition(DEFAULT_MATRIX, gameRevision, agent, harness));
    if (!id) throw new Error(`no condition id for ${track}/${harness}`);
    const env = DEFAULT_MATRIX.env;
    conditions[id] = {
      track, harness,
      note: `checkpoints ${CHECKPOINTS.join("/")} decisions (${TICKS_PER_DECISION.toLocaleString("en-US")} ticks each), wait ${env.minWaitTicks}-${env.maxWaitTicks}`,
    };
  }
}
const out = JSON.stringify({ configVersion: DEFAULT_MATRIX.configVersion, conditions, seeds: [1, 2, 3] }, null, 2) + "\n";
if (process.argv.includes("--write")) {
  writeFileSync(path.join(root, "submissions/official.json"), out);
  console.log("wrote submissions/official.json");
} else process.stdout.write(out);
