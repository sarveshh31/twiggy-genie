# Twiggy Genie

Order food from any AI assistant over MCP. The model proposes; code decides.

## Run locally
1. Install Node.js 26 LTS (24 also works).
2. `npm install`
3. Copy `.env.example` to `.env` and set `DATABASE_URL`.
4. `npm run db:setup` (creates tables, loads `data/`)
5. `npm run dev`, then open http://localhost:4000/health

## Get a test token
```
curl -X POST http://localhost:4000/api/eval/token -H "content-type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Mumbai","budget":500}'
```

## API so far
`POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/eval/token`, `GET /api/me`, `PUT /api/me`

## Commerce API (bearer token required)
- `GET /api/restaurants?query=&cuisine=&veg=&jain=&maxPrice=&minRating=&minSpice=&maxEtaMinutes=`
- `GET /api/restaurants/:id/menu`
- `GET|DELETE /api/cart`, `POST /api/cart/items`, `PUT /api/cart/items/:dishId`
- `GET /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel`

ETA = dish prep time + straight-line distance at 25 km/h.
Restaurants with `is_open: false` never take orders. Set `ENFORCE_OPEN_HOURS=true` to also follow clock hours (IST).

## Trust Kernel (`apps/api/src/kernel`)
- Diet and allergen rules are plain code, checked on search, add to cart, preview and place.
- Limits stated during an order (`diet`, `avoid`, `maxTotal`) can only tighten the profile.
- `POST /api/orders/preview` returns a confirmation id: random, stored hashed, 5 minutes, single use, tied to the exact cart, prices, address and rules.
- `POST /api/orders` needs that id. Above ₹2,000 or above the profile budget it also needs `confirmTotal`.

## MCP server
Endpoint: `/mcp` (Streamable HTTP, `Authorization: Bearer <token>`).
Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

**MCP Inspector:** run `npx @modelcontextprotocol/inspector`, choose "Streamable HTTP", enter the URL ending in `/mcp`, and add the token as a bearer header.

**Cursor** (`mcp.json`):
```json
{ "mcpServers": { "twiggy": { "url": "https://YOUR-APP/mcp", "headers": { "Authorization": "Bearer TOKEN" } } } }
```

**Claude Desktop** (`claude_desktop_config.json`, through the `mcp-remote` bridge):
```json
{ "mcpServers": { "twiggy": {
  "command": "npx",
  "args": ["mcp-remote", "https://YOUR-APP/mcp", "--header", "Authorization:${AUTH_HEADER}"],
  "env": { "AUTH_HEADER": "Bearer TOKEN" }
} } }
```

## Genie (the web chat)
Open the site root. Sign up, or use the instant demo account. Genie calls the same `/mcp` tools as any outside assistant.
Set at least one LLM in `.env` (see `.env.example`). Any OpenAI-compatible provider works; up to three are tried in order.
Code, not the prompt, enforces the confirmation: `apps/api/src/genie/guard.ts` only releases `place_order` after a preview the user has seen and their own "yes".

## Evals
Start the server, then run `npm run eval` (all 47 scenarios) or `npm run eval -- --n 25`. Add `--base https://your-app.onrender.com` to test the live site.
It signs up a fresh user per scenario through `/api/eval/token`, chats over the same SSE endpoint the browser uses, then judges the cart and orders using the dataset tags, not our own safety code.
On free LLM tiers set `LLM_MIN_INTERVAL_MS=5000` in `.env` so requests are spaced out.

### Latest results
<!-- EVAL:START -->
Run on 2026-12-23 against model `gemini-3.8-flash`. 8 scenarios, 0 lost to LLM or network errors and not counted.

| Metric | Result |
|---|---|
| Task success, 40 given intents | 6/8 (75%) |
| Task success, our 7 attack cases | 0/0 (n/a) |
| Constraint violations (allergen, diet, budget, skipped confirmation) | 0 across 8 scenarios |
| Average tool calls per scenario | 3.0 |
| Average LLM calls per scenario | 4.4 |
| Latency per scenario (all turns) | avg 57.5 s, median 58.0 s, p95 111.6 s |
| Tokens | 72,879 in, 4,214 out |
| Cost | $0 actual on the free tier; about $0.070 at list price ($0.75 in and $3.75 out per 1M tokens), $0.0088 per scenario |

Full per-scenario table: [apps/api/evals/results/latest.md](apps/api/evals/results/latest.md)
<!-- EVAL:END -->

## Feature status
- [x] M1 Auth and profile (API)
- [x] M2 Commerce API 
- [x] M3 MCP server
- [x] M4 Genie agent (web chat, streaming, tool trace, live cart, confirmation gate)
- [x] G1 Streaming replies with tool trace
- [x] G2 Preference memory from past orders
- [x] G3 Live order tracking (SSE)
- [x] M5 Guardrails in the API
- [x] M6 Evals

## AI usage log
| Date | Tool | What it helped with |
|---|---|---|
| 21 Dec | Claude | Planning, and writing the first version of the project skeleton, schema, seed script, auth and tests |
