import { describe, it, expect } from "vitest";
import { computeRunId } from "../src/runid.js";

const e = { model: "openai/gpt-4o-mini", harness: "narrated", seed: 1 };

describe("computeRunId", () => {
  it("is deterministic for identical inputs", () => {
    expect(computeRunId(e, "v1", "1")).toBe(computeRunId(e, "v1", "1"));
  });

  it("is 12 lowercase hex characters", () => {
    expect(computeRunId(e, "v1", "1")).toMatch(/^[0-9a-f]{12}$/);
  });

  it("differs per seed", () => {
    expect(computeRunId(e, "v1", "1")).not.toBe(computeRunId({ ...e, seed: 2 }, "v1", "1"));
  });

  it("differs per model", () => {
    expect(computeRunId(e, "v1", "1")).not.toBe(
      computeRunId({ ...e, model: "anthropic/claude-3.5-haiku" }, "v1", "1"),
    );
  });

  it("differs per harness", () => {
    expect(computeRunId(e, "v1", "1")).not.toBe(computeRunId({ ...e, harness: "tools" }, "v1", "1"));
  });

  it("differs per configVersion", () => {
    expect(computeRunId(e, "v1", "1")).not.toBe(computeRunId(e, "v2", "1"));
  });

  it("differs per schemaVersion", () => {
    expect(computeRunId(e, "v1", "1")).not.toBe(computeRunId(e, "v1", "2"));
  });
});
