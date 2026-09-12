import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveResultsFile } from "./serve.js";

describe("results file resolution", () => {
  it("rejects traversal outside the results directory", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "paperclip-web-"));
    mkdirSync(path.join(dir, "runs"));
    writeFileSync(path.join(dir, "secret.txt"), "secret");
    expect(await resolveResultsFile("/runs/../secret.txt", dir)).toBeNull();
    expect(await resolveResultsFile("/runs/%2e%2e/secret.txt", dir)).toBeNull();
  });

  it("rejects symlinks that point outside the results directory", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "paperclip-web-"));
    const outside = mkdtempSync(path.join(tmpdir(), "paperclip-web-outside-"));
    mkdirSync(path.join(dir, "runs"));
    writeFileSync(path.join(outside, "summary.json"), "secret");
    symlinkSync(path.join(outside, "summary.json"), path.join(dir, "runs", "summary.json"));
    expect(await resolveResultsFile("/runs/summary.json", dir)).toBeNull();
  });

  it("resolves files within the results directory", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "paperclip-web-"));
    mkdirSync(path.join(dir, "runs"));
    const file = path.join(dir, "runs", "summary.json");
    writeFileSync(file, "{}");
    expect(await resolveResultsFile("/runs/summary.json", dir)).toBe(await realpath(file));
  });
});
