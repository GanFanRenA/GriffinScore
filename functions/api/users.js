// /api/users — admin-only management of the `users` role table.
//
//   GET    /api/users            list users
//   POST   /api/users            upsert a user  { email, role }
//   DELETE /api/users?email=...  remove a user
//
// The root _middleware.js guarantees only authenticated users reach here;
// these handlers additionally require the admin role.

import { withDb, describeError } from "../_lib/db.js";
import { ROLE_ADMIN, ROLES, normalizeEmail } from "../_lib/auth.js";
import { listUsers, upsertUser, deleteUser, getRole, countAdmins } from "../_lib/users.js";

function isAdmin(context) {
  return context.data && context.data.role === ROLE_ADMIN;
}

function forbidden() {
  return Response.json({ error: "forbidden" }, { status: 403 });
}

// Prevent locking everyone out: never demote or remove the last remaining admin.
async function guardLastAdmin(db, email, targetRole) {
  if (targetRole === ROLE_ADMIN) return null; // adding/promoting is always fine
  const current = await getRole(db, email);
  if (current !== ROLE_ADMIN) return null; // not touching an admin
  const admins = await countAdmins(db);
  if (admins <= 1) {
    return Response.json({ error: "cannot remove the last admin" }, { status: 409 });
  }
  return null;
}

export async function onRequestGet(context) {
  if (!isAdmin(context)) return forbidden();
  try {
    return await withDb(context.env, async (db) => Response.json(await listUsers(db)));
  } catch (err) {
    console.error("GET /api/users failed:", err);
    return Response.json({ error: describeError(err) }, { status: 500 });
  }
}

export async function onRequestPost(context) {
  if (!isAdmin(context)) return forbidden();

  let body;
  try {
    body = await context.request.json();
  } catch {
    return Response.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const email = normalizeEmail(body && body.email);
  const role = body && body.role;
  if (!email) return Response.json({ error: "invalid email" }, { status: 400 });
  if (!ROLES.includes(role)) return Response.json({ error: "invalid role" }, { status: 400 });

  try {
    return await withDb(context.env, async (db) => {
      const guard = await guardLastAdmin(db, email, role);
      if (guard) return guard;
      await upsertUser(db, email, role);
      return Response.json(await listUsers(db));
    });
  } catch (err) {
    console.error("POST /api/users failed:", err);
    return Response.json({ error: describeError(err) }, { status: 500 });
  }
}

export async function onRequestDelete(context) {
  if (!isAdmin(context)) return forbidden();

  const email = normalizeEmail(new URL(context.request.url).searchParams.get("email"));
  if (!email) return Response.json({ error: "invalid email" }, { status: 400 });

  try {
    return await withDb(context.env, async (db) => {
      const guard = await guardLastAdmin(db, email, ROLE_WORKER); // targetRole !== admin => guard runs
      if (guard) return guard;
      await deleteUser(db, email);
      return Response.json(await listUsers(db));
    });
  } catch (err) {
    console.error("DELETE /api/users failed:", err);
    return Response.json({ error: describeError(err) }, { status: 500 });
  }
}
