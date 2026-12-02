import path from "node:path";
import { existsSync } from "node:fs";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { startStaticServer, type StartedServer } from "./server.js";
import { buildVirtualClockPatch, MS_PER_TICK } from "./patch.js";
import { extractSnapshot } from "./extractor.js";
import { executeAction, type ExecResult } from "./actions.js";
import { freshReset, dumpSave, restoreSave, type SaveDump } from "./lifecycle.js";
import { DEFAULT_ENV, type EnvConfig } from "./config.js";
import { GAME_REVISION } from "./internals.js";
import { resolveGameIdentity } from "./fetch-game.js";
import { buildSeededRandomPatch } from "./random.js";
import type { Action, Snapshot } from "./schema.js";

export interface DriverOptions extends Partial<EnvConfig> { seed?: number }

/** Start-up ticks run before the clock starts (see newRun). */
export const WARMUP_TICKS = 1;

const NAME_SHIM_INIT = "window.__name = window.__name || ((f) => f);";

export class PaperclipEnv {
  readonly cfg: EnvConfig;
  private constructor(
    private browser: Browser,
    private context: BrowserContext,
    readonly page: Page,
    private site: StartedServer,
    cfg: EnvConfig,
  ) {
    this.cfg = cfg;
  }

  static async create(opts: DriverOptions = {}): Promise<PaperclipEnv> {
    const cfg: EnvConfig = { ...DEFAULT_ENV, ...opts };
    const gameDir = path.resolve(import.meta.dirname, "../game");
    if (!existsSync(path.join(gameDir, "index2.html"))) {
      throw new Error("game mirror missing - run `pnpm setup:game` first");
    }
    resolveGameIdentity(gameDir, GAME_REVISION);
    const site = await startStaticServer(gameDir);
    let browser: Browser | undefined;
    let context: BrowserContext | undefined;
    try {
      // handleSIGINT: false so Ctrl-C does not kill the browser under a run that is finishing its
      // decision; the process owner (bench or the play daemon) decides what to do on SIGINT.
      browser = await chromium.launch({ headless: cfg.headless, handleSIGINT: false });
      context = await browser.newContext();
      if (cfg.seed !== undefined) {
        await context.addInitScript({ content: buildSeededRandomPatch(cfg.seed) });
      }
      // __name shim MUST come before the clock patch: it protects tsx-transpiled
      // evaluate callbacks; verified necessary under tsx, harmless elsewhere.
      await context.addInitScript(NAME_SHIM_INIT);
      await context.addInitScript(buildVirtualClockPatch());
      const page = await context.newPage();
      await page.goto(site.url, { waitUntil: "load" });
      return new PaperclipEnv(browser, context, page, site, cfg);
    } catch (e) {
      if (context) await context.close().catch(() => {});
      if (browser) await browser.close().catch(() => {});
      await site.close();
      throw e;
    }
  }

  /**
   * Fresh game on a reloaded page. The game hides not-yet-available buttons
   * from its timers, so one warm-up tick runs before the run's clock starts
   * at 0; every run and every replay starts from that same state.
   */
  async newRun(): Promise<void> {
    await freshReset(this.page);
    await this.page.evaluate((ms) => {
      const w = window as unknown as { __pbAdvance: (ms: number) => number; __pbSetEpoch: () => void };
      w.__pbAdvance(ms);
      w.__pbSetEpoch();
    }, WARMUP_TICKS * MS_PER_TICK);
  }

  async snapshot(): Promise<Snapshot> {
    return extractSnapshot(this.page);
  }

  /**
   * Advance simulated time by exactly `ticks` game ticks. Game time only moves
   * here, so model latency and host speed never affect the simulation.
   */
  async advanceTicks(ticks: number): Promise<void> {
    if (!Number.isInteger(ticks) || ticks < 0) throw new RangeError(`invalid ticks: ${ticks}`);
    if (ticks === 0) return;
    await this.page.evaluate((ms) => {
      (window as unknown as { __pbAdvance: (ms: number) => number }).__pbAdvance(ms);
    }, ticks * MS_PER_TICK);
  }

  /** Virtual milliseconds since the current page load, and timer errors so far. */
  async clock(): Promise<{ nowMs: number; timerErrors: number }> {
    return this.page.evaluate(() => {
      const w = window as unknown as { __pbNow: () => number; __pbTimerErrors: () => number };
      return { nowMs: w.__pbNow(), timerErrors: w.__pbTimerErrors() };
    });
  }

  async execute(a: Action, s: Snapshot): Promise<ExecResult> {
    return executeAction(this.page, a, s);
  }

  async checkpoint(): Promise<SaveDump> {
    return dumpSave(this.page);
  }

  async restore(cp: SaveDump): Promise<void> {
    await restoreSave(this.page, cp);
  }

  async close(): Promise<void> {
    await this.site.close();
    await this.context.close();
    await this.browser.close();
  }
}
