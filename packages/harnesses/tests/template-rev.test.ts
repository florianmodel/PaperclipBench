import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { getHarness, TEMPLATE_REV, type LastAction } from "../src/index.js";
import { snapFixture } from "./fixture.js";

// promptFingerprint() only hashes the system prompt + TEMPLATE_REV, so a
// render-template change must be paired with a TEMPLATE_REV bump or runs with
// different observations would share a condition cohort. This test pins the
// rendered output; when it fails, bump TEMPLATE_REV and update both values.
const PINNED = { rev: TEMPLATE_REV, renders: "3b6ed0edcbb1fa85" };

describe("TEMPLATE_REV guard", () => {
  it("render output is unchanged for the current TEMPLATE_REV", () => {
    const snap = snapFixture();
    const budget = { decisionsUsed: 12, decisionsLeft: 388, ticksUsed: 3600, ticksLeft: 2_996_400 };
    const last: LastAction = { action: { type: "invest_deposit" }, result: "not_enabled" };
    const text = (["json", "narrated", "tools"] as const)
      .map((id) => { const h = getHarness(id); return [h.render(snap, null, budget), h.render(snap, last, budget), h.systemPrompt(), JSON.stringify(h.tools?.(snap) ?? null)].join("\n"); })
      .join("\n---\n");
    const digest = createHash("sha256").update(text).digest("hex").slice(0, 16);
    expect({ rev: TEMPLATE_REV, renders: digest }, "render templates changed: bump TEMPLATE_REV in harnesses/src/shared.ts and re-pin").toEqual(PINNED);
  });
});
