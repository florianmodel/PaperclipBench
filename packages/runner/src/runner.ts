import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  resolveGameIdentity,
  stageOf,
  type Action,
  type MatrixConfig,
} from "@pb/env";
import { CHECKPOINTS, DEFAULT_REPAIR_LIMIT, TICKS_PER_DECISION } from "@pb/env";
import { GAME_REVISION, TIMING_POLICY } from "@pb/env";
import { ConversationBuffer, getHarness, promptFingerprint, type Harness, type LastAction, type ParseResult } from "@pb/harnesses";
import {
  CapsAccountant,
  OpenRouterClient,
  ProviderRefusedError,
  resolveModelRoute,
  type ChatMessage,
  type CompleteResult,
  type ModelInfo,
} from "@pb/agents";
import { type EndReason, type RunCondition, type RunSummary, computeConditionId } from "@pb/score";
import { scriptedDecision } from "./bots/scripted.js";
import { computeRunId } from "./runid.js";
import { GameSession, sha256Hex, type ActMeta } from "./session.js";

export interface Entry {
  model: string;
  provider?: "openrouter" | "opencode";
  harness: "json" | "narrated" | "tools";
  seed: number;
}

export interface RunOptions {
  agent: "llm" | "scripted";
  apiKey?: string;
  /**
   * Polled between decisions. Once it returns true the current decision is finished and the run
   * ends with reason "agent_stopped" (a clean stop, scored like any other run).
   */
  shouldStop?: () => boolean;
  /** Use this client instead of building one from the registry (tests, rebuilding a run from its logged replies). */
  client?: Pick<OpenRouterClient, "complete">;
}

export interface RunResult {
  runId: string;
  status: string;
  primaryScore: number;
}

interface AccountingTotals {
  decisions: number;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  usdEstimate: number;
}

const REPAIR_LIMIT = DEFAULT_REPAIR_LIMIT;
// Sampling parameters are passed explicitly on every request and recorded in
// the run condition, so a provider/default change cannot silently mix cohorts.
export const TEMPERATURE = 0.2;
export const MAX_TOKENS = 4096;

/**
 * The run condition: everything that must match for two runs to be comparable.
 * The single source for model runs, agent runs and `official.json`. It deliberately holds
 * neither the run's target nor its spending caps (those go to run_start meta), so runs with
 * different targets share one condition per harness and agent kind.
 */
export function buildCondition(
  cfg: MatrixConfig,
  gameRevision: string,
  agent: RunCondition["agent"],
  harness: Entry["harness"],
): RunCondition {
  return {
    configVersion: cfg.configVersion,
    checkpoints: [...CHECKPOINTS],
    ticksPerDecision: TICKS_PER_DECISION,
    env: cfg.env,
    gameRevision,
    timingPolicy: TIMING_POLICY,
    agent,
    harness,
    temperature: TEMPERATURE,
    maxTokens: MAX_TOKENS,
    repairLimit: REPAIR_LIMIT,
    promptHash: promptFingerprint(getHarness(harness)),
  };
}

// "May I make another call?" - asked BEFORE each request so the reply to a
// call that was allowed is always used. Independent of CapsAccountant.exceeded()
// semantics.
function mayCall(caps: CapsAccountant): boolean {
  const { used, limits } = caps;
  return (
    used.calls < limits.maxLlmCalls &&
    used.promptTokens + used.completionTokens < limits.maxTotalTokens &&
    used.usdEstimate < limits.maxUsdEstimate
  );
}

export function runIdConfig(entry: Entry, cfg: MatrixConfig, gameRevision: string, agent: string) {
  return {
    maxDecisions: cfg.maxDecisions,
    env: cfg.env,
    caps: cfg.caps,
    gameRevision,
    timingPolicy: TIMING_POLICY,
    agent,
    sampling: {
      temperature: TEMPERATURE,
      maxTokens: MAX_TOKENS,
      repairLimit: REPAIR_LIMIT,
      promptHash: promptFingerprint(getHarness(entry.harness)),
    },
  };
}

// OpenAI-style tool calls arrive as name+args pairs; the tools harness parses
// exactly that envelope shape.
function parseToolEnvelope(harness: Harness, res: CompleteResult): ParseResult {
  const tc = res.toolCalls?.[0];
  if (!tc) return { ok: false, error: "no tool call" };
  return harness.parse(JSON.stringify({ name: tc.name, args: tc.args }));
}

// Recover durable accounting for audit. Interrupted runs are never automatically replayed.
export function carriedTotals(lines: string[]): AccountingTotals {
  const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  let baselineIndex = -1;
  let baseline: AccountingTotals = { decisions: 0, calls: 0, promptTokens: 0, completionTokens: 0, usdEstimate: 0 };
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] ?? "";
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (parsed === null || typeof parsed !== "object") continue;
    const rec = parsed as { t?: unknown; totals?: unknown };
    if (rec.t !== "run_end" && rec.t !== "accounting") continue;
    if (rec.totals === null || typeof rec.totals !== "object") break;
    const tot = rec.totals as Record<string, unknown>;
    baseline = {
      decisions: num(tot.decisions),
      calls: num(tot.calls),
      promptTokens: num(tot.promptTokens),
      completionTokens: num(tot.completionTokens),
      usdEstimate: num(tot.usdEstimate),
    };
    baselineIndex = i;
    break;
  }
  // An llm_req is flushed before entering the provider. If the process dies
  // in that call, there is no response/accounting event, so reserve the call
  // in the audit. An interrupted run is rejected rather than replayed.
  let pendingRequests = 0;
  for (let i = baselineIndex + 1; i < lines.length; i++) {
    try {
      const e = JSON.parse(lines[i] ?? "") as { t?: string };
      if (e.t === "llm_req") pendingRequests++;
      if (e.t === "llm_resp") pendingRequests = Math.max(0, pendingRequests - 1);
    } catch { /* tolerate a truncated final JSONL line */ }
  }
  return { ...baseline, calls: baseline.calls + pendingRequests };
}

export async function runEntry(
  entry: Entry,
  cfg: MatrixConfig,
  resultsRoot: string,
  opts: RunOptions,
): Promise<RunResult> {
  const gameDir = path.resolve(import.meta.dirname, "../../env/game");
  const gameRevision = resolveGameIdentity(gameDir, GAME_REVISION);
  const runId = computeRunId(entry, cfg.configVersion, "2", runIdConfig(entry, cfg, gameRevision, opts.agent));
  const runDir = path.join(resultsRoot, "runs", runId);

  const condition = buildCondition(cfg, gameRevision, opts.agent, entry.harness);
  // Claim the identity before any side effects. A second process or a killed
  // run cannot silently restart, reset budgets, or mix logs with a fresh game.
  await mkdir(path.dirname(runDir), { recursive: true });
  try {
    await mkdir(runDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    let prev: Partial<RunSummary> | null = null;
    try {
      prev = JSON.parse(await readFile(path.join(runDir, "summary.json"), "utf8"));
    } catch { /* no safely completed result */ }
    if (prev && prev.runId === runId &&
      ["completed_endgame", "completed_max", "completed_ticks", "stuck", "budget_exhausted", "stopped_by_agent"].includes(prev.status ?? "") &&
      typeof prev.primaryScore === "number" && Number.isFinite(prev.primaryScore) &&
      prev.condition && computeConditionId(prev.condition) === computeConditionId(condition)) {
      return { runId, status: prev.status!, primaryScore: prev.primaryScore };
    }
    throw new Error(`Interrupted, crashed, or invalid run ${runId}: automatic resume is disabled. Preserve ${runDir}; review prior spending before retrying in a fresh results root.`);
  }
  const harness = getHarness(entry.harness);
  const carried: AccountingTotals = { decisions: 0, calls: 0, promptTokens: 0, completionTokens: 0, usdEstimate: 0 };
  const session = await GameSession.start({
    seed: entry.seed,
    harness,
    cfg,
    runDir,
    runId,
    model: entry.model,
    agent: opts.agent,
    condition,
  });
  const log = session.log;

  const caps = new CapsAccountant(cfg.caps, carried);
  let endReason: EndReason | null = null;
  const totalsExtra = () => ({
    calls: caps.used.calls,
    promptTokens: caps.used.promptTokens,
    completionTokens: caps.used.completionTokens,
    usdEstimate: caps.used.usdEstimate,
  });

  try {
    let llm: { model: ModelInfo; client: Pick<OpenRouterClient, "complete"> } | null = null;
    if (opts.agent === "llm") {
      const { model, provider } = resolveModelRoute(entry.model, entry.provider);
      // Gateway variants (e.g. OpenCode Go vs Zen) may use a different base
      // URL with the same wire format - <PROVIDER>_BASE_URL overrides it.
      const envBaseUrl = process.env[`${provider.id.toUpperCase()}_BASE_URL`];
      llm = {
        model,
        client: opts.client ?? new OpenRouterClient({
          apiKey: opts.apiKey ?? process.env[provider.apiKeyEnv] ?? "",
          baseUrl: envBaseUrl || provider.baseUrl,
        }),
      };
    }
    const buffer = new ConversationBuffer(harness.systemPrompt(cfg.maxDecisions));
    let lastStage = -1;

    while (!endReason) {
      // Asked before observing so a stop or an exhausted budget leaves no dangling obs.
      if (opts.shouldStop?.()) {
        endReason = "agent_stopped";
        break;
      }
      if (llm && !mayCall(caps)) {
        endReason = "budget_exhausted";
        log.append({ t: "budget_exhausted", usage: { ...caps.used } });
        break;
      }
      const ob = await session.observe();
      const snap = ob.snap;
      for (const id of ob.newMilestones) buffer.noteMilestone(id);
      const stage = stageOf(snap);
      if (stage !== lastStage) {
        buffer.noteStage(stage);
        lastStage = stage;
      }
      const seq = ob.seq;

      let action: Action;
      let waitTicks: number | undefined;
      let meta: ActMeta;
      let reply = "";
      let chosenTool: { id: string; name: string; args: string } | undefined;
      if (!llm) {
        action = scriptedDecision(snap);
        meta = { source: "scripted", fromAttempt: null };
      } else {
        let parseError: string | null = null;
        action = { type: "noop" };
        waitTicks = undefined;
        meta = { source: "fallback_noop", fromAttempt: null };
        for (let attempt = 0; attempt <= REPAIR_LIMIT; attempt++) {
          const messages: ChatMessage[] = parseError
            ? [
                ...buffer.compose(ob.rendered),
                {
                  role: "user",
                  content: `Your previous reply was invalid: ${parseError}. Reply again with exactly one valid action object.`,
                },
              ]
            : buffer.compose(ob.rendered);
          if (!mayCall(caps)) {
            endReason = "budget_exhausted";
            log.append({ t: "budget_exhausted", usage: { ...caps.used } });
            break;
          }
          log.append({ t: "llm_req", seq, attempt, model: entry.model, reqHash: sha256Hex(JSON.stringify(messages)) });
          // Make the in-flight request durable before handing control to
          // the provider. Recovery can then charge an interrupted call.
          await log.flush();
          let res: Awaited<ReturnType<OpenRouterClient["complete"]>>;
          try {
            res = await llm.client.complete({
              model: llm.model.slug,
              messages,
              tools: harness.tools?.(snap),
              temperature: TEMPERATURE,
              maxTokens: MAX_TOKENS,
            });
          } catch (e) {
            if (!(e instanceof ProviderRefusedError)) throw e;
            // Out of credit or over the key's limit: the run ends as if its
            // spending cap were reached, so it can still be submitted.
            log.append({ t: "provider_refused", seq, attempt, status: e.status, message: e.message.slice(0, 300) });
            log.append({ t: "budget_exhausted", usage: { ...caps.used } });
            endReason = "budget_exhausted";
            break;
          }
          log.append({
            t: "llm_resp",
            seq,
            attempt,
            usage: res.usage,
            content: res.content ?? "",
            toolCalls: res.toolCalls ?? null,
          });
          caps.recordUsage(llm.model, res.usage.prompt_tokens, res.usage.completion_tokens, {
            cachedTokens: res.usage.cached_tokens,
            cacheWriteTokens: res.usage.cache_write_tokens,
          });
          log.append({
            t: "accounting",
            totals: { decisions: seq, ...totalsExtra() },
          });
          // Persist response and cumulative spending before parsing or
          // executing the action, both of which may throw.
          await log.flush();
          const parsed =
            harness.id === "tools" ? parseToolEnvelope(harness, res) : harness.parse(res.content);
          if (parsed.ok) {
            action = parsed.action;
            waitTicks = parsed.waitTicks;
            reply = res.content;
            meta = { source: "llm", fromAttempt: attempt };
            if (harness.id === "tools" && res.toolCalls?.[0]) {
              const tc = res.toolCalls[0];
              chosenTool = { id: `call_${seq}`, name: tc.name, args: tc.args || "{}" };
            }
            break;
          }
          parseError = parsed.error;
        }
        if (endReason) {
          // This decision's obs is already logged and every obs needs exactly
          // one action, so close it with the documented fallback noop.
          await session.act({ type: "noop" }, { source: "fallback_noop", fromAttempt: null });
          break;
        }
        buffer.push(ob.rendered, reply, chosenTool);
      }

      const r = await session.act(action, { ...meta, ...(waitTicks !== undefined && { waitTicks }) });
      if (llm) buffer.recordResult(`${r.result}${r.detail && r.detail !== r.result ? `: ${r.detail}` : ""}`);
      if (r.done) endReason = r.done;
      else if (opts.shouldStop?.()) endReason = "agent_stopped";
    }
  } catch (e) {
    endReason = "crashed";
    log.append({ t: "error", message: e instanceof Error ? e.message : String(e) });
  }

  const summary = await session.end(endReason ?? "max_decisions", totalsExtra());
  return { runId, status: summary.status, primaryScore: summary.primaryScore };
}
