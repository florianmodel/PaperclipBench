// Determinism check: play the scripted bot twice with the same seed on the
// virtual clock and compare a hash of every snapshot. Usage:
//   pnpm tsx packages/runner/scripts/determinism.ts [decisions=300] [seed=1]
import { createHash } from "node:crypto";
import { PaperclipEnv } from "@pb/env";
import { scriptedDecision } from "../src/bots/scripted.js";

const decisions = Number(process.argv[2] ?? 300);
const seed = Number(process.argv[3] ?? 1);
const CADENCE = 300;

async function play(): Promise<{ hashes: string[]; final: string; ms: number }> {
  const started = Date.now();
  const env = await PaperclipEnv.create({ seed });
  try {
    await env.newRun();
    const hashes: string[] = [];
    let last = "";
    for (let i = 0; i < decisions; i++) {
      const snap = await env.snapshot();
      last = JSON.stringify(snap);
      hashes.push(createHash("sha256").update(last).digest("hex").slice(0, 16));
      await env.execute(scriptedDecision(snap), snap);
      await env.advanceTicks(CADENCE);
    }
    const { timerErrors } = await env.clock();
    if (timerErrors) console.warn(`timer errors: ${timerErrors}`);
    return { hashes, final: last, ms: Date.now() - started };
  } finally {
    await env.close();
  }
}

const a = await play();
const b = await play();
const firstDiff = a.hashes.findIndex((h, i) => h !== b.hashes[i]);
const s = JSON.parse(a.final) as { ticks: number; totalClips: number; flags: { humanFlag: number } };
console.log(`decisions=${decisions} seed=${seed} run1=${a.ms}ms run2=${b.ms}ms`);
console.log(`final: ticks=${s.ticks} totalClips=${s.totalClips} stage2=${s.flags.humanFlag === 0}`);
if (firstDiff === -1) console.log("DETERMINISTIC: all snapshot hashes match");
else {
  console.log(`DIVERGED at decision ${firstDiff}`);
  process.exitCode = 1;
}
