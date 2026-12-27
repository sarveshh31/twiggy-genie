/**
 * Tests the thought-signature handling against the REAL Gemini API in four small calls. No evals needed.
 *   npm run sigcheck
 *
 * Offline version: needs no .env, no key and no internet. It runs the same four checks against a small
 * stand-in server on this computer that follows Google's documented rule. Exit code 0 only if all four pass.
 *   npm run sigcheck -w apps/api -- --self-test
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type ChatMessage, type Provider, providersFromEnv, streamChat, type ToolCall } from "../src/genie/llm.ts";

const selfTest = process.argv.includes("--self-test");

/** Stand-in for Gemini 3: a tool call in the current turn without a signature gets the same 400 Google sends. */
async function startStandIn() {
  let sentSignature: unknown; // the signature on the last tool call the stand-in received
  const server = createServer(async (req, res) => {
    let body = ""; for await (const c of req) body += c;
    const { messages } = JSON.parse(body);
    const lastUser = messages.map((m: any) => m.role).lastIndexOf("user");
    const steps = messages.slice(lastUser + 1).filter((m: any) => m.role === "assistant" && m.tool_calls?.length);
    sentSignature = steps.at(-1)?.tool_calls[0].extra_content?.google?.thought_signature;
    if (steps.some((m: any) => !m.tool_calls[0].extra_content?.google?.thought_signature)) {
      res.writeHead(400, { "content-type": "application/json" });
      return void res.end(JSON.stringify({ error: { message: "Function call is missing a thought_signature in functionCall parts." } }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta: object) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
    if (!steps.length) chunk({ tool_calls: [{ index: 0, id: "call_1", function: { name: "view_cart", arguments: "{}" }, extra_content: { google: { thought_signature: "STAND-IN-SIGNATURE-" + "x".repeat(60) } } }] });
    else chunk({ content: "Your cart is empty." });
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); // this computer only
  const provider: Provider = { name: "stand-in", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, apiKey: "none", model: "stand-in", thoughtSignatures: true };
  return { provider, sentSignature: () => sentSignature, close: () => server.close() };
}

const stand = selfTest ? await startStandIn() : undefined;
if (selfTest) console.log("SELF-TEST: a local stand-in that follows Google's documented rule. It proves OUR logic, not Google's behaviour.\n(One \"LLM provider failed ... 400\" line below is expected: it is check 4 being rejected on purpose.)\n");
const first = selfTest ? undefined : providersFromEnv()[0];
// --assume-gemini lets the script be tested against a local stand-in server.
const gemini = stand?.provider ?? providersFromEnv().find((p) => p.thoughtSignatures) ?? (process.argv.includes("--assume-gemini") && first ? { ...first, thoughtSignatures: true } : undefined);
if (!gemini) throw new Error("No Gemini provider found. LLM_1_BASE_URL must point at generativelanguage.googleapis.com");
const tools = [{ type: "function" as const, function: { name: "view_cart", description: "Show what is in the cart", parameters: { type: "object", properties: {} } } }];

async function ask(label: string, messages: ChatMessage[], provider = gemini!) {
  try {
    let text = ""; let calls: ToolCall[] = [];
    for await (const e of streamChat({ messages, tools, providers: [provider] })) { if (e.type === "text") text += e.delta; else calls = e.toolCalls; }
    console.log(`  OK      ${label}${calls.length ? `: model called ${calls.map((c) => c.function.name).join(", ")}` : `: "${text.slice(0, 50)}"`}`);
    return { ok: true, calls };
  } catch { console.log(`  FAILED  ${label} (the line above shows Google's answer)`); return { ok: false, calls: [] as ToolCall[] }; }
}

console.log(`Gemini model: ${gemini.model}\n`);
const user: ChatMessage = { role: "user", content: "Show me what is in my cart." };
const r1 = await ask("1. first request", [user]);
const call = r1.calls[0];
if (!call) throw new Error("The model did not call the tool, so the test cannot continue. Try again.");
const sig = (call.extra_content as any)?.google?.thought_signature;
console.log(`     signature received from Gemini: ${sig ? `yes (${String(sig).length} characters)` : "NO, so capturing it is broken"}`);

const result: ChatMessage = { role: "tool", tool_call_id: call.id, content: '{"items":[],"total":0}' };
const exact = await ask("2. send the history back exactly as received", [user, { role: "assistant", content: null, tool_calls: [call] }, result]);
const { extra_content: _gone, ...bare } = call;
const sentOnExact = stand?.sentSignature();
const withFix = await ask("3. history where the call came from ANOTHER provider (placeholder fix)", [user, { role: "assistant", content: null, tool_calls: [bare] }, result]);
const sentOnFix = stand?.sentSignature();
const without = await ask("4. same, WITHOUT the fix (this is the old behaviour; expected to fail)", [user, { role: "assistant", content: null, tool_calls: [bare] }, result], { ...gemini, thoughtSignatures: false });

if (!selfTest) { // these lines talk about real Gemini, so they are only printed for the real check
  console.log("\nReading the result:");
  console.log(exact.ok ? "  - Our signature round trip WORKS against real Gemini." : "  - The round trip itself FAILS: paste the lines above.");
  console.log(withFix.ok ? "  - A call from another provider is now accepted." : "  - The placeholder was REJECTED by Gemini: paste the lines above.");
  console.log(!without.ok ? "  - Confirmed: without the fix a foreign call gives the 400 you saw." : "  - Without the fix it also worked, so that was not the cause of your 400s.");
}

if (stand) {
  // Each check also looks at what actually went over the wire, then the exit code says whether all four passed.
  const checks: [string, boolean, string][] = [
    ["1. a tool call arrives with its signature captured", !!sig, "search.test.ts: Gemini thought signatures are sent back to Gemini only"],
    ["2. our history round trip keeps the genuine signature and is accepted", exact.ok && sentOnExact === sig, "signature.test.ts: history from Gemini itself is accepted"],
    ["3. a call from another provider gets the placeholder and is accepted", withFix.ok && sentOnFix === "skip_thought_signature_validator", "signature.test.ts: a tool call made by another provider must not make Gemini reject the turn"],
    ["4. control: without the placeholder the stand-in rejects it", !without.ok, "no unit-test twin: proves the stand-in really enforces the rule"],
  ];
  console.log("\nSelf-test result:");
  for (const [name, pass, twin] of checks) console.log(`  ${pass ? "PASS" : "FAIL"}  ${name}\n          (${twin})`);
  const failed = checks.filter(([, pass]) => !pass).length;
  console.log(failed ? `\n${failed} of 4 checks FAILED. If check 3 failed, apps/api/src/genie/llm.ts does not contain the placeholder fix.` : "\nAll 4 checks passed.");
  stand.close();
  process.exit(failed ? 1 : 0);
}
