import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { checkIntegrity, checkOfficial, checkSummary, trackOf } from "./checks.js";
import type { OfficialConfig } from "./official.js";
import { replayEvents } from "./replay.js";
import { isRecord, parseLines, type Ev } from "./util.js";

export interface VerifyOptions { github?: string; official?: OfficialConfig; skipReplay?: boolean; log?: (line: string) => void }
export interface VerifyReport {
  ok: boolean;
  errors: string[];
  warnings: string[];
  track?: "model" | "agent";
  summary?: unknown;
  replay?: { decisions: number; finalSnapHash: string; ms: number };
}

export const MAX_EVENTS_GZ = 5 * 1024 * 1024;
export const MAX_SMALL = 64 * 1024;
const MAX_EVENTS_RAW = 256 * 1024 * 1024;
const ALLOWED = ["submission.json", "summary.json", "events.jsonl.gz"];

function readJson(file: string, errors: string[]): Ev | undefined {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    if (isRecord(v)) return v;
    errors.push(`${path.basename(file)}: not a JSON object`);
  } catch (e) {
    errors.push(`${path.basename(file)}: ${e instanceof Error ? e.message : "unreadable"}`);
  }
  return undefined;
}

/** Shared pipeline once the pieces are loaded: checks 2-6. */
async function verifyCore(text: string, summary: Ev, opts: VerifyOptions, report: VerifyReport): Promise<void> {
  const { errors, warnings } = report;
  const lines = text.split("\n").filter((l) => l.trim());
  const events = parseLines(text, errors);
  const track = trackOf(summary.agent);
  report.track = track;
  report.summary = summary;
  if (!track) errors.push(`agent "${String(summary.agent)}" is not accepted (only llm and external runs count)`);

  if (opts.official) errors.push(...checkOfficial(summary, opts.official, track));
  else warnings.push("no official.json given: condition and seed were not checked against the official list");

  // Every status except a crash is a result. (Statuses come from the run's end reason; see summarizeLines.)
  const STATUSES = ["completed_endgame", "completed_max", "completed_ticks", "stuck", "budget_exhausted", "stopped_by_agent"];
  if (!STATUSES.includes(summary.status)) errors.push(`status: ${String(summary.status)} runs are not accepted (accepted: ${STATUSES.join(", ")})`);

  errors.push(...checkIntegrity(events, summary, track));
  errors.push(...checkSummary(lines, summary).errors);

  if (opts.skipReplay) {
    warnings.push("replay skipped");
    return;
  }
  // Replaying a structurally broken log only produces noise; require sane structure first.
  if (errors.some((e) => e.startsWith("log:"))) {
    warnings.push("replay not attempted because the event log is structurally invalid");
    return;
  }
  const t0 = Date.now();
  try {
    const r = await replayEvents(events, { log: opts.log });
    errors.push(...r.errors);
    if (r.finalSnapHash) report.replay = { decisions: r.decisions, finalSnapHash: r.finalSnapHash, ms: Date.now() - t0 };
  } catch (e) {
    errors.push(`replay: crashed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export async function verifySubmissionDir(dir: string, opts: VerifyOptions = {}): Promise<VerifyReport> {
  const report: VerifyReport = { ok: false, errors: [], warnings: [] };
  const { errors } = report;
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    errors.push(`cannot read directory ${dir}`);
    return report;
  }
  for (const n of names) if (!ALLOWED.includes(n)) errors.push(`structure: unexpected entry ${n}`);
  for (const n of ALLOWED) if (!names.includes(n)) errors.push(`structure: missing ${n}`);
  if (errors.length) return report;
  for (const n of ALLOWED) {
    const st = statSync(path.join(dir, n));
    if (!st.isFile()) errors.push(`structure: ${n} is not a regular file`);
    else if (st.size > (n === "events.jsonl.gz" ? MAX_EVENTS_GZ : MAX_SMALL)) errors.push(`structure: ${n} is ${st.size} bytes, over the limit`);
  }
  if (errors.length) return report;

  const sub = readJson(path.join(dir, "submission.json"), errors);
  const summary = readJson(path.join(dir, "summary.json"), errors);
  let text: string | undefined;
  try {
    text = gunzipSync(readFileSync(path.join(dir, "events.jsonl.gz")), { maxOutputLength: MAX_EVENTS_RAW }).toString("utf8");
  } catch (e) {
    errors.push(`events.jsonl.gz: ${e instanceof Error ? e.message : "cannot decompress"}`);
  }
  if (sub) {
    if (sub.schema !== 1) errors.push(`submission.json: schema must be 1`);
    for (const k of ["track", "github", "runId", "model", "harness", "submittedAt"]) {
      if (typeof sub[k] !== "string" || !sub[k]) errors.push(`submission.json: ${k} missing`);
    }
    if (typeof sub.seed !== "number") errors.push("submission.json: seed must be a number");
    if (sub.track !== "model" && sub.track !== "agent") errors.push("submission.json: track must be model or agent");
    if (!isRecord(sub.tool) || typeof sub.tool.version !== "string" || typeof sub.tool.commit !== "string") errors.push("submission.json: tool.version and tool.commit required");
    if (typeof sub.github === "string" && !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(sub.github)) errors.push("submission.json: github is not a valid login");
    if (opts.github && String(sub.github).toLowerCase() !== opts.github.toLowerCase()) errors.push(`submission.json: github ${String(sub.github)} != PR author ${opts.github}`);
    if (sub.runId && path.basename(path.resolve(dir)) !== sub.runId) errors.push(`structure: folder name ${path.basename(path.resolve(dir))} != runId ${String(sub.runId)}`);
    if (sub.track && path.basename(path.dirname(path.resolve(dir))) !== sub.track) report.warnings.push("folder is not under submissions/<track>/");
  }
  if (summary && sub) {
    for (const k of ["runId", "model", "harness", "seed"]) {
      if (sub[k] !== summary[k]) errors.push(`submission.json ${k} (${String(sub[k])}) != summary.json ${k} (${String(summary[k])})`);
    }
    const t = trackOf(summary.agent);
    if (t && sub.track !== t) errors.push(`submission.json track ${String(sub.track)} != track implied by summary.agent (${t})`);
    if (sub.track === "agent" && sub.agentLabel === undefined) report.warnings.push("submission.json: agentLabel missing");
  }
  if (summary && text !== undefined) {
    await verifyCore(text, summary, opts, report);
    if (sub && text) {
      const start = parseLines(text, []).find((e) => e.t === "run_start");
      const m = start?.meta;
      if (isRecord(m) && (m.model !== sub.model || m.harness !== sub.harness || m.seed !== sub.seed)) errors.push("log: run_start.meta differs from submission.json");
      if (isRecord(m) && sub.agentLabel !== undefined && m.agentLabel !== undefined && m.agentLabel !== sub.agentLabel) errors.push("log: run_start.meta.agentLabel differs from submission.json");
    }
  }
  report.ok = errors.length === 0;
  return report;
}

export async function verifyRunDir(runDir: string, opts: VerifyOptions = {}): Promise<VerifyReport> {
  const report: VerifyReport = { ok: false, errors: [], warnings: [] };
  const summaryPath = path.join(runDir, "summary.json");
  if (!existsSync(summaryPath)) {
    report.errors.push("summary.json not found in run directory");
    return report;
  }
  const summary = readJson(summaryPath, report.errors);
  if (!summary) return report;
  const logPath = path.join(runDir, `${String(summary.runId)}.jsonl`);
  if (!existsSync(logPath)) {
    report.errors.push(`${path.basename(logPath)} not found in run directory`);
    return report;
  }
  await verifyCore(readFileSync(logPath, "utf8"), summary, opts, report);
  report.ok = report.errors.length === 0;
  return report;
}
