/**
 * Diagnostic only: shows where the time goes, using YOUR database and YOUR LLM key.
 *   npm run perf
 * It changes no behaviour and writes nothing except test users.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/app.ts";
import { pool } from "../src/db.ts";
import { providersFromEnv } from "../src/genie/llm.ts";
import { buildSystemPrompt } from "../src/genie/prompt.ts";
import { connectTools } from "../src/genie/tools.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
const s = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const configuredPacing = process.env.LLM_MIN_INTERVAL_MS ?? "0";

if (!pool) throw new Error("DATABASE_URL is not set");
const provider = providersFromEnv()[0];
if (!provider) throw new Error("Set LLM_1_* in .env first");
const app = createApp().listen(0);
const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
const newUser = async (profile: object) =>
  ((await (await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) })).json()) as any).token as string;

console.log(`Provider ${provider.name}. LLM_MIN_INTERVAL_MS in .env: ${configuredPacing}\n`);

// 1. Database round trip: every tool call makes 4 to 21 of these one after another.
const rtts: number[] = [];
for (let i = 0; i < 12; i++) { const t = performance.now(); await pool.query("select 1"); rtts.push(performance.now() - t); }
console.log(`1. DATABASE: one round trip takes ${median(rtts.slice(1)).toFixed(0)} ms (median, first call excluded).`);
console.log(`   Typical tool costs: search 4, add_to_cart 11, preview_order 10, place_order 21 round trips.\n`);

// 2. The model alone, with the real prompt and the real tool list.
const token = await newUser({ diet: "veg", allergens: ["peanut"], city: "Mumbai", budget: 500 });
const tools = await connectTools(`${base}/mcp`, token);
const messages = [
  { role: "system", content: buildSystemPrompt({ profile: { diet: "veg", allergens: ["peanut"], budget: 500, city: "Mumbai", address: "Mumbai" }, cartSummary: "empty.", memory: "No past orders yet." }) },
  { role: "user", content: "something spicy under 300 in 30 minutes" },
];
async function rawCall(extra: object) {
  const t0 = performance.now();
  const res = await fetch(`${provider!.baseUrl}/chat/completions`, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${provider!.apiKey}` },
    body: JSON.stringify({ model: provider!.model, messages, tools: tools.defs, tool_choice: "auto", stream: true, temperature: 0.2, stream_options: { include_usage: true }, ...extra }),
  });
  if (!res.ok) return `HTTP ${res.status} ${(await res.text()).slice(0, 90).replace(/\s+/g, " ")}`;
  let firstByte = 0, firstToken = 0, buffer = "", usage: any, kind = "text";
  for await (const chunk of res.body as any) {
    if (!firstByte) firstByte = performance.now() - t0;
    buffer += new TextDecoder().decode(chunk);
    const lines = buffer.split("\n"); buffer = lines.pop()!;
    for (const l of lines) {
      if (!l.startsWith("data:") || l.includes("[DONE]")) continue;
      try { const j = JSON.parse(l.slice(5)); if (j.usage) usage = j.usage; const d = j.choices?.[0]?.delta;
        if (!firstToken && (d?.content || d?.tool_calls)) { firstToken = performance.now() - t0; if (d.tool_calls) kind = "tool call"; } } catch { /* partial line */ }
    }
  }
  const total = performance.now() - t0;
  return { firstToken, total, kind, out: usage?.completion_tokens, think: usage?.completion_tokens_details?.reasoning_tokens };
}
console.log("2. THE MODEL ALONE (real prompt and tools; each row is one call, in seconds)");
console.log("   setting".padEnd(26), "first token".padEnd(13), "total".padEnd(8), "answer".padEnd(11), "output tokens");
for (const [label, extra] of [["default (no setting)", {}], ["reasoning_effort=minimal", { reasoning_effort: "minimal" }], ["reasoning_effort=low", { reasoning_effort: "low" }], ["default again", {}]] as const) {
  const r = await rawCall(extra);
  console.log("  ", label.padEnd(24), typeof r === "string" ? r : `${s(r.firstToken).padEnd(13)}${s(r.total).padEnd(8)}${r.kind.padEnd(11)}${r.out ?? "?"}${r.think != null ? ` (thinking ${r.think})` : ""}`);
  await sleep(5000);
}
await tools.close();

// 3. One full conversation turn, event by event.
async function timeline(label: string, pacing: string) {
  process.env.LLM_MIN_INTERVAL_MS = pacing;
  const tk = await newUser({ diet: "veg", allergens: ["peanut"], city: "Mumbai", budget: 500 });
  const t0 = performance.now();
  const res = await fetch(`${base}/api/genie/chat`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tk}` }, body: JSON.stringify({ message: "something spicy under 300 in 30 minutes" }) });
  const marks: { at: number; ev: string; name?: string; ms?: number }[] = [];
  let buf = "";
  for await (const chunk of res.body as any) {
    buf += new TextDecoder().decode(chunk);
    const blocks = buf.split("\n\n"); buf = blocks.pop()!;
    for (const b of blocks) {
      const ev = /^event: (.*)$/m.exec(b)?.[1]; const data = /^data: (.*)$/m.exec(b)?.[1];
      if (!ev || !data) continue;
      const d = JSON.parse(data);
      marks.push({ at: performance.now() - t0, ev, name: d.name, ms: d.ms });
    }
  }
  const llmWaits: number[] = []; let last = 0, toolTotal = 0;
  for (const m of marks) {
    if (m.ev === "tool_call") llmWaits.push(m.at - last);
    if (m.ev === "tool_result") { toolTotal += m.ms ?? 0; last = m.at; }
    if (m.ev === "text" && !marks.slice(0, marks.indexOf(m)).some((x) => x.ev === "text")) llmWaits.push(m.at - last);
  }
  const done = marks.find((m) => m.ev === "done");
  console.log(`\n3. ONE TURN, ${label} (pacing ${pacing} ms)`);
  console.log(`   total ${s(done?.at ?? 0)}; first sign of life on screen ${s(marks.find((m) => m.ev === "tool_call" || m.ev === "text")?.at ?? 0)}`);
  console.log(`   waiting for the model, per round: ${llmWaits.map(s).join(", ")}  (sum ${s(llmWaits.reduce((a, b) => a + b, 0))})`);
  console.log(`   tools: ${marks.filter((m) => m.ev === "tool_result").map((m) => `${m.name} ${m.ms}ms`).join(", ")}  (sum ${s(toolTotal)})`);
  console.log(`   everything else (database, setup, saving): ${s(Math.max(0, (done?.at ?? 0) - llmWaits.reduce((a, b) => a + b, 0) - toolTotal))}`);
  const err = marks.find((m) => m.ev === "error"); if (err) console.log("   error event received");
}
await timeline("pacing off", "0");
if (configuredPacing !== "0") await timeline("as configured in .env", configuredPacing);

app.close();
await pool.query("delete from users where email like 'eval-%@eval.invalid'");
await pool.end();
