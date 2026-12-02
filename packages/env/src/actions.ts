import type { Page } from "playwright";
import { ActionSchema, type Action, type Snapshot } from "./schema.js";
import {
  ACTION_TO_DOM,
  batchSelector,
  isBatchAction,
  PRICE_BUTTONS,
  PROBE_STAT_BUTTONS,
  MAKE_CLIPS_EVAL,
  STRAT_PICKER_SELECTOR,
} from "./internals.js";

export type ExecResult =
  | { ok: true; detail: string }
  | { ok: false; reason: "invalid_action" | "not_enabled" | "dom_miss"; detail: string };

export function validateAction(a: unknown, snap: Snapshot): ExecResult {
  const parsed = ActionSchema.safeParse(a);
  if (!parsed.success)
    return {
      ok: false,
      reason: "invalid_action",
      detail: parsed.error.issues.map((i) => i.message).join("; ").slice(0, 200),
    };
  const act = parsed.data;
  if (act.type === "noop") return { ok: true, detail: "noop" };
  if (act.type === "pick_strat") return { ok: true, detail: `strat=${act.strat}` };
  if (act.type === "make_clips") {
    if (snap.wire < 1) return { ok: false, reason: "not_enabled", detail: "no wire" };
    return { ok: true, detail: "" };
  }
  if (act.type === "buy_project") {
    const p = snap.projects.find((x) => x.id === act.id);
    if (!p) return { ok: false, reason: "invalid_action", detail: `unknown project ${act.id}` };
    // Visibility implies purchasability: purchased projects remove themselves
    // from the DOM, and repeatable ones (Goodwill bribe) re-add carrying
    // flag=1, so an extractor-level "purchased" check would wrongly veto them.
    if (!p.affordable) return { ok: false, reason: "not_enabled", detail: p.id };
    return { ok: true, detail: p.id };
  }
  const available = new Set(snap.actions.filter((x) => x.enabled).map((x) => x.id));
  if (act.type === "raise_price" || act.type === "lower_price") {
    return available.has(act.type)
      ? { ok: true, detail: act.type }
      : { ok: false, reason: "not_enabled", detail: act.type };
  }
  if (act.type === "raise_probe_stat" || act.type === "lower_probe_stat") {
    const compoundId = `${act.type === "raise_probe_stat" ? "raise" : "lower"}_probe_stat:${act.stat}`;
    return available.has(compoundId)
      ? { ok: true, detail: compoundId }
      : { ok: false, reason: "not_enabled", detail: compoundId };
  }
  if (isBatchAction(act.type)) {
    const n = (act as { n?: number }).n ?? 1;
    const detail = n === 1 ? act.type : `${act.type}:${n}`;
    if (!available.has(act.type)) return { ok: false, reason: "not_enabled", detail };
    const entry = snap.actions.find((x) => x.id === act.type);
    // Snapshots without `quantities` predate batch support: only x1 is known.
    const clickable = entry?.quantities ?? [1];
    return clickable.includes(n)
      ? { ok: true, detail }
      : { ok: false, reason: "not_enabled", detail };
  }
  return available.has(act.type)
    ? { ok: true, detail: act.type }
    : { ok: false, reason: "not_enabled", detail: act.type };
}

async function clickFirst(page: Page, selector: string): Promise<boolean> {
  try {
    await page.locator(`${selector}:visible`).first().click({ timeout: 1500 });
    return true;
  } catch {
    return false;
  }
}

// Node has no DOM `CSS` global; escape conservatively for id selectors.
function cssIdEscape(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
}

export async function executeAction(page: Page, a: Action, snap: Snapshot): Promise<ExecResult> {
  const v = validateAction(a, snap);
  if (!v.ok) return v;
  switch (a.type) {
    case "noop":
      return { ok: true, detail: "noop" };
    case "pick_strat": {
      try {
        await page.selectOption(STRAT_PICKER_SELECTOR, String(a.strat), { timeout: 1500 });
        return { ok: true, detail: `strat=${a.strat}` };
      } catch {
        return { ok: false, reason: "dom_miss", detail: `strat ${a.strat} unavailable` };
      }
    }
    case "make_clips": {
      const n = Math.max(1, Math.floor(Math.min(a.n, Math.floor(snap.wire))));
      try {
        const called = await page.evaluate(
          ([fn, k]) => {
            const g = globalThis as Record<string, unknown>;
            const f = g[fn];
            if (typeof f !== "function") return false;
            (f as (x: number) => void)(k as number);
            return true;
          },
          [MAKE_CLIPS_EVAL, n] as const,
        );
        return called
          ? { ok: true, detail: `clips=${n}` }
          : { ok: false, reason: "dom_miss", detail: "clipClick not available" };
      } catch (e) {
        return {
          ok: false,
          reason: "dom_miss",
          detail: `clipClick failed: ${(e as Error).message.slice(0, 80)}`,
        };
      }
    }
    case "buy_project": {
      const okClick = await clickFirst(page, `#${cssIdEscape(a.id)}:not([disabled])`);
      return okClick ? { ok: true, detail: a.id } : { ok: false, reason: "dom_miss", detail: a.id };
    }
    case "raise_price":
    case "lower_price": {
      const sel = a.type === "raise_price" ? PRICE_BUTTONS.raise : PRICE_BUTTONS.lower;
      const clicks = a.n ?? 1;
      let okClicks = 0;
      for (let i = 0; i < clicks; i++) {
        if (await clickFirst(page, sel)) okClicks++;
        else break;
      }
      return okClicks > 0
        ? { ok: true, detail: `${a.type}x${okClicks}` }
        : { ok: false, reason: "dom_miss", detail: a.type };
    }
    case "raise_probe_stat":
    case "lower_probe_stat": {
      const pair = PROBE_STAT_BUTTONS[a.stat];
      if (!pair) return { ok: false, reason: "invalid_action", detail: a.stat };
      const sel = a.type === "raise_probe_stat" ? pair.raise : pair.lower;
      const detail = `${a.type}:${a.stat}`;
      return (await clickFirst(page, sel)) ? { ok: true, detail } : { ok: false, reason: "dom_miss", detail };
    }
    default: {
      const m = ACTION_TO_DOM[a.type];
      if (!m) return { ok: false, reason: "invalid_action", detail: a.type };
      if (isBatchAction(a.type)) {
        const n = (a as { n?: number }).n ?? 1;
        const detail = n === 1 ? a.type : `${a.type}:${n}`;
        return (await clickFirst(page, batchSelector(a.type, n)))
          ? { ok: true, detail }
          : { ok: false, reason: "dom_miss", detail };
      }
      return (await clickFirst(page, m.selector))
        ? { ok: true, detail: a.type }
        : { ok: false, reason: "dom_miss", detail: a.type };
    }
  }
}
