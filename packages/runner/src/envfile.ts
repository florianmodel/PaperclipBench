import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// Minimal .env loader so documented `cp .env.example .env` workflows work
// without extra dependencies. Existing process.env always wins.
export function loadEnvFile(startDir: string = process.cwd()): void {
  let dir = path.resolve(startDir);
  for (;;) {
    const candidate = path.join(dir, ".env");
    if (existsSync(candidate)) {
      for (const line of readFileSync(candidate, "utf8").split("\n")) {
        const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
        if (!m) continue;
        const key = m[1] ?? "";
        const raw = m[2] ?? "";
        const value = raw.replace(/^["']|["']$/g, "");
        if (!(key in process.env)) process.env[key] = value;
      }
      return;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
}
