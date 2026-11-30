// Shared D1 (Cloudflare SQLite) access for Pages Functions.
// The whole scoreboard lives in one row of one table; the client owns the
// JSON schema, the server just stores/returns it with an optimistic lock.
// User roles (admin / worker) live in a separate `users` table.

const STATE_ID = "global";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS state (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  email TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

// Ensure both tables exist without changing any existing data.
export async function ensureSchema(db) {
  await db.prepare(SCHEMA).run();
}

export async function withDb(env, fn) {
  const db = env && env.DB;
  if (!db) {
    throw new Error("D1 binding 'DB' is not configured");
  }
  await ensureSchema(db);
  return await fn(db);
}

export function describeError(err) {
  if (!err) return "unknown error";
  return err.message || String(err);
}
