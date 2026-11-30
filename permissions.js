/* permissions.js — client-side role/capability matrix.
 *
 * Single source of truth for "what can this role do in the UI". Server-side
 * enforcement is separate (functions/_middleware.js + /api handlers); this file
 * only decides which controls to show/hide. Adding a third role later means
 * editing only the CAPABILITIES map, not touching script.js.
 */
(function (global) {
  "use strict";

  const ROLES = Object.freeze({ ADMIN: "admin", WORKER: "worker" });

  const CAPABILITIES = Object.freeze({
    [ROLES.ADMIN]: Object.freeze({ view: true, edit: true, manageUsers: true, export: true }),
    [ROLES.WORKER]: Object.freeze({ view: true, edit: false, manageUsers: false, export: true }),
  });

  function can(role, capability) {
    const caps = CAPABILITIES[role];
    return Boolean(caps && caps[capability]);
  }

  global.Permissions = {
    ROLES,
    can,
    canEdit: (role) => can(role, "edit"),
    canManageUsers: (role) => can(role, "manageUsers"),
    canExport: (role) => can(role, "export"),
    canView: (role) => can(role, "view"),
  };
})(typeof window !== "undefined" ? window : globalThis);
