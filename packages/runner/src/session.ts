import { createHash } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  CHECKPOINTS,
  ticksForDecisions,
  hashSnapshot,
  MS_PER_TICK,
  PaperclipEnv,
  resolveWaitTicks,
  stageOf,
  type Action,
  type AvailableAction,
  type MatrixConfig,
  type Snapshot,
} from "@pb/env";
import type { Budget, Harness, LastAction } from "@pb/harnesses";
import {
  detectMilestones,
  summarizeLines,
  type ActionSource,
  type EndReason,
  type RunCondition,
  type RunEndTotals,
  type RunSummary,
} from "@pb/score";
import { EventLog } from "./eventlog.js";
import { snapshotStateKey, TickStuckDetector } from "./earlystop.js";

export interface SessionStartOptions {
  seed: number;
  harness: Harness;
  cfg: MatrixConfig;
  /** Directory that receives `<runId>.jsonl`, `summary.json` and `checkpoint.json`. */
  runDir: string;
  runId: string;
  /** Model id, or a label such as "scripted" / "external". */
  model: string;
  agent: "llm" | "scripted" | "external";
  agentLabel?: string;
  condition: RunCondition;
}

export interface ActMeta {
  source: ActionSource;
  /** `llm_resp.attempt` the action was parsed from, or null. */
  fromAttempt: number | null;
  /** Requested wait in ticks; clamped to the allowed range. Default: `cadenceTicks`. */
  waitTicks?: number;
}

export interface Observation {
  seq: number;
  trigger: "cadence" | "wakeup";
  ticks: number;
  clockMs: number;
  snapHash: string;
  snap: Snapshot;
  /** Harness rendering of the snapshot (includes the result of the previous action). */
  rendered: string;
  legal: AvailableAction[];
  /** Milestones reached since the previous observation. */
  newMilestones: string[];
  /** Decisions and game ticks used and left. `decisionsLeft` includes this decision. */
  budget: Budget;
}

export interface ActResult {
  seq: number;
  ok: boolean;
  result: string;
  detail?: string;
  /** Non-null once the run is over; call `end(done)` to finish it. */
  done: EndReason | null;
  ticks: number;
  clockMs: number;
  /** The wait after clamping, as logged. */
  waitTicks: number;
  /** Milestones reached by this action and during the wait that followed. */
  milestones: string[];
}

function unpurchased(s: Snapshot): string[] {
  return s.projects.filter((p) => !p.purchased).map((p) => p.id);
}

function firedWakeups(prev: Snapshot, curr: Snapshot, enabled: MatrixConfig["env"]["wakeupTriggers"]): string[] {
  const out: string[] = [];
  const before = new Set(unpurchased(prev));
  const after = new Set(unpurchased(curr));
  for (const t of enabled) {
    if (t === "new_project_visible" && [...after].some((id) => !before.has(id))) out.push(t);
    if (t === "stage_change" && stageOf(prev) !== stageOf(curr)) out.push(t);
    if (t === "wire_exhausted" && prev.wire >= 1 && curr.wire < 1) out.push(t);
  }
  return out;
}

export async function writeJsonAtomically(file: string, value: unknown): Promise<void> {
  const temp = `${file}.tmp-${process.pid}`;
  await writeFile(temp, JSON.stringify(value));
  await rename(temp, file);
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * One game, driven one decision at a time: `observe()` then `act()`, repeated
 * until `act()` reports `done`, then `end()`. Simulated time moves only inside
 * `act()` (by fixed, logged amounts), so the run is a pure function of the
 * seed and the action list, which is what replay verification needs.
 */
export class GameSession {
  private seqNo = 0;
  private tickCount = 0; // virtual ticks advanced so far; clockMs = tickCount * MS_PER_TICK
  private lastActTick = 0;
  private snap: Snapshot;
  private pending: Observation | null = null;
  private lastAction: LastAction | null = null;
  private doneReason: EndReason | null = null;
  private nextTrigger: "cadence" | "wakeup" = "cadence";
  private ended = false;
  private readonly checkpointsLogged = new Set<number>();
  private readonly seen = new Set<string>();
  private unreported: string[] = [];
  private readonly stuck: TickStuckDetector;
  private summary: RunSummary | null = null;

  private constructor(
    readonly env: PaperclipEnv,
    readonly log: EventLog,
    private readonly opts: SessionStartOptions,
    firstSnap: Snapshot,
  ) {
    this.snap = firstSnap;
    this.stuck = new TickStuckDetector(opts.cfg.env.stuckTicks);
    this.stuck.push(snapshotStateKey(firstSnap), 0);
  }

  static async start(opts: SessionStartOptions): Promise<GameSession> {
    const log = new EventLog(opts.runDir, opts.runId);
    log.append({
      t: "run_start",
      tsWall: Date.now(),
      meta: {
        eventSchema: 2,
        model: opts.model,
        harness: opts.harness.id,
        seed: opts.seed,
        agent: opts.agent,
        ...(opts.agentLabel !== undefined && { agentLabel: opts.agentLabel }),
        configVersion: opts.cfg.configVersion,
        resumed: false,
        // The run's own budget and spending caps; deliberately not part of the condition.
        target: opts.cfg.maxDecisions,
        caps: opts.cfg.caps,
        condition: opts.condition,
      },
    });
    let env: PaperclipEnv;
    try {
      env = await PaperclipEnv.create({ headless: opts.cfg.env.headless, seed: opts.seed });
    } catch (e) {
      log.append({ t: "error", message: `env create failed: ${e instanceof Error ? e.message : String(e)}` });
      await log.flush();
      throw e;
    }
    try {
      await env.newRun();
      const first = await env.snapshot();
      await log.flush();
      return new GameSession(env, log, opts, first);
    } catch (e) {
      await env.close().catch(() => {});
      throw e;
    }
  }

  get seq(): number { return this.seqNo; }
  get clockMs(): number { return this.tickCount * MS_PER_TICK; }
  get done(): EndReason | null { return this.doneReason; }
  get currentSnapshot(): Snapshot { return this.snap; }

  /** The current decision point. Idempotent until `act()`; logs `obs` once. */
  async observe(): Promise<Observation> {
    if (this.ended || this.doneReason) throw new Error("session is over");
    if (this.pending) return this.pending;
    const snap = this.snap;
    const seq = ++this.seqNo;
    const budget: Budget = {
      decisionsUsed: seq - 1,
      decisionsLeft: Math.max(0, this.opts.cfg.maxDecisions - (seq - 1)),
      ticksUsed: this.tickCount,
      ticksLeft: Math.max(0, ticksForDecisions(this.opts.cfg.maxDecisions) - this.tickCount),
    };
    const obs: Observation = {
      seq,
      trigger: this.nextTrigger,
      ticks: snap.ticks,
      clockMs: this.clockMs,
      snapHash: hashSnapshot(snap),
      snap,
      rendered: this.opts.harness.render(snap, this.lastAction, budget),
      legal: snap.actions,
      newMilestones: this.unreported,
      budget,
    };
    this.unreported = [];
    this.pending = obs;
    this.log.append({ t: "obs", seq, ticks: obs.ticks, clockMs: obs.clockMs, trigger: obs.trigger, snapHash: obs.snapHash });
    await this.log.flush();
    return obs;
  }

  private noteMilestones(prev: Snapshot, curr: Snapshot, out: string[]): void {
    for (const id of detectMilestones(prev, curr)) {
      if (this.seen.has(id)) continue;
      this.seen.add(id);
      out.push(id);
      this.unreported.push(id);
      this.log.append({ t: "milestone", id, ticks: curr.ticks });
    }
  }

  private endCheck(s: Snapshot): EndReason | null {
    if (stageOf(s) === 3 && s.exploredPct >= 99.999) return "endgame";
    if (this.stuck.push(snapshotStateKey(s), this.tickCount)) {
      this.log.append({ t: "stuck", ticks: s.ticks });
      return "stuck";
    }
    return null;
  }

  /** Log budget checkpoint `n` once, from `snap`, the snapshot at this moment. */
  private logCheckpoint(n: number, seq: number, snap: Snapshot): void {
    if (this.checkpointsLogged.has(n)) return;
    this.checkpointsLogged.add(n);
    this.log.append({ t: "checkpoint", n, seq, clockMs: this.clockMs, totalClips: snap.totalClips, snapHash: hashSnapshot(snap) });
  }

  /** Checkpoints within the target whose tick budget the clock has reached. */
  private tickCheckpoints(seq: number, snap: Snapshot): void {
    for (const n of CHECKPOINTS) {
      if (n <= this.opts.cfg.maxDecisions && this.tickCount >= ticksForDecisions(n)) this.logCheckpoint(n, seq, snap);
    }
  }

  /** Execute `action` at the pending decision, then advance to the next decision point. */
  async act(action: Action, meta: ActMeta): Promise<ActResult> {
    const obs = this.pending;
    if (!obs) throw new Error("act() requires a preceding observe()");
    this.pending = null;
    const { cfg } = this.opts;
    const milestones: string[] = [];
    const waitTicks = resolveWaitTicks(cfg.env, meta.waitTicks);

    const ex = await this.env.execute(action, obs.snap);
    const result = ex.ok ? "ok" : ex.reason;
    const detail = ex.detail;
    this.log.append({
      t: "action",
      seq: obs.seq,
      ticks: obs.ticks,
      clockMs: obs.clockMs,
      action,
      waitTicks,
      result,
      ...(detail !== undefined && { detail }),
      source: meta.source,
      fromAttempt: meta.fromAttempt,
    });
    this.lastAction = {
      action,
      result,
      ...(meta.source === "fallback_noop"
        ? { detail: "no valid action in reply; noop executed" }
        : detail
          ? { detail }
          : {}),
    };

    let prev = obs.snap;
    let curr = await this.env.snapshot();
    this.noteMilestones(prev, curr, milestones);
    this.snap = curr;
    let end = this.endCheck(curr);

    if (obs.seq % cfg.env.checkpointEveryDecisions === 0) {
      await writeJsonAtomically(path.join(this.opts.runDir, "checkpoint.json"), await this.env.checkpoint());
      this.log.append({ t: "autosave", ticks: curr.ticks });
    }

    this.lastActTick = this.tickCount;
    this.nextTrigger = "cadence";
    // The final decision and each checkpoint decision still get their full wait (no early wakeup),
    // so a run's state at checkpoint N is the same whatever its target.
    const lastDecision = obs.seq >= cfg.maxDecisions;
    const fullWait = lastDecision || CHECKPOINTS.includes(obs.seq);
    const targetTicks = ticksForDecisions(cfg.maxDecisions);

    // Advance in fixed chunks; stop at the wait, a wake-up trigger, the tick budget, or the end.
    // A chunk is cut short so that it lands exactly on the next checkpoint's tick budget,
    // whatever the target is (a checkpoint's state never depends on the run's target).
    while (!end) {
      const remaining = Math.min(
        waitTicks - (this.tickCount - this.lastActTick),
        targetTicks - this.tickCount,
      );
      if (remaining <= 0) break;
      const nextBoundary = Math.min(...CHECKPOINTS.map(ticksForDecisions).filter((t) => t > this.tickCount));
      const chunk = Math.min(cfg.env.wakeCheckTicks, remaining, nextBoundary - this.tickCount);
      await this.env.advanceTicks(chunk);
      this.tickCount += chunk;
      prev = curr;
      curr = await this.env.snapshot();
      this.snap = curr;
      this.noteMilestones(prev, curr, milestones);
      this.tickCheckpoints(obs.seq, curr);
      end = this.endCheck(curr);
      if (end) break;
      if (!fullWait && firedWakeups(prev, curr, cfg.env.wakeupTriggers).length > 0) {
        this.nextTrigger = "wakeup";
        break;
      }
    }

    // A checkpoint decision has now used its decisions: its wait is over and the run did not end early.
    if (!end && CHECKPOINTS.includes(obs.seq) && obs.seq <= cfg.maxDecisions) this.logCheckpoint(obs.seq, obs.seq, curr);
    if (!end && this.tickCount >= targetTicks) end = "tick_budget";
    if (!end && lastDecision) end = "max_decisions";
    this.doneReason = end;
    await this.log.flush();
    return {
      seq: obs.seq,
      ok: ex.ok,
      result,
      ...(detail !== undefined && { detail }),
      done: end,
      ticks: curr.ticks,
      clockMs: this.clockMs,
      waitTicks,
      milestones,
    };
  }

  /** Log `run_end`, write `summary.json`, close the browser. Idempotent. */
  async end(reason: EndReason, extra: Partial<RunEndTotals> = {}): Promise<RunSummary> {
    if (this.summary) return this.summary;
    this.ended = true;
    let final = this.snap;
    let timerErrors = 0;
    try {
      final = await this.env.snapshot();
      const clock = await this.env.clock();
      timerErrors = clock.timerErrors;
      if (clock.nowMs !== this.clockMs) {
        this.log.append({ t: "error", message: `virtual clock mismatch: tracked ${this.clockMs}ms, page ${clock.nowMs}ms` });
        reason = "crashed";
      }
    } catch (e) {
      this.log.append({ t: "error", message: `final snapshot failed: ${e instanceof Error ? e.message : String(e)}` });
    }
    this.log.append({
      t: "run_end",
      reason,
      ticks: final.ticks,
      clockMs: this.clockMs,
      finalSnapHash: hashSnapshot(final),
      timerErrors,
      totals: { decisions: this.seqNo, totalClips: final.totalClips, ...extra },
    });
    await this.log.flush();
    const lines = await this.log.readAll();
    const o = this.opts;
    this.summary = summarizeLines(lines, {
      runId: o.runId,
      model: o.model,
      harness: o.harness.id,
      seed: o.seed,
      agent: o.agent,
      condition: o.condition,
    });
    await mkdir(o.runDir, { recursive: true });
    await writeJsonAtomically(path.join(o.runDir, "summary.json"), this.summary);
    await this.env.close().catch(() => {});
    return this.summary;
  }
}
