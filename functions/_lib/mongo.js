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
    serverSelectionTimeoutMS: 15000,
    connectTimeoutMS: 8000,
    // TEMPORARY DIAGNOSTIC: skip TLS cert verification to test whether
    // workerd's node:tls verification step is what stalls the handshake.
    tlsAllowInvalidCertificates: true,
    tlsAllowInvalidHostnames: true,
  });

  try {
    await client.connect();
    return await fn(client.db(dbName).collection("state"));
  } finally {
    await client.close().catch(() => {});
  }
}

/**
 * Flatten a MongoDB error into one readable string, including the per-server
 * errors held on the topology description (ECONNREFUSED, ENOTFOUND, TLS
 * handshake failures, etc.) so connection problems are actually diagnosable.
 */
export function describeError(err) {
  if (!err) return "unknown error";
  const parts = [];
  if (err.name) parts.push(err.name);
  if (err.message) parts.push(err.message);
  if (err.code) parts.push("code=" + err.code);

  const reason = err.reason || err.cause;
  if (reason && reason.servers) {
    const servers = reason.servers;
    const entries =
      typeof servers.entries === "function"
        ? Array.from(servers.entries())
        : Object.entries(servers);
    for (const [address, server] of entries) {
      const desc = server && server.description ? server.description : server;
      if (!desc) continue;
      if (desc.error && desc.error.message) {
        parts.push(address + " -> " + desc.error.message);
      } else if (desc.error) {
        parts.push(address + " -> " + String(desc.error));
      } else {
        parts.push(address + " -> type=" + (desc.type || "unknown"));
      }
    }
  } else if (reason && reason.message) {
    parts.push("reason: " + reason.message);
  }

  return parts.join(" | ");
}
