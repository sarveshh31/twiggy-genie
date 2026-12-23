# Architecture

One principle: **the model proposes, code decides.** Everything an AI can ask for passes through plain, tested code before it can touch money or health.

```
 Claude / Cursor / Inspector ──┐
                               ├─►  /mcp (Streamable HTTP, bearer token)  ─┐
 Genie web chat ─► Genie agent ┘        8 typed tools, one user per request │
        ▲   (calls /mcp like any client)                                   ▼
        │ SSE                                      Trust Kernel  (kernel/)
 Browser: chat, order slip, tracker                 policy.ts   diet and allergen rules (pure)
                                                    constraints limits that only tighten
 Commerce API (commerce/)                           confirm.ts  preview id, single use, tied to cart
 search · menus · carts · orders · simulator                          │
                                    └──────────────  Postgres (Neon) ◄┘
```

## Data model
`users` 1-1 `profiles` (diet, allergens, city, address, budget). `auth_tokens` (SHA-256 hash only). `restaurants` 1-n `dishes`. `carts` (one per user; also holds limits stated this order: diet, avoid, max_total) 1-n `cart_items`. `orders` 1-n `order_items` (price and name copied at order time). `confirmations` (hash, cart fingerprint, expiry, used_at). `conversations` (messages and gate state as JSON).

## Decisions and trade-offs
- **Confirmation lives in code.** `preview_order` returns a random id that is stored hashed, expires in 5 minutes, works once, and is bound to a fingerprint of the exact cart, prices, address and rules. A prompt can be talked out of "always ask first"; this cannot.
- **Genie's gate is separate from the server's.** The server refuses a place_order without a valid id. Genie's `guard.ts` additionally refuses it unless the preview was shown in an earlier turn and the user's own message is a clear yes. The model never chooses the id or the second-confirmation total.
- **Limits only tighten.** "No peanuts" or "under 300" said mid-conversation is stored on the cart and can only be made stricter until the order is placed.
- **Unsafe dishes are hidden, and counted.** Search drops them and reports how many were hidden and why, so the assistant can explain a refusal truthfully.
- **Injected text never reaches the model.** Restaurant descriptions are not returned by any API. The system prompt also tells the model that names are data.
- **Ask or act.** The prompt lets Genie act whenever there is something to search and ask one question only when there is nothing to search or a reference has nothing to refer to ("make it two" with an empty cart). The profile and the cart are in its context, so it never asks for what it already knows.
- **Free-tier engineering.** Order status is computed from timestamps, so a sleeping host cannot stall orders. The simulator timer runs only while orders are active, and `/ping` never touches the database, so Neon can sleep.
- **No framework for the agent.** A small loop over any OpenAI-compatible API, with up to three providers as fallbacks.

## Known limits
- Outside MCP clients cannot prove a human said yes. The server forces a preview and, for large orders, a second step, but only Genie can check the user's actual words.
- Allergens missing from the dataset tags are matched by dish name only.
- Delivery distance is straight-line at 25 km/h; there is no real routing.
