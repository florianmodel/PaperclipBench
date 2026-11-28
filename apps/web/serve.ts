import { createServer } from "node:http";
import { readFile, realpath, readdir } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { buildBoard } from "../../packages/board/src/board.js";

const WEB_DIR = path.resolve(import.meta.dirname);
const ROOT = path.resolve(WEB_DIR, "../..");
const RESULTS_DIR = path.join(ROOT, "results");
const SUBMISSIONS_DIR = path.join(ROOT, "submissions");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
};

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/** Resolve a results path while protecting against traversal and symlink escapes. */
export async function resolveResultsFile(urlPath: string, resultsDir = RESULTS_DIR): Promise<string | null> {
  let pathname: string;
  try {
    pathname = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (pathname !== "/results.json" && !pathname.startsWith("/runs/")) return null;
  if (pathname.split("/").includes("..")) return null;
  const root = await realpath(resultsDir).catch(() => null);
  if (!root) return null;
  const candidate = path.resolve(root, pathname === "/results.json" ? "results.json" : `.${pathname}`);
  if (!isWithin(root, candidate)) return null;
  const resolved = await realpath(candidate).catch(() => null);
  return resolved && isWithin(root, resolved) ? resolved : null;
}

/** Read a file only if its real path stays inside the (real) results root. */
async function readContained(root: string, file: string): Promise<string | null> {
  const resolved = await realpath(file).catch(() => null);
  if (!resolved || !isWithin(root, resolved)) return null;
  return readFile(resolved, "utf8").catch(() => null);
}

/** Newest results/<cohort>/results.json (by generatedAt), contained within resultsDir. */
async function newestAggregate(resultsDir: string): Promise<string | null> {
  const root = await realpath(resultsDir).catch(() => null);
  if (!root) return null;
  let best: { body: string; generatedAt: string } | null = null;
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue;
    const body = await readContained(root, path.join(root, entry.name, "results.json"));
    if (body === null) continue;
    try {
      const parsed = JSON.parse(body) as { generatedAt?: unknown; runs?: unknown };
      if (!Array.isArray(parsed.runs)) continue;
      const generatedAt = typeof parsed.generatedAt === "string" ? parsed.generatedAt : "";
      if (!best || generatedAt.localeCompare(best.generatedAt) > 0) best = { body, generatedAt };
    } catch { /* ignore malformed aggregates */ }
  }
  return best?.body ?? null;
}

export function createResultsServer(options: { resultsDir?: string; submissionsDir?: string } = {}) {
  const resultsDir = options.resultsDir ?? RESULTS_DIR;
  const submissionsDir = options.submissionsDir ?? SUBMISSIONS_DIR;
  return createServer(async (req, res) => {
    res.on("error", () => {});
    try {
      const url = (req.url ?? "/").split("?")[0] ?? "/";
      const rel = url === "/" || url === "/index.html"
        ? "/index.html"
        : url === "/results.json" || url === "/observed.json" || url === "/board.json" || url.startsWith("/runs/")
          ? url
          : null;
      if (!rel) { res.writeHead(404); res.end(); return; }
      let body: Buffer | string;
      if (rel === "/index.html") {
        body = await readFile(path.join(WEB_DIR, "index.html"));
      } else if (rel === "/board.json") {
        // Built on the fly from <repo>/submissions; read-only, never follows symlinked files.
        body = JSON.stringify(await buildBoard({ submissionsDir }));
      } else if (rel === "/observed.json") {
        body = JSON.stringify(await discoverRuns(resultsDir));
      } else if (rel === "/results.json") {
        const file = await resolveResultsFile(url, resultsDir);
        const fallback = file ? null : await newestAggregate(resultsDir);
        if (file) body = await readFile(file);
        else if (fallback !== null) body = fallback;
        else { res.writeHead(404); res.end("not found"); return; }
      } else {
        const file = await resolveResultsFile(url, resultsDir);
        if (!file) { res.writeHead(404); res.end("not found"); return; }
        body = await readFile(file);
      }
      res.writeHead(200, { "Content-Type": MIME[path.extname(rel)] ?? "text/plain" });
      res.end(body);
    } catch {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("not found - run a benchmark first (pnpm bench ...)");
    }
  });
}

function isSaneSummary(value: unknown): value is Record<string, unknown> & { runId: string; primaryScore: number } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return typeof v.runId === "string" && v.runId.length > 0 && typeof v.primaryScore === "number" && Number.isFinite(v.primaryScore);
}

export async function discoverRuns(resultsDir = RESULTS_DIR) {
  const root = await realpath(resultsDir).catch(() => null);
  const seen = new Set<string>();
  const runs: unknown[] = [];
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 4) return;
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, depth + 1);
      else if (entry.name === "summary.json") {
        const body = root ? await readContained(root, full) : null;
        if (body === null) continue;
        try {
          const parsed: unknown = JSON.parse(body);
          if (isSaneSummary(parsed) && !seen.has(parsed.runId)) { seen.add(parsed.runId); runs.push(parsed); }
        } catch { /* incomplete run artifacts are ignored */ }
      }
    }
  }
  if (root) await walk(root, 0);
  return { generatedAt: new Date().toISOString(), runs };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const port = Number(process.env.PORT ?? 4173);
  const srv = createResultsServer();
  await new Promise<void>((ok) => srv.listen(port, "127.0.0.1", ok));
  console.log(`PaperclipBench results: http://127.0.0.1:${port}`);
}
