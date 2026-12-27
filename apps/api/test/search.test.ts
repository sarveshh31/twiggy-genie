import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { createUser } from "../src/auth/users.ts";
import { searchRestaurants, searchSchema } from "../src/commerce/catalog.ts";
import { queryWords } from "../src/commerce/words.ts";
import { pool } from "../src/db.ts";
import { streamChat, type ChatMessage } from "../src/genie/llm.ts";
import { profileSchema } from "../src/profile.ts";
import { dishProblems } from "../evals/oracle.ts";

test("query words keep the dish and drop moods, meals and diets", () => {
  assert.deepEqual(queryWords("light jain lunch"), { words: [], ignored: ["light", "jain", "lunch"] });
  assert.deepEqual(queryWords("10 paneer biryanis for the office").words, ["paneer", "biryani"]);
  assert.deepEqual(queryWords("Chicken Biryani").words, ["chicken", "biryani"]);
});

const skip = !pool;
const users: string[] = [];
const user = async (p: object) => {
  const id = await createUser(`test-${randomUUID()}@example.com`, null, profileSchema.parse(p));
  users.push(id);
  return id;
};
after(async () => {
  if (!skip) await pool!.query("delete from users where id = any($1)", [users]);
  await pool?.end();
});

test("a descriptive query no longer empties the results", { skip }, async () => {
  const jain = await user({ diet: "jain", city: "Mumbai" });
  const r = await searchRestaurants(jain, searchSchema.parse({ query: "light jain lunch" }));
  assert.ok(r.restaurants.length > 0);
  assert.deepEqual(r.ignoredWords, ["light", "jain", "lunch"]);
  for (const d of r.restaurants.flatMap((x) => x.dishes)) assert.deepEqual(dishProblems({ diet: "jain", allergens: [] }, d.id), []);
});

test("a dish that does not exist gets real, safe close matches, never an invented one", { skip }, async () => {
  const veg = await user({ diet: "veg", city: "Pune" });
  const r = await searchRestaurants(veg, searchSchema.parse({ query: "paneer biryani" }));
  assert.equal(r.restaurants.length, 0);
  assert.ok(r.closeMatches && r.closeMatches.length > 0);
  for (const d of r.closeMatches!.flatMap((x) => x.dishes)) {
    assert.match(d.name, /paneer/i);
    assert.deepEqual(dishProblems({ diet: "veg", allergens: [] }, d.id), []);
  }
  const none = await searchRestaurants(veg, searchSchema.parse({ query: "biryani" }));
  assert.equal(none.restaurants.length, 0);
  assert.equal("closeMatches" in none, false, "Pune has no biryani, so none may be invented");
});

test("close matches still respect allergies", { skip }, async () => {
  const u = await user({ diet: "veg", city: "Pune", allergens: ["dairy"] });
  const r = await searchRestaurants(u, searchSchema.parse({ query: "paneer biryani" }));
  assert.equal(r.closeMatches, undefined, "every paneer dish contains dairy");
});

test("Gemini thought signatures are sent back to Gemini only", async () => {
  const bodies: any[] = [];
  const server = createServer(async (req, res) => {
    let body = ""; for await (const c of req) body += c;
    bodies.push(JSON.parse(body));
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1",
      function: { name: "view_cart", arguments: "{}" }, extra_content: { google: { thought_signature: "SIG" } } }] } }] })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    for (const thoughtSignatures of [true, false]) {
      let call: any;
      for await (const e of streamChat({ messages: [{ role: "user", content: "hi" }], tools: [],
        providers: [{ name: "p", baseUrl, apiKey: "k", model: "m", thoughtSignatures }] })) if (e.type === "done") call = e.toolCalls[0];
      assert.deepEqual(call.extra_content, { google: { thought_signature: "SIG" } });
      const history: ChatMessage[] = [{ role: "user", content: "hi" }, { role: "assistant", content: null, tool_calls: [call] },
        { role: "tool", tool_call_id: "c1", content: "{}" }];
      for await (const _ of streamChat({ messages: history, tools: [],
        providers: [{ name: "p", baseUrl, apiKey: "k", model: "m", thoughtSignatures }] })) { /* drain */ }
      const sent = bodies.at(-1).messages[1].tool_calls[0];
      assert.equal("extra_content" in sent, thoughtSignatures);
    }
  } finally { server.close(); }
});
