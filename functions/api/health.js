// /api/health — quick connectivity probe for the deployment checklist.

import { withCollection, describeError } from "../_lib/mongo.js";

export async function onRequestGet(context) {
  try {
    return await withCollection(context.env, async (coll) => {
      const doc = await coll.findOne({ _id: "global" });
      return Response.json({ ok: true, database: "connected", hasState: Boolean(doc) });
    });
  } catch (err) {
    console.error("health check failed:", err);
    return Response.json({ ok: false, error: describeError(err) }, { status: 500 });
  }
}
