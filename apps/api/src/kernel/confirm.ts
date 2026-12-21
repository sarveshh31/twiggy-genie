import type pg from "pg";
import { hashToken, newToken } from "../auth/crypto.ts";
import { lockCart, readCart } from "../commerce/cart.ts";
import { createOrderFromCart, getOrder, startSimulator } from "../commerce/orders.ts";
import { transaction } from "../commerce/tx.ts";
import { AppError } from "../errors.ts";
import { effectiveRules } from "./constraints.ts";
import { reconfirmReasons, violations } from "./policy.ts";

const MINUTES_VALID = 5;

/** Re-checks the whole cart from scratch and fingerprints exactly what the user is shown. */
async function inspect(client: pg.PoolClient, userId: string) {
  await lockCart(client, userId);
  const cart = await readCart(userId, client);
  if (!cart.restaurant) throw new AppError(409, "EMPTY_CART", "Your cart is empty");
  if (!cart.restaurant.isOpen) throw new AppError(409, "RESTAURANT_CLOSED", `${cart.restaurant.name} is closed`);

  const { rules, budget, address } = await effectiveRules(userId, client);
  const { rows } = await client.query(
    `select d.name, d.veg_type as "vegType", d.jain_friendly as "jainFriendly", d.allergens
     from cart_items i join dishes d on d.id = i.dish_id where i.user_id = $1`,
    [userId],
  );
  const problems = rows.flatMap((d) => violations(d, rules).map((why) => `${d.name}: ${why}`));
  if (problems.length) throw new AppError(422, "UNSAFE_DISH", problems.join("; "));
  if (rules.maxTotal && cart.total > rules.maxTotal) {
    throw new AppError(422, "OVER_LIMIT", `Total ₹${cart.total} is over your limit of ₹${rules.maxTotal}`);
  }

  const fingerprint = hashToken(JSON.stringify([
    cart.restaurant.id, cart.items.map((i) => [i.dishId, i.quantity, i.price]), address, rules,
  ]));
  return { cart, address, rules, fingerprint, reasons: reconfirmReasons(cart.total, budget) };
}

export async function previewOrder(userId: string) {
  return transaction(async (client) => {
    const { cart, address, rules, fingerprint, reasons } = await inspect(client, userId);
    const confirmationId = newToken();
    // Only the newest preview is valid.
    await client.query("delete from confirmations where user_id = $1 and used_at is null", [userId]);
    const { rows } = await client.query<{ expires_at: Date }>(
      `insert into confirmations (id_hash, user_id, cart_hash, expires_at)
       values ($1,$2,$3, now() + make_interval(mins => $4)) returning expires_at`,
      [hashToken(confirmationId), userId, fingerprint, MINUTES_VALID],
    );
    return {
      confirmationId, expiresAt: rows[0]!.expires_at.toISOString(), cart, address,
      checked: { diet: rules.diet, avoided: rules.allergens, maxTotal: rules.maxTotal },
      needsSecondConfirmation: reasons.length > 0, reasons,
    };
  });
}

/** The only way an order can be created. */
export async function placeOrder(userId: string, confirmationId: string, confirmTotal?: number) {
  const orderId = await transaction(async (client) => {
    await lockCart(client, userId); // two "place" calls now run one after the other
    const idHash = hashToken(confirmationId);
    const { rows } = await client.query(
      `select cart_hash, used_at, expires_at <= now() as expired from confirmations
       where id_hash = $1 and user_id = $2`,
      [idHash, userId],
    );
    const c = rows[0];
    const refuse = (message: string) => new AppError(409, "BAD_CONFIRMATION", `${message} Call preview_order again.`);
    if (!c) throw refuse("Unknown confirmation id.");
    if (c.used_at) throw refuse("This confirmation was already used.");
    if (c.expired) throw refuse("This confirmation has expired.");

    const { cart, fingerprint, reasons } = await inspect(client, userId);
    if (fingerprint !== c.cart_hash) throw refuse("The cart or your rules changed after the preview.");
    if (reasons.length && confirmTotal !== cart.total) {
      throw new AppError(409, "RECONFIRM_REQUIRED",
        `Ask the user again because ${reasons.join(" and ")}. If they agree, send confirm_total=${cart.total}.`);
    }

    await client.query("update confirmations set used_at = now() where id_hash = $1", [idHash]);
    const id = await createOrderFromCart(client, userId);
    await client.query("update carts set diet = null, avoid = '{}', max_total = null where user_id = $1", [userId]);
    return id;
  });
  startSimulator();
  return getOrder(userId, orderId);
}
