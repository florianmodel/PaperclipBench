import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { createResultsServer, resolveResultsFile } from "./serve.js";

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

async function fetchJson(resultsDir: string, route: string) {
  const srv = createResultsServer({ resultsDir });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  try {
    const { port } = srv.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}${route}`);
    return { status: res.status, body: res.status === 200 ? await res.json() as any : null };
  } finally {
    srv.close();
  }
}

function tmp(prefix: string) {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

function putJson(file: string, value: unknown) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
}

describe("/observed.json", () => {
  it("lists valid summaries, ignores malformed ones and dedupes runIds", async () => {
    const dir = tmp("paperclip-web-");
    putJson(path.join(dir, "a", "runs", "r1", "summary.json"), { runId: "r1", primaryScore: 10 });
    putJson(path.join(dir, "a", "runs", "r1b", "summary.json"), { runId: "r1", primaryScore: 99 });
    putJson(path.join(dir, "b", "runs", "r2", "summary.json"), { runId: "r2", primaryScore: 5 });
    putJson(path.join(dir, "b", "runs", "bad1", "summary.json"), "{not json");
    putJson(path.join(dir, "b", "runs", "bad2", "summary.json"), { runId: 7, primaryScore: 1 });
    putJson(path.join(dir, "b", "runs", "bad3", "summary.json"), { runId: "r3", primaryScore: "9" });
    putJson(path.join(dir, "b", "runs", "bad4", "summary.json"), { runId: "r4" });
    putJson(path.join(dir, "b", "runs", "bad5", "summary.json"), []);
    const { status, body } = await fetchJson(dir, "/observed.json");
    expect(status).toBe(200);
    expect(body.runs.map((r: { runId: string }) => r.runId).sort()).toEqual(["r1", "r2"]);
  });

  it("does not follow symlinks escaping the results directory", async () => {
    const dir = tmp("paperclip-web-");
    const outside = tmp("paperclip-web-outside-");
    putJson(path.join(dir, "ok", "summary.json"), { runId: "ok", primaryScore: 1 });
    putJson(path.join(outside, "dir", "summary.json"), { runId: "escaped-dir", primaryScore: 1 });
    putJson(path.join(outside, "file.json"), { runId: "escaped-file", primaryScore: 1 });
    symlinkSync(path.join(outside, "dir"), path.join(dir, "linkdir"));
    mkdirSync(path.join(dir, "linkfile"));
    symlinkSync(path.join(outside, "file.json"), path.join(dir, "linkfile", "summary.json"));
    const { body } = await fetchJson(dir, "/observed.json");
    expect(body.runs.map((r: { runId: string }) => r.runId)).toEqual(["ok"]);
  });

  it("returns an empty list when the results directory is missing", async () => {
    const { body } = await fetchJson(path.join(tmp("paperclip-web-"), "nope"), "/observed.json");
    expect(body.runs).toEqual([]);
  });
});

describe("/results.json fallback", () => {
  it("serves results/results.json when present", async () => {
    const dir = tmp("paperclip-web-");
    putJson(path.join(dir, "results.json"), { generatedAt: "2026-01-01", runs: [{ runId: "top" }] });
    putJson(path.join(dir, "c1", "results.json"), { generatedAt: "2027-01-01", runs: [] });
    const { body } = await fetchJson(dir, "/results.json");
    expect(body.runs[0].runId).toBe("top");
  });

  it("falls back to the newest cohort aggregate, skipping malformed ones", async () => {
    const dir = tmp("paperclip-web-");
    putJson(path.join(dir, "old", "results.json"), { generatedAt: "2026-01-01T00:00:00Z", runs: [{ runId: "old" }] });
    putJson(path.join(dir, "new", "results.json"), { generatedAt: "2026-02-01T00:00:00Z", runs: [{ runId: "new" }] });
    putJson(path.join(dir, "bad", "results.json"), "{oops");
    const { body } = await fetchJson(dir, "/results.json");
    expect(body.runs[0].runId).toBe("new");
  });

  it("404s when no aggregate exists and ignores symlinked aggregates that escape", async () => {
    const dir = tmp("paperclip-web-");
    const outside = tmp("paperclip-web-outside-");
    putJson(path.join(outside, "results.json"), { generatedAt: "2099", runs: [{ runId: "leak" }] });
    mkdirSync(path.join(dir, "evil"));
    symlinkSync(path.join(outside, "results.json"), path.join(dir, "evil", "results.json"));
    expect((await fetchJson(dir, "/results.json")).status).toBe(404);
  });

  it("does not serve traversal paths over HTTP", async () => {
    const dir = tmp("paperclip-web-");
    putJson(path.join(dir, "runs", "x.json"), {});
    expect((await fetchJson(dir, "/runs/%2e%2e/%2e%2e/etc/passwd")).status).toBe(404);
  });
});
