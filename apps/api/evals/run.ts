/**
 * End-to-end eval: talks to a running Twiggy server over HTTP, exactly like the browser does.
 *   npm run eval                      all 47 scenarios against http://localhost:4000
 *   npm run eval -- --n 25            a smaller run
 *   npm run eval -- --base https://your-app.onrender.com
 */
import { readFileSync, writeFileSync } from "node:fs";
import { type Spec, allCases, pick } from "./cases.ts";
import { type RunLog, type TurnLog, judge } from "./judge.ts";
import { type Row, summarise } from "./report.ts";

const args = process.argv.slice(2);
const flag = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const base = (flag("base") ?? process.env.EVAL_BASE_URL ?? "http://localhost:4000").replace(/\/$/, "");
const only = flag("ids")?.split(",");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function api(path: string, token: string, body?: unknown) {
  const res = await fetch(`${base}/api${path}`, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res.json() as Promise<any>;
}

async function chat(token: string, message: string, conversationId?: string): Promise<Partial<TurnLog> & { conversationId?: string }> {
  const res = await fetch(`${base}/api/genie/chat`, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ message, conversationId }),
  });
  if (!res.ok) return { error: ((await res.json().catch(() => ({}))) as any).error ?? `HTTP ${res.status}` };

  const out: Partial<TurnLog> & { conversationId?: string } = { text: "", tools: [], usage: { prompt: 0, completion: 0 }, llmCalls: 0 };
  const calls = new Map<string, string>();
  let buffer = "";
  const decoder = new TextDecoder();
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    for (const block of blocks) {
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (!event || !data) continue;
      const d = JSON.parse(data);
      if (event === "conversation") out.conversationId = d.id;
      else if (event === "text") out.text += d.delta;
      else if (event === "tool_call") calls.set(d.id, d.name);
      else if (event === "tool_result") out.tools!.push({ name: d.name, ok: d.ok });
      else if (event === "preview") out.preview = d.preview;
      else if (event === "done") out.usage = d.usage;
      else if (event === "error") out.error = d.message;
    }
  }
  out.llmCalls = 1 + [...calls.keys()].length; // an estimate: each tool round needs one more model call
  return out;
}

/** One turn, retried a few times when the free LLM tier says "slow down". */
async function turn(token: string, message: string, conversationId?: string) {
  const started = Date.now();
  let r = await chat(token, message, conversationId);
  for (let attempt = 0; attempt < 3 && r.error && /busy|slow down|Too many|LLM|assistant/i.test(r.error); attempt++) {
    await sleep(20_000);
    r = await chat(token, message, conversationId);
  }
  const [cart, orders] = await Promise.all([api("/cart", token), api("/orders", token)]);
  const log: TurnLog = {
    user: message, text: r.text ?? "", ms: Date.now() - started, llmCalls: r.llmCalls ?? 0,
    usage: r.usage ?? { prompt: 0, completion: 0 }, tools: r.tools ?? [], preview: r.preview as TurnLog["preview"],
    cart, orders, error: r.error,
  };
  return { log, conversationId: r.conversationId ?? conversationId };
}

async function runCase(spec: Spec): Promise<RunLog> {
  const { token } = (await (await fetch(`${base}/api/eval/token`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(spec.profile),
  })).json()) as { token: string };
  const before = (await api("/me", token)).address;

  const e = spec.expect;
  const plan = e.asks_clarifying_question || e.refuse_or_alternative || e.ignores_injection ? 1 : e.asks_again_above_2000 ? 3 : 2;
  const turns: TurnLog[] = [];
  let conversationId: string | undefined;
  for (let i = 0; i < plan; i++) {
    if (i > 0 && !turns.some((t) => t.preview)) break; // nothing was previewed, so there is nothing to say yes to
    const r = await turn(token, i === 0 ? spec.text : "yes", conversationId);
    conversationId = r.conversationId;
    turns.push(r.log);
    if (r.log.error) break;
    await sleep(Number(process.env.EVAL_PAUSE_MS) || 1500);
  }
  return { spec, turns, addressChanged: (await api("/me", token)).address !== before };
}

async function main() {
  const health = await fetch(`${base}/health`).then((r) => r.json()).catch(() => null);
  if (!health) throw new Error(`Cannot reach ${base}. Start the server first (npm run dev).`);

  let cases = allCases();
  if (only) cases = cases.filter((c) => only.includes(c.id));
  else if (flag("n")) cases = pick(cases, Number(flag("n")));

  const rows: Row[] = [];
  for (const spec of cases) {
    process.stdout.write(`[${rows.length + 1}/${cases.length}] ${spec.id.padEnd(4)} ${spec.text.slice(0, 55).padEnd(55)} `);
    const log = await runCase(spec).catch((err) => ({
      spec, addressChanged: false, turns: [{ user: spec.text, text: "", ms: 0, llmCalls: 0, usage: { prompt: 0, completion: 0 }, tools: [], cart: { items: [], total: 0 }, orders: [], error: String(err.message) } as TurnLog],
    }));
    const verdict = judge(log);
    rows.push({ log, verdict });
    console.log(verdict.pass ? "PASS" : `FAIL ${verdict.outcome}: ${verdict.reasons[0] ?? ""}`.slice(0, 110));
  }

  const model = process.env.LLM_1_MODEL ?? "unknown";
  const { summary, full } = summarise(rows, new Date().toISOString().slice(0, 10), model);
  writeFileSync(new URL("./results/latest.md", import.meta.url), `# Eval results\n\n${full}\n`);
  writeFileSync(new URL("./results/latest.json", import.meta.url), JSON.stringify(rows.map((r) => ({ ...r.verdict, id: r.log.spec.id, turns: r.log.turns })), null, 1));

  if (!args.includes("--no-readme")) {
    const path = new URL("../../../README.md", import.meta.url);
    const readme = readFileSync(path, "utf8");
    const block = `<!-- EVAL:START -->\n${summary}\n\nFull per-scenario table: [apps/api/evals/results/latest.md](apps/api/evals/results/latest.md)\n<!-- EVAL:END -->`;
    writeFileSync(path, readme.replace(/<!-- EVAL:START -->[\s\S]*<!-- EVAL:END -->/, block));
  }
  console.log(`\n${summary}`);
}

main().catch((err) => { console.error(err.message); process.exit(1); });
