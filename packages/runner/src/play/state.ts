import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface PlayState {
  pid: number;
  port: number;
  token: string;
  runId: string;
  runDir: string;
  results: string;
  seed: number;
  harness: string;
  label: string;
  model: string;
  maxDecisions: number;
  startedAt: string;
}

export const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");

export function defaultStateDir(): string {
  return process.env.PLAY_STATE_DIR ?? path.join(REPO_ROOT, ".play");
}

export function stateFile(dir: string): string {
  return path.join(dir, "session.json");
}

export function writeState(dir: string, st: PlayState): void {
  mkdirSync(dir, { recursive: true });
  const file = stateFile(dir);
  writeFileSync(file, JSON.stringify(st), { mode: 0o600 });
  chmodSync(file, 0o600);
}

export function readState(dir: string): PlayState | null {
  const file = stateFile(dir);
  if (!existsSync(file)) return null;
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as Partial<PlayState>;
    if (
      typeof v.pid === "number" && typeof v.port === "number" && typeof v.token === "string" &&
      typeof v.runId === "string" && typeof v.runDir === "string" && typeof v.results === "string" &&
      typeof v.maxDecisions === "number"
    ) return v as PlayState;
  } catch { /* corrupt: treated as stale */ }
  return null;
}

export function removeState(dir: string): void {
  rmSync(stateFile(dir), { force: true });
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The live session's state, or null. A state file whose daemon is gone (or unreadable) is removed. */
export function liveState(dir: string): PlayState | null {
  if (!existsSync(stateFile(dir))) return null;
  const st = readState(dir);
  if (!st || !isAlive(st.pid)) {
    removeState(dir);
    return null;
  }
  return st;
}
