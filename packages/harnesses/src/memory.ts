import type { ChatMessage } from "@pb/agents";

export class ConversationBuffer {
  private history: Array<{ user: string; assistant: string }> = [];
  decisions = 0;
  private milestonesSeen = new Set<string>();
  private stagesSeen = new Set<number>([1]);
  constructor(private system: string, private keepLast = 6) {}
  push(user: string, assistant: string): void {
    this.history.push({ user, assistant });
    this.decisions++;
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
      msgs.push({ role: "assistant", content: h.assistant.slice(-1000) });
    }
    msgs.push({ role: "user", content: currentObs });
    return msgs;
  }
}
