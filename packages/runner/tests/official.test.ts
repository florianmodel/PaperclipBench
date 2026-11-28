import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_MATRIX, GAME_REVISION } from "@pb/env";
import { computeConditionId } from "@pb/score";
import { buildCondition } from "../src/runner.js";

// A verified install resolves to GAME_REVISION, so this needs no game files.
describe("submissions/official.json", () => {
  it("lists exactly the condition ids the current code produces", () => {
    const file = path.resolve(import.meta.dirname, "../../../submissions/official.json");
    const official = JSON.parse(readFileSync(file, "utf8")) as { configVersion: string; conditions: Record<string, { track: string; harness: string }> };
    const expected: Record<string, string> = {};
    for (const [track, agent] of [["model", "llm"], ["agent", "external"]] as const) {
      for (const harness of ["narrated", "json", "tools"] as const) {
        expected[computeConditionId(buildCondition(DEFAULT_MATRIX, GAME_REVISION, agent, harness))!] = `${track}/${harness}`;
      }
    }
    const actual = Object.fromEntries(Object.entries(official.conditions).map(([id, c]) => [id, `${c.track}/${c.harness}`]));
    expect(official.configVersion).toBe(DEFAULT_MATRIX.configVersion);
    expect(actual, "run `pnpm tsx packages/runner/scripts/official.ts --write` after changing run settings").toEqual(expected);
  });
});
