import { describe, expect, it } from "vitest";
import { PaperclipEnv, hashSnapshot } from "@pb/env";
import { scriptedDecision } from "../../runner/src/bots/scripted.js";
import { replayEvents } from "../src/index.js";
import { clone } from "./fixtures.js";
import type { Ev } from "../src/util.js";

const DECISIONS = 60;
const WAITS = [300, 1000, 100, 2500];

async function generate(seed: number): Promise<Ev[]> {
  const env = await PaperclipEnv.create({ seed });
  const events: Ev[] = [{ t: "run_start", tsWall: 0, meta: { eventSchema: 2, model: "scripted", harness: "json", seed, agent: "external" } }];
  try {
    await env.newRun();
    let clockMs = 0;
    for (let seq = 1; seq <= DECISIONS; seq++) {
      const snap = await env.snapshot();
      const action = scriptedDecision(snap);
      events.push({ t: "obs", seq, ticks: snap.ticks, clockMs, trigger: "cadence", snapHash: hashSnapshot(snap) });
      const ex = await env.execute(action, snap);
      events.push({ t: "action", seq, ticks: snap.ticks, clockMs, action, waitTicks: WAITS[seq % WAITS.length], result: ex.ok ? "ok" : ex.reason, source: "external", fromAttempt: null });
      const wait = WAITS[seq % WAITS.length]!;
      await env.advanceTicks(wait);
      clockMs += wait * 10;
    }
    const last = await env.snapshot();
    events.push({ t: "run_end", reason: "max_decisions", ticks: last.ticks, clockMs, finalSnapHash: hashSnapshot(last), totals: { decisions: DECISIONS } });
  } finally {
    await env.close();
  }
  return events;
}

describe("replay (real game)", () => {
  it("replays a generated log and detects tampering", { timeout: 300_000 }, async () => {
    const events = await generate(1);
    const ok = await replayEvents(events);
    expect(ok.errors).toEqual([]);
    expect(ok.ok).toBe(true);
    expect(ok.decisions).toBe(DECISIONS);

    // change one action to something with a different effect
    const a = clone(events);
    const idx = a.findIndex((e, i) => e.t === "action" && i > 30 && e.action.type !== "make_clips");
    const target = a[idx]!;
    target.action = { type: "make_clips", n: 1 };
    target.result = target.result;
    // an action change alters later snapshots, or at minimum its own result/final hash
    const r1 = await replayEvents(a);
    expect(r1.ok).toBe(false);

    // shift one clockMs
    const b = clone(events);
    const bi = b.findIndex((e) => e.t === "action" && e.seq === 10);
    b[bi]!.clockMs += 10;
    const r2 = await replayEvents(b);
    expect(r2.ok).toBe(false);
    expect(r2.errors.join()).toContain("seq 10");

    // final hash
    const c = clone(events);
    c[c.length - 1]!.finalSnapHash = "0".repeat(64);
    const r3 = await replayEvents(c);
    expect(r3.ok).toBe(false);
    expect(r3.errors.join()).toContain("final snapshot hash");
  });
});
