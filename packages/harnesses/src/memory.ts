import type { ChatMessage } from "@pb/agents";

export interface ToolCallRecord { id: string; name: string; args: string }

export class ConversationBuffer {
  private history: Array<{ user: string; assistant: string; tool?: ToolCallRecord; result?: string }> = [];
  decisions = 0;
  private milestonesSeen = new Set<string>();
  private stagesSeen = new Set<number>([1]);
  constructor(private system: string, private keepLast = 6) {}
  push(user: string, assistant: string, tool?: ToolCallRecord): void {
    this.history.push({ user, assistant, ...(tool && { tool }) });
    this.decisions++;
  }
  /** Attach the executed action's outcome to the latest turn (tool result message). */
  recordResult(result: string): void {
    const last = this.history[this.history.length - 1];
    if (last) last.result = result;
  }
  noteStage(stage: number): void {
    this.stagesSeen.add(stage);
  }
  noteMilestone(id: string): void {
    this.milestonesSeen.add(id);
  }
  compose(currentObs: string): ChatMessage[] {
    const trimmed = this.history.slice(-this.keepLast);
    const msgs: ChatMessage[] = [{ role: "system", content: this.system }];
    if (trimmed.length < this.history.length) {
      msgs.push({
        role: "user",
        content: `Progress digest: decisions=${this.decisions}, stages visited=${[...this.stagesSeen]
          .sort()
          .join("->")}, milestones=${[...this.milestonesSeen].join(", ") || "none"}. Earlier turns omitted.`,
      });
    }
    for (const h of trimmed) {
      msgs.push({ role: "user", content: h.user.slice(-4000) });
      if (h.tool) {
        // Store the call as a real tool_calls turn plus its result so the
        // model sees its own past actions; content is never empty.
        msgs.push({
          role: "assistant",
          content: h.assistant.slice(-1000) || `Called ${h.tool.name} ${h.tool.args}`,
          tool_calls: [{ id: h.tool.id, type: "function", function: { name: h.tool.name, arguments: h.tool.args } }],
        });
        msgs.push({ role: "tool", tool_call_id: h.tool.id, content: h.result ?? "ok" });
      } else {
        msgs.push({ role: "assistant", content: h.assistant.slice(-1000) });
      }
    }
    msgs.push({ role: "user", content: currentObs });
    return msgs;
  }
}
