import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import path from "node:path";
import { PaperclipEnv } from "../src/driver.js";
import { stageOf, type Snapshot } from "../src/schema.js";
import { scriptedDecision } from "../../runner/src/bots/scripted.js";

const GAME_READY = existsSync(path.resolve(import.meta.dirname, "../game/index2.html"));

describe.runIf(GAME_READY)("scripted bot integration", () => {
  it(
    "drives the real game from stage 1 to stage 2 under acceleration",
    { timeout: 900_000 },
    async () => {
      const env = await PaperclipEnv.create({ headless: true, tickFactor: 30 });
      try {
        await env.newRun();
        let decisions = 0;
        let reachedStage2 = false;
        let lastKey = "";
        let lastProgressTick = 0;
        let last: Snapshot | null = null;
        while (!reachedStage2 && decisions < 600) {
          const s = await env.snapshot();
          reachedStage2 = s.flags.humanFlag === 0;
          if (reachedStage2) break;
          const act = scriptedDecision(s);
          await env.execute(act, s);
          decisions++;
          const key = JSON.stringify([
            Math.round(s.funds), Math.round(s.unsoldClips), s.buildings.clipmakerLevel,
            Math.round(s.trust), Math.round(s.ops / 1000), s.projects.filter((p) => p.purchased).length,
          ]);
          if (key !== lastKey) {
            lastKey = key;
            lastProgressTick = s.ticks;
          } else if (s.ticks - lastProgressTick > 300_000) {
            throw new Error(`stalled: no progress 30k+ ticks. state=${JSON.stringify({
              funds: s.funds, wire: s.wire, clips: s.totalClips, unsold: s.unsoldClips,
              margin: s.margin, ops: s.ops, trust: s.trust, projectsBought: s.projects.filter((p) => p.purchased).length,
              projectsVisible: s.projects.slice(0, 5).map((p) => `${p.id}:${p.affordable ? "AFFORDABLE" : ""}`),
              actions: s.actions.map((a) => a.id).slice(0, 20),
            })}`);
          }
          last = s;
          await new Promise((r) => setTimeout(r, 250));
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
