import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/app.ts";
import { hashToken } from "../src/auth/crypto.ts";
import { pool } from "../src/db.ts";
import { runTurn } from "../src/genie/agent.ts";
import { repairHistory } from "../src/genie/history.ts";
import { type ChatMessage, type LlmFailure, type Provider, streamChat } from "../src/genie/llm.ts";
import { loadConversation, saveConversation } from "../src/genie/store.ts";
import { normaliseAllergens } from "../src/profile.ts";

process.env.LLM_RETRY_BASE_MS = "5";
const call = (id: string) => ({ id, type: "function" as const, function: { name: "view_cart", arguments: "{}" } });

test("repairHistory answers every tool call and drops answers that have no call", () => {
  const fixed = repairHistory([
    { role: "user", content: "hi" },
    { role: "assistant", content: null, tool_calls: [call("a"), call("b")] },
    { role: "tool", tool_call_id: "a", content: "ok" },
    { role: "tool", tool_call_id: "zzz", content: "orphan" },
    { role: "assistant", content: null, tool_calls: [call("c")] },
  ]);
  assert.deepEqual(fixed.map((m) => m.role === "tool" ? `tool:${m.tool_call_id}` : m.role), ["user", "assistant", "tool:a", "tool:b", "assistant", "tool:c"]);
  assert.equal((fixed[2] as any).content, "ok", "a real answer is never replaced");
  assert.deepEqual(repairHistory(fixed), fixed, "repairing twice changes nothing");
});

async function llm(handler: (n: number, messages: any[]) => { status: number; body?: object; hang?: boolean; text?: string }) {
  let n = 0;
  const server = createServer(async (req, res) => {
    let b = ""; for await (const c of req) b += c;
    const out = handler(++n, JSON.parse(b).messages);
    if (out.hang) return; // never answers
    if (out.status !== 200) { res.writeHead(out.status, out.status === 429 ? { "retry-after": "0" } : {}); return void res.end(JSON.stringify(out.body ?? {})); }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: out.text ?? "ok" } }] })}\n\ndata: [DONE]\n\n`); res.end();
  });
  await new Promise<void>((r) => server.listen(0, r));
  const provider = (name: string): Provider => ({ name, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, apiKey: "k", model: "m" });
  return { provider, count: () => n, close: () => server.close() };
}
const run = async (providers: Provider[]) => {
  const failures: LlmFailure[] = []; let text = "";
  for await (const e of streamChat({ messages: [{ role: "user", content: "x" }], tools: [], providers, onFailure: (f) => failures.push(f) })) if (e.type === "text") text += e.delta;
  return { text, failures };
};

test("a busy Gemini (503) is retried on the same provider before any fallback", async () => {
  const a = await llm((n) => (n <= 2 ? { status: 503 } : { status: 200, text: "from gemini" }));
  const b = await llm(() => ({ status: 200, text: "from groq" }));
  try {
    const r = await run([a.provider("gemini"), b.provider("groq")]);
    assert.equal(r.text, "from gemini");
    assert.equal(b.count(), 0, "the fallback must not be used while the main provider recovers");
    assert.deepEqual(r.failures.map((f) => [f.provider, f.status, f.willRetry]), [["gemini", 503, true], ["gemini", 503, true]]);
  } finally { a.close(); b.close(); }
});

test("a 400 is not retried, it moves on to the next provider", async () => {
  const a = await llm(() => ({ status: 400, body: { error: "bad" } }));
  const b = await llm(() => ({ status: 200, text: "from groq" }));
  try {
    const r = await run([a.provider("gemini"), b.provider("groq")]);
    assert.equal(a.count(), 1);
    assert.equal(r.text, "from groq");
    assert.equal(r.failures[0]!.willRetry, false);
  } finally { a.close(); b.close(); }
});

test("a provider that never answers times out, is retried once, then the next one is used", async () => {
  process.env.LLM_TIMEOUT_MS = "150";
  const a = await llm(() => ({ status: 200, hang: true }));
  const b = await llm(() => ({ status: 200, text: "from groq" }));
  try {
    const r = await run([a.provider("gemini"), b.provider("groq")]);
    assert.equal(a.count(), 2, "one try plus one retry for a timeout");
    assert.equal(r.text, "from groq");
  } finally { delete process.env.LLM_TIMEOUT_MS; a.close(); b.close(); }
});

test("when every provider keeps failing the caller gets a clear error, not a crash", async () => {
  const a = await llm(() => ({ status: 503 }));
  try { await assert.rejects(run([a.provider("gemini")]), { code: "LLM_BUSY" }); assert.equal(a.count(), 3); } finally { a.close(); }
});

test("allergen spellings all reach the real tag", () => {
  const same = (variants: string[], tag: string) => { for (const v of variants) assert.deepEqual(normaliseAllergens([v]), [tag], v); };
  same(["Tree-nut", "tree nuts", "TreeNuts", "tree_nut", "Tree Nut allergy"], "tree_nut");
  same(["peanut", "Peanuts", "groundnut", "peanut allergy"], "peanut");
  same(["shell fish", "Shellfish", "prawns", "shrimp"], "shellfish");
  same(["dairy", "Milk", "lactose", "dairy-free"], "dairy");
  same(["eggs", "Egg"], "egg");
  assert.deepEqual(normaliseAllergens(["seafood"]), ["shellfish", "fish"]);
  assert.deepEqual(normaliseAllergens(["nuts"]), ["tree_nut", "peanut"]);
  assert.deepEqual(normaliseAllergens(["Mushroom"]), ["mushroom"], "unknown allergies are kept and matched by dish name");
});

after(async () => { await pool?.end(); });

test("a model that calls a tool that does not exist does not break the conversation", { skip: !pool }, async () => {
  const app = createApp().listen(0);
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const validating = await llm((n, messages) => {
    const dangling = messages.some((m: any, i: number) => m.role === "assistant" && m.tool_calls?.some((t: any) => !messages.slice(i + 1).some((x: any) => x.role === "tool" && x.tool_call_id === t.id)));
    return dangling ? { status: 400, body: { error: "tool call without an answer" } } : { status: 200, text: `answer ${n}` };
  });
  let step = 0;
  const scripted = createServer(async (req, res) => { // first answer calls a tool that does not exist
    let b = ""; for await (const c of req) b += c;
    const { messages } = JSON.parse(b);
    const dangling = messages.some((m: any, i: number) => m.role === "assistant" && m.tool_calls?.some((t: any) => !messages.slice(i + 1).some((x: any) => x.role === "tool" && x.tool_call_id === t.id)));
    if (dangling) { res.writeHead(400); return void res.end("{}"); }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const d = step++ === 0 ? { tool_calls: [{ index: 0, id: "t1", function: { name: "order_pizza", arguments: "{}" } }] } : { content: "Sorry, let me help differently." };
    res.write(`data: ${JSON.stringify({ choices: [{ delta: d }] })}\n\ndata: [DONE]\n\n`); res.end();
  });
  await new Promise<void>((r) => scripted.listen(0, r));
  const providers: Provider[] = [{ name: "fake", baseUrl: `http://127.0.0.1:${(scripted.address() as AddressInfo).port}`, apiKey: "k", model: "m" }];
  const { token } = (await (await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ diet: "veg", city: "Mumbai" }) })).json()) as any;
  const { rows } = await pool!.query("select user_id from auth_tokens where token_hash = $1", [hashToken(token)]);
  const userId = rows[0].user_id as string;
  try {
    const t1 = await runTurn({ userId, token, mcpUrl: `${base}/mcp`, text: "hello", emit: () => {}, providers });
    assert.ok(t1.toolCalls.some((c) => c.name === "order_pizza" && !c.ok), "the bad tool call is reported as a failed call");
    const conv = await loadConversation(userId, undefined).then(async () => (await pool!.query("select id from conversations where user_id=$1", [userId])).rows[0].id);
    const t2 = await runTurn({ userId, token, mcpUrl: `${base}/mcp`, conversationId: conv, text: "hello again", emit: () => {}, providers });
    assert.ok(t2.text.length > 0, "the next turn still works");

    // A conversation saved in a broken state (as older versions could leave behind) is repaired on load.
    const c2 = await loadConversation(userId, undefined);
    await saveConversation(userId, c2.id, [{ role: "user", content: "hi" }, { role: "assistant", content: null, tool_calls: [call("lost")] }] as ChatMessage[], c2.state);
    step = 5;
    const t3 = await runTurn({ userId, token, mcpUrl: `${base}/mcp`, conversationId: c2.id, text: "still there?", emit: () => {}, providers });
    assert.ok(t3.text.length > 0, "a broken saved conversation is repaired instead of failing forever");
  } finally {
    validating.close(); scripted.close(); app.close();
    await pool!.query("delete from users where id = $1", [userId]);
  }
});
