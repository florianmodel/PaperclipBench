import { mkdirSync, existsSync } from "node:fs";
import { rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { archiveDocsRoot, GAME_CONTENT_SHA256, hashGameContent } from "../src/fetch-game.js";

const ENV_DIR = path.resolve(import.meta.dirname, "..");
const DEST = path.join(ENV_DIR, "game");
const TMP = path.join(ENV_DIR, ".fetch-tmp");

if (existsSync(DEST)) {
  console.log("game/ already present; delete it to re-fetch.");
  process.exit(0);
}
mkdirSync(TMP, { recursive: true });
const revision = "d1e9177d02f7460363ebc7d28fe133228db18ed5";
execFileSync("curl", ["-fsSL", "-o", `${TMP}/mirror.zip`, `https://github.com/jgmize/paperclips/archive/${revision}.zip`], { stdio: "inherit", cwd: TMP });
execFileSync("unzip", ["-qo", "mirror.zip"], { cwd: TMP });
const docs = archiveDocsRoot(TMP, revision);
const required = ["index.html", "index2.html", "main.js", "globals.js", "projects.js", "combat.js"];
for (const f of required) {
  if (!existsSync(path.join(docs, f))) throw new Error(`mirror missing ${f}`);
}
const contentSha = hashGameContent(docs);
if (contentSha !== GAME_CONTENT_SHA256) {
  throw new Error(`mirror content sha256 ${contentSha} does not match pinned ${GAME_CONTENT_SHA256}`);
}
const STAGE = path.join(TMP, "stage");
mkdirSync(STAGE);
const optional = ["interface.css", "titlescreen.css", "title.png"];
for (const f of [...required, ...optional]) {
  try {
    await rename(path.join(docs, f), path.join(STAGE, f));
  } catch (err) {
    if (required.includes(f)) throw new Error(`failed moving ${f}`, { cause: err });
    console.warn(`skipping optional file ${f}`, err);
  }
}
await rename(STAGE, DEST);
await writeFile(path.join(DEST, "REVISION"), `${revision}\n`);
await rm(TMP, { recursive: true, force: true });
console.log(`game mirror installed at ${DEST}`);
