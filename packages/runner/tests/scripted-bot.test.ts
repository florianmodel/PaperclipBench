import { describe, it, expect } from "vitest";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DEFAULT_MATRIX, PaperclipEnv, stageOf, type Snapshot } from "@pb/env";
import { runEntry } from "../src/runner.js";
import { scriptedDecision } from "../src/bots/scripted.js";

const GAME_READY = existsSync(path.resolve(import.meta.dirname, "../../env/game/index2.html"));

describe("scripted bot integration (summary and stage-2 gate)", () => {
  it("requires the installed game mirror", () => {
    expect(GAME_READY, "run pnpm setup:game before running the integration gate").toBe(true);
  });
  it("scores the final action snapshot", { timeout: 120_000 }, async () => {
    if (!GAME_READY) return;
    const results = mkdtempSync(path.join(tmpdir(), "paperclip-run-"));
    const cfg = { ...DEFAULT_MATRIX, maxDecisions: 20, checkpointEveryDecisions: 5, entries: [] };
    const result = await runEntry({ model: "scripted", harness: "json", seed: 1 }, cfg, results, { agent: "scripted" });
    const summary = JSON.parse(readFileSync(path.join(results, "runs", result.runId, "summary.json"), "utf8")) as { totalClips: number; primaryScore: number; milestones: Record<string, number> };
    expect(summary.totalClips).toBeGreaterThan(0);
    expect(summary.primaryScore).toBeGreaterThan(0);
    expect(summary.milestones.first_clip).toBeTypeOf("number");
  });
  it(
    "drives the real game from stage 1 to stage 2 on the virtual clock",
    { timeout: 1_800_000 },
    async () => {
      if (!GAME_READY) return;
      const env = await PaperclipEnv.create({ headless: true, seed: 1 });
      try {
        await env.newRun();
        let decisions = 0;
        let reachedStage2 = false;
        let lastKey = "";
        let lastProgressTick = 0;
        let last: Snapshot | null = null;
        const CADENCE = 3000;
        // Virtual time costs only CPU, so the budget is generous; the stall
        // check below fails fast if the bot stops making progress.
        while (!reachedStage2 && decisions < 100000) {
          const s = await env.snapshot();
          last = s;
          reachedStage2 = s.flags.humanFlag === 0;
          if (reachedStage2) break;
          await env.execute(scriptedDecision(s), s);
          decisions++;
          const key = JSON.stringify([
            Math.round(s.funds), Math.round(s.unsoldClips), s.buildings.clipmakerLevel,
            Math.round(s.trust), Math.round(s.ops / 1000), s.projects.filter((p) => p.purchased).length,
          ]);
          if (key !== lastKey) {
            lastKey = key;
            lastProgressTick = s.ticks;
          } else if (s.ticks - lastProgressTick > 300_000) {
            throw new Error(`stalled: no progress 300k+ ticks. state=${JSON.stringify({
              funds: s.funds, wire: s.wire, clips: s.totalClips, unsold: s.unsoldClips,
              margin: s.margin, ops: s.ops, trust: s.trust, projectsBought: s.projects.filter((p) => p.purchased).length,
              actions: s.actions.map((a) => a.id).slice(0, 20),
            })}`);
          }
          await env.advanceTicks(CADENCE);
        }
        if (!reachedStage2 && last) {
          console.log("gate-exit state:", JSON.stringify({
            decisions, ticks: last.ticks, trust: last.trust, clips: last.totalClips, funds: Math.round(last.funds),
          }));
        }
        expect(reachedStage2).toBe(true);
        expect(decisions).toBeGreaterThan(3);
        expect(last).not.toBeNull();
        expect(stageOf(last!)).toBe(2);
      } finally {
        await env.close();
      }
    },
  );
});
