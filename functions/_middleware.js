// Root middleware: runs before every request, including static files.
//
// Cloudflare Access already blocks people who are not allowed to log in; this
// middleware is the app's own authorization layer (defense in depth):
//   - admin / worker emails (from the D1 `users` table) are let through,
//     with their role exposed to downstream handlers via context.data;
//   - anyone else receives 403 and never sees the site.
//
// Static assets (CSS/JS) are skipped so we don't pay a DB round-trip per file;
// only the HTML document and /api/* routes are gated.

import { getRequestEmail } from "./_lib/auth.js";
import { resolveRole } from "./_lib/users.js";
import { ensureSchema } from "./_lib/db.js";

function denyHtml(detail) {
  const safe = String(detail || "").replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c]));
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>无权访问</title>
  <style>
    body { margin:0; min-height:100vh; display:grid; place-items:center; font-family:system-ui, sans-serif; background:#f4f6f8; color:#1f2937; }
    .box { text-align:center; padding:32px; max-width:560px; }
    h1 { font-size:2rem; margin:0 0 8px; }
    p { color:#6b7280; line-height:1.6; }
    .detail { margin-top:16px; padding:10px 14px; background:#fff; border:1px solid #e5e7eb; border-radius:8px; font-size:0.85rem; color:#374151; }
  </style>
</head>
<body>
  <div class="box">
    <h1>无权访问</h1>
    <p>你的账号没有访问此网站的权限。如需开通，请联系管理员。</p>
    <div class="detail">${safe}</div>
  </div>
</body>
</html>`;
}

function isProtectedPath(path) {
  return path === "/" || path === "/index.html" || path.startsWith("/api/");
}

export async function onRequest(context) {
  const url = new URL(context.request.url);
  if (!isProtectedPath(url.pathname)) {
    return context.next();
  }

  const isApi = url.pathname.startsWith("/api/");
  const email = getRequestEmail(context.request, context.env);

  if (!email) {
    return isApi
      ? Response.json({ error: "forbidden", detail: "no identity header" }, { status: 403 })
      : new Response(
          denyHtml("未检测到登录身份（邮箱）。请确认域名已接入 Cloudflare Access 并重新登录。"),
          { status: 403, headers: { "content-type": "text/html; charset=utf-8" } }
        );
  }

  let role;
  try {
    const db = context.env && context.env.DB;
    if (!db) throw new Error("D1 binding 'DB' is not configured");
    await ensureSchema(db);
    role = await resolveRole(context.env, db, email);
  } catch (err) {
    console.error("auth middleware failed:", err);
    return isApi
      ? Response.json({ error: "auth failed" }, { status: 500 })
      : new Response("Internal Server Error", { status: 500 });
  }

  if (!role) {
    return isApi
      ? Response.json({ error: "forbidden", detail: "email not in roles", email }, { status: 403 })
      : new Response(
          denyHtml("已识别邮箱：" + email + "，但未匹配到 Admin / Worker 角色。请检查 ADMIN_EMAILS / WORKER_EMAILS 环境变量或「Manage Users」名单。"),
          { status: 403, headers: { "content-type": "text/html; charset=utf-8" } }
        );
  }

  context.data = context.data || {};
  context.data.email = email;
  context.data.role = role;
  return context.next();
}
