/** Checks done before any scenario runs, so a setup mistake stops the run at once instead of failing 47 times. */

/** Errors that go away by themselves. "No LLM provider is configured" is a settings mistake, so it is NOT one of them. */
export const isInfraError = (e?: string) =>
  !!e && !/No LLM provider is configured/i.test(e) && /busy|slow down|too many|LLM|assistant|HTTP 5|fetch failed|timed out/i.test(e);

export function preflight(base: string, source: string, health: { llmProviders?: number; startedAt?: string } | null) {
  const lines = [`Target: ${base} (${source})`];
  if (!health) return { ok: false, lines: [...lines, `Cannot reach ${base}. Start the server first (npm run dev).`] };
  if (health.llmProviders === undefined) {
    lines.push("Warning: this server does not report its LLM settings. It is probably an OLD version still running: stop it and start it again.");
    return { ok: true, lines };
  }
  lines.push(`Server started ${health.startedAt ?? "at an unknown time"}; LLM providers configured on it: ${health.llmProviders}`);
  if (health.llmProviders === 0) {
    lines.push(
      "Stopping: the server at that address has no LLM provider, so every scenario would fail. Usual causes:",
      "  1. It was started before the Gemini lines were in .env. Stop it and start it again.",
      "  2. It is a different server than you think (EVAL_BASE_URL set? a leftover server on the same port? the live site without LLM_1_* variables?).",
      "  3. The terminal that started it already had LLM_1_* set (even empty): that beats the .env file.",
      "  4. .env was saved with a BOM (some editors do): its first line is then ignored.",
      "  The server prints its own 'LLM providers configured: N' line when it starts: check it.",
    );
    return { ok: false, lines };
  }
  return { ok: true, lines };
}
