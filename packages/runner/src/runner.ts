import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  PaperclipEnv,
  resolveGameIdentity,
  stageOf,
  type Action,
  type EnvConfig,
  type MatrixConfig,
  type Snapshot,
} from "@pb/env";
import { DEFAULT_REPAIR_LIMIT } from "@pb/env";
import { GAME_REVISION, MODEL_TIME_POLICY } from "@pb/env";
import { ConversationBuffer, getHarness, promptFingerprint, type Harness, type LastAction, type ParseResult } from "@pb/harnesses";
import {
  CapsAccountant,
  OpenRouterClient,
  resolveModelRoute,
  type ChatMessage,
  type CompleteResult,
  type ModelInfo,
} from "@pb/agents";
import { detectMilestones, summarizeLines, type EndReason, type RunCondition, type RunSummary, computeConditionId } from "@pb/score";
import { scriptedDecision } from "./bots/scripted.js";
import { computeRunId } from "./runid.js";
import { EventLog } from "./eventlog.js";
import { snapshotStateKey, StuckDetector } from "./earlystop.js";

export interface Entry {
  model: string;
  provider?: "openrouter" | "opencode";
  harness: "json" | "narrated" | "tools";
  seed: number;
}

export interface RunOptions {
  agent: "llm" | "scripted";
  apiKey?: string;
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

// Game-tick polling while waiting for the next decision. Kept short so the
// decision interval is not overshot by host-dependent wall time.
const POLL_MS = 20;
// Stuck detection used to be 30 polls at 200ms (~6s wall time).
const STUCK_WINDOW_MS = 6000;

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
    modelTimePolicy: MODEL_TIME_POLICY,
    agent,
    sampling: {
      temperature: TEMPERATURE,
      maxTokens: MAX_TOKENS,
      repairLimit: REPAIR_LIMIT,
      promptHash: promptFingerprint(getHarness(entry.harness)),
    },
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function unpurchasedProjectIds(s: Snapshot): string[] {
  return s.projects.filter((p) => !p.purchased).map((p) => p.id);
}

function firedWakeups(
  prev: Snapshot,
  curr: Snapshot,
  enabled: EnvConfig["wakeupTriggers"],
): string[] {
  const out: string[] = [];
  const before = new Set(unpurchasedProjectIds(prev));
  const after = new Set(unpurchasedProjectIds(curr));
  for (const t of enabled) {
    if (t === "new_project_visible" && [...after].some((id) => !before.has(id))) out.push(t);
    if (t === "stage_change" && stageOf(prev) !== stageOf(curr)) out.push(t);
    if (t === "wire_exhausted" && prev.wire >= 1 && curr.wire < 1) out.push(t);
  }
  return out;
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

async function writeJsonAtomically(file: string, value: unknown): Promise<void> {
  const temp = `${file}.tmp-${process.pid}`;
  await writeFile(temp, JSON.stringify(value));
  await rename(temp, file);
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

  const condition: RunCondition = {
    configVersion: cfg.configVersion,
    maxDecisions: cfg.maxDecisions,
    env: cfg.env,
    caps: cfg.caps,
    gameRevision,
    timingPolicy: MODEL_TIME_POLICY,
    agent: opts.agent,
    harness: entry.harness,
    temperature: TEMPERATURE,
    maxTokens: MAX_TOKENS,
    repairLimit: REPAIR_LIMIT,
    promptHash: promptFingerprint(getHarness(entry.harness)),
  };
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
      ["completed_endgame", "completed_max", "stuck", "budget_exhausted"].includes(prev.status ?? "") &&
      typeof prev.primaryScore === "number" && Number.isFinite(prev.primaryScore) &&
      prev.condition && computeConditionId(prev.condition) === computeConditionId(condition)) {
      return { runId, status: prev.status!, primaryScore: prev.primaryScore };
    }
    throw new Error(`Interrupted, crashed, or invalid run ${runId}: automatic resume is disabled. Preserve ${runDir}; review prior spending before retrying in a fresh results root.`);
  }
  const log = new EventLog(runDir, runId);
  const checkpointPath = path.join(runDir, "checkpoint.json");
  const carried: AccountingTotals = { decisions: 0, calls: 0, promptTokens: 0, completionTokens: 0, usdEstimate: 0 };

  log.append({
    t: "run_start",
    tsWall: Date.now(),
    meta: {
      model: entry.model,
      harness: entry.harness,
      seed: entry.seed,
      agent: opts.agent,
      tickFactor: cfg.env.tickFactor,
      configVersion: cfg.configVersion,
      modelTimePolicy: MODEL_TIME_POLICY,
      resumed: false,
      condition,
    },
  });

  let env: PaperclipEnv;
  try {
    env = await PaperclipEnv.create({ headless: cfg.env.headless, tickFactor: cfg.env.tickFactor, seed: entry.seed });
  } catch (e) {
    log.append({ t: "error", message: `env create failed: ${e instanceof Error ? e.message : String(e)}` });
    await log.flush();
    throw e;
  }

  try {
    await env.newRun();

    const harness = getHarness(entry.harness);
    const caps = new CapsAccountant(cfg.caps, carried);
    let llm: { model: ModelInfo; client: OpenRouterClient } | null = null;
    if (opts.agent === "llm") {
      const { model, provider } = resolveModelRoute(entry.model, entry.provider);
      // Gateway variants (e.g. OpenCode Go vs Zen) may use a different base
      // URL with the same wire format - <PROVIDER>_BASE_URL overrides it.
      const envBaseUrl =
        process.env[`${provider.id.toUpperCase()}_BASE_URL`];
      llm = {
        model,
        client: new OpenRouterClient({
          apiKey:
            opts.apiKey ??
            process.env[provider.apiKeyEnv] ??
            "",
          baseUrl: envBaseUrl || provider.baseUrl,
        }),
      };
    }
    const buffer = new ConversationBuffer(harness.systemPrompt());
    const stuck = new StuckDetector(Math.ceil(STUCK_WINDOW_MS / POLL_MS));
    let prevSnap: Snapshot | null = null;
    let seq = carried.decisions;
    let endReason: EndReason | null = null;
    let lastActTicks = 0;
    let lastStage = -1;
    const milestonesSeen = new Set<string>();
    let modelClockPaused = false;
    let lastAction: LastAction | null = null;

    try {
      while (!endReason && seq < cfg.maxDecisions) {
        if (llm) {
          await env.pause();
          modelClockPaused = true;
        }
        const snap = await env.snapshot();
        const first = prevSnap === null;

        if (prevSnap) {
          for (const id of detectMilestones(prevSnap, snap)) {
            if (milestonesSeen.has(id)) continue;
            milestonesSeen.add(id);
            buffer.noteMilestone(id);
            log.append({ t: "milestone", id, ticks: snap.ticks });
          }
        }
        const stage = stageOf(snap);
        if (stage !== lastStage) {
          buffer.noteStage(stage);
          lastStage = stage;
        }

        let trigger = "cadence";
        if (llm) {
          const wakeups = prevSnap ? firedWakeups(prevSnap, snap, cfg.env.wakeupTriggers) : [];
          const dueToTicks = snap.ticks - lastActTicks >= cfg.env.cadenceTicks;
          if (!first && !dueToTicks && wakeups.length === 0) {
            // No per-poll log line: at fast polling it would flood the log.
            if (stuck.push(snapshotStateKey(snap))) {
              endReason = "stuck";
              log.append({ t: "stuck", ticks: snap.ticks });
            }
            prevSnap = snap;
            await log.flush();
            await env.resume();
            modelClockPaused = false;
            if (!endReason) await sleep(POLL_MS);
            continue;
          }
          if (wakeups.length > 0) trigger = "wakeup";
        }

        // Keep the current observed state for terminal/error accounting.
        prevSnap = snap;
        if (llm && !mayCall(caps)) {
          endReason = "budget_exhausted";
          log.append({
            t: "budget_exhausted",
            usage: { ...caps.used },
          });
          await env.resume();
          modelClockPaused = false;
          break;
        }

        seq++;
        lastActTicks = snap.ticks;
        log.append({ t: "obs", seq, ticks: snap.ticks, trigger });

        let action: Action;
        let reply = "";
        let chosenTool: { id: string; name: string; args: string } | undefined;
        let validReply = true;
        if (!llm) {
          action = scriptedDecision(snap);
        } else {
          const obs = harness.render(snap, lastAction);
          let parseError: string | null = null;
          action = { type: "noop" };
          validReply = false;
          for (let attempt = 0; attempt <= REPAIR_LIMIT; attempt++) {
            const messages: ChatMessage[] = parseError
              ? [
                  ...buffer.compose(obs),
                  {
                    role: "user",
                    content: `Your previous reply was invalid: ${parseError}. Reply again with exactly one valid action object.`,
                  },
                ]
              : buffer.compose(obs);
            if (!mayCall(caps)) {
              endReason = "budget_exhausted";
              log.append({ t: "budget_exhausted", usage: { ...caps.used } });
              break;
            }
            log.append({ t: "llm_req", seq, model: entry.model });
            // Make the in-flight request durable before handing control to
            // the provider. Recovery can then charge an interrupted call.
            await log.flush();
            const res = await llm.client.complete({
              model: llm.model.slug,
              messages,
              tools: harness.tools?.(snap),
              temperature: TEMPERATURE,
              maxTokens: MAX_TOKENS,
            });
            log.append({ t: "llm_resp", seq, usage: res.usage });
            caps.recordUsage(llm.model, res.usage.prompt_tokens, res.usage.completion_tokens);
            log.append({
              t: "accounting",
              totals: {
                decisions: seq,
                calls: caps.used.calls,
                promptTokens: caps.used.promptTokens,
                completionTokens: caps.used.completionTokens,
                usdEstimate: caps.used.usdEstimate,
              },
            });
            // Persist response and cumulative spending before parsing or
            // executing the action, both of which may throw.
            await log.flush();
            const parsed =
              harness.id === "tools"
                ? parseToolEnvelope(harness, res)
                : harness.parse(res.content);
            if (parsed.ok) {
              action = parsed.action;
              reply = res.content;
              validReply = true;
              if (harness.id === "tools" && res.toolCalls?.[0]) {
                const tc = res.toolCalls[0];
                chosenTool = { id: `call_${seq}`, name: tc.name, args: tc.args || "{}" };
              }
              break;
            }
            parseError = parsed.error;
          }
          if (endReason) {
            await env.resume();
            modelClockPaused = false;
            break;
          }
          buffer.push(obs, reply, chosenTool);
        }

        if (endReason) {
          if (modelClockPaused) {
            await env.resume();
            modelClockPaused = false;
          }
          break;
        }

        const ex = await env.execute(action, snap);
        log.append({
          t: "action",
          seq,
          result: ex.ok ? "ok" : ex.reason,
          detail: ex.detail,
          action,
        });

        {
          const result = ex.ok ? "ok" : ex.reason;
          lastAction = {
            action,
            result,
            ...(llm && !validReply
              ? { detail: "no valid action in reply; noop executed" }
              : ex.detail
                ? { detail: ex.detail }
                : {}),
          };
          if (llm) buffer.recordResult(`${result}${ex.detail && ex.detail !== result ? `: ${ex.detail}` : ""}`);
        }

        const afterSnap = await env.snapshot();
        for (const id of detectMilestones(snap, afterSnap)) {
          if (milestonesSeen.has(id)) continue;
          milestonesSeen.add(id);
          buffer.noteMilestone(id);
          log.append({ t: "milestone", id, ticks: afterSnap.ticks });
        }
        if (stuck.push(snapshotStateKey(afterSnap)) && !first) {
          endReason = "stuck";
          log.append({ t: "stuck", ticks: snap.ticks });
        }

        if (stageOf(afterSnap) === 3 && afterSnap.exploredPct >= 99.999) endReason = "endgame";

        if (seq % cfg.env.checkpointEveryDecisions === 0) {
          await writeJsonAtomically(checkpointPath, await env.checkpoint());
          log.append({ t: "checkpoint", ticks: afterSnap.ticks });
        }

        await log.flush();
        prevSnap = afterSnap;
        if (modelClockPaused) {
          await env.resume();
          modelClockPaused = false;
        }
        if (!endReason) await sleep(25);
      }
    } catch (e) {
      if (modelClockPaused) {
        await env.resume().catch(() => {});
        modelClockPaused = false;
      }
      endReason = "crashed";
      log.append({ t: "error", message: e instanceof Error ? e.message : String(e) });
      await log.flush();
    }

    if (!endReason) endReason = "max_decisions";
    log.append({
      t: "run_end",
      reason: endReason,
      ticks: prevSnap?.ticks ?? 0,
      totals: {
        decisions: seq,
        totalClips: prevSnap?.totalClips ?? 0,
        calls: caps.used.calls,
        promptTokens: caps.used.promptTokens,
        completionTokens: caps.used.completionTokens,
        usdEstimate: caps.used.usdEstimate,
      },
    });
    await log.flush();

    const lines = await log.readAll();
    const summary = summarizeLines(lines, {
      runId,
      model: entry.model,
      harness: entry.harness,
      seed: entry.seed,
      agent: opts.agent,
      condition,
    });
    await writeJsonAtomically(path.join(runDir, "summary.json"), summary);
    return { runId, status: summary.status, primaryScore: summary.primaryScore };
  } finally {
    await env.close().catch(() => {});
  }
}
