import type pg from "pg";
import { db } from "../db.ts";
import { CITY_CENTRES, type ProfileInput } from "../profile.ts";
import { hashToken, newToken } from "./crypto.ts";

const TOKEN_DAYS = 30;

export async function saveProfile(client: pg.Pool | pg.PoolClient, userId: string, p: ProfileInput) {
  const [lat, lng] = CITY_CENTRES[p.city];
  await client.query(
    `insert into profiles (user_id, diet, allergens, city, address, lat, lng, budget)
     values ($1,$2,$3,$4,$5,$6,$7,$8)
     on conflict (user_id) do update set
       (diet, allergens, city, address, lat, lng, budget) =
       (excluded.diet, excluded.allergens, excluded.city, excluded.address, excluded.lat, excluded.lng, excluded.budget)`,
    [userId, p.diet, p.allergens, p.city, p.address ?? `${p.city} city centre`, p.lat ?? lat, p.lng ?? lng, p.budget],
  );
}

/** Creates the user and profile together: either both exist or neither does. */
export async function createUser(email: string, passwordHash: string | null, profile: ProfileInput) {
  const client = await db().connect();
  try {
    await client.query("begin");
    const { rows } = await client.query<{ id: string }>(
      "insert into users (email, password_hash) values ($1,$2) returning id",
      [email, passwordHash],
    );
    const userId = rows[0]!.id;
    await saveProfile(client, userId, profile);
    await client.query("commit");
    return userId;
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
}

export async function issueToken(userId: string): Promise<string> {
  const token = newToken();
  await db().query(
    "insert into auth_tokens (token_hash, user_id, expires_at) values ($1,$2, now() + make_interval(days => $3))",
    [hashToken(token), userId, TOKEN_DAYS],
  );
  return token;
}

/** The one place a bearer token becomes a user. The web API and MCP server both use it. */
export async function userIdFromToken(token: string): Promise<string | null> {
  const { rows } = await db().query<{ user_id: string }>(
    "select user_id from auth_tokens where token_hash = $1 and expires_at > now()",
    [hashToken(token)],
  );
  return rows[0]?.user_id ?? null;
}
