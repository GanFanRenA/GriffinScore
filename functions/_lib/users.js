// User-role storage for Pages Functions.
//
// Roles live in the D1 `users` table (email -> 'admin' | 'worker'). The table
// is the single source of truth for authorization. Cloudflare Access is only
// the "front door" (who may log in); this table decides what each user may do.

import { ROLE_ADMIN, ROLE_WORKER, normalizeEmail } from "./auth.js";

function splitEmails(value) {
  return String(value == null ? "" : value)
    .split(",")
    .map(normalizeEmail)
    .filter(Boolean);
}

// Lazily seed the users table from the ADMIN_EMAILS / WORKER_EMAILS env vars.
// Returns the role for `email` if it is part of the seed lists, else null.
// Idempotent (INSERT OR IGNORE), so the first person to log in bootstraps the
// table without a separate migration step.
async function seedFromEnv(env, db, email) {
  const admins = splitEmails(env && env.ADMIN_EMAILS);
  const workers = splitEmails(env && env.WORKER_EMAILS);

  let role = null;
  if (admins.includes(email)) role = ROLE_ADMIN;
  else if (workers.includes(email)) role = ROLE_WORKER;
  if (!role) return null;

  const now = new Date().toISOString();
  await db
    .prepare("INSERT OR IGNORE INTO users (email, role, created_at, updated_at) VALUES (?, ?, ?, ?)")
    .bind(email, role, now, now)
    .run();
  return role;
}

// Resolve an email to its role, consulting the users table first and falling
// back to the env-var seed lists (which also inserts the row).
export async function resolveRole(env, db, email) {
  if (!email) return null;

  const row = await db.prepare("SELECT role FROM users WHERE email = ?").bind(email).first();
  if (row) return row.role;

  return await seedFromEnv(env, db, email);
}

export async function listUsers(db) {
  const result = await db
    .prepare("SELECT email, role, created_at, updated_at FROM users ORDER BY email ASC")
    .all();
  return (result && result.results) || [];
}

export async function upsertUser(db, email, role) {
  const now = new Date().toISOString();
  await db
    .prepare(
      "INSERT INTO users (email, role, created_at, updated_at) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT(email) DO UPDATE SET role = excluded.role, updated_at = excluded.updated_at"
    )
    .bind(email, role, now, now)
    .run();
}

export async function deleteUser(db, email) {
  await db.prepare("DELETE FROM users WHERE email = ?").bind(email).run();
}

export async function getRole(db, email) {
  const row = await db.prepare("SELECT role FROM users WHERE email = ?").bind(email).first();
  return row ? row.role : null;
}

export async function countAdmins(db) {
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM users WHERE role = ?")
    .bind(ROLE_ADMIN)
    .first();
  return row && row.n ? Number(row.n) : 0;
}
