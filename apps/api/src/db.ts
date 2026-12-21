import pg from "pg";

// One shared connection pool for the whole server.
// "verify-full" is what pg already does for "require"; naming it silences a warning.
const url = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
export const pool = url
  ? new pg.Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 10_000 })
  : null;

// Without this, a dropped idle connection (Neon sleeps) would crash the server.
pool?.on("error", (err) => console.error("Database pool error:", err.message));

export function db(): pg.Pool {
  if (!pool) throw new Error("DATABASE_URL is not set");
  return pool;
}

export type DbStatus = "connected" | "not_configured" | "unreachable";

export async function dbStatus(): Promise<DbStatus> {
  if (!pool) return "not_configured";
  try {
    await pool.query("select 1");
    return "connected";
  } catch (err) {
    console.error("Database check failed:", (err as Error).message);
    return "unreachable";
  }
}
