import { PaperclipEnv } from "@pb/env";
import { stageOf } from "@pb/env";
import { scriptedDecision } from "../src/bots/scripted.js";

const env = await PaperclipEnv.create({ headless: true, tickFactor: 30 });
await env.newRun();
const t0 = Date.now();
let decisions = 0;
const counts: Record<string, number> = {};
for (; decisions < Number(process.env.MAXD ?? 4000); decisions++) {
  const s = await env.snapshot();
  if (s.flags.humanFlag === 0) {
    console.log(`STAGE2 REACHED at d${decisions}`);
    break;
  }
  const act = scriptedDecision(s);
  const key = act.type === "buy_project" ? `buy:${act.id}` : act.type;
  counts[key] = (counts[key] ?? 0) + 1;
  await env.execute(act, s);
  if (decisions % 150 === 0) {
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 6)
      .map(([k, v]) => `${k}:${v}`).join(" ");
    console.log(JSON.stringify({
      d: decisions, min: +((Date.now() - t0) / 60000).toFixed(1),
      trust: s.trust, cre: Math.round(s.creativity), ops: Math.round(s.ops),
      funds: Math.round(s.funds), margin: +s.margin.toFixed(2), wireCost: +s.wireCost.toFixed(2),
      clips: +s.totalClips.toExponential(2), unsold: +s.unsoldClips.toExponential(2),
      ac: s.buildings.clipmakerLevel, mg: s.buildings.megaClipperLevel,
      bought: s.projects.filter((p) => p.purchased).length,
      visible: s.projects.filter((p) => !p.purchased).slice(-3).map((p) => `${p.id}${p.affordable ? "!" : ""}`),
      top,
    }));
    for (const k of Object.keys(counts)) delete counts[k];
  }
  await new Promise((r) => setTimeout(r, 30));
}
await env.close();
