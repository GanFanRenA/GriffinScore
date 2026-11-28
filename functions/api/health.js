// /api/health — quick connectivity probe for the deployment checklist.

import { withDb, describeError } from "../_lib/db.js";

export async function onRequestGet(context) {
  try {
    return await withDb(context.env, async (db) => {
      const row = await db.prepare("SELECT rev FROM state WHERE id = 'global'").first();
      return Response.json({ ok: true, database: "connected", hasState: Boolean(row) });
    });
  } catch (err) {
    console.error("health check failed:", err);
    return Response.json({ ok: false, error: describeError(err) }, { status: 500 });
  }
}
