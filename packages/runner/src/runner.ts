import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  PaperclipEnv,
  resolveGameIdentity,
  stageOf,
  type Action,
  type EnvConfig,
  type MatrixConfig,
  type SaveDump,
  type Snapshot,
} from "@pb/env";
import { GAME_REVISION } from "@pb/env";
import { ConversationBuffer, getHarness, type Harness, type ParseResult } from "@pb/harnesses";
import {
  CapsAccountant,
  OpenRouterClient,
  resolveModelRoute,
  type ChatMessage,
  type CompleteResult,
  type ModelInfo,
} from "@pb/agents";
import { detectMilestones, summarizeLines, type EndReason } from "@pb/score";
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

const REPAIR_LIMIT = 2;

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

// Last run_end's accounting from a prior session, so a resumed run reports
// cumulative token/usd/call totals instead of resetting them.
export function carriedTotals(lines: string[]): AccountingTotals {
  const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  for (const line of [...lines].reverse()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (parsed === null || typeof parsed !== "object") continue;
    const rec = parsed as { t?: unknown; totals?: unknown };
    if (rec.t !== "run_end") continue;
    if (rec.totals === null || typeof rec.totals !== "object") break;
    const tot = rec.totals as Record<string, unknown>;
    return {
      decisions: num(tot.decisions),
      calls: num(tot.calls),
      promptTokens: num(tot.promptTokens),
      completionTokens: num(tot.completionTokens),
      usdEstimate: num(tot.usdEstimate),
    };
  }
  return { decisions: 0, calls: 0, promptTokens: 0, completionTokens: 0, usdEstimate: 0 };
}

export async function runEntry(
  entry: Entry,
  cfg: MatrixConfig,
  resultsRoot: string,
  opts: RunOptions,
): Promise<RunResult> {
  const gameDir = path.resolve(import.meta.dirname, "../../env/game");
  const gameRevision = resolveGameIdentity(gameDir, GAME_REVISION);
  const runId = computeRunId(entry, cfg.configVersion, "1", {
    maxDecisions: cfg.maxDecisions,
    env: cfg.env,
    caps: cfg.caps,
    gameRevision,
  });
  const runDir = path.join(resultsRoot, "runs", runId);

  try {
    const raw = await readFile(path.join(runDir, "summary.json"), "utf8");
    const prev = JSON.parse(raw) as Partial<RunResult>;
    // Crashed runs are retryable per spec §5.3/§6: drop their summary so the
    // resume path (checkpoint restore) gets a clean shot.
    if (prev.status !== "crashed") {
      return {
        runId,
        status: typeof prev.status === "string" ? prev.status : "unknown",
        primaryScore: typeof prev.primaryScore === "number" ? prev.primaryScore : 0,
      };
    }
    await rm(path.join(runDir, "summary.json"), { force: true });
  } catch {
    // no completed summary for this entry - run (or resume) it
  }

  await mkdir(runDir, { recursive: true });
  const log = new EventLog(runDir, runId);

  const checkpointPath = path.join(runDir, "checkpoint.json");
  let savedDump: SaveDump | null = null;
  try {
    const parsed: unknown = JSON.parse(await readFile(checkpointPath, "utf8"));
    if (parsed !== null && typeof parsed === "object") savedDump = parsed as SaveDump;
  } catch {
    savedDump = null;
  }
  const resumed = savedDump !== null;
  const carried = resumed
    ? carriedTotals(await log.readAll())
    : { decisions: 0, calls: 0, promptTokens: 0, completionTokens: 0, usdEstimate: 0 };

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
      resumed,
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
    if (savedDump) await env.restore(savedDump);
    else await env.newRun();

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
    const stuck = new StuckDetector(30);
    let prevSnap: Snapshot | null = null;
    let seq = carried.decisions;
    let endReason: EndReason | null = null;
    let lastActTicks = 0;
    let lastStage = -1;
    const milestonesSeen = new Set<string>();

    try {
      while (!endReason && seq < cfg.maxDecisions) {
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
            log.append({ t: "obs", seq, ticks: snap.ticks, trigger: "wait" });
            if (stuck.push(snapshotStateKey(snap))) {
              endReason = "stuck";
              log.append({ t: "stuck", ticks: snap.ticks });
            }
            prevSnap = snap;
            await log.flush();
            if (!endReason) await sleep(200);
            continue;
          }
          if (wakeups.length > 0) trigger = "wakeup";
        }

        if (llm && caps.exceeded()) {
          endReason = "budget_exhausted";
          log.append({
            t: "budget_exhausted",
            usage: { ...caps.used },
          });
          break;
        }

        seq++;
        lastActTicks = snap.ticks;
        log.append({ t: "obs", seq, ticks: snap.ticks, trigger });

        let action: Action;
        let reply = "";
        if (!llm) {
          action = scriptedDecision(snap);
        } else {
          const obs = harness.render(snap);
          let parseError: string | null = null;
          action = { type: "noop" };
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
            log.append({ t: "llm_req", seq, model: entry.model });
            const res = await llm.client.complete({
              model: llm.model.slug,
              messages,
              tools: harness.tools?.(snap),
            });
            log.append({ t: "llm_resp", seq, usage: res.usage });
            caps.recordUsage(llm.model, res.usage.prompt_tokens, res.usage.completion_tokens);
            if (caps.exceeded()) {
              endReason = "budget_exhausted";
              break;
            }
            const parsed =
              harness.id === "tools"
                ? parseToolEnvelope(harness, res)
                : harness.parse(res.content);
            if (parsed.ok) {
              action = parsed.action;
              reply = res.content;
              break;
            }
            parseError = parsed.error;
          }
          if (endReason) break;
          buffer.push(obs, reply);
        }

        if (endReason) break;

        const ex = await env.execute(action, snap);
        log.append({
          t: "action",
          seq,
          result: ex.ok ? "ok" : ex.reason,
          detail: ex.detail,
          action,
        });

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
          await writeFile(checkpointPath, JSON.stringify(await env.checkpoint()));
          log.append({ t: "checkpoint", ticks: afterSnap.ticks });
        }

        await log.flush();
        prevSnap = afterSnap;
        if (!endReason) await sleep(25);
      }
    } catch (e) {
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
    });
    await writeFile(path.join(runDir, "summary.json"), JSON.stringify(summary, null, 2));
    return { runId, status: summary.status, primaryScore: summary.primaryScore };
  } finally {
    await env.close().catch(() => {});
  }
}
