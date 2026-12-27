import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/app.ts";
import { pool } from "../src/db.ts";
import { describeLlmConfig, llmStatus, streamChat } from "../src/genie/llm.ts";
import { isInfraError, preflight } from "../evals/preflight.ts";

const KEYS = ["LLM_1_BASE_URL", "LLM_1_API_KEY", "LLM_1_MODEL", "LLM_2_BASE_URL", "LLM_2_API_KEY", "LLM_2_MODEL", "LLM_3_BASE_URL", "LLM_3_API_KEY", "LLM_3_MODEL"];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const clearLlm = () => KEYS.forEach((k) => delete process.env[k]);
const restore = () => KEYS.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k])));
after(async () => { restore(); await pool?.end(); });

async function fakeLlm() {
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* read body */ }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "hello" } }] })}\n\ndata: [DONE]\n\n`); res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const configure = () => { process.env.LLM_1_BASE_URL = url; process.env.LLM_1_API_KEY = "SECRET-KEY-VALUE"; process.env.LLM_1_MODEL = "fake-model"; };
  return { configure, close: () => server.close() };
}

test("an empty providers list means 'not given': the environment is used, as it is for undefined", async () => {
  const llm = await fakeLlm();
  try {
    llm.configure();
    for (const providers of [undefined, []]) {
      let text = "";
      for await (const e of streamChat({ messages: [{ role: "user", content: "x" }], tools: [], providers })) if (e.type === "text") text += e.delta;
      assert.equal(text, "hello");
    }
    clearLlm();
    await assert.rejects(streamChat({ messages: [], tools: [], providers: [] }).next(), { code: "NO_LLM" });
  } finally { restore(); llm.close(); }
});

test("the status report never contains a key, and says exactly which variable is missing", () => {
  const env = { LLM_1_BASE_URL: "https://generativelanguage.googleapis.com/v1beta/openai", LLM_1_API_KEY: "SECRET-KEY-VALUE", LLM_1_MODEL: "gemini-x" };
  const ok = JSON.stringify([llmStatus(env), describeLlmConfig(env, "/work")]);
  assert.ok(!ok.includes("SECRET-KEY-VALUE") && !ok.includes("v1beta"), "no key and no URL in the report");
  assert.deepEqual(llmStatus(env).providers, ["generativelanguage.googleapis.com/gemini-x"]);

  const noKey = describeLlmConfig({ LLM_1_BASE_URL: "https://x.example/v1", LLM_1_MODEL: "m" }, "C:\\projects\\twiggy-genie");
  assert.match(noKey.join("\n"), /LLM providers configured: 0/);
  assert.match(noKey.join("\n"), /LLM_1_API_KEY MISSING/);
  assert.match(noKey.join("\n"), /C:\\projects\\twiggy-genie/, "shows the working folder");
  assert.match(describeLlmConfig({ LLM_1_BASE_URL: "no-scheme.example", LLM_1_API_KEY: "k", LLM_1_MODEL: "m" }).join("\n"), /not a valid URL/);
});

test("the eval preflight stops on a server with no LLM, warns on an old server, and a config error is not retried", () => {
  const stop = preflight("http://localhost:4000", "default", { llmProviders: 0 });
  assert.equal(stop.ok, false);
  assert.match(stop.lines.join("\n"), /no LLM provider/);
  assert.match(stop.lines[0]!, /Target: http:\/\/localhost:4000 \(default\)/);
  assert.equal(preflight("u", "from --base", { llmProviders: 1, startedAt: "t" }).ok, true);
  const old = preflight("u", "default", {});
  assert.ok(old.ok && /OLD version/.test(old.lines.join(" ")));
  assert.equal(preflight("u", "default", null).ok, false);

  assert.equal(isInfraError("No LLM provider is configured (see .env.example)"), false);
  assert.equal(isInfraError("The assistant is busy right now. Please try again in a moment."), true);
});

test("failure reproduced end to end: a server with no LLM answers NO_LLM and says so on /health; with settings it works", async () => {
  const llm = await fakeLlm();
  clearLlm();
  const app = createApp().listen(0);
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const health = async () => (await (await fetch(`${base}/health`)).json()) as { llmProviders: number };
  try {
    assert.equal((await health()).llmProviders, 0);
    assert.equal(preflight(base, "default", await health()).ok, false, "the eval would stop here instead of failing scenario by scenario");
    if (pool) {
      const token = ((await (await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ diet: "veg", city: "Mumbai" }) })).json()) as any).token;
      const chat = async () => (await fetch(`${base}/api/genie/chat`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ message: "hi" }) })).text();
      assert.match(await chat(), /No LLM provider is configured/);
      llm.configure();
      assert.equal((await health()).llmProviders, 1);
      const ok = await chat();
      assert.match(ok, /event: done/);
      assert.doesNotMatch(ok, /No LLM provider/);
      await pool.query("delete from users where id in (select user_id from auth_tokens where token_hash = encode(sha256($1::bytea), 'hex'))", [token]);
    }
  } finally { restore(); app.close(); llm.close(); }
});
