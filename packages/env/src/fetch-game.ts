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

/**
 * sha256 over REQUIRED_GAME_FILES (name + bytes, in order) for the pinned
 * mirror revision. Verified against the upstream git blobs at that commit.
 */
export const GAME_CONTENT_SHA256 = "a5041a65e973be522e6853762b0b52274b278f5adee1b7d3b17a7946e4c8fa85";

export function hashGameContent(gameDir: string): string {
  const hash = createHash("sha256");
  for (const file of REQUIRED_GAME_FILES) {
    const full = path.join(gameDir, file);
    if (!existsSync(full)) throw new Error(`game mirror unverifiable: missing ${file}`);
    hash.update(file).update(readFileSync(full));
  }
  return hash.digest("hex");
}

/**
 * Identity of the installed game. The REVISION file alone is not trusted:
 * content is always hashed, and a pinned install whose files were edited is
 * rejected. Unpinned installs (no REVISION) are identified by content hash.
 */
export function resolveGameIdentity(gameDir: string, pinnedRevision: string, pinnedSha256: string = GAME_CONTENT_SHA256): string {
  const revision = installedGameRevision(gameDir);
  const content = hashGameContent(gameDir);
  if (revision !== null) {
    if (revision !== pinnedRevision) throw new Error(`game mirror revision mismatch: expected ${pinnedRevision}, found ${revision}`);
    if (content !== pinnedSha256) throw new Error(`game mirror files modified: REVISION says ${revision} but content sha256 is ${content}; re-run \`pnpm setup:game\` after deleting packages/env/game`);
    return revision;
  }
  return `sha256:${content}`;
}
