import { pathToFileURL } from "node:url";
import { loadEnvFile } from "./envfile.js";
import { CHECKPOINTS, DEFAULT_MATRIX, capsForDecisions, ticksForDecisions, type MatrixConfig } from "@pb/env";
import { PROVIDERS, getModel, type ModelInfo, type ProviderId } from "@pb/agents";
import { runEntry, type RunResult } from "./runner.js";

interface CliArgs {
  agent: "llm" | "scripted";
  model: string;
  provider?: ProviderId;
  harness: "json" | "narrated" | "tools";
  seeds: number[];
  /** The run's target: a checkpoint value (decisions). */
  max: number;
  /** Lowered dollar cap; the default is the target's cap. */
  maxUsd?: number;
  results: string;
}

/** A second SIGINT this soon after the first is the same Ctrl-C delivered twice, not a second Ctrl-C. */
const DUPLICATE_SIGINT_MS = 300;

/** Rough tokens per decision used for the pre-run cost estimate. */
export const EST_INPUT_TOKENS_PER_DECISION = 4_500;
export const EST_OUTPUT_TOKENS_PER_DECISION = 250;

/** Rough expected cost (USD) of a run with `target` decisions on `model`. */
export function expectedCostUsd(model: Pick<ModelInfo, "usdPerMTokIn" | "usdPerMTokOut">, target: number): number {
  return (target * EST_INPUT_TOKENS_PER_DECISION * model.usdPerMTokIn + target * EST_OUTPUT_TOKENS_PER_DECISION * model.usdPerMTokOut) / 1e6;
}

/** The one line printed before a run starts: target, cap and rough expected cost. */
export function budgetLine(target: number, maxUsd: number, model?: ModelInfo): string {
  const head = `target ${target.toLocaleString("en-US")} decisions (${ticksForDecisions(target).toLocaleString("en-US")} game ticks), spending cap $${maxUsd.toFixed(2)}`;
  return model
    ? `${head}, expected cost about $${expectedCostUsd(model, target).toFixed(2)} (${model.slug}; rough: ${EST_INPUT_TOKENS_PER_DECISION} input + ${EST_OUTPUT_TOKENS_PER_DECISION} output tokens per decision)`
    : `${head}, no model cost (scripted)`;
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
    const m = raw.match(/^--([a-zA-Z][a-zA-Z-]*)=(.*)$/);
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
    else if (key === "max" && /^\d+$/.test(value)) {
      if (!CHECKPOINTS.includes(Number(value))) throw new Error(`invalid value for '--max': ${value} (must be a checkpoint: ${CHECKPOINTS.join(", ")})`);
      args.max = Number(value);
    }
    else if (key === "max-usd" && value !== "" && Number.isFinite(Number(value)) && Number(value) > 0)
      args.maxUsd = Number(value);
    else if (key === "results" && value !== "") args.results = value;
    else if (!["agent", "model", "provider", "harness", "seeds", "max", "max-usd", "results"].includes(key))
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
    caps: (() => {
      const caps = capsForDecisions(args.max, DEFAULT_MATRIX.caps);
      return args.maxUsd !== undefined ? { ...caps, maxUsdEstimate: args.maxUsd } : caps;
    })(),
    entries: args.seeds.map((seed) => ({
      model: args.agent === "scripted" ? "scripted" : args.model,
      provider: args.agent === "scripted" ? undefined : args.provider,
      harness: args.harness,
      seed,
    })),
  };
  // First Ctrl-C: finish the current decision, end the run as "agent_stopped", write the summary
  // and exit 0. A second Ctrl-C exits immediately.
  let stopRequested = false;
  let firstAt = 0;
  const onSigint = (): void => {
    if (stopRequested) {
      // One Ctrl-C can reach this process twice (the terminal signals the whole process group and
      // pnpm/tsx relay it as well), so signals within a moment of the first count as the same one.
      if (Date.now() - firstAt < DUPLICATE_SIGINT_MS) return;
      console.error("second interrupt: exiting immediately");
      process.exit(130);
    }
    stopRequested = true;
    firstAt = Date.now();
    console.error("interrupt: finishing the current decision, then ending the run (Ctrl-C again to exit immediately)");
  };
  process.on("SIGINT", onSigint);
  let failed = false;
  try {
    for (const entry of matrix.entries) {
      if (stopRequested) break;
      let model: ModelInfo | undefined;
      try {
        model = args.agent === "llm" ? getModel(entry.model) : undefined;
      } catch { /* the runner reports an unknown model */ }
      console.log(budgetLine(args.max, matrix.caps.maxUsdEstimate, model));
      let r: RunResult;
      try {
        r = await runner(entry, matrix, args.results, {
          agent: args.agent,
          apiKey: apiKeyForEntry(entry, args.agent),
          shouldStop: () => stopRequested,
        });
      } catch (e) {
        failed = true;
        console.error(`entry failed: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      if (r.status === "crashed") failed = true;
      console.log(`${r.runId} ${r.status} score=${r.primaryScore}`);
    }
  } finally {
    process.off("SIGINT", onSigint);
  }
  return failed ? 1 : 0;
}

if (process.env.NODE_ENV !== "test" && import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main();
}
