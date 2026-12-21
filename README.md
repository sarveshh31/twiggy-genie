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

## Feature status
- [x] M1 Auth and profile (API)
- [ ] M2 Commerce API
- [ ] M3 MCP server
- [ ] M4 Genie agent
- [ ] M5 Guardrails
- [ ] M6 Evals

## AI usage log
| Date | Tool | What it helped with |
|---|---|---|
| 21 Dec | Claude | Planning, and writing the first version of the project skeleton, schema, seed script, auth and tests |
