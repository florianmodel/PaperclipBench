import { pathToFileURL } from "node:url";
import { loadEnvFile } from "./envfile.js";
import { DEFAULT_MATRIX, capsForDecisions, type MatrixConfig } from "@pb/env";
import { PROVIDERS, getModel, type ProviderId } from "@pb/agents";
import { runEntry, type RunResult } from "./runner.js";

interface CliArgs {
  agent: "llm" | "scripted";
  model: string;
  provider?: ProviderId;
  harness: "json" | "narrated" | "tools";
  seeds: number[];
  max: number;
  results: string;
}

export function apiKeyForEntry(entry: { model: string; provider?: ProviderId }, agent: "llm" | "scripted"): string | undefined {
  if (agent === "scripted") return undefined;
  const provider = entry.provider ?? getModel(entry.model).provider;
  return process.env[PROVIDERS[provider].apiKeyEnv];
}

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    agent: "llm",
    model: "openai/gpt-4o-mini",
    harness: "narrated",
    seeds: [1],
    max: DEFAULT_MATRIX.maxDecisions,
    results: "results",
  };
  for (const raw of argv) {
    const m = raw.match(/^--([a-zA-Z]+)=(.*)$/);
    if (!m?.[1] || m[2] === undefined) throw new Error(`invalid argument '${raw}' (use --name=value)`);
    const key = m[1];
    const value = m[2];
    if (key === "agent" && (value === "llm" || value === "scripted")) args.agent = value;
    else if (key === "model" && value !== "") args.model = value;
    else if (key === "provider" && (value === "openrouter" || value === "opencode"))
      args.provider = value;
    else if (key === "harness" && (value === "json" || value === "narrated" || value === "tools"))
      args.harness = value;
    else if (key === "seeds" && value !== "") {
      const seeds = value.split(",").map((s) => Number(s.trim()));
      if (!seeds.every((n) => Number.isInteger(n) && n > 0)) throw new Error(`invalid seeds '${value}'`);
      if (new Set(seeds).size !== seeds.length) throw new Error(`duplicate seeds '${value}'`);
      args.seeds = seeds;
    }
    else if (key === "max" && value !== "" && Number.isInteger(Number(value)) && Number(value) >= 1)
      args.max = Number(value);
    else if (key === "results" && value !== "") args.results = value;
    else if (!["agent", "model", "provider", "harness", "seeds", "max", "results"].includes(key))
      throw new Error(`unknown argument '--${key}'`);
    else throw new Error(`invalid value for '--${key}'`);
  }
  return args;
}

export async function main(argv: string[] = process.argv.slice(2), runner: typeof runEntry = runEntry): Promise<number> {
  loadEnvFile();
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (e) {
    console.error(`argument error: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
  if (args.seeds.length === 0) {
    console.error("argument error: at least one positive seed is required");
    return 2;
  }
  const matrix: MatrixConfig = {
    ...DEFAULT_MATRIX,
    maxDecisions: args.max,
    caps: capsForDecisions(args.max, DEFAULT_MATRIX.caps),
    entries: args.seeds.map((seed) => ({
      model: args.agent === "scripted" ? "scripted" : args.model,
      provider: args.agent === "scripted" ? undefined : args.provider,
      harness: args.harness,
      seed,
    })),
  };
  let failed = false;
  for (const entry of matrix.entries) {
    let r: RunResult;
    try {
      r = await runner(entry, matrix, args.results, {
        agent: args.agent,
        apiKey: apiKeyForEntry(entry, args.agent),
      });
    } catch (e) {
      failed = true;
      console.error(`entry failed: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    if (r.status === "crashed") failed = true;
    console.log(`${r.runId} ${r.status} score=${r.primaryScore}`);
  }
  return failed ? 1 : 0;
}

if (process.env.NODE_ENV !== "test" && import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main();
}
