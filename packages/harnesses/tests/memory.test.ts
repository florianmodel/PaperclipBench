import { describe, it, expect } from "vitest";
import { ConversationBuffer } from "../src/memory.js";

describe("ConversationBuffer", () => {
  it("includes digest once history exceeds keepLast", () => {
    const buf = new ConversationBuffer("sys", 2);
    for (let i = 0; i < 5; i++) buf.push(`u${i}`, `a${i}`);
    buf.noteStage(2);
    buf.noteStage(3);
    buf.noteMilestone("projectButton1");
    buf.noteMilestone("projectButton1");
    const msgs = buf.compose("current obs");
    expect(msgs[0]).toEqual({ role: "system", content: "sys" });
    const digests = msgs.filter((m) => m.content.startsWith("Progress digest:"));
    expect(digests).toHaveLength(1);
    const digest = digests[0]?.content ?? "";
    expect(digest).toContain("decisions=5");
    expect(digest).toContain("stages visited=1->2->3");
    expect(digest).toContain("milestones=projectButton1");
  });
  it("trims to last keepLast pairs and appends current observation", () => {
    const buf = new ConversationBuffer("sys", 2);
    for (let i = 0; i < 4; i++) buf.push(`u${i}`, `a${i}`);
    const msgs = buf.compose("current obs");
    // system + digest + (2 pairs × 2) + current
    expect(msgs).toHaveLength(7);
    expect(msgs[2]?.content).toBe("u2");
    expect(msgs[3]?.content).toBe("a2");
    expect(msgs[msgs.length - 1]).toEqual({ role: "user", content: "current obs" });
  });
  it("omits digest while history fits within keepLast", () => {
    const buf = new ConversationBuffer("sys", 6);
    buf.push("u0", "a0");
    const msgs = buf.compose("obs");
    expect(msgs.some((m) => m.content.startsWith("Progress digest:"))).toBe(false);
    expect(msgs).toHaveLength(4);
  });

  it("replays tool calls as assistant tool_calls plus a tool result", () => {
    const buf = new ConversationBuffer("sys");
    buf.push("u0", "", { id: "call_1", name: "make_clips", args: '{"n":1}' });
    buf.recordResult("not_enabled");
    const msgs = buf.compose("obs");
    const a = msgs.find((m) => m.role === "assistant")!;
    expect(a.content.length).toBeGreaterThan(0);
    expect(a.tool_calls).toHaveLength(1);
    expect(msgs.find((m) => m.role === "tool")).toMatchObject({ tool_call_id: "call_1", content: "not_enabled" });
  });
});
