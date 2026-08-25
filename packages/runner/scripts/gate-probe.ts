import { PaperclipEnv } from "@pb/env";
import { stageOf } from "@pb/env";
import { scriptedDecision } from "../src/bots/scripted.js";

const env = await PaperclipEnv.create({ headless: true, tickFactor: 30 });
await env.newRun();
const t0 = Date.now();
let decisions = 0;
for (; decisions < Number(process.env.MAXD ?? 4000); decisions++) {
  const s = await env.snapshot();
  if (s.flags.humanFlag === 0) {
    console.log(`STAGE2 REACHED at decision ${decisions} (${((Date.now() - t0) / 60000).toFixed(1)} min)`);
    break;
  }
  const res = await env.execute(scriptedDecision(s), s);
  if (!res.ok && decisions % 50 === 0) console.log(`d${decisions} invalid: ${res.reason} ${res.detail.slice(0, 40)}`);
  if (decisions % 100 === 0) {
    console.log(JSON.stringify({
      d: decisions, min: +((Date.now() - t0) / 60000).toFixed(1),
      stage: stageOf(s), trust: s.trust, yomi: Math.round(s.yomi), cre: Math.round(s.creativity),
      ops: Math.round(s.ops), mem: s.memory, proc: s.processors,
      funds: Math.round(s.funds), port: Math.round(s.portTotal), bribe: s.bribeTier,
      clips: +s.totalClips.toExponential(2), unsold: Math.round(s.unsoldClips),
      margin: +s.margin.toFixed(3), wire: Math.round(s.wire),
      ac: s.buildings.clipmakerLevel, mega: s.buildings.megaClipperLevel,
      picker: s.strategyPicker, auto: s.autoTourneyStatus,
      bought: s.projects.filter((p) => p.purchased).length,
      afford: s.projects.filter((p) => p.affordable).map((p) => p.id).slice(-4),
    }));
  }
  await new Promise((r) => setTimeout(r, 50));
}
if (decisions >= 4000) console.log("BUDGET EXHAUSTED without stage 2");
await env.close();
