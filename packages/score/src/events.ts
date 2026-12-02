// Canonical run-log event types. The runner re-exports these; @pb/score owns
// them to avoid a circular dependency (runner depends on score, not vice versa).
export type RunEvent =
  | { t: "run_start"; tsWall: number; meta?: Record<string, unknown> }
  | { t: "obs"; seq: number; ticks: number; clockMs: number; trigger: string; snapHash: string }
  | { t: "llm_req"; seq: number; attempt: number; model: string; reqHash: string }
  | {
      t: "llm_resp";
      seq: number;
      attempt: number;
      usage: {
        prompt_tokens: number;
        completion_tokens: number;
        total_tokens: number;
        cached_tokens?: number;
        cache_write_tokens?: number;
      };
      content: string;
      toolCalls: unknown[] | null;
    }
  | { t: "accounting"; totals: RunEndTotals }
  | {
      t: "action";
      seq: number;
      ticks: number;
      clockMs: number;
      action: unknown;
      /** Ticks the game ran after this action (after clamping to the allowed range). */
      waitTicks: number;
      result: string;
      detail?: string;
      source: ActionSource;
      fromAttempt: number | null;
    }
  | { t: "milestone"; id: string; ticks: number }
  /** Periodic save of the game state (`checkpoint.json`); not a budget checkpoint. */
  | { t: "autosave"; ticks: number }
  /**
   * Budget checkpoint N: logged once, at the first moment the run has used N decisions or
   * N x ticksPerDecision ticks. `seq` is the decisions made so far, `snapHash` the hash of
   * the snapshot taken at that moment.
   */
  | { t: "checkpoint"; n: number; seq: number; clockMs: number; totalClips: number; snapHash: string }
  | { t: "error"; message: string }
  | { t: "budget_exhausted"; usage: Record<string, number> }
  /** The provider refused llm_req {seq, attempt} for account reasons; that request has no llm_resp. */
  | { t: "provider_refused"; seq: number; attempt: number; status: number; message: string }
  | { t: "stuck"; ticks: number }
  | { t: "run_end"; reason: EndReason; ticks: number; clockMs: number; finalSnapHash: string; timerErrors?: number; totals: RunEndTotals };

export type ActionSource = "llm" | "scripted" | "external" | "fallback_noop";

export type EndReason = "endgame" | "max_decisions" | "tick_budget" | "stuck" | "budget_exhausted" | "crashed" | "agent_stopped";

export interface RunEndTotals {
  decisions: number;
  promptTokens?: number;
  completionTokens?: number;
  usdEstimate?: number;
  calls?: number;
  totalClips?: number;
}
