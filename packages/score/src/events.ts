// Canonical run-log event types. The runner re-exports these; @pb/score owns
// them to avoid a circular dependency (runner depends on score, not vice versa).
export type RunEvent =
  | { t: "run_start"; tsWall: number; meta?: Record<string, unknown> }
  | { t: "obs"; seq: number; ticks: number; trigger: string }
  | { t: "llm_req"; seq: number; model: string }
  | {
      t: "llm_resp";
      seq: number;
      usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
    }
  | { t: "accounting"; totals: RunEndTotals }
  | { t: "action"; seq: number; result: string; detail: string; action?: unknown }
  | { t: "milestone"; id: string; ticks: number }
  | { t: "checkpoint"; ticks: number }
  | { t: "error"; message: string }
  | { t: "budget_exhausted"; usage: Record<string, number> }
  | { t: "stuck"; ticks: number }
  | { t: "run_end"; reason: EndReason; ticks: number; totals: RunEndTotals };

export type EndReason = "endgame" | "max_decisions" | "stuck" | "budget_exhausted" | "crashed";

export interface RunEndTotals {
  decisions: number;
  promptTokens?: number;
  completionTokens?: number;
  usdEstimate?: number;
  calls?: number;
  totalClips?: number;
}
