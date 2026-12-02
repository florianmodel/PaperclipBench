import { describe, it, expect } from "vitest";
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { splitActArgs } from "../src/play/client.js";
import { parseStartArgs } from "../src/play/args.js";
import { legalActions, parseActionInput, renderLegal } from "../src/play/actions.js";
import { liveState, readState, removeState, stateFile, writeState, type PlayState } from "../src/play/state.js";
import { submitCommand } from "../src/play/daemon.js";
import type { Snapshot } from "@pb/env";

const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  wire: 120, strategyPicker: -1, projects: [
    { id: "projectButton7", title: "Better Clips", tag: "t", affordable: true, purchased: false },
    { id: "projectButton8", title: "Too Pricey", tag: "t", affordable: false, purchased: false },
  ],
  actions: [
    { id: "make_clips", model: "m", label: "x", enabled: true },
    { id: "buy_wire", label: "x", enabled: true },
    { id: "buy_ads", label: "x", enabled: false },
    { id: "raise_probe_stat:speed", label: "x", enabled: true },
  ],
  ...over,
}) as unknown as Snapshot;

describe("parseStartArgs", () => {
  it("parses and applies defaults", () => {
    const a = parseStartArgs(["--label=me / model", "--seed=2", "--model=claude-opus-5-5"], "/work");
    expect(a).toMatchObject({ harness: "narrated", seed: 2, label: "me / model", model: "claude-opus-5-5", results: "/work/results", max: 400 });
    expect(parseStartArgs(["--label=x", "--model=m", "--results=/abs/r", "--max=1000", "--harness=json"], "/w")).toMatchObject({ results: "/abs/r", max: 1000, harness: "json" });
  });
  it("rejects bad input", () => {
    expect(() => parseStartArgs([])).toThrow(/label/);
    expect(() => parseStartArgs(["--label=x"])).toThrow(/model/);
    expect(() => parseStartArgs(["--label=x", "--model=has space"])).toThrow(/invalid model/);
    expect(() => parseStartArgs(["--label=x", `--model=${"a".repeat(81)}`])).toThrow(/invalid model/);
    expect(() => parseStartArgs(["--label=x", "--model=a;rm -rf"])).toThrow(/invalid model/);
    expect(() => parseStartArgs(["--label=x", "--model=m", "--seed=0"])).toThrow(/seed/);
    expect(() => parseStartArgs(["--label=x", "--model=m", "--harness=nope"])).toThrow(/harness/);
    expect(() => parseStartArgs(["--label=x", "--model=m", "--bogus=1"])).toThrow(/unknown/);
    expect(() => parseStartArgs(["--label=x", "--model=m", "seed=1"])).toThrow(/invalid argument/);
  });
});

describe("splitActArgs", () => {
  it("extracts --wait and joins the rest", () => {
    expect(splitActArgs(["{\"type\":\"buy_wire\"}", "--wait=5000"])).toEqual({ input: '{"type":"buy_wire"}', wait: 5000 });
    expect(splitActArgs(["make_clips"])).toEqual({ input: "make_clips" });
    expect(() => splitActArgs(["make_clips", "--wait=abc"])).toThrow(/wait/);
    expect(() => splitActArgs(["make_clips", "--wait"])).toThrow(/wait/);
  });
});

describe("parseActionInput", () => {
  it("accepts JSON and bare types", () => {
    expect(parseActionInput('{"type":"buy_wire"}')).toEqual({ ok: true, action: { type: "buy_wire" } });
    expect(parseActionInput('{"type":"buy_wire","wait":2000}')).toEqual({ ok: true, action: { type: "buy_wire" }, waitTicks: 2000 });
    expect(parseActionInput('{"type":"buy_wire","wait":"soon"}')).toMatchObject({ ok: false });
    expect(parseActionInput("buy_wire")).toEqual({ ok: true, action: { type: "buy_wire" } });
    expect(parseActionInput("make_clips", snap())).toEqual({ ok: true, action: { type: "make_clips", n: 120 } });
    expect(parseActionInput('{"type":"pick_strat","strat":3}')).toMatchObject({ ok: true });
  });
  it("rejects invalid input with a message", () => {
    for (const bad of ["", "{nope", "buy wire!", '{"type":"fly"}', '{"type":"pick_strat","strat":12}', "raise_probe_stat", "buy_project"]) {
      const r = parseActionInput(bad);
      expect(r.ok, bad).toBe(false);
      if (!r.ok) expect(r.error.length).toBeGreaterThan(5);
    }
  });
});

describe("legal actions", () => {
  it("lists enabled actions, affordable projects, noop; every example validates", () => {
    const l = legalActions(snap());
    const js = l.map((x) => x.json);
    expect(js).toContain('{"type":"make_clips","n":120}');
    expect(js).toContain('{"type":"buy_wire"}');
    expect(js).toContain('{"type":"raise_probe_stat","stat":"speed"}');
    expect(js).toContain('{"type":"buy_project","id":"projectButton7"}');
    expect(js).not.toContain('{"type":"buy_ads"}');
    expect(js.join()).not.toContain("projectButton8");
    expect(js.join()).not.toContain("pick_strat");
    for (const j of js) expect(parseActionInput(j).ok, j).toBe(true);
    expect(renderLegal(snap())).toContain("# Better Clips");
  });
  it("offers pick_strat only when a picker exists", () => {
    expect(legalActions(snap({ strategyPicker: 10 })).map((x) => x.json)).toContain('{"type":"pick_strat","strat":3}');
  });
});

describe("batch build actions in play", () => {
  const batch = snap({ actions: [
    { id: "make_harvester", label: "x", enabled: true, quantities: [1, 10, 100] },
    { id: "make_factory", label: "x", enabled: true },
  ] } as Partial<Snapshot>);
  it("parses n and the bare type", () => {
    expect(parseActionInput('{"type":"make_harvester","n":100}')).toEqual({ ok: true, action: { type: "make_harvester", n: 100 } });
    expect(parseActionInput("make_harvester")).toEqual({ ok: true, action: { type: "make_harvester" } });
    expect(parseActionInput('{"type":"make_harvester","n":7}')).toMatchObject({ ok: false });
    expect(parseActionInput('{"type":"make_farm","n":1000}')).toMatchObject({ ok: false });
  });
  it("renders one legal example per clickable n, all parseable", () => {
    const js = legalActions(batch).map((x) => x.json);
    expect(js).toEqual(expect.arrayContaining([
      '{"type":"make_harvester","n":1}', '{"type":"make_harvester","n":10}', '{"type":"make_harvester","n":100}', '{"type":"make_factory"}',
    ]));
    expect(js).not.toContain('{"type":"make_harvester","n":1000}');
    for (const j of js) expect(parseActionInput(j).ok, j).toBe(true);
  });
});

describe("state file", () => {
  const st: PlayState = {
    pid: process.pid, port: 1234, token: "t", runId: "abc", runDir: "/r", results: "/res", seed: 1,
    harness: "narrated", label: "l", model: "m", maxDecisions: 400, startedAt: "now",
  };
  it("writes 0600, reads back, removes", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "play-state-"));
    writeState(dir, st);
    expect(statSync(stateFile(dir)).mode & 0o777).toBe(0o600);
    expect(readState(dir)).toEqual(st);
    expect(liveState(dir)).toEqual(st);
    removeState(dir);
    expect(readState(dir)).toBeNull();
  });
  it("cleans a stale state (dead pid) and a corrupt one", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "play-state-"));
    writeState(dir, { ...st, pid: 2 ** 22 + 12345 });
    expect(liveState(dir)).toBeNull();
    expect(readState(dir)).toBeNull();
    writeState(dir, st);
    writeFileSync(stateFile(dir), "{broken");
    expect(liveState(dir)).toBeNull();
  });
});

describe("submitCommand", () => {
  it("omits --results for the default root", () => {
    expect(submitCommand("abc", "/elsewhere")).toBe("pnpm submit abc --results=/elsewhere");
  });
});
