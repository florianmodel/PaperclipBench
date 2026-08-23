import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".png": "image/png", ".mp3": "audio/mpeg", ".ico": "image/x-icon",
};

export interface StartedServer { url: string; close(): Promise<void>; }

export async function startStaticServer(rootDir: string): Promise<StartedServer> {
  const srv: Server = createServer(async (req, res) => {
    req.on("error", () => {});
    res.on("error", () => {});
    try {
      const urlPath = decodeURIComponent((req.url ?? "/").split("?")[0] ?? "/");
      const rel = urlPath === "/" ? "/index2.html" : urlPath;
      const file = path.join(rootDir, path.normalize(rel));
      if (!file.startsWith(rootDir)) throw new Error("traversal");
      const body = await readFile(file);
      res.writeHead(200, { "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404); res.end();
    }
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const addr = srv.address();
  if (!addr || typeof addr === "string") throw new Error("no port");
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        srv.closeAllConnections();
        srv.close(() => resolve());
      }),
  };
}
