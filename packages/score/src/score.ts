import { CHECKPOINTS } from "@pb/env";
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

/**
 * Everything that must match for two runs to be comparable. It does not contain the run's
 * target or spending caps (those are in run_start meta), so runs with different targets
 * share one condition per harness and agent kind.
 */
export interface RunCondition {
  configVersion: string;
  /** Decision counts at which a run is scored. Checkpoint N is N decisions and N x ticksPerDecision ticks. */
  checkpoints: number[];
  ticksPerDecision: number;
  env: unknown;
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

/** The run's score at one budget checkpoint. */
export interface CheckpointSummary {
  score: number;
  milestonePoints: number;
  /** id -> game ticks when reached, for milestones reached within this checkpoint. */
  milestones: Record<string, number>;
  totalClips: number;
  /** Game ticks used (virtual clock) at the checkpoint. */
  ticks: number;
  decisions: number;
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
  /**
   * Score at each budget checkpoint, keyed by N. The first checkpoint ("400") is always present
   * (the final state if the run ended before it). A larger N is present if the run reached it
   * (a checkpoint event exists) or ended in endgame, as long as N is within the run's target.
   * primaryScore is the score at the largest included checkpoint.
   */
  checkpoints: Record<string, CheckpointSummary>;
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
  let target: number | undefined;
  let endClockMs: number | undefined;
  let lastActionSeq = 0;
  const reached: Array<{ id: string; ticks: number; decision: number }> = [];
  const checkpointEvents: Array<{ n: number; seq: number; clockMs: number; totalClips: number; before: number }> = [];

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
      case "run_start": {
        target = asNumber(asRecord(e.meta)?.target);
        break;
      }
      case "action": {
        lastActionSeq = asNumber(e.seq) ?? lastActionSeq;
        break;
      }
      case "milestone": {
        const ticks = asNumber(e.ticks);
        if (typeof e.id === "string" && ticks !== undefined) {
          milestones[e.id] = ticks;
          reached.push({ id: e.id, ticks, decision: lastActionSeq });
        }
        break;
      }
      case "checkpoint": {
        // Budget checkpoints carry `n`; the legacy periodic-save event of the same name does not.
        const n = asNumber(e.n), seq = asNumber(e.seq), clockMs = asNumber(e.clockMs), clips = asNumber(e.totalClips);
        if (n !== undefined && seq !== undefined && clockMs !== undefined && clips !== undefined && !checkpointEvents.some((c) => c.n === n)) {
          checkpointEvents.push({ n, seq, clockMs, totalClips: clips, before: reached.length });
        }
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
        endClockMs = asNumber(e.clockMs) ?? endClockMs;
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
  const checkpoints = summarizeCheckpoints({
    list: input.condition?.checkpoints ?? CHECKPOINTS,
    target, reason, reached, checkpointEvents, milestones, totalClips,
    ticks: endClockMs !== undefined ? endClockMs / MS_PER_TICK : ticksUsed,
    decisions: decisions ?? lastActionSeq,
  });
  const largest = Object.keys(checkpoints).map(Number).sort((a, b) => a - b).pop();
  const primary = largest !== undefined ? checkpoints[String(largest)]!.score : scoreFromMilestonesAndClips(ids, totalClips);
  return {
    ...input,
    status: STATUS_BY_REASON[reason] ?? reason,
    primaryScore: primary,
    milestones,
    milestonePoints: milestonePoints(ids),
    totalClips,
    ticksUsed,
    ...(decisions !== undefined && { decisions }),
    tokens: { prompt: tokensPrompt, completion: tokensCompletion },
    usdEstimate,
    llmCalls: calls,
    checkpoints,
  };
}

const MS_PER_TICK = 10;

interface CheckpointInputs {
  list: readonly number[];
  target: number | undefined;
  reason: string;
  reached: Array<{ id: string; ticks: number; decision: number }>;
  checkpointEvents: Array<{ n: number; seq: number; clockMs: number; totalClips: number; before: number }>;
  milestones: Record<string, number>;
  totalClips: number;
  ticks: number;
  decisions: number;
}

/**
 * Score at each checkpoint (see RunSummary.checkpoints). A milestone counts at checkpoint N when
 * it was reached before the checkpoint was taken: at or before its clock and within its decision
 * count. The log orders them exactly so (milestones are logged before the checkpoint of their step).
 */
function summarizeCheckpoints(x: CheckpointInputs): Record<string, CheckpointSummary> {
  const list = [...x.list].filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
  const out: Record<string, CheckpointSummary> = {};
  const build = (ms: Record<string, number>, totalClips: number, ticks: number, decisions: number): CheckpointSummary => {
    const ids = Object.keys(ms);
    return { score: scoreFromMilestonesAndClips(ids, totalClips), milestonePoints: milestonePoints(ids), milestones: ms, totalClips, ticks, decisions };
  };
  list.forEach((n, i) => {
    const ev = x.checkpointEvents.find((c) => c.n === n);
    if (ev) {
      const ms: Record<string, number> = {};
      for (const m of x.reached.slice(0, ev.before)) ms[m.id] = m.ticks;
      out[String(n)] = build(ms, ev.totalClips, ev.clockMs / MS_PER_TICK, ev.seq);
    } else if (i === 0 || (x.reason === "endgame" && (x.target === undefined || n <= x.target))) {
      out[String(n)] = build({ ...x.milestones }, x.totalClips, x.ticks, x.decisions);
    }
  });
  return out;
}
