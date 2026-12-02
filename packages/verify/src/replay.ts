import { ActionSchema, PaperclipEnv, hashSnapshot } from "@pb/env";
import { isRecord, stable, type Ev } from "./util.js";

export interface ReplayResult { ok: boolean; errors: string[]; decisions: number; finalSnapHash?: string }

const MS_PER_TICK = 10;

/** Replay a schema-2 event log against the pinned game (contract: "Replay rules"). Stops at the first divergence. */
export async function replayEvents(events: unknown[], opts: { log?: (line: string) => void } = {}): Promise<ReplayResult> {
  const errors: string[] = [];
  const evs = events.filter(isRecord) as Ev[];
  const start = evs.find((e) => e.t === "run_start");
  const end = [...evs].reverse().find((e) => e.t === "run_end");
  const seed = start?.meta?.seed;
  if (typeof seed !== "number") return { ok: false, errors: ["replay: run_start.meta.seed missing"], decisions: 0 };
  if (!end) return { ok: false, errors: ["replay: run_end missing"], decisions: 0 };
  const obsBySeq = new Map<number, Ev>();
  for (const e of evs) if (e.t === "obs" && typeof e.seq === "number") obsBySeq.set(e.seq, e);
  // Actions and budget checkpoints, in log order. (The legacy periodic "checkpoint" event has no `n`.)
  const steps = evs.filter((e) => e.t === "action" || (e.t === "checkpoint" && e.n !== undefined));
  const actions = steps.filter((e) => e.t === "action");

  const env = await PaperclipEnv.create({ seed });
  let decisions = 0;
  let now = 0;
  const advanceTo = async (clockMs: unknown, where: string): Promise<boolean> => {
    if (typeof clockMs !== "number" || !Number.isInteger(clockMs) || clockMs < now || clockMs % MS_PER_TICK !== 0) {
      errors.push(`replay: ${where}: invalid clockMs ${String(clockMs)} (now ${now})`);
      return false;
    }
    await env.advanceTicks((clockMs - now) / MS_PER_TICK);
    now = clockMs;
    return true;
  };
  try {
    await env.newRun();
    for (const a of steps) {
      if (a.t === "checkpoint") {
        const where = `checkpoint ${String(a.n)}`;
        if (a.seq !== decisions) { errors.push(`replay: ${where}: seq ${String(a.seq)} but ${decisions} decisions were made`); break; }
        if (!(await advanceTo(a.clockMs, where))) break;
        const snap = await env.snapshot();
        const h = hashSnapshot(snap);
        if (h !== a.snapHash) { errors.push(`replay: ${where}: snapshot hash diverged (expected ${String(a.snapHash).slice(0, 12)}, got ${h.slice(0, 12)})`); break; }
        if (snap.totalClips !== a.totalClips) { errors.push(`replay: ${where}: totalClips diverged (logged ${String(a.totalClips)}, replayed ${snap.totalClips})`); break; }
        continue;
      }
      const where = `decision seq ${a.seq}`;
      const obs = obsBySeq.get(a.seq);
      if (!obs) { errors.push(`replay: ${where}: no matching obs`); break; }
      if (!(await advanceTo(a.clockMs, where))) break;
      const snap = await env.snapshot();
      const h = hashSnapshot(snap);
      if (h !== obs.snapHash) {
        errors.push(`replay: ${where}: snapshot hash diverged (expected ${String(obs.snapHash).slice(0, 12)}, got ${h.slice(0, 12)})`);
        break;
      }
      const parsed = ActionSchema.safeParse(a.action);
      if (!parsed.success) { errors.push(`replay: ${where}: invalid action ${stable(a.action)}`); break; }
      const ex = await env.execute(parsed.data, snap);
      const result = ex.ok ? "ok" : ex.reason;
      if (result !== a.result) {
        errors.push(`replay: ${where}: result diverged (logged ${String(a.result)}, replayed ${result})`);
        break;
      }
      decisions++;
      if (decisions % 100 === 0) opts.log?.(`replayed ${decisions}/${actions.length} decisions`);
    }
    if (errors.length) return { ok: false, errors, decisions };
    if (!(await advanceTo(end.clockMs, "run_end"))) return { ok: false, errors, decisions };
    const finalSnapHash = hashSnapshot(await env.snapshot());
    if (finalSnapHash !== end.finalSnapHash) {
      errors.push(`replay: final snapshot hash diverged (expected ${String(end.finalSnapHash).slice(0, 12)}, got ${finalSnapHash.slice(0, 12)})`);
    }
    return { ok: errors.length === 0, errors, decisions, finalSnapHash };
  } finally {
    await env.close().catch(() => {});
  }
}
