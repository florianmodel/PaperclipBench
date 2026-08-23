import { mkdirSync, existsSync } from "node:fs";
import { rename } from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");
const DEST = path.join(ROOT, "game");
const TMP = path.join(ROOT, ".fetch-tmp");

if (existsSync(DEST)) {
  console.log("game/ already present; delete it to re-fetch.");
  process.exit(0);
}
mkdirSync(TMP, { recursive: true });
execFileSync("curl", ["-sL", "-o", `${TMP}/mirror.zip`, "https://github.com/jgmize/paperclips/archive/refs/heads/master.zip"], { stdio: "inherit", cwd: TMP });
execFileSync("unzip", ["-qo", "mirror.zip"], { cwd: TMP });
const docs = path.join(TMP, "paperclips-master", "docs");
const required = ["index.html", "index2.html", "main.js", "globals.js", "projects.js", "combat.js"];
for (const f of required) {
  if (!existsSync(path.join(docs, f))) throw new Error(`mirror missing ${f}`);
}
mkdirSync(DEST, { recursive: true });
const optional = ["interface.css", "titlescreen.css", "title.png"];
for (const f of [...required, ...optional]) {
  try { await rename(path.join(docs, f), path.join(DEST, f)); } catch { if (required.includes(f)) throw new Error(`failed moving ${f}`); }
}
await import("node:fs/promises").then((f) => f.rm(TMP, { recursive: true, force: true }));
console.log(`game mirror installed at ${DEST}`);
