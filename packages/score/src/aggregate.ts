import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RunSummary } from "./score.js";

export interface ResultsFile {
  generatedAt: string;
  configVersion: string;
  runs: RunSummary[];
}

export async function mergeResults(resultsRoot: string, configVersion = "v1"): Promise<string> {
  const runsDir = path.join(resultsRoot, "runs");
  await mkdir(runsDir, { recursive: true });
  const ids = await readdir(runsDir);
  const runs: RunSummary[] = [];
  for (const id of ids) {
    try {
      const raw = await readFile(path.join(runsDir, id, "summary.json"), "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (
        parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) &&
        typeof (parsed as RunSummary).primaryScore === "number" &&
        typeof (parsed as RunSummary).runId === "string"
      ) {
        runs.push(parsed as RunSummary);
      }
    } catch {
      /* incomplete run dirs are skipped */
    }
  }
  // Ranking contract (spec §5.5): primaryScore desc, then cheaper token
  // spend, then fewer game-ticks.
  runs.sort(
    (a, b) =>
      b.primaryScore - a.primaryScore ||
      a.tokens.prompt + a.tokens.completion - (b.tokens.prompt + b.tokens.completion) ||
      a.ticksUsed - b.ticksUsed,
  );
  const out: ResultsFile = { generatedAt: new Date().toISOString(), configVersion, runs };
  const dest = path.join(resultsRoot, "results.json");
  await writeFile(dest, JSON.stringify(out, null, 2));
  return dest;
}
