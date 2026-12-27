import { AppError } from "../errors.ts";

export type ToolCall = {
  id: string; type: "function"; function: { name: string; arguments: string };
  extra_content?: unknown; // Gemini 3 puts its thought signature here and needs it sent back
};
export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
export type ToolDef = { type: "function"; function: { name: string; description?: string; parameters: object } };
export interface Provider { name: string; baseUrl: string; apiKey: string; model: string; thoughtSignatures?: boolean }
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
      const host = new URL(baseUrl).hostname;
      found.push({ name: `${host}/${model}`, baseUrl: baseUrl.replace(/\/$/, ""), apiKey, model,
                   thoughtSignatures: host === "generativelanguage.googleapis.com" });
    }
  }
  return found;
}

/** What this process can see of the LLM settings. Booleans and names only: never a key, and never a URL. */
export function llmStatus(env: NodeJS.ProcessEnv = process.env) {
  const slots = [1, 2, 3].map((n) => ({
    slot: n, baseUrl: !!env[`LLM_${n}_BASE_URL`], apiKey: !!env[`LLM_${n}_API_KEY`], model: !!env[`LLM_${n}_MODEL`],
  }));
  let providers: string[] = [];
  let problem: string | undefined;
  try { providers = providersFromEnv(env).map((p) => p.name); }
  catch { problem = "one LLM_n_BASE_URL is not a valid URL (it must start with https://)"; }
  return { providers, slots, ...(problem && { problem }) };
}

export function describeLlmConfig(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): string[] {
  const s = llmStatus(env);
  const yn = (b: boolean) => (b ? "set" : "MISSING");
  const lines = [`LLM providers configured: ${s.providers.length}${s.providers.length ? ` (${s.providers.join(", ")})` : ""}`];
  if (!s.providers.length) {
    lines.push(`WARNING: Genie cannot answer: this server process has no complete LLM provider. Working folder: ${cwd}`);
    for (const x of s.slots.filter((x) => x.baseUrl || x.apiKey || x.model || x.slot === 1))
      lines.push(`  LLM_${x.slot}_BASE_URL ${yn(x.baseUrl)}, LLM_${x.slot}_API_KEY ${yn(x.apiKey)}, LLM_${x.slot}_MODEL ${yn(x.model)}`);
    if (s.problem) lines.push(`  ${s.problem}`);
    lines.push("  A .env change only takes effect when this server restarts.");
  }
  return lines;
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

const SKIP_VALIDATION = "skip_thought_signature_validator";
const signatureOf = (c: ToolCall) => (c.extra_content as any)?.google?.thought_signature;

/**
 * Gemini 3 returns a 400 if any step of the current turn has a tool call without a signature.
 * A call made by another provider (our fallback) has none, and Google documents this placeholder
 * for exactly that case. Real signatures are never touched; only the first call of a step needs one.
 */
const withPlaceholder = (extra: unknown) => {
  const e = (extra && typeof extra === "object" ? extra : {}) as { google?: object };
  return { ...e, google: { ...e.google, thought_signature: SKIP_VALIDATION } }; // keeps any other fields that were there
};
const withSignatures = (m: ChatMessage): ChatMessage =>
  m.role === "assistant" && m.tool_calls?.length && !signatureOf(m.tool_calls[0]!)
    ? { ...m, tool_calls: m.tool_calls.map((c, i) => i === 0 ? { ...c, extra_content: withPlaceholder(c.extra_content) } : c) }
    : m;

/** Other providers may reject the unknown field, so it is only sent to Gemini. */
const withoutExtras = (m: ChatMessage): ChatMessage =>
  m.role === "assistant" && m.tool_calls
    ? { ...m, tool_calls: m.tool_calls.map(({ extra_content: _drop, ...rest }) => rest) }
    : m;

export async function* streamOne(
  p: Provider, messages: ChatMessage[], tools: ToolDef[], signal?: AbortSignal, onLine?: (line: string) => void,
) {
  await pace();
  const timeout = AbortSignal.timeout(Number(process.env.LLM_TIMEOUT_MS) || 60_000);
  const res = await fetch(`${p.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${p.apiKey}` },
    body: JSON.stringify({
      model: p.model, messages: p.thoughtSignatures ? messages.map(withSignatures) : messages.map(withoutExtras), tools, tool_choice: "auto", stream: true, temperature: 0.2,
      stream_options: { include_usage: true },
    }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!res.ok || !res.body) {
    const body = (await res.text().catch(() => "")).slice(0, 300);
    throw Object.assign(new Error(`${p.name} answered ${res.status}: ${body}`), {
      status: res.status, retryAfter: Number(res.headers.get("retry-after")) || undefined,
    });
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
      onLine?.(line);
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
                       function: { name: tc.function.name, arguments: "" },
                       ...(tc.extra_content && { extra_content: tc.extra_content }) });
        } else if (tc.extra_content && calls.length) {
          calls[calls.length - 1]!.extra_content = tc.extra_content;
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

/** Errors that usually clear up by themselves: busy servers, rate limits, timeouts, dropped connections. */
const TRANSIENT = new Set([408, 429, 500, 502, 503, 504]);
const isTimeout = (e: any) => e?.name === "TimeoutError" || e?.cause?.name === "TimeoutError";
export const isTransient = (e: any) => TRANSIENT.has(e?.status) || isTimeout(e) || e instanceof TypeError; // TypeError: fetch could not connect

export interface LlmFailure { provider: string; status?: number; message: string; willRetry: boolean }

export async function* streamChat(o: {
  messages: ChatMessage[]; tools: ToolDef[]; providers?: Provider[]; signal?: AbortSignal;
  onFailure?: (f: LlmFailure) => void;
}): AsyncGenerator<LlmEvent> {
  const providers = o.providers?.length ? o.providers : providersFromEnv(); // an empty list means "not given"
  if (!providers.length) throw new AppError(503, "NO_LLM", "No LLM provider is configured (see .env.example)");
  const base = Number(process.env.LLM_RETRY_BASE_MS) || 1500;

  // Each provider gets a few tries before we move on: a busy server (503) is usually fine a moment later,
  // and switching models in the middle of a turn is the riskier option.
  for (const p of providers) {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let emitted = false;
      try {
        for await (const event of streamOne(p, o.messages, o.tools, o.signal)) {
          if (event.type === "text") emitted = true;
          yield event;
        }
        return;
      } catch (err: any) {
        if (o.signal?.aborted) throw err;
        const attemptsLeft = isTimeout(err) ? attempt < 2 : attempt < maxAttempts; // a timeout already cost a full minute
        const willRetry = !emitted && isTransient(err) && attemptsLeft;
        console.error(`LLM provider failed (${p.name}, try ${attempt}/${maxAttempts}):`, (err as Error).message);
        o.onFailure?.({ provider: p.name, status: err.status, message: String(err.message).slice(0, 200), willRetry });
        if (emitted) throw err; // half an answer was already shown, so we cannot switch
        if (!willRetry) break; // not worth repeating (for example a 400): try the next provider
        const wait = Math.min(err.retryAfter ? err.retryAfter * 1000 : base * 2 ** (attempt - 1), 15_000);
        await sleep(wait + Math.random() * base * 0.3);
      }
    }
  }
  throw new AppError(503, "LLM_BUSY", "The assistant is busy right now. Please try again in a moment.");
}
