import { describe, expect, it } from "vitest";
import { apiKeyForEntry } from "../src/cli.js";

describe("CLI provider key routing", () => {
  it("does not resolve a model or key for scripted entries", () => {
    expect(apiKeyForEntry({ model: "scripted" }, "scripted")).toBeUndefined();
  });
});
