import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { buildVirtualClockPatch } from "../src/patch.js";

type ClockWindow = {
  setTimeout: (fn: unknown, delay?: number, ...args: unknown[]) => number;
  setInterval: (fn: unknown, delay?: number, ...args: unknown[]) => number;
  clearTimeout: (id: number) => void;
  clearInterval: (id: number) => void;
  __pbAdvance: (ms: number) => number;
  __pbNow: () => number;
  __pbTimerErrors: () => number;
  __pbSetEpoch: () => void;
  log: string[];
};

function page(): ClockWindow {
  const window = { log: [] as string[] } as unknown as ClockWindow;
  runInNewContext(buildVirtualClockPatch(), { window });
  return window;
}

describe("virtual clock", () => {
  it("runs nothing until advanced, then exactly the due timers", () => {
    const w = page();
    let ticks = 0;
    w.setInterval(() => ticks++, 10);
    expect(ticks).toBe(0);
    expect(w.__pbAdvance(95)).toBe(95);
    expect(ticks).toBe(9);
    w.__pbAdvance(5);
    expect(ticks).toBe(10);
    expect(w.__pbNow()).toBe(100);
  });

  it("fires timers in due-time order, ties first-scheduled first", () => {
    const w = page();
    w.setInterval(() => w.log.push("a10"), 10);
    w.setTimeout(() => w.log.push("b10"), 10);
    w.setTimeout(() => w.log.push("c5"), 5);
    w.setInterval(() => w.log.push("d20"), 20);
    w.__pbAdvance(20);
    // At t=20, d20 was scheduled at t=0 but a10 was re-armed at t=10: d20 first.
    expect(w.log).toEqual(["c5", "a10", "b10", "d20", "a10"]);
  });

  it("timers created while advancing are scheduled from the virtual now", () => {
    const w = page();
    w.setTimeout(() => {
      w.log.push(`outer@${w.__pbNow()}`);
      w.setTimeout(() => w.log.push(`inner@${w.__pbNow()}`), 50);
    }, 30);
    w.__pbAdvance(1000);
    expect(w.log).toEqual(["outer@30", "inner@80"]);
  });

  it("supports cancellation, including an interval cancelling itself", () => {
    const w = page();
    let n = 0;
    const once = w.setTimeout(() => n++, 100);
    const repeat = w.setInterval(() => { n++; w.clearInterval(repeat); }, 10);
    w.clearTimeout(once);
    w.__pbAdvance(1000);
    expect(n).toBe(1);
  });

  it("clamps zero delays so a self-rescheduling timeout cannot stall", () => {
    const w = page();
    let n = 0;
    const loop = () => { n++; w.setTimeout(loop, 0); };
    w.setTimeout(loop, 0);
    w.__pbAdvance(100);
    expect(n).toBe(100);
  });

  it("keeps running other timers when one throws, and counts the error", () => {
    const w = page();
    let ok = 0;
    w.setInterval(() => { throw new Error("boom"); }, 10);
    w.setInterval(() => ok++, 10);
    w.__pbAdvance(30);
    expect(ok).toBe(3);
    expect(w.__pbTimerErrors()).toBe(3);
  });

  it("is deterministic: identical schedules give identical traces", () => {
    const trace = () => {
      const w = page();
      let x = 1;
      w.setInterval(() => { x = (x * 31 + 7) % 1009; w.log.push(String(x)); }, 7);
      w.setInterval(() => w.log.push(`t${w.__pbNow()}`), 13);
      w.__pbAdvance(500);
      return w.log.join(",");
    };
    expect(trace()).toBe(trace());
  });

  it("can restart the reported clock at an epoch without changing timer phase", () => {
    const w = page();
    let ticks = 0;
    w.setInterval(() => ticks++, 10);
    w.__pbAdvance(10);
    w.__pbSetEpoch();
    expect(w.__pbNow()).toBe(0);
    expect(w.__pbAdvance(25)).toBe(25);
    expect(ticks).toBe(3);
  });

  it.each([-1, Infinity, NaN])("rejects invalid advance %s", (ms) => {
    // The patch runs in a separate vm realm, so match by message, not class.
    expect(() => page().__pbAdvance(ms)).toThrow(/invalid advance/);
  });
});
