import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import type { RunCondition, RunSummary } from "./score.js";
import type { CapsConfig, EnvConfig } from "@pb/env";

export interface AggregateSelector {
  /** Select one exact condition cohort. Required when several are present. */
  conditionId?: string;
  configVersion?: string;
}

export interface ResultsFile {
  generatedAt: string;
  configVersion: string;
  conditionId?: string;
  runs: RunSummary[];
  excluded: { legacy: number; invalid: number; mismatched: number; crashed: number };
}

function stable(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  return `{${Object.keys(value as Record<string, unknown>).sort().map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`).join(",")}}`;
}

export function conditionId(summary: RunSummary): string | undefined {
  const c = summary.condition;
  return c ? computeConditionId(c) : undefined;
}

/** Stable identity for the full benchmark condition, suitable for selectors. */
export function computeConditionId(condition: RunCondition): string | undefined {
  return isRunCondition(condition)
    ? createHash("sha256").update(stable(condition)).digest("hex")
    : undefined;
}

function isRunCondition(value: unknown): value is RunCondition {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const c = value as Record<string, unknown>;
  return typeof c.configVersion === "string" && c.configVersion.length > 0 &&
    typeof c.maxDecisions === "number" && Number.isInteger(c.maxDecisions) && c.maxDecisions > 0 &&
    typeof c.gameRevision === "string" && c.gameRevision.length > 0 &&
    typeof c.timingPolicy === "string" && c.timingPolicy.length > 0 &&
    typeof c.agent === "string" && c.agent.length > 0 &&
    typeof c.harness === "string" && c.harness.length > 0 &&
    typeof c.temperature === "number" && Number.isFinite(c.temperature) && c.temperature >= 0 &&
    typeof c.maxTokens === "number" && Number.isInteger(c.maxTokens) && c.maxTokens > 0 &&
    typeof c.repairLimit === "number" && Number.isInteger(c.repairLimit) && c.repairLimit >= 0 &&
    typeof c.promptHash === "string" && c.promptHash.length > 0 &&
    isEnvConfig(c.env) && isCapsConfig(c.caps);
}

function isEnvConfig(value: unknown): value is EnvConfig {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const e = value as Record<string, unknown>;
  const triggers = e.wakeupTriggers;
  return typeof e.wakeCheckTicks === "number" && Number.isInteger(e.wakeCheckTicks) && e.wakeCheckTicks > 0 &&
    typeof e.stuckTicks === "number" && Number.isInteger(e.stuckTicks) && e.stuckTicks > 0 &&
    typeof e.cadenceTicks === "number" && Number.isFinite(e.cadenceTicks) && e.cadenceTicks >= 0 &&
    typeof e.minWaitTicks === "number" && Number.isInteger(e.minWaitTicks) && e.minWaitTicks > 0 &&
    typeof e.maxWaitTicks === "number" && Number.isInteger(e.maxWaitTicks) && e.maxWaitTicks >= e.minWaitTicks &&
    typeof e.maxTicks === "number" && Number.isInteger(e.maxTicks) && e.maxTicks > 0 &&
    Array.isArray(triggers) && triggers.every((t) => t === "new_project_visible" || t === "stage_change" || t === "wire_exhausted") &&
    typeof e.checkpointEveryDecisions === "number" && Number.isInteger(e.checkpointEveryDecisions) && e.checkpointEveryDecisions > 0 &&
    typeof e.headless === "boolean";
}

function isCapsConfig(value: unknown): value is CapsConfig {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const c = value as Record<string, unknown>;
  return typeof c.maxLlmCalls === "number" && Number.isInteger(c.maxLlmCalls) && c.maxLlmCalls > 0 &&
    typeof c.maxTotalTokens === "number" && Number.isInteger(c.maxTotalTokens) && c.maxTotalTokens > 0 &&
    typeof c.maxUsdEstimate === "number" && Number.isFinite(c.maxUsdEstimate) && c.maxUsdEstimate > 0;
}

function isFiniteTokens(value: unknown): value is RunSummary["tokens"] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const t = value as Record<string, unknown>;
  return typeof t.prompt === "number" && Number.isFinite(t.prompt) && t.prompt >= 0 &&
    typeof t.completion === "number" && Number.isFinite(t.completion) && t.completion >= 0;
}

export async function mergeResults(resultsRoot: string, selector: AggregateSelector | string = {}): Promise<string> {
  const requested: AggregateSelector = typeof selector === "string" ? { configVersion: selector } : selector;
  const runsDir = path.join(resultsRoot, "runs");
  await mkdir(runsDir, { recursive: true });
  const ids = await readdir(runsDir);
  const runs: RunSummary[] = [];
  let legacy = 0;
  let invalid = 0;
  let mismatched = 0;
  let crashed = 0;
  for (const id of ids) {
    try {
      const raw = await readFile(path.join(runsDir, id, "summary.json"), "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (
        parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) &&
        typeof (parsed as RunSummary).primaryScore === "number" && Number.isFinite((parsed as RunSummary).primaryScore) &&
        typeof (parsed as RunSummary).runId === "string"
      ) {
        const summary = parsed as RunSummary;
        if (!summary.condition) {
          legacy++;
          continue;
        }
        if (!isRunCondition(summary.condition) || !isFiniteTokens(summary.tokens) ||
          typeof summary.ticksUsed !== "number" || !Number.isFinite(summary.ticksUsed) || summary.ticksUsed < 0) {
          invalid++;
          continue;
        }
        const id = conditionId(summary);
        if (!id) { invalid++; continue; }
        if (requested.conditionId && id !== requested.conditionId) { mismatched++; continue; }
        if (requested.configVersion && summary.condition.configVersion !== requested.configVersion) { mismatched++; continue; }
        // Infrastructure failures are not model results: count, don't rank.
        if (summary.status === "crashed") { crashed++; continue; }
        runs.push(summary);
      }
      else invalid++;
    } catch (error) {
      // Missing summaries are normal for incomplete runs; malformed files are
      // reported as invalid provenance/data.
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") invalid++;
    }
  }
  const cohorts = new Set(runs.map((r) => conditionId(r)));
  if (!requested.conditionId && cohorts.size > 1) {
    throw new Error(`Refusing to aggregate ${cohorts.size} incompatible condition cohorts; pass { conditionId } explicitly`);
  }
  // Ranking contract: primaryScore desc, then fewer game-ticks used, then
  // fewer decisions (tokens are not a tiebreak).
  runs.sort(
    (a, b) =>
      b.primaryScore - a.primaryScore ||
      a.ticksUsed - b.ticksUsed ||
      (a.decisions ?? Infinity) - (b.decisions ?? Infinity),
  );
  const first = runs[0];
  const out: ResultsFile = {
    generatedAt: new Date().toISOString(),
    configVersion: first?.condition?.configVersion ?? requested.configVersion ?? "v1",
    ...(first && { conditionId: conditionId(first) }),
    runs,
    excluded: { legacy, invalid, mismatched, crashed },
  };
  const dest = path.join(resultsRoot, "results.json");
  await writeFile(dest, JSON.stringify(out, null, 2));
  return dest;
}
