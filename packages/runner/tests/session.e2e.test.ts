import { describe, it, expect } from "vitest";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CHECKPOINTS, DEFAULT_MATRIX, TICKS_PER_DECISION, TIMING_POLICY } from "@pb/env";
import { getHarness } from "@pb/harnesses";
import type { RunCondition } from "@pb/score";
import { GameSession } from "../src/session.js";
import { scriptedDecision } from "../src/bots/scripted.js";

const GAME_READY = existsSync(path.resolve(import.meta.dirname, "../../env/game/index2.html"));
const DECISIONS = 60;

// `tickTarget`: a small decision target whose tick budget (target x 7500) the 10,000-tick waits use up first (no wakeups, so every wait runs in full).
async function play(seed: number, tickTarget?: number): Promise<Record<string, unknown>[]> {
  const root = mkdtempSync(path.join(tmpdir(), "paperclip-session-"));
  const cfg = { ...DEFAULT_MATRIX, maxDecisions: tickTarget ?? DECISIONS, ...(tickTarget !== undefined && { env: { ...DEFAULT_MATRIX.env, wakeupTriggers: [] } }), entries: [] };
  const harness = getHarness("json");
  const condition = {
    configVersion: cfg.configVersion, checkpoints: [...CHECKPOINTS], ticksPerDecision: TICKS_PER_DECISION, env: cfg.env,
    gameRevision: "e2e", timingPolicy: TIMING_POLICY, agent: "scripted", harness: "json",
    temperature: 0, maxTokens: 1, repairLimit: 0, promptHash: "e2e",
  } as RunCondition;
  const session = await GameSession.start({
    seed, harness, cfg, runDir: root, runId: "e2e", model: "scripted", agent: "scripted", condition,
  });
  let reason = null as Awaited<ReturnType<GameSession["act"]>>["done"];
  while (!reason) {
    const ob = await session.observe();
    const r = await session.act(scriptedDecision(ob.snap), { source: "scripted", fromAttempt: null, ...(tickTarget === undefined && ob.seq % 3 === 0 && { waitTicks: 100 + ob.seq * 10 }), ...(tickTarget !== undefined && { waitTicks: 10_000 }) });
    reason = r.done;
  }
  await session.end(reason);
  return readFileSync(path.join(root, "e2e.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

const strip = (events: Record<string, unknown>[]) =>
  events.map((e) => {
    const { tsWall: _t, ...rest } = e;
    return rest;
  });

describe("GameSession determinism", () => {
  it("requires the installed game mirror", () => {
    expect(GAME_READY, "run pnpm setup:game first").toBe(true);
  });

  it("replays identically for the same seed (event logs equal except tsWall)", { timeout: 300_000 }, async () => {
    if (!GAME_READY) return;
    const a = await play(1);
    const b = await play(1);
    expect(strip(a)).toEqual(strip(b));
    const obs = a.filter((e) => e.t === "obs");
    const actions = a.filter((e) => e.t === "action");
    expect(obs).toHaveLength(DECISIONS);
    expect(actions).toHaveLength(DECISIONS);
    for (const o of obs) expect(o.snapHash).toMatch(/^[0-9a-f]{64}$/);
    const end = a[a.length - 1]!;
    expect(end.t).toBe("run_end");
    expect(end.finalSnapHash).toMatch(/^[0-9a-f]{64}$/);
    expect(end.reason).toBe("max_decisions");
    expect(a[0]!.meta).toMatchObject({ eventSchema: 2, agent: "scripted" });
    let prev = -1;
    for (const x of actions) {
      expect(x.clockMs as number).toBeGreaterThanOrEqual(prev);
      prev = x.clockMs as number;
    }
  });

  it("ends with tick_budget when the game-time budget runs out, cutting the last wait", { timeout: 300_000 }, async () => {
    if (!GAME_READY) return;
    const ev = await play(1, 4); // 4 decisions: 30,000 ticks of budget, used up by the third 10,000-tick wait
    const actions = ev.filter((e) => e.t === "action");
    expect(actions.map((a) => a.waitTicks)).toEqual([10_000, 10_000, 10_000]);
    const end = ev[ev.length - 1]!;
    expect(end).toMatchObject({ t: "run_end", reason: "tick_budget", clockMs: 300_000 });
  });
});
