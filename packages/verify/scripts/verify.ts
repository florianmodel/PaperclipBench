// Usage: pnpm verify <dir> [--github=<login>] [--official=submissions/official.json] [--skip-replay]
import { existsSync } from "node:fs";
import path from "node:path";
import { loadOfficial, verifyRunDir, verifySubmissionDir } from "../src/index.js";

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const dir = args.find((a) => !a.startsWith("--"));
if (!dir) {
  console.error("usage: pnpm verify <dir> [--github=<login>] [--official=<path>] [--skip-replay]");
  process.exit(2);
}
const root = process.env.INIT_CWD ?? process.cwd();
const resolved = path.resolve(root, dir);
const officialPath = flag("official") ?? (existsSync(path.resolve(root, "submissions/official.json")) ? "submissions/official.json" : undefined);
let official;
try {
  official = officialPath ? loadOfficial(path.resolve(root, officialPath)) : undefined;
} catch (e) {
  console.error(`cannot load official config: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}
const isSubmission = existsSync(path.join(resolved, "submission.json")) || existsSync(path.join(resolved, "events.jsonl.gz"));
const opts = { github: flag("github"), official, skipReplay: args.includes("--skip-replay"), log: (l: string) => console.log(`  ${l}`) };
const report = await (isSubmission ? verifySubmissionDir(resolved, opts) : verifyRunDir(resolved, opts));

console.log(`${isSubmission ? "submission" : "run"}: ${resolved}`);
if (report.track) console.log(`track: ${report.track}`);
const s = report.summary as { runId?: string; model?: string; harness?: string; seed?: number; primaryScore?: number; status?: string } | undefined;
if (s) console.log(`run: ${s.runId} model=${s.model} harness=${s.harness} seed=${s.seed} score=${s.primaryScore} status=${s.status}`);
if (report.replay) console.log(`replay: ${report.replay.decisions} decisions in ${report.replay.ms}ms, final ${report.replay.finalSnapHash.slice(0, 16)}`);
for (const w of report.warnings) console.log(`warning: ${w}`);
for (const e of report.errors) console.log(`error: ${e}`);
console.log(report.ok ? "VERIFIED" : `REJECTED (${report.errors.length} errors)`);
process.exit(report.ok ? 0 : 1);
