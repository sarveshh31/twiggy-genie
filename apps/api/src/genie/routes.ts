import { Router, type Response } from "express";
import { z } from "zod";
import { requireUser } from "../auth/middleware.ts";
import { getOrder } from "../commerce/orders.ts";
import { AppError } from "../errors.ts";
import { type GenieEvent, runTurn } from "./agent.ts";
import { latestConversation } from "./store.ts";

const chatSchema = z.object({ conversationId: z.uuid().optional(), message: z.string().trim().min(1).max(1000) });

function openStream(res: Response) {
  res.writeHead(200, {
    "content-type": "text/event-stream", "cache-control": "no-cache, no-transform",
    connection: "keep-alive", "x-accel-buffering": "no",
  });
  const beat = setInterval(() => res.write(": keep-alive\n\n"), 15_000);
  res.on("close", () => clearInterval(beat));
  return (event: string, data: unknown) => void res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

const busy = new Set<string>();
const recent = new Map<string, number[]>();
/** 30 messages per 10 minutes per user, to protect the free LLM quota. */
function overLimit(userId: string) {
  const now = Date.now();
  const hits = (recent.get(userId) ?? []).filter((t) => now - t < 600_000);
  hits.push(now);
  recent.set(userId, hits);
  return hits.length > 30;
}

export function createGenieRoutes() {
  const router = Router();
  router.use("/genie", requireUser);

  router.post("/genie/chat", async (req, res) => {
    const userId = res.locals.userId as string;
    const body = chatSchema.parse(req.body);
    if (busy.has(userId)) throw new AppError(429, "BUSY", "Genie is still answering your last message");
    if (overLimit(userId)) throw new AppError(429, "SLOW_DOWN", "Too many messages. Please wait a few minutes.");

    busy.add(userId);
    const send = openStream(res);
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    try {
      await runTurn({
        userId, token: res.locals.token, mcpUrl: `http://127.0.0.1:${req.socket.localPort}/mcp`,
        conversationId: body.conversationId, text: body.message, signal: abort.signal,
        emit: (e: GenieEvent) => send(e.type, e),
      });
    } catch (err) {
      if (!abort.signal.aborted) {
        if (!(err instanceof AppError)) console.error("Genie error:", err);
        send("error", { type: "error", message: err instanceof AppError ? err.message : "Something went wrong. Please try again." });
      }
    } finally {
      busy.delete(userId);
      res.end();
    }
  });

  router.get("/genie/conversation", async (_req, res) => {
    res.json((await latestConversation(res.locals.userId)) ?? { id: null, messages: [] });
  });

  // Live tracking: pushes each status change until the order is delivered or cancelled.
  router.get("/genie/orders/:id/stream", async (req, res) => {
    const userId = res.locals.userId as string;
    const orderId = String(req.params.id);
    await getOrder(userId, orderId); // 404 for anyone else's order, before the stream opens
    const send = openStream(res);
    let last = "";
    let alive = true;
    res.on("close", () => { alive = false; });
    for (let i = 0; i < 400 && alive; i++) {
      const order = await getOrder(userId, orderId);
      if (order.status !== last) { last = order.status; send("order", order); }
      if (order.status === "DELIVERED" || order.status === "CANCELLED") break;
      await new Promise((r) => setTimeout(r, 3000));
    }
    res.end();
  });

  return router;
}
