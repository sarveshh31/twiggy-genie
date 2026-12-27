import { createApp } from "./app.ts";
import { describeLlmConfig } from "./genie/llm.ts";
import { startSimulator } from "./commerce/orders.ts";
import { pool } from "./db.ts";

const port = Number(process.env.PORT ?? 4000);

createApp().listen(port, () => {
  console.log(`Twiggy API running at http://localhost:${port}/health`);
  for (const line of describeLlmConfig()) console.log(line);
});

// Picks up orders that were still active before a restart.
if (pool) startSimulator();
