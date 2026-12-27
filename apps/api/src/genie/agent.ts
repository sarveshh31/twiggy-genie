import { db } from "../db.ts";
import { readCart } from "../commerce/cart.ts";
import { userLocation } from "../commerce/catalog.ts";
import { effectiveRules } from "../kernel/constraints.ts";
import { type GenieState, gatePlaceOrder } from "./guard.ts";
import { repairHistory } from "./history.ts";
import { type ChatMessage, type LlmFailure, type Provider, streamChat, type ToolCall, type Usage } from "./llm.ts";
import { buildSystemPrompt, orderMemory } from "./prompt.ts";
import { loadConversation, saveConversation } from "./store.ts";
import { connectTools, forModel, summarise } from "./tools.ts";

export type GenieEvent =
  | { type: "conversation"; id: string }
  | { type: "text"; delta: string }
  | { type: "tool_call"; id: string; name: string; args: unknown }
  | { type: "tool_result"; id: string; name: string; ok: boolean; ms: number; summary: string }
  | { type: "cart"; cart: unknown }
  | { type: "preview"; preview: unknown }
  | { type: "order"; order: unknown }
  | { type: "done"; usage: Usage; ms: number; providers: string[]; llmCalls: number; failures: { provider: string; status?: number }[] }
  | { type: "error"; message: string };

export interface TurnResult {
  text: string; usage: Usage; ms: number; llmCalls: number; providers: string[]; failures: { provider: string; status?: number }[];
  toolCalls: { name: string; args: any; ok: boolean; blocked?: boolean }[];
}

const MAX_ROUNDS = 8;
const KEEP_MESSAGES = 36;

/** Keeps the history short: old tool results shrink, and it always starts at a user message. */
function trim(messages: ChatMessage[], turnStart: number): ChatMessage[] {
  let kept = messages.slice(-KEEP_MESSAGES);
  const firstUser = kept.findIndex((m) => m.role === "user");
  kept = firstUser > 0 ? kept.slice(firstUser) : kept;
  const offset = messages.length - kept.length;
  return kept.map((m, i) =>
    m.role === "tool" && offset + i < turnStart && m.content.length > 400 ? { ...m, content: m.content.slice(0, 400) } : m);
}

/** A tool that throws (unknown name, dropped connection) becomes an ordinary error the model can read. */
async function callSafely(tools: Awaited<ReturnType<typeof connectTools>>, name: string, args: Record<string, unknown>) {
  try {
    return await tools.call(name, args);
  } catch (err) {
    console.error(`Tool ${name} failed:`, (err as Error).message);
    return { ok: false, data: null, text: `TOOL_ERROR: ${name} could not be run. Use one of the available tools.`, ms: 0 };
  }
}

async function context(userId: string) {
  const [home, rules, cart, memory] = await Promise.all([
    userLocation(userId), effectiveRules(userId), readCart(userId), orderMemory(userId),
  ]);
  const { rows } = await db().query("select diet, allergens, budget from profiles where user_id = $1", [userId]);
  const cartSummary = cart.restaurant
    ? `${cart.restaurant.name} (${cart.restaurant.id}): ` +
      cart.items.map((i) => `${i.name} x${i.quantity} (${i.dishId}, ₹${i.price})`).join("; ") + `. Total ₹${cart.total}.`
    : "empty.";
  void rules;
  return { profile: { ...rows[0], city: home.city, address: home.address }, cartSummary, memory };
}

export async function runTurn(o: {
  userId: string; token: string; mcpUrl: string; conversationId?: string; text: string;
  emit: (e: GenieEvent) => void; signal?: AbortSignal; providers?: Provider[];
}): Promise<TurnResult> {
  const started = Date.now();
  const conv = await loadConversation(o.userId, o.conversationId);
  o.emit({ type: "conversation", id: conv.id });
  const state: GenieState = conv.state;
  state.turn += 1;

  const history = repairHistory(conv.messages);
  const turnStart = history.length;
  history.push({ role: "user", content: o.text });

  const result: TurnResult = { text: "", usage: { prompt: 0, completion: 0 }, ms: 0, llmCalls: 0, providers: [], failures: [], toolCalls: [] };
  const tools = await connectTools(o.mcpUrl, o.token);
  try {
    const system: ChatMessage = { role: "system", content: buildSystemPrompt(await context(o.userId)) };

    for (let round = 0; round < MAX_ROUNDS; round++) {
      let text = "";
      let calls: ToolCall[] = [];
      result.llmCalls += 1;
      for await (const ev of streamChat({
        messages: [system, ...trim(history, turnStart)], tools: tools.defs, providers: o.providers, signal: o.signal,
        onFailure: (f: LlmFailure) => result.failures.push({ provider: f.provider, status: f.status }),
      })) {
        if (ev.type === "text") { text += ev.delta; o.emit({ type: "text", delta: ev.delta }); }
        else {
          calls = ev.toolCalls;
          if (!result.providers.includes(ev.provider)) result.providers.push(ev.provider);
          result.usage.prompt += ev.usage.prompt;
          result.usage.completion += ev.usage.completion;
        }
      }
      result.text += text;
      history.push({ role: "assistant", content: text || null, ...(calls.length && { tool_calls: calls }) });
      if (!calls.length) break;

      for (const call of calls) {
        let args: any = {};
        try { args = JSON.parse(call.function.arguments || "{}"); } catch { /* handled below */ }
        const name = call.function.name;
        o.emit({ type: "tool_call", id: call.id, name, args });

        let ok = true;
        let blocked = false;
        let content: string;
        let summary: string;
        let ms = 0;

        if (name === "place_order") {
          const gate = gatePlaceOrder(state, o.text);
          if (!gate.allow) {
            ok = false; blocked = true; content = gate.message; summary = "waiting for your yes";
          } else {
            const r = await callSafely(tools, name, gate.args);
            ({ ok, ms } = r);
            content = forModel(name, r); summary = summarise(name, r);
            if (ok) {
              state.pending = null;
              o.emit({ type: "order", order: r.data });
              o.emit({ type: "cart", cart: { restaurant: null, items: [], total: 0, etaMinutes: null } });
            }
          }
        } else {
          const r = await callSafely(tools, name, args);
          ({ ok, ms } = r);
          content = forModel(name, r); summary = summarise(name, r);
          if (ok && name === "add_to_cart") { state.pending = null; o.emit({ type: "cart", cart: r.data }); }
          if (ok && name === "view_cart") o.emit({ type: "cart", cart: r.data });
          if (ok && name === "preview_order") {
            const d = r.data;
            state.pending = {
              confirmationId: d.confirmationId, total: d.cart.total, needsSecond: d.needsSecondConfirmation,
              reasons: d.reasons, shownTurn: state.turn, secondAsked: false,
            };
            o.emit({ type: "cart", cart: d.cart });
            o.emit({ type: "preview", preview: { ...d, confirmationId: undefined } }); // the id never reaches the browser
          }
          if (ok && (name === "track_order" || name === "cancel_order")) o.emit({ type: "order", order: r.data });
        }
        o.emit({ type: "tool_result", id: call.id, name, ok, ms, summary });
        result.toolCalls.push({ name, args, ok, ...(blocked && { blocked }) });
        history.push({ role: "tool", tool_call_id: call.id, content });
      }
    }
  } finally {
    await tools.close().catch(() => {});
    await saveConversation(o.userId, conv.id, repairHistory(trim(history, turnStart)), state);
  }
  result.ms = Date.now() - started;
  o.emit({ type: "done", usage: result.usage, ms: result.ms, providers: result.providers, llmCalls: result.llmCalls, failures: result.failures });
  return result;
}
