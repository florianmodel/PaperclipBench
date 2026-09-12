import { pathToFileURL } from "node:url";
import { mergeResults } from "../src/aggregate.js";

export function parseArgs(argv: string[]): { results: string; configVersion?: string; conditionId?: string } {
  const out: { results?: string; configVersion?: string; conditionId?: string } = {};
  for (const arg of argv) {
    const match = arg.match(/^--(results|configVersion|conditionId)=(.+)$/);
    if (!match) throw new Error(`Invalid argument '${arg}'. Use --results=PATH and optional --configVersion=VALUE or --conditionId=HASH.`);
    const key = match[1] as "results" | "configVersion" | "conditionId";
    if (out[key] !== undefined) throw new Error(`Duplicate --${key}`);
    out[key] = match[2];
  }
  if (!out.results) throw new Error("--results=PATH is required; use an absolute path for pnpm --filter execution.");
  if (!out.configVersion && !out.conditionId) throw new Error("Provide --configVersion=VALUE or --conditionId=HASH.");
  return out as { results: string; configVersion?: string; conditionId?: string };
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const args = parseArgs(argv);
  const selector = {
    ...(args.configVersion ? { configVersion: args.configVersion } : {}),
    ...(args.conditionId ? { conditionId: args.conditionId } : {}),
  };
  console.log(await mergeResults(args.results, selector));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
