import { describe, it, expect, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadEnvFile } from "../src/envfile.js";

const cleanup: string[] = [];
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
  delete process.env.PB_TEST_KEY;
  delete process.env.PB_QUOTED;
  delete process.env.PB_TEST_EXISTING;
  delete process.env.PB_UP;
});

describe("loadEnvFile", () => {
  it("loads KEY=VALUE from nearest .env without overriding existing env", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "envt"));
    cleanup.push(dir);
    writeFileSync(
      path.join(dir, ".env"),
      "PB_TEST_KEY=fromfile\nPB_TEST_EXISTING=should-not-override\nPB_QUOTED=\"quoted\"\n",
    );
    process.env.PB_TEST_EXISTING = "wins";
    loadEnvFile(dir);
    expect(process.env.PB_TEST_KEY).toBe("fromfile");
    expect(process.env.PB_QUOTED).toBe("quoted");
    expect(process.env.PB_TEST_EXISTING).toBe("wins");
  });

  it("walks up parent directories to find .env", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "envt2"));
    cleanup.push(dir);
    const nested = path.join(dir, "a", "b");
    mkdirSync(nested, { recursive: true });
    writeFileSync(path.join(dir, ".env"), "PB_UP=found\n");
    loadEnvFile(nested);
    expect(process.env.PB_UP).toBe("found");
  });

  it("no-ops when no .env exists anywhere up the tree", () => {
    const lonely = mkdtempSync(path.join(tmpdir(), "envt3"));
    cleanup.push(lonely);
    expect(existsSync(path.join(lonely, ".env"))).toBe(false);
    expect(() => loadEnvFile(lonely)).not.toThrow();
  });
});
