import type { Snapshot, Action } from "@pb/env";

export type ParseResult = { ok: true; action: Action } | { ok: false; error: string };

/** Outcome of the previously executed action, fed back into the next observation. */
export interface LastAction {
  action: Action;
  /** "ok" or the failure reason (e.g. "not_enabled", "dom_miss"). */
  result: string;
  detail?: string;
}

export interface Harness {
  id: "json" | "narrated" | "tools";
  systemPrompt(): string;
  render(snap: Snapshot, last?: LastAction | null): string;
  parse(replyText: string): ParseResult;
  tools?(snap: Snapshot): unknown[];
}
