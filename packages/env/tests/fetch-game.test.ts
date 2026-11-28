import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { archiveDocsRoot, hashGameContent, installedGameRevision, resolveGameIdentity, validateGameRevision } from "../src/fetch-game.js";

describe("game mirror identity", () => {
  it("finds commit-named archive roots", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "paperclip-archive-"));
    mkdirSync(path.join(dir, "paperclips-abc123", "docs"), { recursive: true });
    writeFileSync(path.join(dir, "paperclips-abc123", "docs", "index2.html"), "ok");
    expect(archiveDocsRoot(dir, "abc123")).toBe(path.join(dir, "paperclips-abc123", "docs"));
  });
  it("validates missing and mismatched installed revisions", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "paperclip-game-"));
    expect(installedGameRevision(dir)).toBeNull();
    expect(() => validateGameRevision(dir, "abc")).toThrow(/missing/);
    writeFileSync(path.join(dir, "REVISION"), "def\n");
    expect(() => validateGameRevision(dir, "abc")).toThrow(/mismatch/);
    writeFileSync(path.join(dir, "REVISION"), "abc\n");
    expect(validateGameRevision(dir, "abc")).toBe("abc");
  });
  it("hashes required game content when REVISION is absent", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "paperclip-content-"));
    for (const file of ["index.html", "index2.html", "main.js", "globals.js", "projects.js", "combat.js"])
      writeFileSync(path.join(dir, file), file);
    expect(resolveGameIdentity(dir, "abc")).toMatch(/^sha256:/);
  });
  it("rejects a pinned install whose files were edited", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "paperclip-pinned-"));
    for (const file of ["index.html", "index2.html", "main.js", "globals.js", "projects.js", "combat.js"])
      writeFileSync(path.join(dir, file), file);
    writeFileSync(path.join(dir, "REVISION"), "abc\n");
    const sha = hashGameContent(dir);
    expect(resolveGameIdentity(dir, "abc", sha)).toBe("abc");
    writeFileSync(path.join(dir, "main.js"), "tampered");
    expect(() => resolveGameIdentity(dir, "abc", sha)).toThrow(/modified/);
  });
});
