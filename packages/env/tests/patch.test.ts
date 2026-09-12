import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { buildTickPatch } from "../src/patch.js";

function clock(factor = 20) {
  let time = 0;
  let serial = 0;
  const queue = new Map<number, { due: number; fn: () => void }>();
  const window = {
    setTimeout: (fn: () => void, delay = 0) => {
      const id = ++serial;
      queue.set(id, { fn, due: time + Math.max(4, delay) });
      return id;
    },
    clearTimeout: (id: number) => { queue.delete(id); },
    setInterval: (_fn: () => void, _delay: number): number => { throw new Error("unpatched interval"); },
    clearInterval: (_id: number) => {},
    __pbPauseTimers: () => {},
    __pbResumeTimers: () => {},
  };
  runInNewContext(buildTickPatch(factor), { window, performance: { now: () => time } });
  return {
    window,
    advance(ms: number) {
      const end = time + ms;
      for (;;) {
        const next = [...queue.entries()].sort((a, b) => a[1].due - b[1].due)[0];
        if (!next || next[1].due > end) break;
        queue.delete(next[0]);
        time = next[1].due;
        next[1].fn();
      }
      time = end;
    },
  };
}

describe("game timer acceleration and inference pause", () => {
  it.each([1, 20, 30])("preserves calibrated interval progress at factor %i", (factor) => {
    const c = clock(factor);
    let ticks = 0;
    c.window.setInterval(() => ticks++, 10);
    c.advance(100);
    expect(ticks).toBe(10 * factor);
  });

  it("freezes intervals and retains the remaining delay without catch-up", () => {
    const c = clock();
    let ticks = 0;
    c.window.setInterval(() => ticks++, 1000);
    c.advance(20);
    c.window.__pbPauseTimers();
    c.window.__pbPauseTimers();
    c.advance(100_000);
    expect(ticks).toBe(0);
    c.window.__pbResumeTimers();
    c.window.__pbResumeTimers();
    c.advance(29);
    expect(ticks).toBe(0);
    c.advance(1);
    expect(ticks).toBe(1);
    c.advance(50);
    expect(ticks).toBe(2);
  });

  it("fires each timeout only once, including timers created while paused", () => {
    const c = clock();
    let events = 0;
    c.window.setTimeout(() => events++, 10);
    c.window.__pbPauseTimers();
    c.window.setTimeout(() => events++, 50);
    c.advance(1000);
    expect(events).toBe(0);
    c.window.__pbResumeTimers();
    c.advance(1000);
    expect(events).toBe(2);
  });

  it("supports cancellation while paused and cancellation inside a batched interval", () => {
    const c = clock();
    let events = 0;
    const once = c.window.setTimeout(() => events++, 100);
    const repeat = c.window.setInterval(() => {
      events++;
      c.window.clearInterval(repeat);
    }, 10);
    c.window.__pbPauseTimers();
    c.window.clearTimeout(once);
    c.window.__pbResumeTimers();
    c.advance(1000);
    expect(events).toBe(1);
  });

  it.each([0, -1, Infinity, NaN])("rejects invalid factor %s", (factor) => {
    expect(() => buildTickPatch(factor)).toThrow(RangeError);
  });
});
