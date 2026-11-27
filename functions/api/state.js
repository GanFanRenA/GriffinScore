// /api/state — the whole scoreboard is stored as a single shared document.
// The server treats the payload as opaque JSON (the client owns the schema)
// and uses `rev` for optimistic concurrency so two admins don't silently
// overwrite each other.

import { withCollection } from "../_lib/mongo.js";

const MAX_BYTES = 5 * 1024 * 1024;

export async function onRequestGet(context) {
  try {
    return await withCollection(context.env, async (coll) => {
      const doc = await coll.findOne({ _id: "global" });
      if (!doc) {
        return Response.json({ rev: 0, data: {} });
      }
      return Response.json({ rev: doc.rev || 0, data: doc.data || {} });
    });
  } catch (err) {
    console.error("GET /api/state failed:", err);
    const message = err && err.message ? err.message : "database error";
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function onRequestPost(context) {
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
  if (JSON.stringify(data).length > MAX_BYTES) {
    return Response.json({ error: "payload too large" }, { status: 413 });
  }

  const expectedRev = Number.isInteger(body.rev) && body.rev >= 0 ? body.rev : 0;
  const nextRev = expectedRev + 1;

  try {
    return await withCollection(context.env, async (coll) => {
      const updated = await coll.findOneAndUpdate(
        { _id: "global", rev: expectedRev },
        { $set: { data, rev: nextRev, updatedAt: new Date() } },
        { returnDocument: "after" }
      );

      if (updated) {
        return Response.json({ rev: updated.rev });
      }

      const existing = await coll.findOne({ _id: "global" });
      if (!existing) {
        // First ever write: create the document.
        await coll.updateOne(
          { _id: "global" },
          { $setOnInsert: { data, rev: 1, createdAt: new Date(), updatedAt: new Date() } },
          { upsert: true }
        );
        const created = await coll.findOne({ _id: "global" });
        return Response.json({ rev: created ? created.rev : 1 });
      }

      // Optimistic-lock conflict: someone else saved after our last read.
      return Response.json(
        { rev: existing.rev, data: existing.data || {}, error: "conflict" },
        { status: 409 }
      );
    });
  } catch (err) {
    console.error("POST /api/state failed:", err);
    const message = err && err.message ? err.message : "database error";
    return Response.json({ error: message }, { status: 500 });
  }
}
