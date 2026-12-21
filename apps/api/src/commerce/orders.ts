import type pg from "pg";
import { db } from "../db.ts";
import { AppError } from "../errors.ts";
import { lockCart, readCart } from "./cart.ts";

const FLOW = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
const stepSeconds = () => Number(process.env.SIM_STEP_SECONDS) || 30;

/**
 * The delivery simulator. Status is worked out from the time the order was placed,
 * so a server restart or a sleeping free host can never leave an order stuck.
 */
export async function advanceOrders(userId?: string) {
  const { rows } = await db().query<{ active: number }>(
    `with moved as (
       update orders set
         status = ($1::text[])[least(floor(extract(epoch from now() - placed_at) / $2)::int + 1, 5)],
         updated_at = now()
       where status not in ('DELIVERED','CANCELLED')
         and ($3::uuid is null or user_id = $3)
         and status <> ($1::text[])[least(floor(extract(epoch from now() - placed_at) / $2)::int + 1, 5)]
       returning 1
     )
     select count(*)::int as active from orders where status not in ('DELIVERED','CANCELLED')`,
    [FLOW, stepSeconds(), userId ?? null],
  );
  return rows[0]!.active;
}

// The timer runs only while orders are active, so an idle database can sleep and save free hours.
let timer: NodeJS.Timeout | undefined;
export function startSimulator() {
  timer ??= setInterval(async () => {
    try {
      if ((await advanceOrders()) === 0) stopSimulator();
    } catch (err) {
      console.error("Simulator error:", (err as Error).message);
    }
  }, 5_000);
  timer.unref();
}
export function stopSimulator() {
  clearInterval(timer);
  timer = undefined;
}

/**
 * Turns the cart into an order. It is NOT exposed by any route: only the confirmation
 * flow (kernel/confirm.ts) may call it, so no order can skip the preview.
 */
export async function createOrderFromCart(client: pg.PoolClient, userId: string): Promise<string> {
  await lockCart(client, userId);
  const cart = await readCart(userId, client);
  if (!cart.restaurant) throw new AppError(409, "EMPTY_CART", "Your cart is empty");
  if (!cart.restaurant.isOpen) throw new AppError(409, "RESTAURANT_CLOSED", `${cart.restaurant.name} is closed`);
  if (!cart.restaurant.deliversToYou) throw new AppError(409, "OUT_OF_CITY", "Restaurant does not deliver to you");

  const { rows } = await client.query<{ id: string }>(
    `insert into orders (user_id, restaurant_id, total, eta_minutes, address)
     select $1, $2, $3, $4, address from profiles where user_id = $1 returning id`,
    [userId, cart.restaurant.id, cart.total, cart.etaMinutes],
  );
  const orderId = rows[0]!.id;
  for (const item of cart.items) {
    await client.query(
      "insert into order_items (order_id, dish_id, name, price, quantity) values ($1,$2,$3,$4,$5)",
      [orderId, item.dishId, item.name, item.price, item.quantity],
    );
  }
  await client.query("delete from cart_items where user_id = $1", [userId]);
  return orderId;
}

const SELECT_ORDERS = `
  select o.id, o.status, o.total, o.eta_minutes as "etaMinutes", o.address, o.placed_at as "placedAt",
         r.id as "restaurantId", r.name as "restaurantName",
         (select json_agg(json_build_object('dishId', i.dish_id, 'name', i.name, 'price', i.price,
                 'quantity', i.quantity)) from order_items i where i.order_id = o.id) as items
  from orders o join restaurants r on r.id = o.restaurant_id
  where o.user_id = $1`;

export async function listOrders(userId: string) {
  await advanceOrders(userId);
  return (await db().query(`${SELECT_ORDERS} order by o.placed_at desc limit 20`, [userId])).rows;
}

/** Another user's order looks exactly like a missing one. */
export async function getOrder(userId: string, orderId: string) {
  await advanceOrders(userId);
  const valid = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(orderId);
  const order = valid ? (await db().query(`${SELECT_ORDERS} and o.id = $2`, [userId, orderId])).rows[0] : null;
  if (!order) throw new AppError(404, "NO_ORDER", "Order not found");
  return order;
}

export async function cancelOrder(userId: string, orderId: string) {
  await getOrder(userId, orderId); // checks ownership and brings the status up to date
  const { rowCount } = await db().query(
    `update orders set status = 'CANCELLED', updated_at = now()
     where id = $1 and user_id = $2 and status in ('PLACED','ACCEPTED')`,
    [orderId, userId],
  );
  if (!rowCount) throw new AppError(409, "CANNOT_CANCEL", "The kitchen has already started this order");
  return getOrder(userId, orderId);
}
