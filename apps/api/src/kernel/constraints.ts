import type pg from "pg";
import { z } from "zod";
import { db } from "../db.ts";
import { AppError } from "../errors.ts";
import { normaliseAllergens } from "../profile.ts";
import { type Diet, type Rules, stricterDiet } from "./policy.ts";

export const constraintSchema = z.object({
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).optional(),
  avoid: z.array(z.string().max(40)).max(10).transform(normaliseAllergens).optional(),
  maxTotal: z.number().int().positive().optional(),
});
export type Constraints = z.infer<typeof constraintSchema>;

/** Saves what the user said. It can add limits, never remove them. Committed even if the add then fails. */
export async function tighten(userId: string, c: Constraints) {
  if (!c.diet && !c.avoid?.length && !c.maxTotal) return;
  const client = await db().connect();
  try {
    await client.query("begin");
    await client.query("insert into carts (user_id) values ($1) on conflict do nothing", [userId]);
    const { rows } = await client.query("select diet from carts where user_id = $1 for update", [userId]);
    const diet = c.diet ? stricterDiet(c.diet, rows[0].diet as Diet | null) : rows[0].diet;
    await client.query(
      `update carts set diet = $2,
         avoid = array(select distinct unnest(avoid || $3::text[])),
         max_total = least(max_total, $4::int)
       where user_id = $1`,
      [userId, diet, c.avoid ?? [], c.maxTotal ?? null],
    );
    await client.query("commit");
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
}

/** Profile rules plus anything stated for this order. The stricter side always wins. */
export async function effectiveRules(userId: string, q: pg.Pool | pg.PoolClient = db()) {
  const { rows } = await q.query(
    `select p.diet, p.allergens, p.budget, p.address, c.diet as cart_diet, c.avoid, c.max_total
     from profiles p left join carts c on c.user_id = p.user_id where p.user_id = $1`,
    [userId],
  );
  const r = rows[0];
  if (!r) throw new AppError(404, "NO_PROFILE", "Profile not found");
  const rules: Rules = {
    diet: stricterDiet(r.diet, r.cart_diet),
    allergens: [...new Set<string>([...r.allergens, ...(r.avoid ?? [])])],
    maxTotal: r.max_total,
  };
  return { rules, budget: r.budget as number, address: r.address as string };
}
