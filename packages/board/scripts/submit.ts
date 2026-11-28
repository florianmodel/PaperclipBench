import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cp, mkdir, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runSubmit, UPSTREAM, type SubmitDeps } from "../src/submit.js";
import { loadVerify } from "../src/verifier.js";

const exec = promisify(execFile);
const root = path.resolve(import.meta.dirname, "../../..");

async function run(cmd: string, args: string[], cwd?: string): Promise<string> {
  const { stdout } = await exec(cmd, args, { cwd, maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim();
}

const flags = new Map<string, string>();
const positional: string[] = [];
for (const a of process.argv.slice(2)) {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  if (m) flags.set(m[1]!, m[2] ?? "true");
  else positional.push(a);
}
const runId = positional[0];
if (!runId) {
  console.error('usage: pnpm submit <runId> [--results=results] [--label="<agent label>"] [--dry-run]');
  process.exit(2);
}

const deps: SubmitDeps = {
  async verifyRunDir(dir) {
    return (await loadVerify()).verifyRunDir(dir, { official: path.join(root, "submissions/official.json") });
  },
  async githubLogin() {
    await run("gh", ["auth", "status"]);
    return run("gh", ["api", "user", "--jq", ".login"]);
  },
  async gitIdentity() {
    const get = (k: string) => run("git", ["config", k]).catch(() => "");
    return { name: await get("user.name"), email: await get("user.email") };
  },
  async toolInfo() {
    const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")) as { version?: string };
    const commit = await run("git", ["rev-parse", "HEAD"], root).catch(() => "unknown");
    return { version: pkg.version ?? "0.0.0", commit };
  },
  async publish(req) {
    // Work in a throwaway clone so the user's working tree is never touched.
    await run("gh", ["repo", "fork", UPSTREAM, "--clone=false"]).catch(() => undefined); // already forked is fine
    const work = await mkdtemp(path.join(tmpdir(), "pb-clone-"));
    const repo = path.join(work, "repo");
    await run("gh", ["repo", "clone", UPSTREAM, repo, "--", "--depth", "1"]);
    await run("git", ["checkout", "-b", req.branch], repo);
    const dest = path.join(repo, req.relPath);
    await mkdir(path.dirname(dest), { recursive: true });
    await cp(req.folder, dest, { recursive: true });
    await run("git", ["add", "--", req.relPath], repo);
    await run("git", ["commit", "-m", req.commitMessage], repo);
    const forkUrl = `https://github.com/${req.login}/${UPSTREAM.split("/")[1]}.git`;
    await run("git", ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential", "push", forkUrl, `${req.branch}:${req.branch}`], repo);
    return run("gh", ["pr", "create", "--repo", UPSTREAM, "--head", `${req.login}:${req.branch}`, "--title", req.title, "--body", req.body]);
  },
  now: () => new Date(),
  log: (l) => console.log(l),
};

const result = await runSubmit(
  {
    runId,
    resultsDir: path.resolve(flags.get("results") ?? "results"),
    ...(flags.has("label") ? { label: flags.get("label")! } : {}),
    dryRun: flags.has("dry-run"),
  },
  deps,
).catch((err: Error) => ({ ok: false, errors: [err.message] }));
if (!result.ok) {
  for (const e of result.errors) console.error(e);
  process.exit(1);
}
