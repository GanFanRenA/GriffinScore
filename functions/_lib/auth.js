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

// Decode a base64url string to UTF-8 (used to read the Access JWT payload).
function base64UrlDecode(input) {
  const base64 = String(input).replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

// Cloudflare Access may not forward `Cf-Access-Authenticated-User-Email` to the
// origin in every setup, but it always sends `Cf-Access-Jwt-Assertion`. Extract
// the email from that JWT's payload as a fallback (signature is already
// verified by Access at the edge; we only read the identity it asserts).
function emailFromAccessJwt(request) {
  const assertion = request.headers.get("cf-access-jwt-assertion");
  if (!assertion) return null;

  const parts = String(assertion).split(".");
  if (parts.length < 2) return null;

  try {
    const payload = JSON.parse(base64UrlDecode(parts[1]));
    const candidates = [
      payload && payload.email,
      payload && payload.custom && payload.custom.email,
      payload && payload.sub, // email-OTP login may use the email as `sub`
    ];
    for (const candidate of candidates) {
      const email = normalizeEmail(candidate);
      if (email) return email;
    }
    return null;
  } catch {
    return null;
  }
}

// Host names that can only appear during local `wrangler pages dev`. We only
// allow the DEV_EMAIL fallback on these hosts so a stray DEV_EMAIL in
// production can never become an auth bypass.
function isLocalHost(request) {
  const host = String(request.headers.get("host") || "");
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
}

// Return the authenticated user's normalized email, or null when unknown.
// Tries, in order: the email header, the Access JWT assertion, then the
// local-only DEV_EMAIL override.
export function getRequestEmail(request, env) {
  const fromHeader = normalizeEmail(request.headers.get("cf-access-authenticated-user-email"));
  if (fromHeader) return fromHeader;

  const fromJwt = emailFromAccessJwt(request);
  if (fromJwt) return fromJwt;

  // Local dev has no Cloudflare Access in front of it; allow an explicit
  // DEV_EMAIL override (localhost only) so `wrangler pages dev` stays usable.
  if (isLocalHost(request) && env && env.DEV_EMAIL) {
    return normalizeEmail(env.DEV_EMAIL);
  }

  return null;
}
