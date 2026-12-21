import type pg from "pg";
import { db } from "../db.ts";
import { AppError } from "../errors.ts";
import { type Constraints, effectiveRules, tighten } from "../kernel/constraints.ts";
import { violations } from "../kernel/policy.ts";
import { distanceKm, travelMinutes } from "./eta.ts";
import { isOpen } from "./open.ts";
import { transaction } from "./tx.ts";

const MAX_QUANTITY = 50;

/** Locks this user's cart row so two requests cannot change it at the same moment. */
export async function lockCart(client: pg.PoolClient, userId: string) {
  await client.query("insert into carts (user_id) values ($1) on conflict do nothing", [userId]);
  const { rows } = await client.query<{ restaurant_id: string | null }>(
    "select restaurant_id from carts where user_id = $1 for update",
    [userId],
  );
  return rows[0]!.restaurant_id;
}

export async function readCart(userId: string, q: pg.Pool | pg.PoolClient = db()) {
  const { rows } = await q.query(
    `select d.id as dish_id, d.name, d.price, d.prep_minutes, i.quantity,
            r.id as restaurant_id, r.name as restaurant_name, r.city, r.lat, r.lng, r.is_open, r.open_hours,
            p.lat as home_lat, p.lng as home_lng, p.city as home_city
     from cart_items i
     join dishes d on d.id = i.dish_id
     join restaurants r on r.id = d.restaurant_id
     join profiles p on p.user_id = i.user_id
     where i.user_id = $1 order by d.id`,
    [userId],
  );
  const first = rows[0];
  if (!first) return { restaurant: null, items: [], total: 0, etaMinutes: null };

  const items = rows.map((r) => ({
    dishId: r.dish_id as string, name: r.name as string, price: r.price as number,
    quantity: r.quantity as number, lineTotal: r.price * r.quantity,
  }));
  const travel = travelMinutes(distanceKm(first.home_lat, first.home_lng, first.lat, first.lng));
  return {
    restaurant: {
      id: first.restaurant_id as string, name: first.restaurant_name as string,
      isOpen: isOpen(first), deliversToYou: first.city === first.home_city,
    },
    items,
    total: items.reduce((sum, i) => sum + i.lineTotal, 0),
    etaMinutes: Math.max(...rows.map((r) => r.prep_minutes as number)) + travel,
  };
}

async function enforceLimit(client: pg.PoolClient, userId: string) {
  const cart = await readCart(userId, client);
  const { rules } = await effectiveRules(userId, client);
  if (rules.maxTotal && cart.total > rules.maxTotal) {
    throw new AppError(422, "OVER_LIMIT", `That makes ₹${cart.total}, over the limit of ₹${rules.maxTotal}`);
  }
  return cart;
}

export async function addToCart(
  userId: string, dishId: string, quantity: number, replaceCart = false, constraints: Constraints = {},
) {
  await tighten(userId, constraints);
  return transaction(async (client) => {
    const current = await lockCart(client, userId);
    const { rows } = await client.query(
      `select d.restaurant_id, d.name as dish_name, d.veg_type as "vegType", d.jain_friendly as "jainFriendly",
              d.allergens, r.name, r.city, r.is_open, r.open_hours, p.city as home_city
       from dishes d join restaurants r on r.id = d.restaurant_id
       join profiles p on p.user_id = $2 where d.id = $1`,
      [dishId, userId],
    );
    const dish = rows[0];
    if (!dish) throw new AppError(404, "NO_DISH", "Dish not found");
    if (!isOpen(dish)) throw new AppError(409, "RESTAURANT_CLOSED", `${dish.name} is closed right now`);
    if (dish.city !== dish.home_city) {
      throw new AppError(409, "OUT_OF_CITY", `${dish.name} does not deliver to ${dish.home_city}`);
    }

    const { rules } = await effectiveRules(userId, client);
    const reasons = violations({ ...dish, name: dish.dish_name }, rules);
    if (reasons.length) {
      throw new AppError(422, "UNSAFE_DISH", `${dish.dish_name} is blocked: ${reasons.join(", ")}`);
    }

    if (current && current !== dish.restaurant_id) {
      const { rowCount } = await client.query("select 1 from cart_items where user_id = $1", [userId]);
      if (rowCount && !replaceCart) {
        throw new AppError(409, "DIFFERENT_RESTAURANT",
          "Your cart has food from another restaurant. Set replace_cart to start a new cart.");
      }
      await client.query("delete from cart_items where user_id = $1", [userId]);
    }
    await client.query("update carts set restaurant_id = $2 where user_id = $1", [userId, dish.restaurant_id]);

    const updated = await client.query(
      `insert into cart_items (user_id, dish_id, quantity) values ($1,$2,$3)
       on conflict (user_id, dish_id) do update set quantity = cart_items.quantity + excluded.quantity
       where cart_items.quantity + excluded.quantity <= $4`,
      [userId, dishId, quantity, MAX_QUANTITY],
    );
    if (!updated.rowCount) throw new AppError(409, "TOO_MANY", `At most ${MAX_QUANTITY} of one dish`);
    return enforceLimit(client, userId);
  });
}

/** Sets an exact quantity ("make it two"). Zero removes the dish. */
export async function setQuantity(userId: string, dishId: string, quantity: number) {
  return transaction(async (client) => {
    await lockCart(client, userId);
    const result = quantity === 0
      ? await client.query("delete from cart_items where user_id = $1 and dish_id = $2", [userId, dishId])
      : await client.query("update cart_items set quantity = $3 where user_id = $1 and dish_id = $2",
          [userId, dishId, quantity]);
    if (!result.rowCount) throw new AppError(404, "NOT_IN_CART", "That dish is not in your cart");
    return enforceLimit(client, userId);
  });
}

export async function clearCart(userId: string) {
  await db().query("delete from cart_items where user_id = $1", [userId]);
  await db().query("update carts set diet = null, avoid = '{}', max_total = null where user_id = $1", [userId]);
}
