import { createServer } from "node:http";
import { readFile, realpath } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";

const WEB_DIR = path.resolve(import.meta.dirname);
const ROOT = path.resolve(WEB_DIR, "../..");
const RESULTS_DIR = path.join(ROOT, "results");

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

export function createResultsServer() {
  return createServer(async (req, res) => {
    res.on("error", () => {});
    try {
      const url = (req.url ?? "/").split("?")[0] ?? "/";
      const rel = url === "/" || url === "/index.html"
        ? "/index.html"
        : url === "/results.json" || url.startsWith("/runs/")
          ? url
          : null;
      if (!rel) { res.writeHead(404); res.end(); return; }
      let body: Buffer;
      if (rel === "/index.html") {
        body = await readFile(path.join(WEB_DIR, "index.html"));
      } else {
        const file = await resolveResultsFile(url);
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

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const port = Number(process.env.PORT ?? 4173);
  const srv = createResultsServer();
  await new Promise<void>((ok) => srv.listen(port, "127.0.0.1", ok));
  console.log(`PaperclipBench results: http://127.0.0.1:${port}`);
}
