import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/app.ts";
import { hashPassword, verifyPassword } from "../src/auth/crypto.ts";
import { pool } from "../src/db.ts";
import { normaliseAllergens } from "../src/profile.ts";

test("passwords are salted and verified", async () => {
  const hash = await hashPassword("correct horse");
  assert.notEqual(hash, await hashPassword("correct horse"));
  assert.ok(await verifyPassword("correct horse", hash));
  assert.ok(!(await verifyPassword("wrong horse", hash)));
});

test("allergen spellings are normalised, vague ones stay safe", () => {
  assert.deepEqual(normaliseAllergens(["Peanuts", "tree nut", "milk"]), ["peanut", "tree_nut", "dairy"]);
  assert.deepEqual(normaliseAllergens(["nuts"]), ["tree_nut", "peanut"]);
});

test("signup, login, eval token and per-user isolation", { skip: !pool }, async () => {
  const server = createApp().listen(0);
  const base = `http://localhost:${(server.address() as AddressInfo).port}/api`;
  const call = async (path: string, body?: unknown, token?: string) => {
    const res = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as any };
  };

  const email = `test-${randomUUID()}@example.com`;
  const tokens: string[] = [];
  try {
    const account = { email, password: "password123", profile: { diet: "veg", city: "bangalore" } };
    const signup = await call("/auth/signup", account);
    assert.equal(signup.status, 201);
    assert.equal((await call("/auth/signup", account)).status, 409);
    assert.equal((await call("/auth/login", { email, password: "nope-nope" })).status, 401);
    assert.equal((await call("/auth/login", { email, password: "password123" })).status, 200);

    const other = await call("/eval/token", { diet: "jain", allergens: ["gluten"], city: "Delhi", budget: 700 });
    tokens.push(signup.body.token, other.body.token);

    const mine = await call("/me", undefined, signup.body.token);
    const theirs = await call("/me", undefined, other.body.token);
    assert.equal(mine.body.city, "Bengaluru");
    assert.equal(mine.body.budget, 500);
    assert.equal(theirs.body.diet, "jain");
    assert.equal((await call("/me", undefined, "made-up-token")).status, 401);
    assert.equal((await call("/eval/token", { diet: "keto", city: "Delhi" })).status, 400);
  } finally {
    const { hashToken } = await import("../src/auth/crypto.ts");
    await pool!.query(
      "delete from users where id in (select user_id from auth_tokens where token_hash = any($1)) or email = $2",
      [tokens.map(hashToken), email],
    );
    server.close();
  }
});

after(async () => { await pool?.end(); });
