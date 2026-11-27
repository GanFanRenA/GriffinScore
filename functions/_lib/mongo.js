// Shared MongoDB access for Pages Functions.
// Keeps connection handling in one place so route handlers stay focused.

import { MongoClient } from "mongodb";

const DEFAULT_DB = "griffin_score";

/**
 * Opens a connection, hands the `state` collection to `fn`, and always closes
 * the connection afterwards (plain Workers cannot reuse I/O across requests).
 */
export async function withCollection(env, fn) {
  const uri = env && env.MONGODB_URI;
  if (!uri) {
    throw new Error("MONGODB_URI is not configured");
  }
  const dbName = (env && env.MONGODB_DB) || DEFAULT_DB;

  const client = new MongoClient(uri, {
    serverSelectionTimeoutMS: 8000,
    connectTimeoutMS: 10000,
  });

  try {
    await client.connect();
    return await fn(client.db(dbName).collection("state"));
  } finally {
    await client.close().catch(() => {});
  }
}
