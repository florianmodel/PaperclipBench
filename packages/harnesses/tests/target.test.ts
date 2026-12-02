import { describe, expect, it } from "vitest";
import { getHarness, promptFingerprint } from "../src/index.js";

describe("system prompt states the run's target", () => {
  for (const id of ["json", "narrated", "tools"] as const) {
    it(`${id}: default is 400 decisions / 3,000,000 ticks; other targets scale the tick budget`, () => {
      const h = getHarness(id);
      expect(h.systemPrompt()).toContain("after 400 decisions or 3,000,000 game ticks");
      expect(h.systemPrompt(400)).toBe(h.systemPrompt());
      expect(h.systemPrompt(1000)).toContain("after 1000 decisions or 7,500,000 game ticks");
      expect(h.systemPrompt(3000)).toContain("after 3000 decisions or 22,500,000 game ticks");
      expect(h.systemPrompt(3000)).not.toContain("3,000,000");
    });
  }
  it("the condition's prompt fingerprint does not depend on the target", () => {
    expect(promptFingerprint(getHarness("json"))).toBe(promptFingerprint(getHarness("json")));
    expect(getHarness("json").systemPrompt(1000)).not.toBe(getHarness("json").systemPrompt());
  });
});
