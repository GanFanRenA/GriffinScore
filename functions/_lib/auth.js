// Identity helpers for Pages Functions.
//
// Authentication (who you are) is delegated to Cloudflare Access, which injects
// the verified user email as the `Cf-Access-Authenticated-User-Email` header.
// This module only *reads* that identity — it never implements a login flow.

export const ROLE_ADMIN = "admin";
export const ROLE_WORKER = "worker";
export const ROLES = Object.freeze([ROLE_ADMIN, ROLE_WORKER]);

// Emails are case-insensitive; normalize once so lookups and storage agree.
export function normalizeEmail(raw) {
  const value = String(raw == null ? "" : raw).trim().toLowerCase();
  return value && value.includes("@") ? value : null;
}

// Host names that can only appear during local `wrangler pages dev`. We only
// allow the DEV_EMAIL fallback on these hosts so a stray DEV_EMAIL in
// production can never become an auth bypass.
function isLocalHost(request) {
  const host = String(request.headers.get("host") || "");
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
}

// Return the authenticated user's normalized email, or null when unknown.
export function getRequestEmail(request, env) {
  const fromHeader = normalizeEmail(request.headers.get("cf-access-authenticated-user-email"));
  if (fromHeader) return fromHeader;

  // Local dev has no Cloudflare Access in front of it; allow an explicit
  // DEV_EMAIL override (localhost only) so `wrangler pages dev` stays usable.
  if (isLocalHost(request) && env && env.DEV_EMAIL) {
    return normalizeEmail(env.DEV_EMAIL);
  }

  return null;
}
