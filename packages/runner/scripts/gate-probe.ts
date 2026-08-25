import { PaperclipEnv } from "@pb/env";
import { scriptedDecision } from "../src/bots/scripted.js";

const env = await PaperclipEnv.create({ headless: true, tickFactor: 30 });
await env.newRun();
const t0 = Date.now();
let decisions = 0;
for (; decisions < Number(process.env.MAXD ?? 60000); decisions++) {
  const s = await env.snapshot();
  if (s.flags.humanFlag === 0) {
    console.log(`STAGE2 REACHED d${decisions} ${((Date.now() - t0) / 60000).toFixed(1)}min`);
    break;
  }
  await env.execute(scriptedDecision(s), s);
  if (decisions % 4000 === 0 || s.trust >= 92) {
    console.log(JSON.stringify({
      d: decisions, min: +((Date.now() - t0) / 60000).toFixed(1),
      trust: s.trust, yomi: Math.round(s.yomi), cre: Math.round(s.creativity),
      ops: Math.round(s.ops), mem: s.memory, proc: s.processors,
      funds: Math.round(s.funds), port: Math.round(s.portTotal), bribe: s.bribeTier,
      clips: +s.totalClips.toExponential(2), margin: +s.margin.toFixed(2),
      picker: s.strategyPicker, auto: s.autoTourneyStatus,
      blocked: s.projects.filter((p) => !p.purchased && !p.affordable)
        .filter((p) => /yomi|Trust|\$/.test(p.tag)).slice(-6)
        .map((p) => `${p.id}:${p.tag}`),
    }));
    if (s.trust >= 92 && decisions > 20000) {
      console.log("ENDGAME SNAPSHOT CAPTURED - stopping early");
      break;
    }
  }
  await new Promise((r) => setTimeout(r, 25));
}
await env.close();
