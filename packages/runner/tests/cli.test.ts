import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { runEntry } from "../src/runner.js";
import { getModel } from "@pb/agents";
import { apiKeyForEntry, budgetLine, expectedCostUsd, main, parseArgs } from "../src/cli.js";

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
    expect(parseArgs(["--seeds=2,7", "--max=1000"]).seeds).toEqual([2, 7]);
    expect(parseArgs(["--seeds=2,7", "--max=1000"]).max).toBe(1000);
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

describe("CLI target and spending", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  beforeEach(() => { mockedRunEntry.mockReset(); });
  afterEach(() => { log.mockClear(); error.mockClear(); });

  it("accepts only checkpoint values for --max, default 400", () => {
    expect(parseArgs([]).max).toBe(400);
    for (const ok of ["400", "1000", "3000"]) expect(parseArgs([`--max=${ok}`]).max).toBe(Number(ok));
    for (const bad of ["3", "399", "401", "2000", "3001"]) expect(() => parseArgs([`--max=${bad}`]), bad).toThrow(/checkpoint/);
  });

  it("parses --max-usd and passes the lowered cap to the runner (caps scale with the target by default)", async () => {
    expect(parseArgs(["--max-usd=2.5"]).maxUsd).toBe(2.5);
    expect(() => parseArgs(["--max-usd=0"])).toThrow(/invalid value/);
    expect(() => parseArgs(["--max-usd=abc"])).toThrow(/invalid value/);
    mockedRunEntry.mockResolvedValue({ runId: "r1", status: "completed_max", primaryScore: 1 });
    await main(["--agent=scripted", "--max=1000"]);
    expect(mockedRunEntry.mock.calls[0]![1].caps).toMatchObject({ maxLlmCalls: 3000, maxUsdEstimate: 25 });
    await main(["--agent=scripted", "--max=1000", "--max-usd=3"]);
    expect(mockedRunEntry.mock.calls[1]![1].caps).toMatchObject({ maxLlmCalls: 3000, maxUsdEstimate: 3 });
    expect(mockedRunEntry.mock.calls[1]![1].maxDecisions).toBe(1000);
  });

  it("prints one line with the target, the cap and a rough expected cost before the run", async () => {
    mockedRunEntry.mockResolvedValue({ runId: "r1", status: "completed_max", primaryScore: 1 });
    await main(["--model=openai/gpt-4o-mini", "--max=400", "--max-usd=1"]);
    const m = getModel("openai/gpt-4o-mini");
    const expected = (400 * 4500 * m.usdPerMTokIn + 400 * 250 * m.usdPerMTokOut) / 1e6;
    expect(expectedCostUsd(m, 400)).toBeCloseTo(expected, 10);
    const line = log.mock.calls[0]![0] as string;
    expect(line).toContain("target 400 decisions");
    expect(line).toContain("3,000,000 game ticks");
    expect(line).toContain("cap $1.00");
    expect(line).toContain(`about $${expected.toFixed(2)}`);
    expect(log.mock.invocationCallOrder[0]).toBeLessThan(mockedRunEntry.mock.invocationCallOrder[0]!);
    expect(budgetLine(3000, 75)).toContain("22,500,000 game ticks");
  });

  // Capture the handler `main` registers instead of emitting a real SIGINT (the test runner has its own).
  function captureSigint(): { handler: () => void; restore: () => void } {
    const box = { handler: (() => { throw new Error("no SIGINT handler registered"); }) as () => void };
    const real = process.on.bind(process);
    const on = vi.spyOn(process, "on").mockImplementation(((ev: string, fn: () => void) => {
      if (ev === "SIGINT") box.handler = fn;
      else real(ev, fn);
      return process;
    }) as never);
    return { get handler() { return box.handler; }, restore: () => on.mockRestore() } as never;
  }

  it("first SIGINT asks the runner to stop after the current decision and exits 0; the process keeps running", async () => {
    const sig = captureSigint();
    mockedRunEntry.mockImplementation(async (...a) => {
      const opts = a[3]!;
      expect(opts.shouldStop?.()).toBe(false);
      sig.handler();
      expect(opts.shouldStop?.()).toBe(true);
      return { runId: "r1", status: "stopped_by_agent", primaryScore: 3 };
    });
    await expect(main(["--agent=scripted", "--seeds=1,2"])).resolves.toBe(0);
    expect(mockedRunEntry).toHaveBeenCalledTimes(1); // the second seed is not started after a stop
    sig.restore();
  });

  it("second SIGINT exits immediately", async () => {
    const sig = captureSigint();
    const exit = vi.spyOn(process, "exit").mockImplementation((() => { throw new Error("exit"); }) as never);
    mockedRunEntry.mockImplementation(async () => {
      const now = vi.spyOn(Date, "now");
      sig.handler();
      expect(() => sig.handler()).not.toThrow(); // a duplicate of the same Ctrl-C, not a second one
      expect(exit).not.toHaveBeenCalled();
      now.mockReturnValue(Date.now() + 1000);
      expect(() => sig.handler()).toThrow("exit");
      now.mockRestore();
      return { runId: "r1", status: "stopped_by_agent", primaryScore: 3 };
    });
    await main(["--agent=scripted"]);
    expect(exit).toHaveBeenCalledWith(130);
    exit.mockRestore();
    sig.restore();
  });
});
