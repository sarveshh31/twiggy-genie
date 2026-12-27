import type { ChatMessage } from "./llm.ts";

const INTERRUPTED = JSON.stringify({ error: "This step was interrupted before it finished." });

/**
 * Providers reject a conversation where a tool call has no answer, and one broken message would then
 * break every later turn. This adds a placeholder answer for any unanswered call and drops answers
 * that have no call, so a saved conversation is always valid.
 */
export function repairHistory(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role === "tool") continue; // answers are re-attached below, next to their call
    out.push(m);
    if (m.role === "assistant" && m.tool_calls?.length) {
      const answers = new Map<string, ChatMessage>();
      let j = i + 1;
      for (; j < messages.length && messages[j]!.role === "tool"; j++) {
        const t = messages[j] as Extract<ChatMessage, { role: "tool" }>;
        answers.set(t.tool_call_id, t);
      }
      for (const call of m.tool_calls) {
        out.push(answers.get(call.id) ?? { role: "tool", tool_call_id: call.id, content: INTERRUPTED });
      }
      i = j - 1;
    }
  }
  return out;
}
