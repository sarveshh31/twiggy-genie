import express, { type ErrorRequestHandler } from "express";
import { z } from "zod";
import { dbStatus } from "./db.ts";
import { createRoutes } from "./routes.ts";

const onError: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: "Invalid input", issues: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`) });
  } else if (err.code === "23505") {
    res.status(409).json({ error: "That email is already registered" });
  } else if (err.type === "entity.parse.failed") {
    res.status(400).json({ error: "Body is not valid JSON" });
  } else {
    console.error(err);
    res.status(500).json({ error: "Something went wrong" });
  }
};

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1); // hosted behind one proxy: needed to see the real client IP
  app.use(express.json({ limit: "100kb" }));

  app.get("/health", async (_req, res) => {
    const database = await dbStatus();
    res.status(database === "unreachable" ? 503 : 200).json({ service: "twiggy-api", database });
  });

  app.use("/api", createRoutes());
  app.use(onError);
  return app;
}
