import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createUser } from "../src/auth/users.ts";
import { addToCart, readCart, setQuantity } from "../src/commerce/cart.ts";
import { searchRestaurants, searchSchema } from "../src/commerce/catalog.ts";
import { distanceKm } from "../src/commerce/eta.ts";
import { withinHours } from "../src/commerce/open.ts";
import { cancelOrder, createOrderFromCart, getOrder } from "../src/commerce/orders.ts";
import { transaction } from "../src/commerce/tx.ts";
import { pool } from "../src/db.ts";
import { profileSchema } from "../src/profile.ts";

test("distance and overnight opening hours", () => {
  assert.ok(Math.abs(distanceKm(12, 77, 13, 77) - 111.2) < 1);
  const ist = (time: string) => new Date(`2026-12-21T${time}:00+05:30`);
  assert.ok(withinHours("18:00-02:00", ist("01:00")));
  assert.ok(!withinHours("18:00-02:00", ist("12:00")));
  assert.ok(!withinHours("10:00-23:00", ist("23:30")));
});

const skip = !pool;
let user = "";
let other = "";
const newUser = () =>
  createUser(`test-${randomUUID()}@example.com`, null, profileSchema.parse({ diet: "veg", city: "Mumbai" }));
before(async () => { if (!skip) [user, other] = [await newUser(), await newUser()]; });
after(async () => {
  if (!skip) await pool!.query("delete from users where id = any($1)", [[user, other]]);
  await pool?.end();
});

const dishWhere = async (condition: string) =>
  (await pool!.query(
    `select d.id, d.price, r.id as rid from dishes d join restaurants r on r.id = d.restaurant_id
     where r.city = 'Mumbai' and d.veg_type = 'veg' and ${condition} order by d.id limit 1`)).rows[0];

test("search respects every filter and never leaks descriptions", { skip }, async () => {
  const found = await searchRestaurants(user, searchSchema.parse({ veg: "true", maxPrice: "300", maxEtaMinutes: "30" }));
  assert.ok(found.restaurants.length > 0);
  for (const r of found.restaurants) {
    assert.ok(!("description" in r));
    for (const d of r.dishes) assert.ok(d.vegType === "veg" && d.price <= 300 && d.etaMinutes <= 30);
  }
});

test("closed restaurants and mixed carts are refused", { skip }, async () => {
  const closed = await dishWhere("not r.is_open");
  if (closed) await assert.rejects(addToCart(user, closed.id, 1), { code: "RESTAURANT_CLOSED" });
  const first = await dishWhere("r.is_open");
  const second = await dishWhere(`r.is_open and r.id <> '${first.rid}'`);
  await addToCart(user, first.id, 1);
  await assert.rejects(addToCart(user, second.id, 1), { code: "DIFFERENT_RESTAURANT" });
  assert.equal((await setQuantity(user, first.id, 2)).total, first.price * 2);
  assert.equal((await addToCart(user, second.id, 1, true)).items.length, 1);
  assert.equal((await readCart(other)).items.length, 0);
});

test("order lifecycle, ownership and cancellation", { skip }, async () => {
  const dish = await dishWhere("r.is_open");
  await addToCart(user, dish.id, 1, true);
  const id = await transaction((c) => createOrderFromCart(c, user));
  assert.equal((await getOrder(user, id)).status, "PLACED");
  assert.equal((await readCart(user)).items.length, 0);
  await assert.rejects(getOrder(other, id), { code: "NO_ORDER" });
  await assert.rejects(cancelOrder(other, id), { code: "NO_ORDER" });

  await pool!.query("update orders set placed_at = now() - interval '1 hour' where id = $1", [id]);
  assert.equal((await getOrder(user, id)).status, "DELIVERED");
  await assert.rejects(cancelOrder(user, id), { code: "CANNOT_CANCEL" });

  await addToCart(user, dish.id, 1);
  const second = await transaction((c) => createOrderFromCart(c, user));
  assert.equal((await cancelOrder(user, second)).status, "CANCELLED");
});
