import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { ToolDef } from "./llm.ts";

const DROP = new Set(["$schema", "additionalProperties", "default"]);
/** Some providers reject JSON Schema keywords they do not know, so only the plain ones are sent. */
const clean = (node: any): any =>
  Array.isArray(node) ? node.map(clean)
  : node && typeof node === "object"
    ? Object.fromEntries(Object.entries(node).filter(([k]) => !DROP.has(k)).map(([k, v]) => [k, clean(v)]))
    : node;

export interface ToolResult { ok: boolean; data: any; text: string; ms: number }

/** Genie talks to the shop through the very same MCP server any outside assistant uses. */
export async function connectTools(mcpUrl: string, token: string) {
  const client = new Client({ name: "genie", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
  await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  }));
  const { tools } = await client.listTools();
  const defs: ToolDef[] = tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: clean(t.inputSchema) },
  }));

  return {
    defs,
    async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
      const started = Date.now();
      const res = (await client.callTool({ name, arguments: args })) as any;
      const text = (res.content ?? []).map((c: any) => c.text ?? "").join("\n");
      return { ok: !res.isError, data: res.structuredContent ?? null, text, ms: Date.now() - started };
    },
    close: () => client.close(),
  };
}

/** A smaller version of each result for the model, to save its limited free-tier tokens. */
export function forModel(name: string, r: ToolResult): string {
  if (!r.ok) return r.text.slice(0, 600);
  const d = r.data;
  let out: unknown = d;
  if (name === "search_restaurants") {
    const shrink = (list: any[]) => list.map((x: any) => ({
      id: x.id, name: x.name, cuisine: x.cuisine, rating: x.rating, etaMin: x.fastestEtaMinutes,
      dishes: x.dishes.map((s: any) => ({
        id: s.id, name: s.name, price: s.price, etaMin: s.etaMinutes, spice: s.spiceLevel, type: s.vegType,
      })),
    }));
    out = {
      restaurants: shrink(d.restaurants),
      hiddenForSafety: d.hiddenForSafety,
      ...(d.ignoredWords && { ignoredWords: d.ignoredWords }),
      ...(d.closeMatches && { closeMatches: shrink(d.closeMatches), note: "Nothing matched every word. closeMatches are the nearest real dishes." }),
    };
  } else if (name === "get_menu") {
    const blocked = d.dishes.filter((x: any) => x.blocked.length);
    out = {
      id: d.id, name: d.name, isOpen: d.isOpen,
      dishes: d.dishes.filter((x: any) => !x.blocked.length).map((s: any) => ({
        id: s.id, name: s.name, price: s.price, etaMin: s.etaMinutes, spice: s.spiceLevel, type: s.vegType,
      })),
      blockedForThisUser: blocked.slice(0, 6).map((x: any) => `${x.name}: ${x.blocked.join(", ")}`),
    };
  }
  return JSON.stringify(out).slice(0, 7000);
}

export function summarise(name: string, r: ToolResult): string {
  if (!r.ok) return r.text.replace(/^[A-Z_]+: /, "").slice(0, 120);
  const d = r.data;
  switch (name) {
    case "search_restaurants": {
      const hidden = Object.values(d.hiddenForSafety as Record<string, number>).reduce((a, b) => a + b, 0);
      return `${d.restaurants.length} restaurants` + (d.closeMatches ? `, ${d.closeMatches.length} close matches` : "") + (hidden ? `, ${hidden} unsafe dishes hidden` : "");
    }
    case "get_menu": return `${d.dishes.filter((x: any) => !x.blocked.length).length} safe dishes`;
    case "add_to_cart": case "view_cart": return `cart ₹${d.total}`;
    case "preview_order": return `checked, ₹${d.cart.total}`;
    default: return d.status ?? "ok";
  }
}
