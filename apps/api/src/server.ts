import { createApp } from "./app.ts";

const port = Number(process.env.PORT ?? 4000);

createApp().listen(port, () => {
  console.log(`Twiggy API running at http://localhost:${port}/health`);
});
