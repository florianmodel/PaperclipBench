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
    writeFileSync(path.join(dir, "index.html"), "<h1>pc</h1>");
    s = await startStaticServer(dir);
  });
  afterAll(async () => {
    await s.close();
  });
  it("serves files with correct types", async () => {
    const res = await fetch(`${s.url}/hello.txt`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("world");
    const html = await fetch(`${s.url}/index.html`);
    expect(html.status).toBe(200);
    expect(html.headers.get("content-type")).toBe("text/html; charset=utf-8");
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
  it("compensates the 4ms timer clamp with multi-fire execution", () => {
    const src = buildTickPatch(30);
    // plan() derives runs from FACTOR*effective/delay - without this the
    // compressed delay alone caps real acceleration at ~2.5x.
    expect(src).toContain("FACTOR * effective");
    expect(src).toContain("Math.round(delay / FACTOR)");
    expect(src.match(/setInterval/)).not.toBeNull();
    expect(src.match(/setTimeout/g)?.length).toBeGreaterThan(1);
  });
});
