// /api/me — tells the frontend who is logged in and what role they have.
// The role is resolved (and gated) by the root _middleware.js.

export async function onRequestGet(context) {
  const data = context.data || {};
  if (!data.role) {
    return Response.json({ email: null, role: null }, { status: 401 });
  }
  return Response.json({ email: data.email || null, role: data.role });
}
