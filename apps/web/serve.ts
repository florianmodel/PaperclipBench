import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";

const WEB_DIR = path.resolve(import.meta.dirname);
const ROOT = path.resolve(WEB_DIR, "../..");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
};

const srv = createServer(async (req, res) => {
  res.on("error", () => {});
  try {
    const url = (req.url ?? "/").split("?")[0] ?? "/";
    const rel = url === "/" || url === "/index.html"
      ? "/index.html"
      : url === "/results.json" || url.startsWith("/runs/")
        ? url
        : null;
    if (!rel) { res.writeHead(404); res.end(); return; }
    const file = rel === "/results.json"
      ? path.join(ROOT, "results", "results.json")
      : path.join(ROOT, "results", rel)
    const body = rel === "/index.html"
      ? await readFile(path.join(WEB_DIR, "index.html"))
      : await readFile(file);
    res.writeHead(200, { "Content-Type": MIME[path.extname(rel)] ?? "text/plain" });
    res.end(body);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found - run a benchmark first (pnpm bench ...)");
  }
});

await new Promise<void>((ok) => srv.listen(Number(process.env.PORT ?? 4173), "127.0.0.1", ok));
console.log(`PaperclipBench results: http://127.0.0.1:${process.env.PORT ?? 4173}`);
