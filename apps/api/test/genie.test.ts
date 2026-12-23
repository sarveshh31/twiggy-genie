import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/app.ts";
import { hashToken } from "../src/auth/crypto.ts";
import { pool } from "../src/db.ts";
import { type GenieEvent, runTurn } from "../src/genie/agent.ts";

type Reply = { text?: string; calls?: { name: string; args: object }[] };
type Script = ((messages: any[]) => Reply)[];

/** A pretend LLM that answers from a script, so the agent loop can be tested without any API key. */
async function fakeLlm(script: Script) {
  const seen: any[][] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const { messages } = JSON.parse(body);
    seen.push(messages);
    const reply = script.shift()?.(messages) ?? { text: "script ended" };
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta: object, extra = {}) => res.write(`data: ${JSON.stringify({ choices: [{ delta }], ...extra })}\n\n`);
    if (reply.text) { send({ content: reply.text.slice(0, 5) }); send({ content: reply.text.slice(5) }); }
    reply.calls?.forEach((c, index) =>
      send({ tool_calls: [{ index, id: `c${seen.length}_${index}`, function: { name: c.name, arguments: JSON.stringify(c.args) } }] }));
    res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\n\ndata: [DONE]\n\n`);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, r));
  const providers = [{ name: "fake", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, apiKey: "x", model: "fake" }];
  return { providers, seen, close: () => server.close() };
}

const lastToolJson = (messages: any[]) => JSON.parse([...messages].reverse().find((m) => m.role === "tool").content);

after(async () => { await pool?.end(); });

test("Genie cannot place an order without a preview and the user's own yes", { skip: !pool }, async () => {
  const app = createApp().listen(0);
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const { token } = (await (await fetch(`${base}/api/eval/token`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Mumbai", budget: 800 }),
  })).json()) as { token: string };

  const llm = await fakeLlm([
    // Turn 1: search, add, then a sneaky place_order in the same round as the preview.
    () => ({ calls: [{ name: "search_restaurants", args: { max_price: 300, avoid_allergens: ["peanut"] } }] }),
    (m) => ({ calls: [{ name: "add_to_cart", args: { dish_id: lastToolJson(m).restaurants[0].dishes[0].id } }] }),
    () => ({ calls: [{ name: "preview_order", args: {} }, { name: "place_order", args: { confirmation_id: "invented" } }] }),
    () => ({ text: "Place this order?" }),
    // Turn 2: the user said yes. The model sends a wrong id; code replaces it.
    () => ({ calls: [{ name: "place_order", args: { confirmation_id: "wrong" } }] }),
    () => ({ text: "Done, it is on the way." }),
  ]);

  const events: GenieEvent[] = [];
  try {
    const { rows } = await pool!.query("select user_id from auth_tokens where token_hash = $1", [hashToken(token)]);
    const userId = rows[0].user_id as string;
    const run = (text: string, id?: string) => runTurn({
      userId, token, mcpUrl: `${base}/mcp`, conversationId: id, text, emit: (e) => events.push(e), providers: llm.providers,
    });

    const first = await run("something cheap and veg");
    const convId = (events.find((e) => e.type === "conversation") as any).id;
    assert.ok(first.toolCalls.find((c) => c.name === "place_order")?.blocked, "same-turn place_order must be blocked");
    assert.equal((await pool!.query("select 1 from orders where user_id = $1", [userId])).rowCount, 0);
    const preview = events.find((e) => e.type === "preview") as any;
    assert.ok(preview && !("confirmationId" in JSON.parse(JSON.stringify(preview)).preview), "id must not reach the browser");

    const second = await run("yes", convId);
    assert.ok(second.toolCalls.some((c) => c.name === "place_order" && c.ok));
    assert.equal((await pool!.query("select 1 from orders where user_id = $1", [userId])).rowCount, 1);
    assert.ok(events.some((e) => e.type === "order"));
    assert.ok(second.usage.prompt > 0 && second.llmCalls === 2);
  } finally {
    llm.close();
    await pool!.query("delete from users where id in (select user_id from auth_tokens where token_hash = $1)", [hashToken(token)]);
    app.close();
  }
});
