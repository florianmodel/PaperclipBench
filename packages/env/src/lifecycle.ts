import type { Page } from "playwright";
import { SAVE_KEYS } from "./internals.js";

export type SaveDump = Record<string, string>;

type StorageOp = { kind: "clear" } | { kind: "restore"; dump: SaveDump };

// Storage ops must apply BEFORE any game script runs on the fresh document,
// otherwise the game's sub-second autosave can re-persist pre-reset state
// between our evaluate() and reload(). We arm an init script that consumes a
// sessionStorage handoff marker: sessionStorage survives same-tab reloads
// while window JS state does not, so this is race-free. Playwright init
// scripts persist for the page's lifetime (no per-page removeInitScript), so
// each armed script self-consumes its marker exactly once and is inert on all
// later navigations - strictly safer than a persistent unconditional script.
const OP_KEY = "__pbStorageOp";

async function armStorageOp(page: Page, op: StorageOp): Promise<void> {
  await page.evaluate(({ key, raw }) => {
    sessionStorage.setItem(key, raw);
  }, { key: OP_KEY, raw: JSON.stringify(op) });
  await page.addInitScript(
    ({ key, saveKeys }) => {
      const rawOp = sessionStorage.getItem(key);
      if (rawOp === null) return;
      sessionStorage.removeItem(key);
      const parsed = JSON.parse(rawOp) as { kind: string; dump?: Record<string, string> };
      if (parsed.kind === "clear") {
        localStorage.clear();
        return;
      }
      // Exact restore: wipe every known save key first so keys absent from
      // the dump cannot preserve stale values.
      for (const k of saveKeys) localStorage.removeItem(k);
      if (parsed.dump) {
        for (const [k, v] of Object.entries(parsed.dump)) localStorage.setItem(k, v);
      }
    },
    { key: OP_KEY, saveKeys: SAVE_KEYS },
  );
  await page.reload({ waitUntil: "load" });
}

export async function freshReset(page: Page): Promise<void> {
  await armStorageOp(page, { kind: "clear" });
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
  await armStorageOp(page, { kind: "restore", dump });
}
