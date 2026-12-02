import { DEFAULT_ENV } from "@pb/env";
import { computeConditionId, type RunCondition } from "@pb/score";
import type { Ev } from "../src/util.js";

export const HASH = "a".repeat(64);

export function makeCondition(over: Partial<RunCondition> = {}): RunCondition {
  return {
    configVersion: "v2", checkpoints: [400, 1000, 3000], ticksPerDecision: 7500, env: DEFAULT_ENV,
    gameRevision: "rev", timingPolicy: "virtual", agent: "llm", harness: "json", temperature: 0.2, maxTokens: 4096, repairLimit: 2,
    promptHash: "p", ...over,
  };
}

/** A small valid model-track log: 2 decisions, the second needing one repair. Replies are json-harness replies. */
export function makeLog(condition = makeCondition()): { events: Ev[]; summary: Ev } {
  const meta = { eventSchema: 2, model: "m", harness: condition.harness, seed: 1, agent: condition.agent, configVersion: condition.configVersion, target: 400, caps: { maxLlmCalls: 9, maxTotalTokens: 1000, maxUsdEstimate: 10 }, condition };
  const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
  const noop = '{"type":"noop"}';
  const events: Ev[] = [
    { t: "run_start", tsWall: 0, meta },
    { t: "obs", seq: 1, ticks: 0, clockMs: 0, trigger: "cadence", snapHash: HASH },
    { t: "llm_req", seq: 1, attempt: 0, model: "m", reqHash: HASH },
    { t: "llm_resp", seq: 1, attempt: 0, usage, content: noop, toolCalls: null },
    { t: "action", seq: 1, ticks: 0, clockMs: 0, waitTicks: 300, action: { type: "noop" }, result: "ok", source: "llm", fromAttempt: 0 },
    { t: "obs", seq: 2, ticks: 30, clockMs: 300, trigger: "cadence", snapHash: HASH },
    { t: "llm_req", seq: 2, attempt: 0, model: "m", reqHash: HASH },
    { t: "llm_resp", seq: 2, attempt: 0, usage, content: "garbage", toolCalls: null },
    { t: "llm_req", seq: 2, attempt: 1, model: "m", reqHash: HASH },
    { t: "llm_resp", seq: 2, attempt: 1, usage, content: noop, toolCalls: null },
    { t: "action", seq: 2, ticks: 30, clockMs: 300, waitTicks: 300, action: { type: "noop" }, result: "ok", source: "llm", fromAttempt: 1 },
    { t: "run_end", reason: "max_decisions", ticks: 60, clockMs: 600, finalSnapHash: HASH, totals: { decisions: 2, totalClips: 0, usdEstimate: 0 } },
  ];
  const summary: Ev = {
    runId: "run1", model: "m", harness: condition.harness, seed: 1, agent: condition.agent, condition,
    status: "completed_max", primaryScore: 0, milestones: {}, milestonePoints: 0, totalClips: 0, ticksUsed: 60,
    tokens: { prompt: 30, completion: 15 }, usdEstimate: 0, llmCalls: 3,
    checkpoints: { "400": { score: 0, milestonePoints: 0, milestones: {}, totalClips: 0, ticks: 60, decisions: 2 } },
  };
  return { events, summary };
}

export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
export const idOf = (c: RunCondition) => computeConditionId(c)!;
