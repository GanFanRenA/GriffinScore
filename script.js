"use strict";

const GLOBAL_KEY = "__baseRankScores"; // base rows' place-points (shared across weeks)
const CATALOG_KEY = "__activities"; // shared activity definitions (name + rank scores)
const RANK_COUNT = 4; // 1st, 2nd, 3rd, 4th place
const OVERVIEW_VALUE = "__overview__";
const PLACE_LABELS = ["", "1st", "2nd", "3rd", "4th"];
const BASE_ROWS = [
  { id: "base-community", name: "Community Service" },
  { id: "base-pink", name: "Pink slip issue" },
];

const weekSelect = document.getElementById("weekSelect");
const newWeekBtn = document.getElementById("newWeekBtn");
const addActivityBtn = document.getElementById("addActivityBtn");
const createNewBtn = document.getElementById("createNewBtn");
const scoreBody = document.getElementById("scoreBody");

const rowMenu = document.getElementById("contextMenu");
const editRowBtn = document.getElementById("editRowBtn");
const deleteRowBtn = document.getElementById("deleteRowBtn");

const rankMenu = document.getElementById("rankMenu");

const editDialog = document.getElementById("editDialog");
const editDialogSub = document.getElementById("editDialogSub");
const editForm = document.getElementById("editForm");
const editCancelBtn = document.getElementById("editCancel");
const rankInputs = [1, 2, 3, 4].map((n) => document.getElementById("rank" + n));

const createDialog = document.getElementById("createDialog");
const createForm = document.getElementById("createForm");
const createNameInput = document.getElementById("createName");
const createRankInputs = [1, 2, 3, 4].map((n) => document.getElementById("createRank" + n));
const createCancelBtn = document.getElementById("createCancel");

const addDialog = document.getElementById("addDialog");
const addSearchInput = document.getElementById("addSearch");
const addList = document.getElementById("addList");
const addCancelBtn = document.getElementById("addCancel");

const manageBtn = document.getElementById("manageBtn");
const manageDialog = document.getElementById("manageDialog");
const manageSearchInput = document.getElementById("manageSearch");
const manageList = document.getElementById("manageList");
const manageCancelBtn = document.getElementById("manageCancel");

const exportBtn = document.getElementById("exportBtn");
const exportToast = document.getElementById("exportToast");

const manageMenu = document.getElementById("manageMenu");
const manageEditBtn = document.getElementById("manageEditBtn");
const manageDeleteBtn = document.getElementById("manageDeleteBtn");

const editActivityDialog = document.getElementById("editActivityDialog");
const editActivityForm = document.getElementById("editActivityForm");
const editActivityNameInput = document.getElementById("editActivityName");
const editActivityRankInputs = [1, 2, 3, 4].map((n) => document.getElementById("editActivityRank" + n));
const editActivityCancelBtn = document.getElementById("editActivityCancel");

const hintText = document.getElementById("hintText");

const roleBadge = document.getElementById("roleBadge");
const manageUsersBtn = document.getElementById("manageUsersBtn");
const manageUsersDialog = document.getElementById("manageUsersDialog");
const addUserForm = document.getElementById("addUserForm");
const addUserEmail = document.getElementById("addUserEmail");
const addUserRole = document.getElementById("addUserRole");
const usersList = document.getElementById("usersList");
const manageUsersCancel = document.getElementById("manageUsersCancel");

// House columns = thead headers minus the corner cell.
const numCols = document.querySelectorAll("thead th").length - 1;

let all = {};
let stateRev = 0;
let dirty = false;
let currentWeek = null;
let rowMenuTarget = null;
let rankMenuTarget = null;
let editTarget = null;
let manageMenuTarget = null;
let editActivityTarget = null;
let currentUser = null; // { email, role } from /api/me

/* ---------- persistence (server-backed via /api/state) ---------- */

const API_STATE_URL = "/api/state";
const POLL_INTERVAL_MS = 3000;

function setSyncStatus(state) {
  const el = document.getElementById("syncStatus");
  if (!el) return;
  el.classList.remove("saving", "offline");
  if (state === "saving") {
    el.classList.add("saving");
    el.textContent = "保存中…";
  } else if (state === "offline") {
    el.classList.add("offline");
    el.textContent = "未连接";
  } else {
    el.textContent = "已保存";
  }
}

async function fetchRemoteState() {
  const res = await fetch(API_STATE_URL, { cache: "no-store" });
  if (!res.ok) {
    let detail = "fetch state failed: " + res.status;
    try {
      const body = await res.json();
      if (body && body.error) detail = body.error;
    } catch {}
    throw new Error(detail);
  }
  return res.json();
}

// Debounced push of the whole state. Optimistic concurrency via `stateRev`.
function saveAll() {
  dirty = true;
  setSyncStatus("saving");
  clearTimeout(saveAll._timer);
  saveAll._timer = setTimeout(pushState, 300);
}

async function pushState() {
  const rev = stateRev;
  let res;
  try {
    res = await fetch(API_STATE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rev, data: all }),
    });
  } catch (err) {
    console.error("pushState failed:", err);
    dirty = true;
    setSyncStatus("offline");
    return;
  }

  if (res.ok) {
    const body = await res.json().catch(() => ({}));
    stateRev = typeof body.rev === "number" ? body.rev : stateRev + 1;
    dirty = false;
    setSyncStatus("saved");
    return;
  }

  if (res.status === 409) {
    const body = await res.json().catch(() => ({}));
    stateRev = typeof body.rev === "number" ? body.rev : stateRev + 1;
    all = body.data && typeof body.data === "object" ? body.data : all;
    dirty = false;
    hideMenus();
    render();
    setSyncStatus("saved");
    showToast("数据已在其他设备更新，已刷新；刚才的修改可能未保存，请重试。");
    return;
  }

  dirty = true;
  setSyncStatus("offline");
  let detail = "保存失败";
  try {
    const body = await res.json().catch(() => ({}));
    if (body && body.error) detail = body.error;
  } catch {}
  showToast(detail + "，请检查网络后重试。");
}

function isAnyDialogOpen() {
  return (
    !editDialog.hidden ||
    !createDialog.hidden ||
    !addDialog.hidden ||
    !manageDialog.hidden ||
    !editActivityDialog.hidden ||
    !manageUsersDialog.hidden
  );
}

async function pollRemoteState() {
  if (dirty || isAnyDialogOpen()) return;
  let body;
  try {
    body = await fetchRemoteState();
  } catch (err) {
    return; // transient network issue — retry on the next tick
  }
  if (typeof body.rev !== "number" || body.rev === stateRev) return;
  stateRev = body.rev;
  all = body.data && typeof body.data === "object" ? body.data : all;
  hideMenus();
  render();
}

function startPolling() {
  setInterval(pollRemoteState, POLL_INTERVAL_MS);
}

/* ---------- role & permissions (client-side UI gating) ---------- */

function canEdit() {
  return Permissions.canEdit(currentUser && currentUser.role);
}

function renderRoleBadge() {
  if (!roleBadge) return;
  roleBadge.classList.remove("role-badge--anonymous", "role-badge--admin", "role-badge--worker");
  if (!currentUser || !currentUser.email || !currentUser.role) {
    roleBadge.textContent = "未登录";
    roleBadge.classList.add("role-badge--anonymous");
    return;
  }
  const isAdmin = currentUser.role === Permissions.ROLES.ADMIN;
  roleBadge.textContent = (isAdmin ? "Admin · " : "Worker · ") + currentUser.email;
  roleBadge.classList.add(isAdmin ? "role-badge--admin" : "role-badge--worker");
}

// Show/hide controls based on role AND the current view (overview vs week).
function refreshControls() {
  const edit = canEdit();
  const manageUsers = Permissions.canManageUsers(currentUser && currentUser.role);
  newWeekBtn.hidden = !edit;
  manageBtn.hidden = !edit;
  manageUsersBtn.hidden = !manageUsers;
  createNewBtn.hidden = !edit || currentWeek == null;
  addActivityBtn.hidden = !edit || currentWeek == null;
}

async function loadCurrentUser() {
  try {
    const res = await fetch("/api/me", { cache: "no-store" });
    currentUser = res.ok ? await res.json() : null;
  } catch (err) {
    console.error("load /api/me failed:", err);
    currentUser = null;
  }
  renderRoleBadge();
  refreshControls();
}

function getWeeks() {
  return Object.keys(all)
    .map(Number)
    .filter((n) => Number.isInteger(n))
    .sort((a, b) => a - b);
}

// A week counts as "blank" when every cell scores 0 (nothing has been ranked
// or the configured place-points yield no points). Used to tag empty weeks in
// the week picker.
function isWeekBlank(week) {
  const data = normalize(all[week]);
  return data.rows.every((row) => {
    const rankScores = getRankScores(row);
    const placements = normalizePlacements(row.placements);
    return placements.every((placement) => computeScore(rankScores, placement) === 0);
  });
}

// A week is "missing" when it is not blank but at least one score cell still
// has no rank assigned (partially filled).
function hasMissingRank(week) {
  const data = normalize(all[week]);
  return data.rows.some((row) =>
    normalizePlacements(row.placements).some((placement) => placement === null)
  );
}

// Picker suffix for a week: "(Blank)" when empty, "(missing)" when it has
// scores but some cell lacks a rank, and "" when every cell is ranked.
function weekPickerSuffix(week) {
  if (isWeekBlank(week)) return " (Blank)";
  if (hasMissingRank(week)) return " (missing)";
  return "";
}

function normalizeArray(values, length) {
  const out = Array(length).fill(0);
  (values || []).forEach((v, i) => {
    if (i < length) out[i] = v == null ? 0 : Number(v);
  });
  return out;
}

function emptyRankScores() {
  return Array(RANK_COUNT).fill(0);
}

function emptyPlacements() {
  return Array(numCols).fill(null);
}

function normalizePlacements(values) {
  return Array.from({ length: numCols }, (_, i) => {
    const v = values && values[i];
    return v >= 1 && v <= RANK_COUNT ? Number(v) : null;
  });
}

function emptyData() {
  return {
    rows: BASE_ROWS.map((r) => ({ ...r, fixed: true, placements: emptyPlacements() })),
  };
}

function currentData() {
  return all[currentWeek] || emptyData();
}

/* ---------- shared activity catalog ---------- */

function getCatalog() {
  if (!Array.isArray(all[CATALOG_KEY])) all[CATALOG_KEY] = [];
  return all[CATALOG_KEY];
}

function getActivityDef(activityId) {
  return getCatalog().find((a) => a.id === activityId);
}

function newActivityDefId() {
  return "actdef-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
}

function newInstanceId() {
  return "act-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
}

function getRowName(row) {
  if (row.fixed) return row.name;
  const def = getActivityDef(row.activityId);
  return def ? def.name : row.name || "Activity";
}

/* ---------- rank scores (points per place) ---------- */

function getRankScores(row) {
  if (row.fixed) {
    const g = all[GLOBAL_KEY];
    return g && Array.isArray(g[row.id]) ? normalizeArray(g[row.id], RANK_COUNT) : emptyRankScores();
  }
  const def = getActivityDef(row.activityId);
  return def ? normalizeArray(def.rankScores, RANK_COUNT) : emptyRankScores();
}

function setBaseRankScores(baseId, scores) {
  if (!all[GLOBAL_KEY] || typeof all[GLOBAL_KEY] !== "object") all[GLOBAL_KEY] = {};
  all[GLOBAL_KEY][baseId] = normalizeArray(scores, RANK_COUNT);
  saveAll();
}

function setActivityRankScores(activityId, scores) {
  const def = getActivityDef(activityId);
  if (def) {
    def.rankScores = normalizeArray(scores, RANK_COUNT);
    saveAll();
  }
}

function setActivityName(activityId, name) {
  const def = getActivityDef(activityId);
  if (def) {
    def.name = name;
    saveAll();
  }
}

function computeScore(rankScores, placement) {
  if (!placement || placement < 1 || placement > RANK_COUNT) return 0;
  const v = rankScores[placement - 1];
  return v == null ? 0 : Number(v);
}

/* ---------- migration & normalize ---------- */

// Convert legacy activity rows (inline name + rankScores) into catalog references.
function migrateActivities() {
  const catalog = getCatalog();
  const byName = new Map(catalog.map((a) => [a.name, a]));
  let changed = false;

  getWeeks().forEach((week) => {
    const data = all[week];
    if (!data || !Array.isArray(data.rows)) return;
    data.rows.forEach((row) => {
      if (row.fixed || row.activityId) return;
      let entry = byName.get(row.name);
      if (!entry) {
        entry = {
          id: newActivityDefId(),
          name: row.name,
          rankScores: normalizeArray(row.rankScores, RANK_COUNT),
        };
        catalog.push(entry);
        byName.set(entry.name, entry);
      }
      row.activityId = entry.id;
      delete row.name;
      delete row.rankScores;
      changed = true;
    });
  });

  if (changed) saveAll();
}

// Keep built-in (fixed) rows in the canonical BASE_ROWS order while leaving
// activity rows in their stored order below them.
function orderRows(rows) {
  const fixed = rows.filter((r) => r.fixed);
  const activities = rows.filter((r) => !r.fixed);
  const byId = new Map(fixed.map((r) => [r.id, r]));
  const ordered = BASE_ROWS.map((b) => byId.get(b.id)).filter(Boolean);
  fixed.forEach((r) => {
    if (!BASE_ROWS.some((b) => b.id === r.id)) ordered.push(r);
  });
  return ordered.concat(activities);
}

function normalize(data) {
  if (data && Array.isArray(data.rows)) {
    return {
      rows: orderRows(
        data.rows.map((r) =>
          r.fixed
            ? { id: r.id, name: r.name, fixed: true, placements: normalizePlacements(r.placements) }
            : {
                id: r.id,
                activityId: r.activityId,
                fixed: false,
                placements: normalizePlacements(r.placements),
              }
        )
      ),
    };
  }

  if (data && Array.isArray(data.grid)) {
    return { rows: BASE_ROWS.map((r) => ({ ...r, fixed: true, placements: emptyPlacements() })) };
  }

  if (data && Array.isArray(data.pink)) {
    return {
      rows: [
        { ...BASE_ROWS[0], fixed: true, placements: emptyPlacements() },
        { ...BASE_ROWS[1], fixed: true, placements: emptyPlacements() },
      ],
    };
  }

  return emptyData();
}

/* ---------- rendering ---------- */

function renderWeekSelect() {
  const weeks = getWeeks();
  weekSelect.innerHTML = "";

  const overviewOption = document.createElement("option");
  overviewOption.value = OVERVIEW_VALUE;
  overviewOption.textContent = "Overview";
  weekSelect.appendChild(overviewOption);

  weeks.forEach((week) => {
    const option = document.createElement("option");
    option.value = String(week);
    option.textContent = `Week ${week}${weekPickerSuffix(week)}`;
    weekSelect.appendChild(option);
  });

  weekSelect.value = currentWeek == null ? OVERVIEW_VALUE : String(currentWeek);
}

function renderRows() {
  scoreBody.innerHTML = "";
  const rows = currentData().rows;
  const colTotals = Array(numCols).fill(0);

  rows.forEach((row) => {
    const rankScores = getRankScores(row);
    const placements = normalizePlacements(row.placements);
    const name = getRowName(row);

    const tr = document.createElement("tr");
    tr.dataset.rowId = row.id;
    tr.dataset.fixed = String(row.fixed);
    if (!row.fixed) tr.classList.add("activity");

    const th = document.createElement("th");
    th.scope = "row";
    if (row.fixed) {
      th.textContent = name;
    } else {
      const nameInput = document.createElement("input");
      nameInput.type = "text";
      nameInput.className = "row-name";
      nameInput.value = name;
      nameInput.setAttribute("aria-label", "Activity name");
      th.appendChild(nameInput);
    }
    tr.appendChild(th);

    const rowScores = [];
    const rowSpans = [];
    for (let c = 0; c < numCols; c++) {
      const placement = placements[c];
      const score = computeScore(rankScores, placement);
      colTotals[c] += score;
      rowScores.push(score);

      const td = document.createElement("td");
      td.className = "score-cell";
      td.dataset.rowId = row.id;
      td.dataset.col = c;

      const scoreSpan = document.createElement("span");
      scoreSpan.className = "cell-score";
      scoreSpan.textContent = score;
      td.appendChild(scoreSpan);
      rowSpans.push(scoreSpan);

      if (placement) {
        const rankSpan = document.createElement("span");
        rankSpan.className = "cell-rank";
        rankSpan.textContent = PLACE_LABELS[placement];
        rankSpan.title = "Place " + placement;
        td.appendChild(rankSpan);
      }

      tr.appendChild(td);
    }

    rowMaxIndices(rowScores).forEach((i) => {
      rowSpans[i].classList.add("row-max");
    });

    scoreBody.appendChild(tr);
  });

  const totalTr = document.createElement("tr");
  totalTr.className = "total";
  const totalTh = document.createElement("th");
  totalTh.scope = "row";
  totalTh.textContent = "total score";
  totalTr.appendChild(totalTh);
  for (let c = 0; c < numCols; c++) {
    const td = document.createElement("td");
    td.textContent = colTotals[c];
    totalTr.appendChild(td);
  }
  scoreBody.appendChild(totalTr);
}

function renderOverview() {
  scoreBody.innerHTML = "";
  const weeks = getWeeks();
  const sourceTotals = new Map(); // source name -> Array(numCols)
  const sourceWeeks = new Map(); // source name -> Set(week numbers)
  const sourceOrder = [];

  weeks.forEach((week) => {
    const data = normalize(all[week]);
    data.rows.forEach((row) => {
      const rankScores = getRankScores(row);
      const placements = normalizePlacements(row.placements);
      const name = getRowName(row);

      if (!sourceTotals.has(name)) {
        sourceTotals.set(name, Array(numCols).fill(0));
        sourceWeeks.set(name, new Set());
        sourceOrder.push(name);
      }
      sourceWeeks.get(name).add(week);

      const totals = sourceTotals.get(name);
      for (let c = 0; c < numCols; c++) {
        totals[c] += computeScore(rankScores, placements[c]);
      }
    });
  });

  const colTotals = Array(numCols).fill(0);

  sourceOrder.forEach((name) => {
    const tr = document.createElement("tr");
    const th = document.createElement("th");
    th.scope = "row";
    th.textContent = name;

    if (!BASE_ROWS.some((b) => b.name === name)) {
      const sortedWeeks = Array.from(sourceWeeks.get(name)).sort((a, b) => a - b);
      const tag = document.createElement("span");
      tag.className = "week-tag";
      if (sortedWeeks.length <= 2) {
        tag.textContent = sortedWeeks.map((w) => "Week " + w).join(", ");
      } else {
        tag.textContent = "Multiple Week...";
        tag.title = sortedWeeks.map((w) => "Week " + w).join(", ");
      }
      th.appendChild(tag);
    }
    tr.appendChild(th);

    const totals = sourceTotals.get(name);
    const rowTds = [];
    for (let c = 0; c < numCols; c++) {
      const td = document.createElement("td");
      td.textContent = totals[c];
      colTotals[c] += totals[c];
      tr.appendChild(td);
      rowTds.push(td);
    }
    rowMaxIndices(totals).forEach((i) => {
      rowTds[i].classList.add("row-max");
    });
    scoreBody.appendChild(tr);
  });

  const totalTr = document.createElement("tr");
  totalTr.className = "total";
  const totalTh = document.createElement("th");
  totalTh.scope = "row";
  totalTh.textContent = "total score";
  totalTr.appendChild(totalTh);
  for (let c = 0; c < numCols; c++) {
    const td = document.createElement("td");
    td.textContent = colTotals[c];
    totalTr.appendChild(td);
  }
  scoreBody.appendChild(totalTr);
}

function topColumnIndices(totals) {
  const nums = Array.from(totals || []).map((v) => parseFloat(v) || 0);
  if (nums.length === 0) return [];
  const max = Math.max(...nums);
  const winners = [];
  nums.forEach((v, i) => {
    if (v === max) winners.push(i);
  });
  return winners;
}

function rowMaxIndices(values) {
  const nums = Array.from(values || []).map((v) => Number(v) || 0);
  if (nums.length === 0) return [];
  const max = Math.max(...nums);
  if (max === 0) return []; // empty row (all zeros): nothing to emphasize
  const out = [];
  nums.forEach((v, i) => {
    if (v === max) out.push(i);
  });
  return out;
}

function highlightTopColumns() {
  document.querySelectorAll(".top-col").forEach((el) => el.classList.remove("top-col"));

  const totalRow = scoreBody.querySelector("tr.total");
  if (!totalRow) return;

  const totalTds = totalRow.querySelectorAll("td");
  const totals = Array.from(totalTds).map((td) => parseFloat(td.textContent) || 0);
  const winners = topColumnIndices(totals);

  winners.forEach((c) => {
    scoreBody.querySelectorAll("tr").forEach((tr) => {
      const td = tr.querySelectorAll("td")[c];
      if (td) td.classList.add("top-col");
    });
  });
}

function render() {
  renderWeekSelect();
  if (currentWeek == null) {
    renderOverview();
    hintText.textContent = "Overview: total of all weeks, broken down by source.";
  } else {
    renderRows();
    bindNameInputs();
    hintText.textContent = "Tap or right-click a score cell to pick a rank; tap or right-click a row name to edit or delete it.";
  }
  refreshControls();
  highlightTopColumns();
}

function bindNameInputs() {
  const editable = canEdit();
  scoreBody.querySelectorAll(".row-name").forEach((input) => {
    input.readOnly = !editable;
    input.addEventListener("focus", () => input.select());
    input.addEventListener("input", () => {
      if (!editable) return;
      const rowId = input.closest("tr").dataset.rowId;
      const row = currentData().rows.find((r) => r.id === rowId);
      if (row) setActivityName(row.activityId, input.value);
    });
  });
}

/* ---------- week actions ---------- */

function loadWeek(week) {
  currentWeek = week;
  all[week] = normalize(all[week]);
  render();
}

function selectView(value) {
  if (value === OVERVIEW_VALUE) {
    currentWeek = null;
    render();
  } else {
    loadWeek(Number(value));
  }
}

weekSelect.addEventListener("change", () => selectView(weekSelect.value));

newWeekBtn.addEventListener("click", () => {
  const weeks = getWeeks();
  const next = weeks.length ? Math.max(...weeks) + 1 : 1;
  all[next] = emptyData();
  saveAll();
  loadWeek(next);
});

/* ---------- context menus ---------- */

function showMenu(menu, x, y) {
  menu.hidden = false;
  // Keep the menu fully on-screen (important on touch devices near the edges).
  const pad = 8;
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  const left = Math.max(pad, Math.min(x, window.innerWidth - width - pad));
  const top = Math.max(pad, Math.min(y, window.innerHeight - height - pad));
  menu.style.left = left + "px";
  menu.style.top = top + "px";
}

function hideMenus() {
  rowMenu.hidden = true;
  rankMenu.hidden = true;
  manageMenu.hidden = true;
  rowMenuTarget = null;
  rankMenuTarget = null;
  manageMenuTarget = null;
}

document.addEventListener("contextmenu", (e) => {
  if (!canEdit()) return hideMenus();

  const tr = e.target.closest ? e.target.closest("tr") : null;
  const inLabel = e.target.closest ? e.target.closest("th[scope='row']") : null;
  const inCell = e.target.closest ? e.target.closest("td.score-cell") : null;

  if (tr && tr.dataset.rowId && inLabel) {
    e.preventDefault();
    hideMenus();
    rowMenuTarget = tr.dataset.rowId;
    deleteRowBtn.hidden = tr.dataset.fixed === "true";
    showMenu(rowMenu, e.clientX, e.clientY);
    return;
  }

  if (inCell) {
    e.preventDefault();
    hideMenus();
    rankMenuTarget = { rowId: inCell.dataset.rowId, col: Number(inCell.dataset.col) };
    showMenu(rankMenu, e.clientX, e.clientY);
    return;
  }

  const manageItem = e.target.closest ? e.target.closest(".manage-item") : null;
  if (manageItem) {
    e.preventDefault();
    hideMenus();
    manageMenuTarget = manageItem.dataset.activityId;
    showMenu(manageMenu, e.clientX, e.clientY);
    return;
  }

  hideMenus();
});

// Tap/click opens the same menus (right-click is unavailable on touch screens).
// stopPropagation keeps the global click-to-close handler below from undoing it.
scoreBody.addEventListener("click", (e) => {
  if (!canEdit()) return;
  // Let the inline activity-name input keep its normal editing behaviour.
  if (e.target.closest && e.target.closest(".row-name")) return;

  const tr = e.target.closest ? e.target.closest("tr") : null;
  const inLabel = e.target.closest ? e.target.closest("th[scope='row']") : null;
  const inCell = e.target.closest ? e.target.closest("td.score-cell") : null;

  if (tr && tr.dataset.rowId && inLabel && tr.dataset.fixed === "true") {
    e.preventDefault();
    e.stopPropagation();
    hideMenus();
    rowMenuTarget = tr.dataset.rowId;
    deleteRowBtn.hidden = true;
    showMenu(rowMenu, e.clientX, e.clientY);
    return;
  }

  if (inCell) {
    e.preventDefault();
    e.stopPropagation();
    hideMenus();
    rankMenuTarget = { rowId: inCell.dataset.rowId, col: Number(inCell.dataset.col) };
    showMenu(rankMenu, e.clientX, e.clientY);
  }
});

document.addEventListener("click", (e) => {
  if (e.target.closest && !e.target.closest(".context-menu")) hideMenus();
});

window.addEventListener("scroll", hideMenus, true);
window.addEventListener("resize", hideMenus);

editRowBtn.addEventListener("click", () => {
  const id = rowMenuTarget;
  hideMenus();
  if (id) openEditDialog(id);
});

deleteRowBtn.addEventListener("click", () => {
  if (!rowMenuTarget) return;
  const data = currentData();
  data.rows = data.rows.filter((r) => r.id !== rowMenuTarget);
  saveAll();
  hideMenus();
  render();
});

rankMenu.querySelectorAll("button[data-rank]").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (!rankMenuTarget) return;
    const rank = Number(btn.dataset.rank); // 0 = clear
    const row = currentData().rows.find((r) => r.id === rankMenuTarget.rowId);
    if (row) {
      if (!Array.isArray(row.placements)) row.placements = emptyPlacements();
      row.placements[rankMenuTarget.col] = rank === 0 ? null : rank;
    }
    saveAll();
    hideMenus();
    render();
  });
});

/* ---------- add-activity menu ---------- */

addActivityBtn.addEventListener("click", () => {
  hideMenus();
  openAddDialog();
});

createNewBtn.addEventListener("click", () => {
  hideMenus();
  openCreateDialog();
});

/* ---------- edit-row dialog ---------- */

function openEditDialog(rowId) {
  const row = currentData().rows.find((r) => r.id === rowId);
  if (!row) return;

  editTarget = { id: row.id, fixed: row.fixed, activityId: row.activityId };
  const scores = getRankScores(row);
  rankInputs.forEach((input, i) => {
    input.value = scores[i] != null ? scores[i] : 0;
  });
  editDialogSub.textContent = getRowName(row) + " — shared across all weeks";
  editDialog.hidden = false;
  focusCell(rankInputs[0]);
}

function closeEditDialog() {
  editDialog.hidden = true;
  editTarget = null;
}

function focusCell(input) {
  input.focus();
  if (typeof input.select === "function") input.select();
}

function saveEdit() {
  if (!editTarget) return;
  const scores = rankInputs.map((input) => parseFloat(input.value) || 0);
  if (editTarget.fixed) {
    setBaseRankScores(editTarget.id, scores);
  } else {
    setActivityRankScores(editTarget.activityId, scores);
  }
  closeEditDialog();
  render();
}

editForm.addEventListener("submit", (e) => {
  e.preventDefault();
  saveEdit();
});

editForm.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  const idx = rankInputs.indexOf(e.target);
  if (idx === -1) return;
  e.preventDefault();
  if (idx < rankInputs.length - 1) {
    focusCell(rankInputs[idx + 1]);
  } else {
    saveEdit();
  }
});

editCancelBtn.addEventListener("click", closeEditDialog);

editDialog.addEventListener("click", (e) => {
  if (e.target === editDialog) closeEditDialog();
});

/* ---------- create-new-activity dialog ---------- */

function openCreateDialog() {
  createForm.reset();
  createDialog.hidden = false;
  focusCell(createNameInput);
}

function closeCreateDialog() {
  createDialog.hidden = true;
}

function submitCreate() {
  const name = createNameInput.value.trim();
  if (!name) {
    focusCell(createNameInput);
    return;
  }
  const rankScores = createRankInputs.map((input) => parseFloat(input.value) || 0);
  const defId = newActivityDefId();
  getCatalog().push({ id: defId, name, rankScores: normalizeArray(rankScores, RANK_COUNT) });

  const data = currentData();
  data.rows.push({ id: newInstanceId(), activityId: defId, fixed: false, placements: emptyPlacements() });

  saveAll();
  closeCreateDialog();
  render();
}

createForm.addEventListener("submit", (e) => {
  e.preventDefault();
  submitCreate();
});

createForm.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  if (e.target === createNameInput) {
    e.preventDefault();
    focusCell(createRankInputs[0]);
    return;
  }
  const idx = createRankInputs.indexOf(e.target);
  if (idx === -1) return;
  e.preventDefault();
  if (idx < createRankInputs.length - 1) {
    focusCell(createRankInputs[idx + 1]);
  } else {
    submitCreate();
  }
});

createCancelBtn.addEventListener("click", closeCreateDialog);

createDialog.addEventListener("click", (e) => {
  if (e.target === createDialog) closeCreateDialog();
});

/* ---------- add-existing-activity dialog ---------- */

function openAddDialog() {
  addSearchInput.value = "";
  renderAddList("");
  addDialog.hidden = false;
  focusCell(addSearchInput);
}

function closeAddDialog() {
  addDialog.hidden = true;
}

function renderAddList(query) {
  const q = (query || "").trim().toLowerCase();
  const catalog = getCatalog();
  addList.innerHTML = "";

  const matches = catalog.filter((a) => !q || (a.name || "").toLowerCase().includes(q));

  if (matches.length === 0) {
    const empty = document.createElement("div");
    empty.className = "add-list-empty";
    empty.textContent = catalog.length === 0 ? "No activities yet. Create one first." : "No matches.";
    addList.appendChild(empty);
    return;
  }

  matches.forEach((a) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "add-list-item";
    item.textContent = a.name;
    item.addEventListener("click", () => addActivityInstance(a.id));
    addList.appendChild(item);
  });
}

function addActivityInstance(activityId) {
  const data = currentData();
  data.rows.push({ id: newInstanceId(), activityId, fixed: false, placements: emptyPlacements() });
  saveAll();
  closeAddDialog();
  render();
}

addSearchInput.addEventListener("input", () => renderAddList(addSearchInput.value));

addCancelBtn.addEventListener("click", closeAddDialog);

addDialog.addEventListener("click", (e) => {
  if (e.target === addDialog) closeAddDialog();
});

/* ---------- manage-activities dialog ---------- */

function openManageDialog() {
  manageSearchInput.value = "";
  renderManageList("");
  manageDialog.hidden = false;
  focusCell(manageSearchInput);
}

function closeManageDialog() {
  manageDialog.hidden = true;
}

function renderManageList(query) {
  const q = (query || "").trim().toLowerCase();
  const catalog = getCatalog();
  manageList.innerHTML = "";

  const matches = catalog.filter((a) => !q || (a.name || "").toLowerCase().includes(q));

  if (matches.length === 0) {
    const empty = document.createElement("div");
    empty.className = "add-list-empty";
    empty.textContent = catalog.length === 0 ? "No activities yet." : "No matches.";
    manageList.appendChild(empty);
    return;
  }

  matches.forEach((a) => {
    const row = document.createElement("div");
    row.className = "manage-item";
    row.dataset.activityId = a.id;

    const nameSpan = document.createElement("span");
    nameSpan.className = "manage-name";
    nameSpan.textContent = a.name;

    const actions = document.createElement("div");
    actions.className = "manage-actions";

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "manage-edit";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", () => openEditActivityDialog(a.id));

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "manage-delete";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", () => deleteActivity(a.id));

    actions.appendChild(editBtn);
    actions.appendChild(delBtn);

    row.appendChild(nameSpan);
    row.appendChild(actions);
    manageList.appendChild(row);
  });
}

function deleteActivity(activityId) {
  const def = getActivityDef(activityId);
  if (!def) return;
  if (!window.confirm(`Delete "${def.name}" and remove it from every week?`)) return;

  all[CATALOG_KEY] = getCatalog().filter((a) => a.id !== activityId);

  getWeeks().forEach((week) => {
    const data = all[week];
    if (data && Array.isArray(data.rows)) {
      data.rows = data.rows.filter((r) => r.fixed || r.activityId !== activityId);
    }
  });

  saveAll();
  renderManageList(manageSearchInput.value);
  render();
}

manageBtn.addEventListener("click", openManageDialog);

manageSearchInput.addEventListener("input", () => renderManageList(manageSearchInput.value));

manageCancelBtn.addEventListener("click", closeManageDialog);

manageDialog.addEventListener("click", (e) => {
  if (e.target === manageDialog) closeManageDialog();
});

manageEditBtn.addEventListener("click", () => {
  const id = manageMenuTarget;
  hideMenus();
  if (id) openEditActivityDialog(id);
});

manageDeleteBtn.addEventListener("click", () => {
  const id = manageMenuTarget;
  hideMenus();
  if (id) deleteActivity(id);
});

/* ---------- edit-activity dialog ---------- */

function openEditActivityDialog(activityId) {
  const def = getActivityDef(activityId);
  if (!def) return;

  editActivityTarget = activityId;
  editActivityNameInput.value = def.name;
  const scores = normalizeArray(def.rankScores, RANK_COUNT);
  editActivityRankInputs.forEach((input, i) => {
    input.value = scores[i];
  });
  editActivityDialog.hidden = false;
  focusCell(editActivityNameInput);
}

function closeEditActivityDialog() {
  editActivityDialog.hidden = true;
  editActivityTarget = null;
}

function submitEditActivity() {
  if (!editActivityTarget) return;
  const name = editActivityNameInput.value.trim();
  if (!name) {
    focusCell(editActivityNameInput);
    return;
  }
  const def = getActivityDef(editActivityTarget);
  if (!def) return;
  def.name = name;
  def.rankScores = normalizeArray(
    editActivityRankInputs.map((input) => parseFloat(input.value) || 0),
    RANK_COUNT
  );
  saveAll();
  closeEditActivityDialog();
  renderManageList(manageSearchInput.value);
  render();
}

editActivityForm.addEventListener("submit", (e) => {
  e.preventDefault();
  submitEditActivity();
});

editActivityForm.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  if (e.target === editActivityNameInput) {
    e.preventDefault();
    focusCell(editActivityRankInputs[0]);
    return;
  }
  const idx = editActivityRankInputs.indexOf(e.target);
  if (idx === -1) return;
  e.preventDefault();
  if (idx < editActivityRankInputs.length - 1) {
    focusCell(editActivityRankInputs[idx + 1]);
  } else {
    submitEditActivity();
  }
});

editActivityCancelBtn.addEventListener("click", closeEditActivityDialog);

editActivityDialog.addEventListener("click", (e) => {
  if (e.target === editActivityDialog) closeEditActivityDialog();
});

/* ---------- manage-users dialog (admin only) ---------- */

async function fetchUsers() {
  const res = await fetch("/api/users", { cache: "no-store" });
  if (!res.ok) {
    let detail = "load users failed: " + res.status;
    try {
      const body = await res.json();
      if (body && body.error) detail = body.error;
    } catch {}
    throw new Error(detail);
  }
  return res.json();
}

async function saveUser(email, role) {
  const res = await fetch("/api/users", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, role }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body && body.error) || "save user failed");
  }
  return res.json();
}

async function removeUser(email) {
  const res = await fetch("/api/users?email=" + encodeURIComponent(email), { method: "DELETE" });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body && body.error) || "delete user failed");
  }
  return res.json();
}

function renderUsersList(users) {
  usersList.innerHTML = "";

  if (!users || users.length === 0) {
    const empty = document.createElement("div");
    empty.className = "add-list-empty";
    empty.textContent = "No users yet.";
    usersList.appendChild(empty);
    return;
  }

  users.forEach((u) => {
    const row = document.createElement("div");
    row.className = "user-item";

    const emailSpan = document.createElement("span");
    emailSpan.className = "user-email";
    emailSpan.textContent = u.email;

    const roleSelect = document.createElement("select");
    roleSelect.className = "user-role";
    roleSelect.setAttribute("aria-label", "Role for " + u.email);
    [Permissions.ROLES.ADMIN, Permissions.ROLES.WORKER].forEach((r) => {
      const option = document.createElement("option");
      option.value = r;
      option.textContent = r === Permissions.ROLES.ADMIN ? "Admin" : "Worker";
      if (u.role === r) option.selected = true;
      roleSelect.appendChild(option);
    });
    roleSelect.addEventListener("change", async () => {
      try {
        renderUsersList(await saveUser(u.email, roleSelect.value));
      } catch (err) {
        showToast(err.message || "保存失败");
        loadUsers();
      }
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "manage-delete";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", async () => {
      if (!window.confirm(`Remove ${u.email}?`)) return;
      try {
        renderUsersList(await removeUser(u.email));
      } catch (err) {
        showToast(err.message || "删除失败");
        loadUsers();
      }
    });

    row.appendChild(emailSpan);
    row.appendChild(roleSelect);
    row.appendChild(delBtn);
    usersList.appendChild(row);
  });
}

async function loadUsers() {
  try {
    renderUsersList(await fetchUsers());
  } catch (err) {
    usersList.innerHTML = "";
    const empty = document.createElement("div");
    empty.className = "add-list-empty";
    empty.textContent = "无法加载用户：" + (err.message || err);
    usersList.appendChild(empty);
  }
}

function openManageUsersDialog() {
  hideMenus();
  addUserForm.reset();
  loadUsers();
  manageUsersDialog.hidden = false;
  addUserEmail.focus();
}

manageUsersBtn.addEventListener("click", () => {
  hideMenus();
  openManageUsersDialog();
});

manageUsersCancel.addEventListener("click", () => {
  manageUsersDialog.hidden = true;
});

manageUsersDialog.addEventListener("click", (e) => {
  if (e.target === manageUsersDialog) manageUsersDialog.hidden = true;
});

addUserForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = addUserEmail.value.trim();
  const role = addUserRole.value;
  if (!email) {
    addUserEmail.focus();
    return;
  }
  try {
    renderUsersList(await saveUser(email, role));
    addUserForm.reset();
    addUserEmail.focus();
  } catch (err) {
    showToast(err.message || "添加失败");
  }
});

/* ---------- escape closes dialogs ---------- */

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!editDialog.hidden) closeEditDialog();
  if (!createDialog.hidden) closeCreateDialog();
  if (!addDialog.hidden) closeAddDialog();
  if (!manageDialog.hidden) closeManageDialog();
  if (!editActivityDialog.hidden) closeEditActivityDialog();
  if (!manageUsersDialog.hidden) manageUsersDialog.hidden = true;
});

/* ---------- export to PPTX ----------
 * Split into three parts so the output can be customized independently:
 *   1. PPTX_CONFIG  — layout/format options (edit these to change the design).
 *   2. getExportData() — a snapshot of the currently shown table (week or overview).
 *   3. exportToPptx() — loads house icons and downloads the deck (the score
 *      table automatically continues onto extra slides when it no longer fits).
 */

const PPTX_CONFIG = {
  title: "House Scoreboard",
  subtitle: "", // set at export time (e.g. "Week 3" / "Overview")
  titleColor: "#1f2937",
  subtitleColor: "#6b7280",
  headerBackground: "#1f2937",
  headerText: "#ffffff",
  bodyText: "#1f2937",
  cellFill: "#ffffff",
  totalFill: "#f1f5f9",
  highlightFill: "#dbe6f2",
  highlightTotalFill: "#c3d4e6",
  border: "#d9e2f0",
  rowAltFill: "#f7fafc",
  cornerFill: "#ffffff",
  pageBackground: "#eef3f9",
  pageBackgroundEnd: "#f8fafc",
  cardFill: "#ffffff",
  cardBorder: "#d9e2f0",
  subtitleFill: "#e8f0fe",
  subtitleText: "#1d4ed8",
  houseColors: {
    "Blue Manta": "#2563eb",
    "Green East Dragon": "#16a34a",
    "Red Vermillion": "#dc2626",
    "Yellow BigDurl": "#ca8a04",
  },
  houseImageRoot: "asset/images/houseImg",
  cover: {
    title: "Who Will Win?",
    background: "#334859",
    titleColor: "#ffffff",
    accent: "#dabf8a",
    divider: "#d8dee9",
    fireworkColors: ["#7c83d6", "#c26a9c", "#6ea8d8"],
  },
  winner: {
    title: "WINNING HOUSE",
    background: "#23212a",
    accent: "#dabf8a",
    muted: "#a8a29e",
  },
  fontSize: 20,
  showTotalRow: true,
};

function getExportData() {
  const houseHeaders = Array.from(document.querySelectorAll("thead th")).slice(1);
  const headers = houseHeaders.map((th) => th.textContent.trim());
  const houses = houseHeaders.map((th) => ({
    name: th.textContent.trim(),
    color: th.classList[0] || th.textContent.trim().split(/\s+/)[0].toLowerCase(),
  }));

  const rows = Array.from(scoreBody.querySelectorAll("tr:not(.total)")).map((tr) => {
    const th = tr.querySelector("th");
    // Activity rows keep their name in an <input>, which is not captured by textContent.
    const nameInput = th.querySelector(".row-name");
    const label = (nameInput ? nameInput.value : th.textContent).trim();
    const values = Array.from(tr.querySelectorAll("td")).map((td) => {
      const score = td.querySelector(".cell-score");
      return (score ? score.textContent : td.textContent).trim();
    });
    return { label, values, bold: rowMaxIndices(values) };
  });

  const totalTr = scoreBody.querySelector("tr.total");
  const totals = totalTr
    ? Array.from(totalTr.querySelectorAll("td")).map((td) => td.textContent.trim())
    : [];

  return {
    headers,
    houses,
    rows,
    totals,
    viewTitle: currentWeek == null ? "Overview" : "Week " + currentWeek,
  };
}

function showToast(message) {
  exportToast.textContent = message;
  exportToast.classList.add("show");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => exportToast.classList.remove("show"), 2000);
}

async function exportToPptx() {
  const data = getExportData();
  const cfg = PPTX_CONFIG;

  const stripHash = (c) => String(c || "").replace("#", "");
  const houseColors = {};
  Object.keys(cfg.houseColors || {}).forEach((k) => {
    houseColors[k] = stripHash(cfg.houseColors[k]);
  });

  const fileName = "House-Scoreboard-" + data.viewTitle.replace(/\s+/g, "-") + ".pptx";

  showToast("Exporting…");
  exportBtn.disabled = true;
  try {
    const houses = await HouseImages.load(data.houses, {
      root: cfg.houseImageRoot,
    });

    const payload = {
      fileName,
      title: cfg.title,
      subtitle: data.viewTitle,
      headers: data.headers,
      houses,
      rows: data.rows,
      totals: data.totals,
      showTotal: cfg.showTotalRow,
      highlightCols: topColumnIndices(data.totals),
      fontSize: cfg.fontSize,
      cover: cfg.cover,
      winner: cfg.winner,
      colors: {
        title: cfg.titleColor,
        subtitle: cfg.subtitleColor,
        headerBackground: cfg.headerBackground,
        headerText: cfg.headerText,
        bodyText: cfg.bodyText,
        cellFill: cfg.cellFill,
        totalFill: cfg.totalFill,
        highlightFill: cfg.highlightFill,
        highlightTotalFill: cfg.highlightTotalFill,
        border: cfg.border,
        rowAltFill: cfg.rowAltFill,
        cornerFill: cfg.cornerFill,
        pageBackground: cfg.pageBackground,
        pageBackgroundEnd: cfg.pageBackgroundEnd,
        cardFill: cfg.cardFill,
        cardBorder: cfg.cardBorder,
        subtitleFill: cfg.subtitleFill,
        subtitleText: cfg.subtitleText,
        houseColors,
      },
    };

    await PptxExport.download(payload);
    showToast("Exported " + fileName);
  } catch (err) {
    console.error("PPTX export failed:", err);
    showToast("Export failed.");
  } finally {
    exportBtn.disabled = false;
  }
}

exportBtn.addEventListener("click", exportToPptx);

/* ---------- init ---------- */

async function bootstrap() {
  await loadCurrentUser();

  try {
    const body = await fetchRemoteState();
    stateRev = typeof body.rev === "number" ? body.rev : 0;
    all = body.data && typeof body.data === "object" ? body.data : {};
  } catch (err) {
    console.error("bootstrap fetch failed:", err);
    setSyncStatus("offline");
    showToast("无法连接服务器：" + (err && err.message ? err.message : "请检查网络"));
    return;
  }

  setSyncStatus("saved");

  // Read-only users never write; only admins seed/migrate shared state.
  if (canEdit()) {
    migrateActivities();
    if (getWeeks().length === 0) {
      all[1] = emptyData();
      saveAll();
    }
  }

  if (getWeeks().length > 0) {
    loadWeek(getWeeks()[0]);
  } else {
    currentWeek = null;
    render();
  }
  startPolling();
}

bootstrap();
