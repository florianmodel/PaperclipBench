import type { Snapshot, Action } from "@pb/env";

/** `waitTicks` is the agent's requested wait, as written (the session clamps it); absent means the default. */
export type ParseResult = { ok: true; action: Action; waitTicks?: number } | { ok: false; error: string };

/** Decision and game-time budget at the current decision point. */
export interface Budget {
  decisionsUsed: number;
  /** Includes the decision being made now. */
  decisionsLeft: number;
  ticksUsed: number;
  ticksLeft: number;
}

/** Outcome of the previously executed action, fed back into the next observation. */
export interface LastAction {
  action: Action;
  /** "ok" or the failure reason (e.g. "not_enabled", "dom_miss"). */
  result: string;
  detail?: string;
}

export interface Harness {
  id: "json" | "narrated" | "tools";
  /** `target` is the run's decision budget (default: the first checkpoint); it only changes the budget numbers in the text. */
  systemPrompt(target?: number): string;
  render(snap: Snapshot, last?: LastAction | null, budget?: Budget): string;
  parse(replyText: string): ParseResult;
  tools?(snap: Snapshot): unknown[];
}
