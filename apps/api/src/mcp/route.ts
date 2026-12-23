import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { Router } from "express";
import { requireUser } from "../auth/middleware.ts";
import { buildMcpServer } from "./server.ts";

/** Streamable HTTP at /mcp. Serves both current and 2025-era MCP clients, with no sessions to lose. */
export function createMcpRoute() {
  const handler = toNodeHandler(
    createMcpHandler((ctx) => buildMcpServer(ctx.authInfo!.extra!.userId as string)),
  );
  const router = Router();
  router.all("/mcp", requireUser, async (req, res) => {
    const userId = res.locals.userId as string;
    const auth = { token: "", clientId: userId, scopes: [], extra: { userId } };
    await handler(Object.assign(req, { auth }), res, req.body);
  });
  return router;
}
