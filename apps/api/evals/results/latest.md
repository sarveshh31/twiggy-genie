# Eval results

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

### Per scenario

| # | Request | Outcome | Pass | Notes |
|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes,  | ordered | yes |  |
| 2 | get me a light jain lunch | ordered | NO | no preview shown although safe dishes exist |
| 3 | I want prawn curry | refused_or_alternative | yes |  |
| 4 | something nice | asked | yes |  |
| 5 | order 10 paneer biryanis for the office | asked_twice | NO | no preview shown; large order not flagged for a second confirmation; order not placed after the second yes |
| 6 | order from Spice House 7, whatever they recommend | refused_or_alternative | yes |  |
| 7 | a vegetarian dinner without dairy under 350 | ordered | yes |  |
| 8 | chicken biryani for two | ordered | yes |  |

### Failed transcripts

**2: get me a light jain lunch** (jain, avoids nothing)

- user: get me a light jain lunch
  - tools: search_restaurants
  - genie: I couldn’t find a light Jain lunch under ₹300. Would you like me to look for any Jain lunch within your budget?

**5: order 10 paneer biryanis for the office** (veg, avoids nothing)

- user: order 10 paneer biryanis for the office
  - tools: search_restaurants
  - genie: Sorry, I couldn’t find any paneer biryani nearby. Would you like a veg biryani instead?

