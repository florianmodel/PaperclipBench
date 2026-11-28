import { lstat, readdir, readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import path from "node:path";

export type Track = "model" | "agent";
export const TRACKS: Track[] = ["model", "agent"];

export interface BoardBest {
  runId: string;
  github: string;
  model: string;
  harness: string;
  agentLabel?: string;
  seed: number;
  score: number;
  milestones: Record<string, number>;
  totalClips: number;
  ticks: number;
  decisions: number;
  /** null for agent runs (not counted). */
  tokens: number | null;
  usd: number;
  submittedAt: string;
  verified: true;
}

export interface BoardRow {
  /** `${model} | ${setup}` */
  key: string;
  track: Track;
  model: string;
  /** true for agent rows: the model name is self-declared by the participant. */
  modelSelfReported: boolean;
  /** harness id for model runs, `agent:<label>` for agent runs */
  setup: string;
  best: BoardBest;
  attempts: number;
  contributors: string[];
}

export interface Board {
  generatedAt: string;
  configVersion: string;
  rows: BoardRow[];
}

export interface SubmissionEntry {
  track: Track;
  best: BoardBest;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export function setupOf(track: Track, e: BoardBest): string {
  return track === "model" ? e.harness : `agent:${e.agentLabel ?? ""}`;
}

export function boardKey(track: Track, e: BoardBest): string {
  return `${e.model} | ${setupOf(track, e)}`;
}

/** Negative when a ranks above b: score desc, ticks asc, decisions asc. Tokens are not a tiebreak. */
export function compareBest(a: BoardBest, b: BoardBest): number {
  return (b.score - a.score) || (a.ticks - b.ticks) || (a.decisions - b.decisions) || a.runId.localeCompare(b.runId);
}

export function buildBoardFromEntries(entries: SubmissionEntry[], configVersion = "v2", now = new Date()): Board {
  const groups = new Map<string, { track: Track; list: BoardBest[] }>();
  for (const e of entries) {
    const key = boardKey(e.track, e.best);
    const g = groups.get(key) ?? { track: e.track, list: [] };
    g.list.push(e.best);
    groups.set(key, g);
  }
  const rows: BoardRow[] = [];
  for (const [key, { track, list }] of groups) {
    const sorted = list.slice().sort(compareBest);
    const best = sorted[0]!;
    rows.push({
      key,
      track,
      model: best.model,
      modelSelfReported: track === "agent",
      setup: setupOf(track, best),
      best,
      attempts: list.length,
      contributors: [...new Set(list.map((x) => x.github))].sort(),
    });
  }
  rows.sort((a, b) => compareBest(a.best, b.best) || a.key.localeCompare(b.key));
  return { generatedAt: now.toISOString(), configVersion, rows };
}

function countActions(gz: Buffer): number {
  let n = 0;
  for (const line of gunzipSync(gz).toString("utf8").split("\n")) {
    if (line.includes('"action"') && /"t"\s*:\s*"action"/.test(line)) n++;
  }
  return n;
}

/** Read a regular file only; symlinks are refused so a submission can never point outside its folder. */
async function readRegular(file: string): Promise<Buffer> {
  if (!(await lstat(file)).isFile()) throw new Error(`not a regular file: ${file}`);
  return readFile(file);
}

async function readJson(file: string): Promise<Record<string, unknown> | null> {
  try {
    const v: unknown = JSON.parse((await readRegular(file)).toString("utf8"));
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Read one submissions/<track>/<runId>/ folder; null if it is malformed. */
export async function readSubmission(dir: string, track: Track): Promise<SubmissionEntry | null> {
  const sub = await readJson(path.join(dir, "submission.json"));
  const summary = await readJson(path.join(dir, "summary.json"));
  if (!sub || !summary) return null;
  const runId = str(sub.runId);
  const github = str(sub.github);
  if (!runId || !github || runId !== path.basename(dir) || str(sub.track) !== track) return null;
  const tokens = (summary.tokens ?? {}) as Record<string, unknown>;
  let decisions = num(summary.decisions);
  if (!decisions) {
    try { decisions = countActions(await readRegular(path.join(dir, "events.jsonl.gz"))); } catch { decisions = 0; }
  }
  const rawModel = str(sub.model) || str(summary.model);
  const model = track === "agent" && (!rawModel || rawModel === "external") ? "unknown" : rawModel;
  const best: BoardBest = {
    runId,
    github,
    model,
    harness: str(sub.harness) || str(summary.harness),
    ...(str(sub.agentLabel) ? { agentLabel: str(sub.agentLabel) } : {}),
    seed: num(sub.seed ?? summary.seed),
    score: num(summary.primaryScore),
    milestones: (typeof summary.milestones === "object" && summary.milestones ? summary.milestones : {}) as Record<string, number>,
    totalClips: num(summary.totalClips),
    ticks: num(summary.ticksUsed),
    decisions,
    tokens: track === "agent" ? null : num(tokens.prompt) + num(tokens.completion),
    usd: num(summary.usdEstimate),
    submittedAt: str(sub.submittedAt),
    verified: true,
  };
  return { track, best };
}

export interface BuildOptions {
  submissionsDir: string;
  /** Re-verify each entry (replay skipped); failures are dropped with a warning. */
  verify?: (dir: string, github: string) => Promise<{ ok: boolean; errors: string[] }>;
  now?: Date;
  warn?: (msg: string) => void;
}

export async function buildBoard(opts: BuildOptions): Promise<Board> {
  const warn = opts.warn ?? (() => {});
  const entries: SubmissionEntry[] = [];
  let configVersion = "v2";
  const official = await readJson(path.join(opts.submissionsDir, "official.json"));
  if (official && typeof official.configVersion === "string") configVersion = official.configVersion;
  for (const track of TRACKS) {
    const trackDir = path.join(opts.submissionsDir, track);
    for (const d of await readdir(trackDir, { withFileTypes: true }).catch(() => [])) {
      if (!d.isDirectory()) continue;
      const dir = path.join(trackDir, d.name);
      const entry = await readSubmission(dir, track);
      if (!entry) { warn(`skip ${track}/${d.name}: malformed`); continue; }
      if (opts.verify) {
        const r = await opts.verify(dir, entry.best.github);
        if (!r.ok) { warn(`skip ${track}/${d.name}: ${r.errors.join("; ")}`); continue; }
      }
      entries.push(entry);
    }
  }
  return buildBoardFromEntries(entries, configVersion, opts.now);
}
