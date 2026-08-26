import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

/** Locate GitHub's extracted archive root without assuming branch-name folders. */
export function archiveDocsRoot(tmpDir: string, revision: string): string {
  const preferred = path.join(tmpDir, `paperclips-${revision}`);
  const candidates = [preferred, ...readdirSync(tmpDir).map((name) => path.join(tmpDir, name))];
  const root = candidates.find((candidate) => existsSync(path.join(candidate, "docs", "index2.html")));
  if (!root) throw new Error(`archive ${revision} has no docs/index2.html`);
  return path.join(root, "docs");
}

export function installedGameRevision(gameDir: string): string | null {
  const file = path.join(gameDir, "REVISION");
  if (!existsSync(file)) return null;
  const value = readFileSync(file, "utf8").trim();
  return value || null;
}

export function validateGameRevision(gameDir: string, expected: string): string {
  const actual = installedGameRevision(gameDir);
  if (!actual) throw new Error(`game mirror revision missing: ${path.join(gameDir, "REVISION")}`);
  if (actual !== expected) throw new Error(`game mirror revision mismatch: expected ${expected}, found ${actual}`);
  return actual;
}

const REQUIRED_GAME_FILES = ["index.html", "index2.html", "main.js", "globals.js", "projects.js", "combat.js"];
export function resolveGameIdentity(gameDir: string, pinnedRevision: string): string {
  const revision = installedGameRevision(gameDir);
  if (revision !== null) {
    if (revision !== pinnedRevision) throw new Error(`game mirror revision mismatch: expected ${pinnedRevision}, found ${revision}`);
    return revision;
  }
  const hash = createHash("sha256");
  for (const file of REQUIRED_GAME_FILES) {
    const full = path.join(gameDir, file);
    if (!existsSync(full)) throw new Error(`game mirror unverifiable: missing ${file} and REVISION`);
    hash.update(file).update(readFileSync(full));
  }
  return `sha256:${hash.digest("hex")}`;
}
