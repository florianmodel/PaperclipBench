import type { Snapshot, Action } from "@pb/env";

export type ParseResult = { ok: true; action: Action } | { ok: false; error: string };
export interface Harness {
  id: "json" | "narrated" | "tools";
  systemPrompt(): string;
  render(snap: Snapshot): string;
  parse(replyText: string): ParseResult;
  tools?(snap: Snapshot): unknown[];
}
