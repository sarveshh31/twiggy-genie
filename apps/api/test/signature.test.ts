import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type ChatMessage, type Provider, streamChat } from "../src/genie/llm.ts";

const GROQ_CALL = { id: "g1", type: "function" as const, function: { name: "view_cart", arguments: "{}" } }; // no signature
const SIGNED_CALL = { ...GROQ_CALL, id: "m1", extra_content: { google: { thought_signature: "REAL" } } };

/** A pretend Gemini 3 that enforces the documented rule: each step of the current turn needs a signature. */
async function fakeGemini(enforce = true) {
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    let body = ""; for await (const c of req) body += c;
    const { messages } = JSON.parse(body);
    requests.push(messages);
    const lastUser = messages.map((m: any) => m.role).lastIndexOf("user");
    const stepsThisTurn = messages.slice(lastUser + 1).filter((m: any) => m.role === "assistant" && m.tool_calls?.length);
    const missing = stepsThisTurn.find((m: any) => !m.tool_calls[0].extra_content?.google?.thought_signature);
    if (missing && enforce) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Function call is missing a thought_signature in functionCall parts." } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\ndata: [DONE]\n\n`);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, r));
  const provider: Provider = { name: "fake-gemini", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, apiKey: "k", model: "m", thoughtSignatures: true };
  return { provider, requests, close: () => server.close() };
}

const history = (call: typeof GROQ_CALL): ChatMessage[] => [
  { role: "user", content: "show my cart" },
  { role: "assistant", content: null, tool_calls: [call] },
  { role: "tool", tool_call_id: call.id, content: "{}" },
];
const drain = async (provider: Provider, messages: ChatMessage[]) => {
  let text = "";
  for await (const e of streamChat({ messages, tools: [], providers: [provider] })) if (e.type === "text") text += e.delta;
  return text;
};

test("history from Gemini itself is accepted", async () => {
  const g = await fakeGemini();
  try { assert.equal(await drain(g.provider, history(SIGNED_CALL)), "ok"); } finally { g.close(); }
});

test("a tool call made by another provider (a fallback) must not make Gemini reject the turn", async () => {
  const g = await fakeGemini();
  try {
    assert.equal(await drain(g.provider, history(GROQ_CALL)), "ok");
    assert.ok(g.requests.length >= 1);
  } finally { g.close(); }
});

test("real signatures are never replaced, only the first call of a step gets the placeholder, other providers get none", async () => {
  const g = await fakeGemini();
  const second = { ...GROQ_CALL, id: "g2" };
  try {
    await drain(g.provider, [
      { role: "user", content: "x" },
      { role: "assistant", content: null, tool_calls: [SIGNED_CALL, second] },
      { role: "tool", tool_call_id: "m1", content: "{}" }, { role: "tool", tool_call_id: "g2", content: "{}" },
    ]);
    const sent = g.requests.at(-1)[1].tool_calls;
    assert.equal(sent[0].extra_content.google.thought_signature, "REAL");
    assert.equal("extra_content" in sent[1], false, "only the first call of a step needs a signature");

    await drain(g.provider, history(GROQ_CALL));
    assert.equal(g.requests.at(-1)[1].tool_calls[0].extra_content.google.thought_signature, "skip_thought_signature_validator");

  } finally { g.close(); }
  const other = await fakeGemini(false); // stands in for Groq: it does not enforce anything
  try {
    await drain({ ...other.provider, thoughtSignatures: false }, history(SIGNED_CALL));
    assert.equal("extra_content" in other.requests.at(-1)[1].tool_calls[0], false, "non-Gemini providers never see it");
  } finally { other.close(); }
});

const deepFreeze = <T,>(o: T): T => { if (o && typeof o === "object") { Object.values(o).forEach(deepFreeze); Object.freeze(o); } return o; };

test("the original history is never mutated, for Gemini or any other provider", async () => {
  const messages = deepFreeze<ChatMessage[]>([
    { role: "user", content: "x" },
    { role: "assistant", content: null, tool_calls: [GROQ_CALL, { ...GROQ_CALL, id: "g2" }] },
    { role: "tool", tool_call_id: "g1", content: "{}" }, { role: "tool", tool_call_id: "g2", content: "{}" },
    { role: "assistant", content: null, tool_calls: [SIGNED_CALL] }, { role: "tool", tool_call_id: "m1", content: "{}" },
  ]);
  const snapshot = JSON.stringify(messages);
  const gemini = await fakeGemini();
  const other = await fakeGemini(false);
  try {
    await drain(gemini.provider, messages); // a frozen object would throw if anything tried to change it
    await drain({ ...other.provider, thoughtSignatures: false }, messages);
    assert.equal(JSON.stringify(messages), snapshot);
  } finally { gemini.close(); other.close(); }
});

test("a placeholder is merged into existing extra_content, not written over it", async () => {
  const g = await fakeGemini();
  const odd = { ...GROQ_CALL, id: "e1", extra_content: { google: { note: "keep me" }, other: 1 } };
  try {
    await drain(g.provider, history(odd));
    const sent = g.requests.at(-1)[1].tool_calls[0].extra_content;
    assert.equal(sent.google.thought_signature, "skip_thought_signature_validator");
    assert.equal(sent.google.note, "keep me");
    assert.equal(sent.other, 1);
  } finally { g.close(); }
});
