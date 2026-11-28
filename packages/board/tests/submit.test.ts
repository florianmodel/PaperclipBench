import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import path from "node:path";
import { runSubmit, type SubmitDeps } from "../src/submit.js";
import { scanText } from "../src/secrets.js";

function makeRun(extraLine = "", meta: Record<string, unknown> = { seed: 2 }) {
  const results = mkdtempSync(path.join(tmpdir(), "pb-res-"));
  const dir = path.join(results, "runs", "abc123");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "summary.json"), JSON.stringify({ runId: "abc123", model: "vendor/m", harness: "narrated", seed: 2, agent: "llm", primaryScore: 77 }));
  writeFileSync(path.join(dir, "abc123.jsonl"), `${JSON.stringify({ t: "run_start", meta })}\n${extraLine}\n`);
  return results;
}

function deps(over: Partial<SubmitDeps> = {}): SubmitDeps & { lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    verifyRunDir: async () => ({ ok: true, errors: [], warnings: [], track: "model" }),
    githubLogin: async () => "alice",
    gitIdentity: async () => ({ name: "Alice", email: "a@example.com" }),
    toolInfo: async () => ({ version: "0.1.0", commit: "deadbeef" }),
    publish: vi.fn(async () => "https://github.com/x/y/pull/1"),
    now: () => new Date("2026-02-03T04:05:06Z"),
    log: (l) => lines.push(l),
    ...over,
  };
}

describe("runSubmit", () => {
  it("dry run builds the folder and publishes nothing", async () => {
    const d = deps();
    const r = await runSubmit({ runId: "abc123", resultsDir: makeRun(), dryRun: true }, d);
    expect(r.ok).toBe(true);
    expect(d.publish).not.toHaveBeenCalled();
    const sub = JSON.parse(readFileSync(path.join(r.folder!, "submission.json"), "utf8"));
    expect(sub).toMatchObject({ schema: 1, track: "model", github: "alice", runId: "abc123", model: "vendor/m", seed: 2, tool: { commit: "deadbeef" } });
    expect(gunzipSync(readFileSync(path.join(r.folder!, "events.jsonl.gz"))).toString()).toContain("run_start");
    expect(existsSync(path.join(r.folder!, "summary.json"))).toBe(true);
    const text = d.lines.join("\n");
    expect(text).toContain("@alice");
    expect(text).toContain("a@example.com");
    expect(text).toContain("Keep my email addresses private");
  });

  it("publishes with title, branch and score in the body", async () => {
    const d = deps();
    const r = await runSubmit({ runId: "abc123", resultsDir: makeRun(), dryRun: false }, d);
    expect(r.prUrl).toBe("https://github.com/x/y/pull/1");
    const req = (d.publish as any).mock.calls[0][0];
    expect(req.branch).toBe("submit/abc123");
    expect(req.relPath).toBe("submissions/model/abc123");
    expect(req.title).toBe("submission: model vendor/m seed 2");
    expect(req.body).toContain("abc123");
    expect(req.body).toContain("77");
  });

  it("refuses when verification fails", async () => {
    const d = deps({ verifyRunDir: async () => ({ ok: false, errors: ["schema 1 log"], warnings: [] }) });
    const r = await runSubmit({ runId: "abc123", resultsDir: makeRun(), dryRun: false }, d);
    expect(r.ok).toBe(false);
    expect(r.errors.join("\n")).toContain("schema 1 log");
    expect(d.publish).not.toHaveBeenCalled();
  });

  it("refuses when a secret is present, without echoing it", async () => {
    const secret = "sk-or-v1-" + "a1b2c3d4".repeat(6);
    const d = deps();
    const r = await runSubmit({ runId: "abc123", resultsDir: makeRun(`{"t":"error","message":"${secret}"}`), dryRun: false }, d);
    expect(r.ok).toBe(false);
    expect(r.errors.join("\n")).not.toContain(secret);
    expect(r.errors.join("\n")).toContain("abc123.jsonl:2");
    expect(d.publish).not.toHaveBeenCalled();
  });

  it("agent track uses the label recorded in the run and refuses a different one", async () => {
    const agentReport = async () => ({ ok: true, errors: [], warnings: [], track: "agent" as const });
    const noLabel = await runSubmit({ runId: "abc123", resultsDir: makeRun(), dryRun: true }, deps({ verifyRunDir: agentReport }));
    expect(noLabel.ok).toBe(false);
    const labelled = () => makeRun("", { seed: 2, agentLabel: "Claude Code" });
    const mismatch = await runSubmit({ runId: "abc123", resultsDir: labelled(), dryRun: true, label: "Other" }, deps({ verifyRunDir: agentReport }));
    expect(mismatch.ok).toBe(false);
    const d = deps({ verifyRunDir: agentReport });
    const r = await runSubmit({ runId: "abc123", resultsDir: labelled(), dryRun: false }, d);
    expect(r.ok).toBe(true);
    expect((d.publish as any).mock.calls[0][0].title).toBe("submission: agent Claude Code seed 2");
  });

  it("needs gh login unless dry run, and rejects odd run ids", async () => {
    const d = deps({ githubLogin: async () => { throw new Error("not logged in"); } });
    expect((await runSubmit({ runId: "abc123", resultsDir: makeRun(), dryRun: false }, d)).ok).toBe(false);
    expect((await runSubmit({ runId: "abc123", resultsDir: makeRun(), dryRun: true }, d)).ok).toBe(true);
    expect((await runSubmit({ runId: "../x", resultsDir: makeRun(), dryRun: true }, deps())).ok).toBe(false);
  });
});

describe("scanText", () => {
  it("flags key-looking strings and ignores ordinary log content", () => {
    expect(scanText("Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123", "f")).toHaveLength(1);
    expect(scanText("OPENROUTER_API_KEY=abcdef123456", "f")).toHaveLength(1);
    expect(scanText('{"api_key":"' + "Ab1".repeat(12) + '"}', "f")).toHaveLength(1);
    expect(scanText('{"max_tokens":1024,"snapHash":"' + "a".repeat(64) + '","tokens":{"prompt":5}}', "f")).toEqual([]);
    expect(scanText("sk-learn is a library, task-force", "f")).toEqual([]);
  });
});
