import type { Page } from "playwright";
import { SAVE_KEYS } from "./internals.js";

export type SaveDump = Record<string, string>;

export async function freshReset(page: Page): Promise<void> {
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "load" });
}

export async function dumpSave(page: Page): Promise<SaveDump> {
  return page.evaluate((keys) => {
    const out: Record<string, string> = {};
    for (const k of keys) {
      const v = localStorage.getItem(k);
      if (v !== null) out[k] = v;
    }
    return out;
  }, SAVE_KEYS);
}

export async function restoreSave(page: Page, dump: SaveDump): Promise<void> {
  await page.evaluate((d) => {
    for (const [k, v] of Object.entries(d)) localStorage.setItem(k, v);
  }, dump);
  await page.reload({ waitUntil: "load" });
}
