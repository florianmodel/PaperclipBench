import { pathToFileURL } from "node:url";
import { loadEnvFile } from "./envfile.js";
import { DEFAULT_MATRIX, type MatrixConfig } from "@pb/env";
import { PROVIDERS, type ProviderId } from "@pb/agents";
import { runEntry, type RunResult } from "./runner.js";
import { computeRunId } from "./runid.js";

interface CliArgs {
  agent: "llm" | "scripted";
  model: string;
  provider?: ProviderId;
  harness: "json" | "narrated" | "tools";
  seeds: number[];
  max: number;
  results: string;
}

function parseArgs(argv: string[]): CliArgs {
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
    if (!m?.[1] || m[2] === undefined) continue;
    const key = m[1];
    const value = m[2];
    if (key === "agent" && (value === "llm" || value === "scripted")) args.agent = value;
    else if (key === "model" && value !== "") args.model = value;
    else if (key === "provider" && (value === "openrouter" || value === "opencode"))
      args.provider = value;
    else if (key === "harness" && (value === "json" || value === "narrated" || value === "tools"))
      args.harness = value;
    else if (key === "seeds" && value !== "")
      args.seeds = value
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0);
    else if (key === "max" && value !== "" && Number.isFinite(Number(value)))
      args.max = Math.max(1, Math.floor(Number(value)));
    else if (key === "results" && value !== "") args.results = value;
  }
  return args;
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  loadEnvFile();
  const args = parseArgs(argv);
  const matrix: MatrixConfig = {
    ...DEFAULT_MATRIX,
    maxDecisions: args.max,
    entries: args.seeds.map((seed) => ({
      model: args.agent === "scripted" ? "scripted" : args.model,
      provider: args.agent === "scripted" ? undefined : args.provider,
      harness: args.harness,
      seed,
    })),
  };
  for (const entry of matrix.entries) {
    let r: RunResult;
    try {
      r = await runEntry(entry, matrix, args.results, {
        agent: args.agent,
        apiKey: entry.provider
          ? process.env[PROVIDERS[entry.provider].apiKeyEnv]
          : process.env.OPENROUTER_API_KEY,
      });
    } catch (e) {
      console.error(`entry failed: ${e instanceof Error ? e.message : String(e)}`);
      console.log(`${computeRunId(entry, matrix.configVersion, "1")} crashed score=0`);
      continue;
    }
    console.log(`${r.runId} ${r.status} score=${r.primaryScore}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
