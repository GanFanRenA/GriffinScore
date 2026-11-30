// /api/state — the whole scoreboard is stored as a single shared row.
// The server treats the payload as opaque JSON (the client owns the schema)
// and uses `rev` for optimistic concurrency so two admins don't silently
// overwrite each other.

import { withDb, describeError } from "../_lib/db.js";
import { ROLE_ADMIN, ROLE_WORKER } from "../_lib/auth.js";

const STATE_ID = "global";
const MAX_BYTES = 5 * 1024 * 1024;

// The root _middleware.js resolves the caller's role; these guards are the
// hard enforcement (never trust the client) — read is open to admin+worker,
// write is admin-only.
function roleOf(context) {
  return context.data && context.data.role;
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

export async function onRequestGet(context) {
  const role = roleOf(context);
  if (role !== ROLE_ADMIN && role !== ROLE_WORKER) {
    return Response.json({ error: "forbidden" }, { status: 403 });
  }
  try {
    return await withDb(context.env, async (db) => {
      const row = await db
        .prepare("SELECT rev, data FROM state WHERE id = ?")
        .bind(STATE_ID)
        .first();
      if (!row) {
        return Response.json({ rev: 0, data: {} });
      }
      return Response.json({ rev: row.rev, data: safeParse(row.data) });
    });
  } catch (err) {
    console.error("GET /api/state failed:", err);
    return Response.json({ error: describeError(err) }, { status: 500 });
  }
}

export async function onRequestPost(context) {
  if (roleOf(context) !== ROLE_ADMIN) {
    return Response.json({ error: "forbidden" }, { status: 403 });
  }

  let body;
  try {
    body = await context.request.json();
  } catch {
    return Response.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const data = body && typeof body.data === "object" && body.data !== null ? body.data : null;
  if (data === null) {
    return Response.json({ error: "missing data" }, { status: 400 });
  }

  const dataJson = JSON.stringify(data);
  if (dataJson.length > MAX_BYTES) {
    return Response.json({ error: "payload too large" }, { status: 413 });
  }

  const expectedRev = Number.isInteger(body.rev) && body.rev >= 0 ? body.rev : 0;
  const nextRev = expectedRev + 1;
  const now = new Date().toISOString();

  try {
    return await withDb(context.env, async (db) => {
      const upd = await db
        .prepare("UPDATE state SET data = ?, rev = ?, updated_at = ? WHERE id = ? AND rev = ?")
        .bind(dataJson, nextRev, now, STATE_ID, expectedRev)
        .run();

      if (upd && upd.meta && upd.meta.changes === 1) {
        return Response.json({ rev: nextRev });
      }

      const existing = await db
        .prepare("SELECT rev, data FROM state WHERE id = ?")
        .bind(STATE_ID)
        .first();

      if (!existing) {
        await db
          .prepare("INSERT INTO state (id, rev, data, updated_at) VALUES (?, 1, ?, ?)")
          .bind(STATE_ID, dataJson, now)
          .run();
        return Response.json({ rev: 1 });
      }

      return Response.json(
        { rev: existing.rev, data: safeParse(existing.data), error: "conflict" },
        { status: 409 }
      );
    });
  } catch (err) {
    console.error("POST /api/state failed:", err);
    return Response.json({ error: describeError(err) }, { status: 500 });
  }
}
