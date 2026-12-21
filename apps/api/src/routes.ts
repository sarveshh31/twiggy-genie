import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { hashPassword, verifyPassword } from "./auth/crypto.ts";
import { rateLimit, requireUser } from "./auth/middleware.ts";
import { createUser, issueToken, saveProfile } from "./auth/users.ts";
import { db } from "./db.ts";
import { profileSchema } from "./profile.ts";

const email = z.string().trim().toLowerCase().pipe(z.email().max(200));
const signupSchema = z.object({ email, password: z.string().min(8).max(100), profile: profileSchema });
const loginSchema = z.object({ email, password: z.string().max(100) });

export function createRoutes() {
  const router = Router();
  const authLimit = rateLimit(20, 10 * 60_000);

  router.post("/auth/signup", authLimit, async (req, res) => {
    const body = signupSchema.parse(req.body);
    const userId = await createUser(body.email, await hashPassword(body.password), body.profile);
    res.status(201).json({ token: await issueToken(userId) });
  });

  router.post("/auth/login", authLimit, async (req, res) => {
    const body = loginSchema.parse(req.body);
    const { rows } = await db().query<{ id: string; password_hash: string | null }>(
      "select id, password_hash from users where email = $1",
      [body.email],
    );
    const user = rows[0];
    if (!user?.password_hash || !(await verifyPassword(body.password, user.password_hash))) {
      res.status(401).json({ error: "Wrong email or password" });
      return;
    }
    res.json({ token: await issueToken(user.id) });
  });

  // Required by the contest's automated tests: a fresh user for every call.
  router.post("/eval/token", async (req, res) => {
    const profile = profileSchema.parse(req.body);
    const userId = await createUser(`eval-${randomUUID()}@eval.invalid`, null, profile);
    res.json({ token: await issueToken(userId) });
  });

  router.get("/me", requireUser, async (_req, res) => {
    const { rows } = await db().query(
      "select diet, allergens, city, address, lat, lng, budget from profiles where user_id = $1",
      [res.locals.userId],
    );
    res.json(rows[0]);
  });

  router.put("/me", requireUser, async (req, res) => {
    const profile = profileSchema.parse(req.body);
    await saveProfile(db(), res.locals.userId, profile);
    res.json({ ok: true });
  });

  return router;
}
