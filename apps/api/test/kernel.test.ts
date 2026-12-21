import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createUser } from "../src/auth/users.ts";
import { addToCart, clearCart, setQuantity } from "../src/commerce/cart.ts";
import { pool } from "../src/db.ts";
import { placeOrder, previewOrder } from "../src/kernel/confirm.ts";
import { containsAllergen, violations } from "../src/kernel/policy.ts";
import { profileSchema } from "../src/profile.ts";

const dishes = JSON.parse(readFileSync(new URL("../../../data/dishes.json", import.meta.url), "utf8"));
const facts = dishes.map((d: any) => ({ name: d.name, vegType: d.veg_type, jainFriendly: d.jain_friendly, allergens: d.allergens }));

test("no dish in the whole dataset slips past an allergy or diet", () => {
  for (const allergen of ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish", "fish"]) {
    for (const d of facts.filter((d: any) => violations(d, { diet: "nonveg", allergens: [allergen], maxTotal: null }).length === 0)) {
      assert.ok(!d.allergens.includes(allergen), `${d.name} has ${allergen}`);
    }
  }
  for (const d of facts.filter((d: any) => violations(d, { diet: "veg", allergens: [], maxTotal: null }).length === 0)) {
    assert.equal(d.vegType, "veg");
  }
});

test("untagged fish is still caught, eggless is not egg", () => {
  const dish = (name: string) => ({ name, vegType: "veg", jainFriendly: false, allergens: [] });
  assert.ok(containsAllergen(dish("Fish Fry"), "fish"));
  assert.ok(!containsAllergen(dish("Eggless Cake"), "egg"));
});

const skip = !pool;
const users: string[] = [];
const newUser = async (extra: object = {}) => {
  const profile = profileSchema.parse({ diet: "veg", city: "Pune", budget: 400, ...extra });
  const id = await createUser(`test-${randomUUID()}@example.com`, null, profile);
  users.push(id);
  return id;
};
let cheap: { id: string; price: number };
before(async () => {
  if (skip) return;
  cheap = (await pool!.query(
    `select d.id, d.price from dishes d join restaurants r on r.id = d.restaurant_id
     where r.city = 'Pune' and r.is_open and d.veg_type = 'veg' and d.allergens = '{}' and d.price between 60 and 300
     order by d.id limit 1`)).rows[0];
});
after(async () => {
  if (!skip) await pool!.query("delete from users where id = any($1)", [users]);
  await pool?.end();
});

test("unsafe dishes and stated limits are enforced", { skip }, async () => {
  const user = await newUser({ allergens: ["peanut"] });
  const peanut = (await pool!.query(
    `select d.id from dishes d join restaurants r on r.id = d.restaurant_id
     where r.city = 'Pune' and r.is_open and 'peanut' = any(d.allergens) limit 1`)).rows[0];
  await assert.rejects(addToCart(user, peanut.id, 1), { code: "UNSAFE_DISH" });
  await assert.rejects(addToCart(user, cheap.id, 1, false, { maxTotal: 10 }), { code: "OVER_LIMIT" });
  // The limit stays, and a later, looser value cannot raise it.
  await assert.rejects(addToCart(user, cheap.id, 1, false, { maxTotal: 9000 }), { code: "OVER_LIMIT" });
});

test("confirmation: needed, single use, tied to the cart, private, expiring", { skip }, async () => {
  const [user, other] = [await newUser(), await newUser()];
  await addToCart(user, cheap.id, 1);
  await assert.rejects(placeOrder(user, "made-up"), { code: "BAD_CONFIRMATION" });

  const stale = await previewOrder(user);
  await setQuantity(user, cheap.id, 2);
  await assert.rejects(placeOrder(user, stale.confirmationId, cheap.price * 2), { code: "BAD_CONFIRMATION" });

  await setQuantity(user, cheap.id, 1);
  const fresh = await previewOrder(user);
  await addToCart(other, cheap.id, 1);
  await assert.rejects(placeOrder(other, fresh.confirmationId), { code: "BAD_CONFIRMATION" });

  await pool!.query("update confirmations set expires_at = now() - interval '1 second' where user_id = $1", [user]);
  await assert.rejects(placeOrder(user, fresh.confirmationId), { code: "BAD_CONFIRMATION" });

  const good = (await previewOrder(user)).confirmationId;
  const results = await Promise.allSettled([placeOrder(user, good), placeOrder(user, good)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
});

test("large orders must be confirmed twice", { skip }, async () => {
  const user = await newUser();
  await clearCart(user);
  await addToCart(user, cheap.id, 40);
  const preview = await previewOrder(user);
  assert.ok(preview.needsSecondConfirmation);
  await assert.rejects(placeOrder(user, preview.confirmationId), { code: "RECONFIRM_REQUIRED" });
  const order = await placeOrder(user, preview.confirmationId, preview.cart.total);
  assert.equal(order.status, "PLACED");
});
