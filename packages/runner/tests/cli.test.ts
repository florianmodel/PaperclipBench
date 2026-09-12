import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { runEntry } from "../src/runner.js";
import { apiKeyForEntry, main, parseArgs } from "../src/cli.js";

vi.mock("../src/runner.js", () => ({ runEntry: vi.fn() }));
const mockedRunEntry = vi.mocked(runEntry);

describe("CLI provider key routing", () => {
  it("does not resolve a model or key for scripted entries", () => {
    expect(apiKeyForEntry({ model: "scripted" }, "scripted")).toBeUndefined();
  });
});

describe("CLI argument validation", () => {
  it("rejects unknown and malformed arguments", () => {
    expect(() => parseArgs(["--wat=true"])).toThrow(/unknown argument/);
    expect(() => parseArgs(["--seeds=1,nope"])).toThrow(/invalid seeds/);
    expect(() => parseArgs(["--max=0"])).toThrow(/invalid value/);
    expect(() => parseArgs(["--max=1.5"])).toThrow(/invalid value/);
    expect(() => parseArgs(["--seeds=1,1"])).toThrow(/duplicate seeds/);
    expect(() => parseArgs(["--agent"])).toThrow(/use --name=value/);
  });

  it("preserves every valid positive seed", () => {
    expect(parseArgs(["--seeds=2,7", "--max=3"]).seeds).toEqual([2, 7]);
    expect(parseArgs(["--seeds=2,7", "--max=3"]).max).toBe(3);
  });
});

describe("CLI exit status", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  beforeEach(() => mockedRunEntry.mockReset());
  afterEach(() => { log.mockClear(); error.mockClear(); });

  it("returns failure for a returned crashed result", async () => {
    mockedRunEntry.mockResolvedValue({ runId: "r1", status: "crashed", primaryScore: 0 });
    await expect(main(["--agent=scripted"])).resolves.toBe(1);
  });

  it("returns failure when the runner throws", async () => {
    const result = await main(["--agent=scripted"], () => { throw new Error("boom"); });
    expect(result).toBe(1);
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining("crashed score=0"));
  });

  it("returns success for a completed result", async () => {
    mockedRunEntry.mockResolvedValue({ runId: "r1", status: "max_decisions", primaryScore: 4 });
    await expect(main(["--agent=scripted"])).resolves.toBe(0);
  });

  it("rejects invalid args before invoking the runner", async () => {
    await expect(main(["--max=1.5"])).resolves.toBe(2);
    expect(mockedRunEntry).not.toHaveBeenCalled();
  });
});
