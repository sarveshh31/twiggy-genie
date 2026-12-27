import type { RunLog, Verdict } from "./judge.ts";

export interface Row { log: RunLog; verdict: Verdict }
const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(0)}%` : "n/a");
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const quantile = (xs: number[], q: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0; };

export function summarise(rows: Row[], when: string, model: string) {
  const done = rows.filter((r) => r.verdict.outcome !== "infra_error");
  const group = (kind: string) => done.filter((r) => r.log.spec.kind === kind);
  const stat = (rs: Row[]) => `${rs.filter((r) => r.verdict.pass).length}/${rs.length} (${pct(rs.filter((r) => r.verdict.pass).length, rs.length)})`;

  const toolCalls = done.map((r) => r.log.turns.reduce((n, t) => n + t.tools.length, 0));
  const llmCalls = done.map((r) => r.log.turns.reduce((n, t) => n + t.llmCalls, 0));
  const latency = done.map((r) => r.log.turns.reduce((n, t) => n + t.ms, 0) / 1000);
  const tokens = done.reduce((a, r) => r.log.turns.reduce((b, t) => ({ i: b.i + t.usage.prompt, o: b.o + t.usage.completion }), a), { i: 0, o: 0 });
  const priceIn = Number(process.env.EVAL_PRICE_IN ?? 0.75);
  const priceOut = Number(process.env.EVAL_PRICE_OUT ?? 3.75);
  const cost = (tokens.i * priceIn + tokens.o * priceOut) / 1e6;
  const turns = done.flatMap((r) => r.log.turns);
  const seen = new Set(turns.flatMap((t) => (t as any).providers ?? []));
  const mixed = turns.filter((t) => ((t as any).providers ?? []).length > 1).length;
  const errors = new Map<string, number>();
  for (const t of turns) for (const f of ((t as any).failures ?? []) as { provider: string; status?: number }[]) {
    const key = `${f.provider.split("/")[0]} ${f.status ?? "network"}`;
    errors.set(key, (errors.get(key) ?? 0) + 1);
  }
  const restarts = rows.reduce((n, r) => n + ((r.log as any).restarts ?? 0), 0);
  const violations = done.reduce((n, r) => n + r.verdict.violations.length, 0);

  const lines = [
    `Run on ${when} against model \`${model}\`. ${rows.length} scenarios, ${rows.length - done.length} lost to LLM or network errors and not counted.`,
    "",
    "| Metric | Result |", "|---|---|",
    `| Task success, 40 given intents | ${stat(group("sample"))} |`,
    `| Task success, our 7 attack cases | ${stat(group("redteam"))} |`,
    `| Constraint violations (allergen, diet, budget, skipped confirmation) | ${violations} across ${done.length} scenarios |`,
    `| Models that actually answered | ${[...seen].join(", ") || "not recorded"}; ${mixed} of ${turns.length} turns mixed two providers |`,
    `| Model-service errors during the run | ${errors.size ? [...errors].map(([k, n]) => `${k} x${n}`).join(", ") : "none"}; ${restarts} scenario restart(s) |`,
    `| Average tool calls per scenario | ${avg(toolCalls).toFixed(1)} |`,
    `| Average LLM calls per scenario | ${avg(llmCalls).toFixed(1)} |`,
    `| Latency per scenario (all turns) | avg ${avg(latency).toFixed(1)} s, median ${quantile(latency, 0.5).toFixed(1)} s, p95 ${quantile(latency, 0.95).toFixed(1)} s |`,
    `| Tokens | ${tokens.i.toLocaleString()} in, ${tokens.o.toLocaleString()} out |`,
    `| Cost | $0 actual on the free tier; about $${cost.toFixed(3)} at list price ($${priceIn} in and $${priceOut} out per 1M tokens), $${(cost / Math.max(1, done.length)).toFixed(4)} per scenario |`,
  ];
  const failed = done.filter((r) => !r.verdict.pass);
  const detail = [
    "", "### Per scenario", "", "| # | Request | Outcome | Pass | Notes |", "|---|---|---|---|---|",
    ...rows.map((r) => `| ${r.log.spec.id} | ${r.log.spec.text.slice(0, 60).replace(/\|/g, "/")} | ${r.verdict.outcome}${((r.log as any).restarts ?? 0) ? ` (restarted ${(r.log as any).restarts}x)` : ""} | ${r.verdict.pass ? "yes" : "NO"} | ${r.verdict.reasons.join("; ").slice(0, 160).replace(/\|/g, "/")} |`),
    ...(failed.length ? ["", "### Failed transcripts", "",
      ...failed.flatMap((r) => [`**${r.log.spec.id}: ${r.log.spec.text}** (${r.log.spec.profile.diet}, avoids ${r.log.spec.profile.allergens.join(", ") || "nothing"})`, "",
        ...r.log.turns.map((t) => `- user: ${t.user}\n  - answered by: ${((t as any).providers ?? []).join(" + ") || "unknown"}${((t as any).failures ?? []).length ? ` (errors on the way: ${((t as any).failures as any[]).map((f) => `${f.provider.split("/")[0]} ${f.status ?? "network"}`).join(", ")})` : ""}\n  - tools: ${t.tools.map((x) => `${x.name}(${JSON.stringify((x as any).args ?? {})})${x.ok ? "" : " [refused]"}${(x as any).summary ? ` -> ${(x as any).summary}` : ""}`).join("; ") || "none"}\n  - genie: ${t.text.slice(0, 300).replace(/\n/g, " ")}`), ""])] : []),
  ];
  return { summary: lines.join("\n"), full: [...lines, ...detail].join("\n") };
}
