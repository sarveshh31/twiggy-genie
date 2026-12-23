import { after, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createApp } from "../src/app.ts";
import { hashToken } from "../src/auth/crypto.ts";
import { pool } from "../src/db.ts";

after(async () => { await pool?.end(); });

for (const mode of ["legacy", "auto"] as const) {
  test(`full order through a real MCP client (${mode} protocol)`, { skip: !pool }, async () => {
    const server = createApp().listen(0);
    const base = `http://localhost:${(server.address() as AddressInfo).port}`;
    const res = await fetch(`${base}/api/eval/token`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Mumbai", budget: 500 }),
    });
    const { token } = (await res.json()) as { token: string };
    const client = new Client({ name: "test", version: "1.0.0" }, { versionNegotiation: { mode } });
    try {
      assert.equal((await fetch(`${base}/mcp`, { method: "POST" })).status, 401);
      await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }));
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map((t) => t.name).sort(), [
        "add_to_cart", "cancel_order", "get_menu", "place_order",
        "preview_order", "search_restaurants", "track_order", "view_cart",
      ]);
      const call = async (name: string, args: Record<string, unknown> = {}) =>
        (await client.callTool({ name, arguments: args })) as any;

      const found = (await call("search_restaurants", { max_price: 300 })).structuredContent;
      const restaurant = found.restaurants[0];
      const dish = restaurant.dishes[0];
      assert.ok((await call("get_menu", { restaurant_id: restaurant.id })).structuredContent.dishes.length > 0);
      await call("add_to_cart", { dish_id: dish.id });
      const two = await call("add_to_cart", { dish_id: dish.id, quantity: 2, mode: "set" });
      assert.equal(two.structuredContent.total, dish.price * 2);
      assert.ok((await call("view_cart")).structuredContent.items.length === 1);

      assert.ok((await call("place_order", { confirmation_id: "guess" })).isError);
      const preview = (await call("preview_order")).structuredContent;
      const placed = await call("place_order", {
        confirmation_id: preview.confirmationId, confirm_total: preview.cart.total,
      });
      assert.equal(placed.structuredContent.status, "PLACED");
      assert.equal((await call("track_order")).structuredContent.id, placed.structuredContent.id);
      const cancelled = await call("cancel_order", { order_id: placed.structuredContent.id });
      assert.equal(cancelled.structuredContent.status, "CANCELLED");
    } finally {
      await client.close();
      await pool!.query(
        "delete from users where id in (select user_id from auth_tokens where token_hash = $1)", [hashToken(token)]);
      server.close();
    }
  });
}
