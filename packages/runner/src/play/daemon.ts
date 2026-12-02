import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import path from "node:path";
import {
  DEFAULT_MATRIX,
  MS_PER_TICK,
  GAME_REVISION,
  capsForDecisions,
  resolveGameIdentity,
  ticksForDecisions,
  type MatrixConfig,
} from "@pb/env";
import { getHarness } from "@pb/harnesses";
import { scoreFromMilestonesAndClips, type EndReason, type RunSummary } from "@pb/score";
import { computeRunId } from "../runid.js";
import { buildCondition, runIdConfig, type Entry } from "../runner.js";
import { GameSession, type Observation } from "../session.js";
import { parseActionInput, renderLegal } from "./actions.js";
import type { StartArgs } from "./args.js";
import { removeState, writeState, type PlayState } from "./state.js";

export const IDLE_MS = 2 * 60 * 60 * 1000;

export interface DaemonOptions {
  stateDir: string;
  idleMs?: number;
  /** Called after the final response is sent (the daemon process exits here). */
  onExit?: () => void;
}

export interface RunningDaemon {
  state: PlayState;
  close(): Promise<void>;
}

export function buildMatrix(max: number): MatrixConfig {
  return { ...DEFAULT_MATRIX, maxDecisions: max, caps: capsForDecisions(max, DEFAULT_MATRIX.caps), entries: [] };
}

export function submitCommand(runId: string, results: string): string {
  const std = path.resolve(import.meta.dirname, "../../../../results");
  return `pnpm submit ${runId}${path.resolve(results) === std ? "" : ` --results=${results}`}`;
}

export function summaryText(sum: RunSummary, results: string, note = ""): string {
  const ms = Object.keys(sum.milestones).length;
  return [
    `Run ended: ${sum.status}${note}`,
    `runId: ${sum.runId}`,
    `score: ${sum.primaryScore} (${ms} milestones, ${Math.round(sum.totalClips)} clips, ${sum.ticksUsed} ticks)`,
    `checkpoints: ${Object.entries(sum.checkpoints ?? {}).map(([n, c]) => `${n}: ${c.score}`).join(", ")}`,
    `Show your owner this score and ask before submitting. To submit: ${submitCommand(sum.runId, results)}`,
  ].join("\n");
}

class PlayDaemon {
  private obs: Observation | null = null;
  private readonly milestones = new Set<string>();
  private chain: Promise<unknown> = Promise.resolve();
  private finished = false;

  constructor(
    private readonly session: GameSession,
    private readonly st: PlayState,
  ) {}

  /** Requests run one at a time. */
  serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => {});
    return run;
  }

  get over(): boolean { return this.finished; }

  private async current(): Promise<Observation> {
    this.obs ??= await this.session.observe();
    for (const m of this.obs.newMilestones) this.milestones.add(m);
    return this.obs;
  }

  private header(o: Observation): string {
    const b = o.budget;
    return `Decision ${o.seq} of ${this.st.maxDecisions} (${b.decisionsLeft} left including this one, ${b.decisionsUsed} used) | Game ticks: ${b.ticksUsed} used, ${b.ticksLeft} left`;
  }

  private async observationText(): Promise<string> {
    const o = await this.current();
    return [this.header(o), "", o.rendered, "", renderLegal(o.snap)].join("\n");
  }

  observe(): Promise<string> { return this.observationText(); }

  async act(input: string, wait?: number): Promise<{ text: string; finished: boolean }> {
    const o = await this.current();
    const parsed = parseActionInput(input, o.snap);
    if (!parsed.ok) {
      return { text: `ERROR (no decision used): ${parsed.error}\n\n${await this.observationText()}`, finished: false };
    }
    const requested = wait ?? parsed.waitTicks;
    const r = await this.session.act(parsed.action, { source: "external", fromAttempt: null, ...(requested !== undefined && { waitTicks: requested }) });
    this.obs = null;
    for (const m of r.milestones) this.milestones.add(m);
    const lines = [
      `Action ${JSON.stringify(parsed.action)}: ${r.ok ? "ok" : `FAILED (${r.result}${r.detail ? `: ${r.detail}` : ""})`}`,
      `Wait: up to ${r.waitTicks} ticks${requested !== undefined && requested !== r.waitTicks ? ` (you asked for ${requested}, clamped to the allowed range)` : ""}; the game is now at tick ${r.clockMs / MS_PER_TICK}`,
      `New milestones: ${r.milestones.length ? r.milestones.join(", ") : "none"}`,
    ];
    if (r.done) {
      const sum = await this.finish(r.done);
      return { text: `${lines.join("\n")}\n\n${sum}`, finished: true };
    }
    return { text: `${lines.join("\n")}\n\n${await this.observationText()}`, finished: false };
  }

  async status(): Promise<string> {
    const snap = this.session.currentSnapshot;
    const used = this.obs ? this.obs.seq - 1 : this.session.seq;
    const max = this.st.maxDecisions;
    const maxTicks = ticksForDecisions(max);
    const ticks = this.session.clockMs / MS_PER_TICK;
    const ids = [...this.milestones];
    const score = scoreFromMilestonesAndClips(ids, snap.totalClips);
    return [
      `runId: ${this.st.runId} (seed ${this.st.seed}, harness ${this.st.harness}, model ${this.st.model}, label ${this.st.label})`,
      `Decisions: ${used} used, ${max - used} left of ${max}`,
      `Game ticks: ${ticks} used, ${Math.max(0, maxTicks - ticks)} left of ${maxTicks}`,
      `Total clips: ${Math.round(snap.totalClips)}`,
      `Score estimate: ${score}`,
      `Milestones (${ids.length}): ${ids.join(", ") || "none"}`,
    ].join("\n");
  }

  private async finish(reason: EndReason, note = ""): Promise<string> {
    const sum = await this.session.end(reason);
    this.finished = true;
    return summaryText(sum, this.st.results, note);
  }

  async end(): Promise<string> {
    if (this.finished) return "Run already ended.";
    // An observation was already logged for the pending decision; the log needs
    // exactly one action per obs, so close it with a noop.
    let note = "";
    if (this.obs) {
      await this.session.act({ type: "noop" }, { source: "external", fromAttempt: null });
      this.obs = null;
      note = " (the pending decision was closed with a noop)";
    }
    return this.finish("agent_stopped", note);
  }
}

export async function startDaemon(args: StartArgs, opts: DaemonOptions): Promise<RunningDaemon> {
  const cfg = buildMatrix(args.max);
  const gameDir = path.resolve(import.meta.dirname, "../../../env/game");
  const gameRevision = resolveGameIdentity(gameDir, GAME_REVISION);
  const entry: Entry = { model: args.model, harness: args.harness, seed: args.seed };
  // Every attempt is its own run, so the id carries a per-start nonce.
  let runId = "";
  let runDir = "";
  await mkdir(path.join(args.results, "runs"), { recursive: true });
  for (let i = 0; i < 5; i++) {
    const nonce = randomBytes(8).toString("hex");
    runId = computeRunId(entry, cfg.configVersion, "2", { ...runIdConfig(entry, cfg, gameRevision, "external"), nonce });
    runDir = path.join(args.results, "runs", runId);
    try {
      await mkdir(runDir);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST" || i === 4) throw e;
    }
  }
  const harness = getHarness(args.harness);
  const condition = buildCondition(cfg, gameRevision, "external", args.harness);
  const session = await GameSession.start({
    seed: args.seed, harness, cfg, runDir, runId,
    model: args.model, agent: "external", agentLabel: args.label, condition,
  });

  const token = randomBytes(24).toString("hex");
  const st: PlayState = {
    pid: process.pid, port: 0, token, runId, runDir, results: args.results, seed: args.seed,
    harness: args.harness, label: args.label, model: args.model, maxDecisions: cfg.maxDecisions, startedAt: new Date().toISOString(),
  };
  const d = new PlayDaemon(session, st);
  let server: Server | undefined;
  let idle: NodeJS.Timeout | undefined;
  let closed = false;

  const shutdown = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    clearTimeout(idle);
    removeState(opts.stateDir);
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    opts.onExit?.();
  };
  const endAndShutdown = async (): Promise<void> => {
    try {
      if (!d.over) await d.serialize(() => d.end());
    } catch { /* best effort */ }
    await shutdown();
  };
  const arm = (): void => {
    clearTimeout(idle);
    idle = setTimeout(() => void endAndShutdown(), opts.idleMs ?? IDLE_MS);
  };

  server = createServer((req, res) => {
    const reply = (code: number, body: unknown): void => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${token}`) return reply(401, { error: "unauthorized" });
    let raw = "";
    req.on("data", (c: Buffer) => { raw += c.toString(); if (raw.length > 1_000_000) req.destroy(); });
    req.on("end", () => {
      arm();
      let body: { input?: unknown; wait?: unknown } = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { return reply(400, { error: "bad json" }); }
      void d.serialize(async () => {
        try {
          if (d.over) return reply(410, { error: "run already ended" });
          switch (req.url) {
            case "/observe": return reply(200, { text: await d.observe(), finished: false });
            case "/status": return reply(200, { text: await d.status(), finished: false });
            case "/act": {
              if (typeof body.input !== "string") return reply(400, { error: "missing input" });
              const r = await d.act(body.input, typeof body.wait === "number" ? body.wait : undefined);
              reply(200, r);
              if (r.finished) setImmediate(() => void shutdown());
              return;
            }
            case "/end": {
              const text = await d.end();
              reply(200, { text, finished: true });
              setImmediate(() => void shutdown());
              return;
            }
            default: return reply(404, { error: "not found" });
          }
        } catch (e) {
          reply(500, { error: e instanceof Error ? e.message : String(e) });
        }
      });
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  st.port = (server.address() as { port: number }).port;
  writeState(opts.stateDir, st);
  arm();
  return { state: st, close: endAndShutdown };
}
