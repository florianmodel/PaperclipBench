// Replay a local run's event log only (no submission/official checks). Dev tool.
// Usage: pnpm tsx packages/verify/scripts/replay-only.ts <runDir>
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { replayEvents } from "../src/index.js";

const dir = process.argv[2];
if (!dir) throw new Error("usage: replay-only.ts <runDir>");
const file = readdirSync(dir).find((f) => f.endsWith(".jsonl"));
if (!file) throw new Error(`no .jsonl in ${dir}`);
const events = readFileSync(path.join(dir, file), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as unknown);
const t = Date.now();
const r = await replayEvents(events);
console.log(JSON.stringify({ ok: r.ok, decisions: r.decisions, errors: r.errors.slice(0, 5), ms: Date.now() - t }));
process.exitCode = r.ok ? 0 : 1;
