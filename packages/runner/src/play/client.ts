import { spawn } from "node:child_process";
import { closeSync, openSync, readFileSync } from "node:fs";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { parseStartArgs } from "./args.js";
import { liveState, readState, removeState, isAlive, REPO_ROOT, stateFile, type PlayState } from "./state.js";

const NO_SESSION = "No active session. Start one with: pnpm play start --model=<model id> --label=\"<name and model>\"";

async function call(dir: string, route: string, body: unknown = {}): Promise<{ text: string; finished: boolean }> {
  const st = liveState(dir);
  if (!st) throw new Error(NO_SESSION);
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${st.port}${route}`, {
      method: "POST",
      headers: { authorization: `Bearer ${st.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    removeState(dir);
    throw new Error(`The game session is gone (stale state removed). ${NO_SESSION}`);
  }
  const json = (await res.json().catch(() => ({}))) as { text?: string; finished?: boolean; error?: string };
  if (!res.ok) throw new Error(json.error ?? `daemon error ${res.status}`);
  return { text: json.text ?? "", finished: json.finished ?? false };
}

export async function cmdStart(dir: string, argv: string[], cwd: string = process.cwd(), wait = 180_000): Promise<string> {
  const args = parseStartArgs(argv, cwd);
  const existing = liveState(dir);
  if (existing) {
    throw new Error(`A session is already running (runId ${existing.runId}, seed ${existing.seed}). Finish it with 'pnpm play observe' / 'pnpm play end' first.`);
  }
  mkdirSync(dir, { recursive: true });
  const logPath = path.join(dir, "daemon.log");
  const fd = openSync(logPath, "w");
  const payload = Buffer.from(JSON.stringify({ args, stateDir: dir })).toString("base64");
  const child = spawn(
    process.execPath,
    ["--import", "tsx", path.join(REPO_ROOT, "packages/runner/scripts/play.ts"), "__daemon", payload],
    { cwd: REPO_ROOT, detached: true, stdio: ["ignore", fd, fd] },
  );
  child.unref();
  closeSync(fd);
  const pid = child.pid ?? 0;
  const deadline = Date.now() + wait;
  while (Date.now() < deadline) {
    const st = readState(dir);
    if (st && st.pid === pid) return (await call(dir, "/observe")).text;
    if (!isAlive(pid)) {
      let tail = "";
      try { tail = readFileSync(logPath, "utf8").trim().split("\n").slice(-8).join("\n"); } catch { /* none */ }
      throw new Error(`The game session failed to start (see ${logPath}).\n${tail}`);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for the game to start (see ${logPath}).`);
}

export async function cmdObserve(dir: string): Promise<string> {
  return (await call(dir, "/observe")).text;
}

/** Splits `--wait=<ticks>` out of the `act` arguments; the rest is the action text. */
export function splitActArgs(argv: string[]): { input: string; wait?: number } {
  let wait: number | undefined;
  const rest: string[] = [];
  for (const a of argv) {
    const m = a.match(/^--wait(?:=(.*))?$/);
    if (!m) { rest.push(a); continue; }
    const v = (m[1] ?? "").trim();
    if (!/^\d+$/.test(v)) throw new Error(`invalid --wait '${m[1] ?? ""}' (use --wait=<ticks>, a whole number such as 2000)`);
    wait = Number(v);
  }
  return { input: rest.join(" "), ...(wait !== undefined && { wait }) };
}

export async function cmdAct(dir: string, input: string, wait?: number): Promise<string> {
  if (input.trim() === "") throw new Error(`usage: pnpm play act '<action JSON>' [--wait=<ticks>]  (e.g. '{"type":"buy_wire"}' or make_clips)`);
  return (await call(dir, "/act", { input, ...(wait !== undefined && { wait }) })).text;
}

export async function cmdStatus(dir: string): Promise<string> {
  return (await call(dir, "/status")).text;
}

export async function cmdEnd(dir: string): Promise<string> {
  return (await call(dir, "/end")).text;
}

export function stateFilePath(dir: string): string { return stateFile(dir); }
export type { PlayState };
