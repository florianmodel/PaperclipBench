import { mkdir, mkdtemp, readFile, writeFile, copyFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import path from "node:path";
import { scanDirForSecrets, type SecretFinding } from "./secrets.js";
import type { Track } from "./board.js";
import type { VerifyReport } from "./verifier.js";

export const UPSTREAM = "florianmodel/PaperclipBench";

export interface GitIdentity {
  name: string;
  email: string;
}

export interface PublishRequest {
  folder: string; // local folder holding submission.json, summary.json, events.jsonl.gz
  relPath: string; // submissions/<track>/<runId>
  branch: string;
  commitMessage: string;
  title: string;
  body: string;
  login: string;
}

/** Everything that touches the network or the user's git config sits behind this. */
export interface SubmitDeps {
  verifyRunDir(runDir: string): Promise<VerifyReport>;
  /** Throws if gh is missing or not signed in. */
  githubLogin(): Promise<string>;
  gitIdentity(): Promise<GitIdentity>;
  toolInfo(): Promise<{ version: string; commit: string }>;
  /** Fork if needed, branch from upstream default, commit only `relPath`, push to the fork, open the PR. Returns the PR URL. */
  publish(req: PublishRequest): Promise<string>;
  now(): Date;
  log(line: string): void;
}

export interface SubmitOptions {
  runId: string;
  resultsDir: string;
  label?: string;
  dryRun: boolean;
}

export interface SubmitResult {
  ok: boolean;
  errors: string[];
  folder?: string;
  prUrl?: string;
}

export function safeRunId(runId: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(runId);
}

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

async function readRunMeta(jsonl: string): Promise<Record<string, unknown>> {
  const first = (await readFile(jsonl, "utf8")).split("\n", 1)[0] ?? "";
  try {
    return asRecord(asRecord(JSON.parse(first)).meta);
  } catch {
    return {};
  }
}

export function trackOf(report: VerifyReport, summary: Record<string, unknown>): Track {
  if (report.track) return report.track;
  return summary.agent === "external" ? "agent" : "model";
}

export function formatFindings(findings: SecretFinding[]): string[] {
  return findings.map((f) => `${f.file}:${f.line} looks like a secret (${f.rule})`);
}

export async function runSubmit(opts: SubmitOptions, deps: SubmitDeps): Promise<SubmitResult> {
  const fail = (...errors: string[]): SubmitResult => ({ ok: false, errors });
  if (!safeRunId(opts.runId)) return fail(`invalid run id: ${JSON.stringify(opts.runId)}`);
  const runDir = path.resolve(opts.resultsDir, "runs", opts.runId);
  const jsonl = path.join(runDir, `${opts.runId}.jsonl`);
  const summaryFile = path.join(runDir, "summary.json");
  if (!existsSync(jsonl) || !existsSync(summaryFile)) return fail(`no complete run at ${runDir} (need summary.json and ${opts.runId}.jsonl)`);

  const report = await deps.verifyRunDir(runDir);
  if (!report.ok) return fail("local verification failed:", ...report.errors.map((e) => `  ${e}`));
  for (const w of report.warnings) deps.log(`warning: ${w}`);

  const secrets = await scanDirForSecrets(runDir);
  if (secrets.length) return fail("refusing to submit: possible secrets found (nothing was uploaded):", ...formatFindings(secrets).map((e) => `  ${e}`));

  const summary = asRecord(JSON.parse(await readFile(summaryFile, "utf8")));
  const meta = await readRunMeta(jsonl);
  const track = trackOf(report, summary);
  // The label is part of the logged run; a different one would fail verification.
  const loggedLabel = typeof meta.agentLabel === "string" && meta.agentLabel ? meta.agentLabel : undefined;
  if (opts.label !== undefined && loggedLabel !== undefined && opts.label !== loggedLabel) {
    return fail(`--label "${opts.label}" differs from the label recorded in the run ("${loggedLabel}")`, "Omit --label; the recorded label is used.");
  }
  if (track === "agent" && !loggedLabel) {
    return fail("this agent run has no label recorded", 'Start the next run with pnpm play start --label="<agent name>".');
  }
  const agentLabel = loggedLabel;

  let login: string;
  try {
    login = await deps.githubLogin();
  } catch (err) {
    if (!opts.dryRun) return fail(`GitHub login unavailable: ${(err as Error).message}`, "Run `gh auth login` first. Never paste tokens here.");
    login = "<your-github-login>";
    deps.log("note: gh is not signed in; dry run uses a placeholder handle");
  }
  const identity = await deps.gitIdentity();
  const score = summary.primaryScore;
  const seed = summary.seed;
  const display = track === "agent" ? agentLabel! : String(summary.model);

  deps.log("");
  deps.log("What becomes PUBLIC if you submit:");
  deps.log(`  - your GitHub handle @${login} and its avatar on the leaderboard`);
  deps.log(`  - the full event log (every prompt reply / action) for run ${opts.runId}`);
  deps.log(`  - the commit author: ${identity.name || "(unset)"} <${identity.email || "(unset)"}>`);
  deps.log('    Tip: enable "Keep my email addresses private" in GitHub Settings > Emails and use your');
  deps.log("    noreply address (ID+login@users.noreply.github.com) as git user.email.");
  deps.log("");

  const tool = await deps.toolInfo();
  const out = await mkdtemp(path.join(tmpdir(), "pb-submit-"));
  const folder = path.join(out, opts.runId);
  await mkdir(folder);
  const submission = {
    schema: 1,
    track,
    github: login,
    runId: opts.runId,
    model: String(summary.model ?? ""),
    harness: String(summary.harness ?? ""),
    seed,
    ...(agentLabel ? { agentLabel } : {}),
    submittedAt: deps.now().toISOString(),
    tool,
  };
  await writeFile(path.join(folder, "submission.json"), JSON.stringify(submission, null, 2) + "\n");
  await copyFile(summaryFile, path.join(folder, "summary.json"));
  await writeFile(path.join(folder, "events.jsonl.gz"), gzipSync(await readFile(jsonl)));

  const relPath = `submissions/${track}/${opts.runId}`;
  const title = `submission: ${track} ${display} seed ${seed}`;
  const body = [
    `Run \`${opts.runId}\` (${track} track)`,
    "",
    `- score: ${score}`,
    `- ${track === "agent" ? "agent" : "model"}: ${display}`,
    `- harness: ${submission.harness}`,
    `- seed: ${seed}`,
    "",
    "Opened with `pnpm submit`. CI replays the log against the pinned game.",
  ].join("\n");
  deps.log(`prepared ${relPath}: ${(await readdir(folder)).join(", ")}`);
  deps.log(`title: ${title}`);

  if (opts.dryRun) {
    deps.log(`dry run: nothing was forked, pushed or opened. Folder: ${folder}`);
    return { ok: true, errors: [], folder };
  }
  const prUrl = await deps.publish({
    folder, relPath, branch: `submit/${opts.runId}`, title, body, login,
    commitMessage: `submission: ${track} ${display} ${opts.runId}`,
  });
  deps.log(`opened ${prUrl}`);
  return { ok: true, errors: [], folder, prUrl };
}
