import express from "express";
import { dbStatus } from "./db.ts";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "100kb" }));

  app.get("/health", async (_req, res) => {
    const database = await dbStatus();
    res.status(database === "unreachable" ? 503 : 200).json({ service: "twiggy-api", database });
  });

  return app;
}
