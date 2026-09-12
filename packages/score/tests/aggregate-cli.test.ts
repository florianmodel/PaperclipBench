import { describe, expect, it } from "vitest";
import { parseArgs } from "../scripts/aggregate.js";

describe("aggregate CLI", () => {
  it("requires an explicit result root and selector", () => {
    expect(() => parseArgs([])).toThrow("--results=PATH is required");
    expect(() => parseArgs(["--results=/tmp/r"])).toThrow("Provide --configVersion");
  });

  it("rejects unknown, malformed, and duplicate flags", () => {
    expect(() => parseArgs(["--results=/tmp/r", "--bogus=x", "--configVersion=v1"])).toThrow("Invalid argument");
    expect(() => parseArgs(["--results=/tmp/r", "--configVersion=v1", "--configVersion=v2"])).toThrow("Duplicate");
  });
});
