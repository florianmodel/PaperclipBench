import { describe, it, expect } from "vitest";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { replayEvents } from "@pb/verify";
import { parseStartArgs } from "../src/play/args.js";
import { startDaemon } from "../src/play/daemon.js";
import { cmdAct, cmdEnd, cmdObserve, cmdStatus } from "../src/play/client.js";
import { readState } from "../src/play/state.js";

const GAME_READY = existsSync(path.resolve(import.meta.dirname, "../../env/game/index2.html"));

describe("pnpm play (in-process daemon)", () => {
  it("plays ~10 actions, ends, and the log replays", { timeout: 300_000 }, async () => {
    if (!GAME_READY) return;
    const root = mkdtempSync(path.join(tmpdir(), "play-e2e-"));
    const stateDir = path.join(root, ".play");
    const args = parseStartArgs(["--seed=1", "--label=e2e", `--results=${path.join(root, "results")}`], root);
    const d = await startDaemon(args, { stateDir });
    try {
      expect(await cmdObserve(stateDir)).toContain("Legal actions");
      const bad = await cmdAct(stateDir, '{"type":"fly"}');
      expect(bad).toContain("no decision used");
      for (const a of ["make_clips", "buy_wire", '{"type":"make_clips","n":5}', "make_clips", "noop", "make_clips", "buy_wire", "make_clips", "noop", "make_clips"]) {
        const out = await cmdAct(stateDir, a);
        expect(out).toContain("Action ");
      }
      expect(await cmdStatus(stateDir)).toContain("Decisions: 10 used");
      const out = await cmdEnd(stateDir);
      expect(out).toMatch(/pnpm submit [0-9a-f]{12}/);
      await d.close();
      expect(readState(stateDir)).toBeNull();
      const { runId, runDir } = d.state;
      const events = readFileSync(path.join(runDir, `${runId}.jsonl`), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
      expect(events[0].meta).toMatchObject({ agent: "external", model: "external", agentLabel: "e2e" });
      const r = await replayEvents(events);
      expect(r.errors).toEqual([]);
      expect(r.ok).toBe(true);
    } finally {
      await d.close();
    }
  });
});
