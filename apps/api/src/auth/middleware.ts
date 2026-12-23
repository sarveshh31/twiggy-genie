import type { NextFunction, Request, Response } from "express";
import { userIdFromToken } from "./users.ts";

export async function requireUser(req: Request, res: Response, next: NextFunction) {
  const [scheme, token] = (req.headers.authorization ?? "").split(" ");
  const userId = scheme?.toLowerCase() === "bearer" && token ? await userIdFromToken(token) : null;
  if (!userId) {
    res.setHeader("WWW-Authenticate", "Bearer");
    res.status(401).json({ error: "Missing or invalid bearer token" });
    return;
  }
  res.locals.userId = userId;
  res.locals.token = token;
  next();
}

/** Small in-memory limit to slow down password guessing. Resets when the server restarts. */
export function rateLimit(max: number, windowMs: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip ?? "unknown";
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.resetAt < now) hits.set(key, { count: 1, resetAt: now + windowMs });
    else if (++entry.count > max) {
      res.status(429).json({ error: "Too many attempts. Try again in a few minutes." });
      return;
    }
    next();
  };
}
