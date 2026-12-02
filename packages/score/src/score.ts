import type { RunEndTotals } from "./events.js";
import { MILESTONES } from "./milestones.js";

// 4 points per order of magnitude, capped at 200 (10^50 clips, late in the
// probe stage), so the bonus keeps separating runs at every stage of the game.
export function clipBonus(totalClips: number): number {
  return Math.min(200, Math.floor(4 * Math.log10(1 + Math.max(0, totalClips))));
}

export function milestonePoints(ids: string[]): number {
  return ids.reduce((a, id) => a + (MILESTONES[id] ?? 0), 0);
}

// Single source of the primary-score math, used by summarizeLines and tests.
export function scoreFromMilestonesAndClips(milestoneIds: string[], totalClips: number): number {
  return milestonePoints(milestoneIds) + clipBonus(totalClips);
}

export interface RunSummaryInput {
  runId: string;
  model: string;
  harness: string;
  seed: number;
  agent: string;
  /** Provenance needed to compare runs fairly. Older summaries omit this. */
  condition?: RunCondition;
}

export interface RunCondition {
  configVersion: string;
  maxDecisions: number;
  env: unknown;
  caps: unknown;
  gameRevision: string;
  timingPolicy: string;
  /** Keep scripted and LLM harnesses in separate benchmark cohorts. */
  agent: string;
  harness: string;
  /** Sampling temperature sent on every LLM request. */
  temperature: number;
  /** max_tokens sent on every LLM request. */
  maxTokens: number;
  /** Invalid-reply retries allowed per decision. */
  repairLimit: number;
  /** Hash of the harness system prompt/template text. */
  promptHash: string;
}

export interface RunSummary extends RunSummaryInput {
  status: string;
  primaryScore: number;
  milestones: Record<string, number>; // id -> game-ticks when reached
  milestonePoints: number;
  totalClips: number;
  ticksUsed: number;
  /** Decisions made (run_end totals); older summaries omit this. */
  decisions?: number;
  tokens: { prompt: number; completion: number };
  usdEstimate: number;
  llmCalls: number;
}

const STATUS_BY_REASON: Record<string, string> = {
  endgame: "completed_endgame",
  max_decisions: "completed_max",
  tick_budget: "completed_ticks",
  stuck: "stuck",
  budget_exhausted: "budget_exhausted",
  crashed: "crashed",
  agent_stopped: "stopped_by_agent",
};

function asNumber(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

// Lines arrive as untrusted strings; shapes follow RunEvent but every field is
// read defensively so a malformed log degrades to defaults instead of throwing.
export function summarizeLines(lines: string[], input: RunSummaryInput): RunSummary {
  const milestones: Record<string, number> = {};
  let totalClips = 0;
  let ticksUsed = 0;
  let decisions: number | undefined;
  let tokensPrompt = 0;
  let tokensCompletion = 0;
  let calls = 0;
  let usdEstimate = 0;
  let reason = "incomplete";

  for (const line of lines) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) continue;
    const e = parsed as Record<string, unknown>;

    switch (e.t) {
      case "milestone": {
        const ticks = asNumber(e.ticks);
        if (typeof e.id === "string" && ticks !== undefined) milestones[e.id] = ticks;
        break;
      }
      case "llm_resp": {
        const usage = asRecord(e.usage) as Partial<{
          prompt_tokens: unknown;
          completion_tokens: unknown;
        }> | undefined;
        tokensPrompt += asNumber(usage?.prompt_tokens) ?? 0;
        tokensCompletion += asNumber(usage?.completion_tokens) ?? 0;
        calls += 1;
        break;
      }
      case "run_end": {
        if (typeof e.reason === "string") reason = e.reason;
        ticksUsed = asNumber(e.ticks) ?? ticksUsed;
        const totals = asRecord(e.totals) as Partial<RunEndTotals> | undefined;
        const usdFromTotals = asNumber(totals?.usdEstimate);
        if (usdFromTotals !== undefined) usdEstimate = usdFromTotals;
        decisions = asNumber(totals?.decisions) ?? decisions;
        const clipsFromTotals = asNumber(totals?.totalClips);
        if (clipsFromTotals !== undefined) totalClips = clipsFromTotals;
        break;
      }
      default:
        break;
    }
  }

  const ids = Object.keys(milestones);
  return {
    ...input,
    status: STATUS_BY_REASON[reason] ?? reason,
    primaryScore: scoreFromMilestonesAndClips(ids, totalClips),
    milestones,
    milestonePoints: milestonePoints(ids),
    totalClips,
    ticksUsed,
    ...(decisions !== undefined && { decisions }),
    tokens: { prompt: tokensPrompt, completion: tokensCompletion },
    usdEstimate,
    llmCalls: calls,
  };
}
