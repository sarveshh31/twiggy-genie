import { AppError } from "../errors.ts";

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
export type ToolDef = { type: "function"; function: { name: string; description?: string; parameters: object } };
export interface Provider { name: string; baseUrl: string; apiKey: string; model: string }
export interface Usage { prompt: number; completion: number }
export type LlmEvent =
  | { type: "text"; delta: string }
  | { type: "done"; toolCalls: ToolCall[]; usage: Usage; provider: string };

/** Up to three OpenAI-compatible providers, tried in order. Gemini, Groq and OpenRouter all fit. */
export function providersFromEnv(env: NodeJS.ProcessEnv = process.env): Provider[] {
  const found: Provider[] = [];
  for (const n of [1, 2, 3]) {
    const baseUrl = env[`LLM_${n}_BASE_URL`];
    const apiKey = env[`LLM_${n}_API_KEY`];
    const model = env[`LLM_${n}_MODEL`];
    if (baseUrl && apiKey && model) {
      found.push({ name: `${new URL(baseUrl).hostname}/${model}`, baseUrl: baseUrl.replace(/\/$/, ""), apiKey, model });
    }
  }
  return found;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const estimate = (value: unknown) => Math.ceil(JSON.stringify(value).length / 4);

// Free tiers allow only a few requests a minute. Setting this spaces requests out instead of failing.
let nextSlot = 0;
async function pace() {
  const gap = Number(process.env.LLM_MIN_INTERVAL_MS) || 0;
  if (!gap) return;
  const wait = Math.max(0, nextSlot - Date.now());
  nextSlot = Math.max(nextSlot, Date.now()) + gap;
  if (wait) await sleep(wait);
}

async function* streamOne(p: Provider, messages: ChatMessage[], tools: ToolDef[], signal?: AbortSignal) {
  await pace();
  const timeout = AbortSignal.timeout(60_000);
  const res = await fetch(`${p.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${p.apiKey}` },
    body: JSON.stringify({
      model: p.model, messages, tools, tool_choice: "auto", stream: true, temperature: 0.2,
      stream_options: { include_usage: true },
    }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!res.ok || !res.body) {
    const body = (await res.text().catch(() => "")).slice(0, 300);
    throw Object.assign(new Error(`${p.name} answered ${res.status}: ${body}`), { status: res.status });
  }

  const calls: ToolCall[] = [];
  let usage: Usage | undefined;
  let buffer = "";
  const decoder = new TextDecoder();
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      let json: any;
      try { json = JSON.parse(data); } catch { continue; }
      if (json.usage) usage = { prompt: json.usage.prompt_tokens ?? 0, completion: json.usage.completion_tokens ?? 0 };
      const delta = json.choices?.[0]?.delta;
      if (delta?.content) yield { type: "text" as const, delta: String(delta.content) };
      for (const tc of delta?.tool_calls ?? []) {
        // A name only arrives when a call starts, which holds even for providers that reuse index 0.
        if (tc.function?.name) {
          calls.push({ id: tc.id || `call_${calls.length}_${Date.now()}`, type: "function",
                       function: { name: tc.function.name, arguments: "" } });
        }
        const current = calls[calls.length - 1];
        if (current && tc.function?.arguments) current.function.arguments += tc.function.arguments;
      }
    }
  }
  for (const c of calls) if (!c.function.arguments) c.function.arguments = "{}";
  const final = usage ?? { prompt: estimate(messages) + estimate(tools), completion: estimate(calls) };
  yield { type: "done" as const, toolCalls: calls, usage: final, provider: p.name };
}

export async function* streamChat(o: {
  messages: ChatMessage[]; tools: ToolDef[]; providers?: Provider[]; signal?: AbortSignal;
}): AsyncGenerator<LlmEvent> {
  const providers = o.providers ?? providersFromEnv();
  if (!providers.length) throw new AppError(503, "NO_LLM", "No LLM provider is configured (see .env.example)");

  for (let round = 0; round < 2; round++) {
    for (const p of providers) {
      let emitted = false;
      try {
        for await (const event of streamOne(p, o.messages, o.tools, o.signal)) {
          if (event.type === "text") emitted = true;
          yield event;
        }
        return;
      } catch (err) {
        if (o.signal?.aborted) throw err;
        console.error("LLM provider failed:", (err as Error).message);
        if (emitted) throw err; // half an answer was already shown, so we cannot switch
      }
    }
    if (round === 0) await sleep(2000);
  }
  throw new AppError(503, "LLM_BUSY", "The assistant is busy right now. Please try again in a moment.");
}
