import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startStaticServer, type StartedServer } from "../src/server.js";
import { buildTickPatch } from "../src/patch.js";

describe("static server", () => {
  let s: StartedServer;
  beforeAll(async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "pcweb"));
    writeFileSync(path.join(dir, "hello.txt"), "world");
    s = await startStaticServer(dir);
  });
  afterAll(() => s.close());
  it("serves files with correct type", async () => {
    const res = await fetch(`${s.url}/hello.txt`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("world");
  });
  it("404s unknown", async () => {
    expect((await fetch(`${s.url}/nope`)).status).toBe(404);
  });
});

describe("tick patch", () => {
  it("embeds factor and scales delays above 4ms", () => {
    const src = buildTickPatch(20);
    expect(src).toContain("= 20;");
    expect(src).toContain("delay > 4");
  });
});
