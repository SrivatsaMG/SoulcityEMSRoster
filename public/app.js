const state = {
  members: [],
  selectedMemberIds: [],
  canEditRoster: false,
  canDeleteRoster: false,
  canManageRequests: false,
  isSuperAdmin: false,
  permissions: [],
  columnOrder: ["number", "name", "department", "rank", "assignment", "unitId", "shift", "status", "certifications"],
  hiddenColumns: [],
  rowOrder: [],
  rankGroupOrder: [],
  ranks: [],
  statuses: [],
  departments: ["EMS", "Medical Command"],
  departmentRanks: {},
  username: "",
  filters: { query: "", department: "", status: "", shift: "", certification: "" },
};
let pendingApplicationsTimer = null;
let lastRosterLoadAt = 0;

const rankHierarchy = {
  "Director": 1,
  "Assistant Director": 2,
  "Operations Lead": 3,
  "Lieutenant": 4,
  "Senior Doctor": 5,
  "Doctor": 6,
  "Attending": 7,
  "Senior Paramedic": 8,
  "Lead Paramedic": 9,
  "Paramedic": 10,
  "Resident": 11,
  "EMT": 12,
};

function normalizeRank(rank) {
  const text = String(rank || "").trim();
  if (rankHierarchy[text]) return text;
  const aliases = {
    "Chief of EMS": "Director",
    "Deputy Chief": "Assistant Director",
    "Operations Lead": "Operations Lead",
    "Lieutenant": "Lieutenant",
    "Sr. Doctor": "Senior Doctor",
    "Senior Doctor": "Senior Doctor",
    "Doctor": "Doctor",
    "Attending": "Attending",
    "Senior Paramedic": "Senior Paramedic",
    "Sr. Paramedic": "Senior Paramedic",
    "Lead Paramedic": "Lead Paramedic",
    "Paramedic": "Paramedic",
    "Resident": "Resident",
    "EMT": "EMT",
  };
  return aliases[text] || "Paramedic";
}

const elements = {
  rosterBody: document.querySelector("#roster-body"),
  memberCount: document.querySelector("#member-count"),
  emptyState: document.querySelector("#empty-state"),
  errorState: document.querySelector("#error-state"),
  errorMessage: document.querySelector("#error-message"),
  search: document.querySelector("#search-input"),
  department: document.querySelector("#department-filter"),
  status: document.querySelector("#status-filter"),
  shift: document.querySelector("#shift-filter"),
  certification: document.querySelector("#cert-filter"),
  clearFilters: document.querySelector("#clear-filters"),
  activeFilters: document.querySelector("#active-filters"),
  memberDialog: document.querySelector("#member-dialog"),
  memberForm: document.querySelector("#member-form"),
  detailDialog: document.querySelector("#detail-dialog"),
  toast: document.querySelector("#toast"),
};

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    credentials: "same-origin",
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
  });
  const contentType = response.headers.get("content-type") || "";
  const result = contentType.includes("application/json") ? await response.json() : null;
  if (!response.ok) throw new Error(result?.error || `Request failed (${response.status}).`);
  return result;
}

async function refreshPendingApplicationBadge() {
  const link = document.querySelector("#requests-page-button");
  const dot = document.querySelector("#requests-notification-dot");
  if (!link || !dot || !state.canManageRequests) return;
  try {
    const result = await api("/api/loa?view=pending-count");
    const count = Number(result.count) || 0;
    dot.hidden = count === 0;
    link.title = count ? `${count} pending LOA/resignation application${count === 1 ? "" : "s"}` : "";
    link.setAttribute("aria-label", count
      ? `LOA/RESIGN Applications, ${count} pending`
      : "LOA/RESIGN Applications");
  } catch (error) {
    console.warn("Could not refresh the pending application indicator.", error);
  }
}

function configurePendingApplicationPolling() {
  if (pendingApplicationsTimer) window.clearInterval(pendingApplicationsTimer);
  const dot = document.querySelector("#requests-notification-dot");
  if (!state.canManageRequests) {
    if (dot) dot.hidden = true;
    return;
  }
  void refreshPendingApplicationBadge();
  pendingApplicationsTimer = window.setInterval(() => {
    if (!document.hidden) void refreshPendingApplicationBadge();
  }, 60_000);
}

async function loadRoster() {
  lastRosterLoadAt = Date.now();
  elements.errorState.hidden = true;
  elements.emptyState.hidden = true;
  document.querySelector("#system-status").classList.remove("offline");
  document.querySelector("#system-status span").textContent = "Roster online";
  try {
    const [user, layout, preferences, roster] = await Promise.all([
      api("/api/me"),
      api("/api/roster-layout").catch(() => null),
      api("/api/preferences").catch(() => null),
      api("/api/roster"),
    ]);
    state.isSuperAdmin = user.isSuperAdmin;
    state.permissions = user.permissions || [];
    state.canEditRoster = state.isSuperAdmin || state.permissions.includes("edit_roster");
    state.canDeleteRoster = state.isSuperAdmin || state.permissions.includes("delete_roster");
    state.canManageRequests = Boolean(user.canManageRequests);
    const accessPageButton = document.querySelector("#access-page-button");
    if (accessPageButton) accessPageButton.hidden = !user.isSuperAdmin && !state.permissions.includes("manage_access");
    const requestsPageButton = document.querySelector("#requests-page-button");
    if (requestsPageButton) requestsPageButton.hidden = !state.canManageRequests;
    state.username = user.username;
    renderAuth(user);
    configurePendingApplicationPolling();

    if (layout) {
      if (Array.isArray(layout.columnOrder)) state.columnOrder = layout.columnOrder;
      if (Array.isArray(layout.hiddenColumns)) state.hiddenColumns = layout.hiddenColumns;
      if (Array.isArray(layout.rowOrder)) state.rowOrder = layout.rowOrder;
      if (Array.isArray(layout.rankGroupOrder)) state.rankGroupOrder = layout.rankGroupOrder;
    } else {
      state.columnOrder = ["number", "name", "department", "rank", "assignment", "unitId", "shift", "status", "certifications"];
      state.hiddenColumns = [];
      state.rowOrder = [];
      state.rankGroupOrder = [];
    }

    state.ranks = preferences?.ranks || [];
    state.statuses = preferences?.statuses || [];
    state.departments = preferences?.departments || ["EMS", "Medical Command"];
    state.departmentRanks = preferences?.departmentRanks || {};
    state.members = roster.members;
    renderSummary(roster.summary);
    populateFilters();
    renderRoster();
  } catch (error) {
    elements.rosterBody.innerHTML = "";
    elements.errorState.hidden = false;
    document.querySelector("#system-status").classList.add("offline");
    document.querySelector("#system-status span").textContent = "Roster offline";
    elements.errorMessage.textContent = error.message || "We couldn't load the directory. Check that the server is running and try again.";
    elements.memberCount.textContent = "Roster unavailable";
  }
}

function renderSummary(summary) {
  document.querySelector("#stat-total").textContent = summary.total;
  document.querySelector("#stat-active").textContent = summary.active;
  document.querySelector("#stat-reserve").textContent = summary.reserve;
  document.querySelector("#stat-loa").textContent = summary.loa;
}

function renderAuth(user) {
  const login = document.querySelector("#login-button");
  const logout = document.querySelector("#logout-button");
  const add = document.querySelector("#add-button");
  const importButton = document.querySelector("#import-button");
  const columnButton = document.querySelector("#column-button");
  const repairButton = document.querySelector("#repair-layout-button");
  const preferenceButton = document.querySelector("#preference-button");
  const canSignIn = user.discordEnabled;
  if (login) {
    login.hidden = user.authenticated;
    login.textContent = canSignIn ? "Sign in with Discord" : "Discord sign-in unavailable";
    login.disabled = !canSignIn;
    login.title = canSignIn
      ? "Sign in with Discord"
      : "Configure Supabase Auth and server-side session signing to enable Discord sign-in.";
  }
  if (logout) {
    logout.hidden = !user.authenticated;
    logout.title = user.username ? `Signed in as ${user.username}` : "Sign out";
  }
  renderDiscordProfile("#account-profile", user, user.username);
  if (add) add.hidden = !state.canEditRoster;
  if (importButton) importButton.hidden = !state.canEditRoster;
  if (columnButton) columnButton.hidden = !state.isSuperAdmin && !state.permissions.includes("manage_roster_layout");
  if (repairButton) repairButton.hidden = !state.isSuperAdmin && !state.permissions.includes("manage_roster_layout");
  if (preferenceButton) preferenceButton.hidden = !state.isSuperAdmin && !state.permissions.includes("manage_roster_layout");
  const manageHeading = document.querySelector(".manage-heading");
  if (manageHeading) manageHeading.hidden = !state.canEditRoster && !state.canDeleteRoster;
}

function populateFilters() {
  const selectedDepartment = elements.department.value;
  const selectedStatus = elements.status.value;
  const selectedCertification = elements.certification.value;
  const departments = [...new Set([...state.departments, ...state.members.map((member) => member.department)])].sort();
  const statuses = [...new Set([...(state.statuses || []).map((status) => status.name), ...state.members.map((member) => member.status)])].sort();
  const certifications = [...new Set(state.members.flatMap((member) => member.certifications || []))].sort();
  elements.department.innerHTML = '<option value="">All departments</option>' +
    departments.map((department) => `<option value="${escapeHtml(department)}">${escapeHtml(department)}</option>`).join("");
  elements.status.innerHTML = '<option value="">All statuses</option>' +
    statuses.map((status) => `<option value="${escapeHtml(status)}">${escapeHtml(status)}</option>`).join("");
  elements.certification.innerHTML = '<option value="">All certifications</option>' +
    certifications.map((certification) => `<option value="${escapeHtml(certification)}">${escapeHtml(certification)}</option>`).join("");
  const importDepartment = document.querySelector("#import-department");
  if (importDepartment) {
    const selectedImportDepartment = importDepartment.value;
    importDepartment.innerHTML = '<option value="">Keep spreadsheet departments (SAMS defaults to EMS)</option>' +
      departments.map((department) => `<option value="${escapeHtml(department)}">${escapeHtml(department)}</option>`).join("");
    if (departments.includes(selectedImportDepartment)) importDepartment.value = selectedImportDepartment;
  }
  elements.department.value = departments.includes(selectedDepartment) ? selectedDepartment : "";
  elements.status.value = statuses.includes(selectedStatus) ? selectedStatus : "";
  elements.certification.value = certifications.includes(selectedCertification) ? selectedCertification : "";
  state.filters.department = elements.department.value;
  state.filters.status = elements.status.value;
  state.filters.certification = elements.certification.value;
}

function filteredMembers() {
  const query = state.filters.query.trim().toLocaleLowerCase();
  return state.members.filter((member) => {
    const haystack = [
      member.name, member.department, member.rank, member.assignment, member.unitId, member.shift,
      ...(member.certifications || []),
    ].join(" ").toLocaleLowerCase();
    return (!query || haystack.includes(query))
      && (!state.filters.department || member.department === state.filters.department)
      && (!state.filters.status || member.status === state.filters.status)
      && (!state.filters.shift || member.shift === state.filters.shift)
      && (!state.filters.certification || (member.certifications || []).includes(state.filters.certification));
  }).sort((a, b) => {
    if (state.rowOrder.length) {
      const aIndex = state.rowOrder.indexOf(a.id);
      const bIndex = state.rowOrder.indexOf(b.id);
      if (aIndex >= 0 && bIndex >= 0) return aIndex - bIndex;
      if (aIndex >= 0) return -1;
      if (bIndex >= 0) return 1;
    }
    return a.department.localeCompare(b.department) || a.rankOrder - b.rankOrder || a.name.localeCompare(b.name);
  });
}

function initials(name) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("").toUpperCase();
}

function departmentClass(department) {
  if (department === "Medical Command") return "command";
  return "";
}

const rosterColumns = {
  number: { label: "#", className: "number-cell", value: (member, index) => String(index + 1).padStart(2, "0") },
  name: { label: "Responder", value: (member) => `<span class="responder-name"><span class="avatar">${escapeHtml(initials(member.name))}</span>${escapeHtml(member.name)}</span>` },
  department: { label: "Department", value: (member) => `<span class="department-pill ${departmentClass(member.department)}">${escapeHtml(member.department)}</span>` },
  rank: { label: "Rank", className: "rank-cell", value: (member) => escapeHtml(member.rank) },
  assignment: { label: "Assignment", value: (member) => escapeHtml(member.assignment) },
  unitId: { label: "Unit ID", className: "unit-cell", value: (member) => escapeHtml(member.unitId) },
  shift: { label: "Shift", className: "shift-cell", value: (member) => escapeHtml(member.shift) },
  status: { label: "Status", value: (member) => {
    const statusClass = member.status === "Active" ? "status-active" : member.status === "Reserve" ? "status-reserve" : "status-loa";
    return `<span class="status-pill ${statusClass}">${escapeHtml(member.status)}</span>`;
  } },
  certifications: { label: "Qualifications", value: (member) => {
    const certifications = (member.certifications || []).map((certification, certIndex) =>
      `<span class="cert-chip${certIndex === 0 ? " primary-cert" : ""}">${escapeHtml(certification)}</span>`).join("");
    return `<span class="cert-list">${certifications || '<span class="cert-chip">—</span>'}</span>`;
  } },
};

function visibleRosterColumns() {
  return state.columnOrder.filter((key) => !state.hiddenColumns.includes(key) && rosterColumns[key]);
}

async function saveRosterLayout(layout) {
  try {
    await api("/api/roster-layout", {
      method: "PUT",
      body: JSON.stringify({ ...layout, rowOrder: state.rowOrder, rankGroupOrder: state.rankGroupOrder }),
    });
    state.columnOrder = layout.columnOrder;
    state.hiddenColumns = layout.hiddenColumns;
    renderRoster();
  } catch (error) {
    showToast(error.message, true);
  }
}

function bindDirectColumnDrag(header) {
  let draggedKey = "";
  header.querySelectorAll("th[data-column]").forEach((th) => {
    th.addEventListener("dragstart", () => {
      draggedKey = th.dataset.column;
      th.classList.add("column-dragging");
    });
    th.addEventListener("dragend", () => th.classList.remove("column-dragging"));
    th.addEventListener("dragover", (event) => event.preventDefault());
    th.addEventListener("drop", async (event) => {
      event.preventDefault();
      const targetKey = th.dataset.column;
      if (!draggedKey || draggedKey === targetKey) return;
      const order = [...state.columnOrder];
      const sourceIndex = order.indexOf(draggedKey);
      const targetIndex = order.indexOf(targetKey);
      if (sourceIndex < 0 || targetIndex < 0) return;
      order.splice(sourceIndex, 1);
      order.splice(targetIndex, 0, draggedKey);
      await saveRosterLayout({
        columnOrder: order,
        hiddenColumns: state.hiddenColumns,
      });
      showToast("Roster column moved.");
    });
  });
}

function renderRosterHeader() {
  const columns = visibleRosterColumns();
  const header = document.querySelector(".roster-table thead tr");
  if (!header) return;
  header.innerHTML = columns.map((key) => {
    const column = rosterColumns[key];
    const movable = state.isSuperAdmin || state.permissions.includes("manage_roster_layout");
    return `<th scope="col" class="${column.className || ""}"${movable ? ` draggable="true" data-column="${key}" title="Drag ${escapeHtml(column.label)} to move it"` : ""}>${escapeHtml(column.label)}</th>`;
  }).join("") + (state.canEditRoster || state.canDeleteRoster ? '<th scope="col" class="manage-heading">Manage</th>' : "");
  if (state.isSuperAdmin || state.permissions.includes("manage_roster_layout")) bindDirectColumnDrag(header);
}

function renderMemberRow(member, index) {
  const cells = visibleRosterColumns().map((key) => {
    const column = rosterColumns[key];
    return `<td class="${column.className || ""}">${column.value(member, index)}</td>`;
  }).join("");
  return `<tr class="member-row" data-id="${escapeHtml(member.id)}" tabindex="0" aria-label="View ${escapeHtml(member.name)} profile">
    ${cells}
    ${state.canEditRoster || state.canDeleteRoster ? `<td>${state.canEditRoster ? `<input class="member-select" type="checkbox" data-select-member="${escapeHtml(member.id)}" aria-label="Select ${escapeHtml(member.name)}" ${state.selectedMemberIds.includes(member.id) ? "checked" : ""}> <button class="button button-outline manage-button" type="button" data-action="edit" data-id="${escapeHtml(member.id)}">Edit</button>` : ""} ${state.canDeleteRoster ? `<button class="button button-danger manage-button" type="button" data-action="delete" data-id="${escapeHtml(member.id)}">Remove</button>` : ""}</td>` : ""}
  </tr>`;
}

function renderRoster() {
  renderRosterHeader();
  const members = filteredMembers();
  const activeFilters = Object.entries(state.filters).filter(([, value]) => value);
  elements.clearFilters.hidden = activeFilters.length === 0;
  elements.activeFilters.innerHTML = activeFilters.map(([key, value]) => `<span class="filter-tag">${escapeHtml(key === "query" ? `Search: ${value}` : value)}</span>`).join("");
  elements.memberCount.textContent = `${members.length} ${members.length === 1 ? "responder" : "responders"} shown`;

  if (!members.length) {
    elements.rosterBody.innerHTML = "";
    elements.emptyState.hidden = false;
    syncBulkDepartmentMove();
    return;
  }
  elements.emptyState.hidden = true;

  const rankNames = [...new Set(members.map((member) => member.rank).filter(Boolean))].sort((a, b) => {
    const aMember = members.find((member) => member.rank === a);
    const bMember = members.find((member) => member.rank === b);
    return (aMember?.rankOrder || 99) - (bMember?.rankOrder || 99) || a.localeCompare(b);
  });
  const orderedRanks = [...state.rankGroupOrder, ...rankNames.filter((rank) => !state.rankGroupOrder.includes(rank))]
    .filter((rank) => rankNames.includes(rank));

  let index = 0;
  elements.rosterBody.innerHTML = orderedRanks.map((rank) => {
    const rankMembers = members.filter((member) => member.rank === rank);
    const columnCount = visibleRosterColumns().length + (state.canEditRoster || state.canDeleteRoster ? 1 : 0);
    const canMove = state.isSuperAdmin || state.permissions.includes("manage_roster_layout");
    const heading = `<tr class="rank-group-row" draggable="${canMove}" data-rank="${escapeHtml(rank)}"><td colspan="${columnCount}"><span class="rank-group-drag" aria-hidden="true">⋮⋮</span><strong>${escapeHtml(rank)}</strong>${canMove ? '<span class="rank-group-controls"><button type="button" class="rank-arrow" data-move-rank="-1" aria-label="Move rank group up">▲</button><button type="button" class="rank-arrow" data-move-rank="1" aria-label="Move rank group down">▼</button></span>' : ""}<span class="rank-group-count">${rankMembers.length} ${rankMembers.length === 1 ? "member" : "members"}</span></td></tr>`;
    const rows = rankMembers.map((member) => renderMemberRow(member, index++)).join("");
    return heading + rows;
  }).join("");
  bindRankGroupDrag();
  syncBulkDepartmentMove();
}

function syncBulkDepartmentMove() {
  const panel = document.querySelector("#bulk-department-move");
  const target = document.querySelector("#bulk-department-target");
  const count = document.querySelector("#bulk-selection-count");
  if (!panel || !target || !count) return;
  const allowed = state.canEditRoster && state.selectedMemberIds.length > 0;
  panel.hidden = !allowed;
  count.textContent = `${state.selectedMemberIds.length} selected`;
  if (!allowed) return;
  const previous = target.value;
  target.innerHTML = state.departments.map((department) => `<option value="${escapeHtml(department)}">Move to ${escapeHtml(department)}</option>`).join("");
  if (state.departments.includes(previous)) target.value = previous;
}

document.querySelector("#roster-body").addEventListener("change", (event) => {
  const checkbox = event.target.closest("[data-select-member]");
  if (!checkbox) return;
  const id = checkbox.dataset.selectMember;
  state.selectedMemberIds = checkbox.checked
    ? [...new Set([...state.selectedMemberIds, id])]
    : state.selectedMemberIds.filter((selectedId) => selectedId !== id);
  syncBulkDepartmentMove();
});

document.querySelector("#bulk-department-submit").addEventListener("click", async (event) => {
  if (!state.canEditRoster || !state.selectedMemberIds.length) return;
  const department = document.querySelector("#bulk-department-target").value;
  if (!department || !window.confirm(`Move ${state.selectedMemberIds.length} selected responder(s) to ${department}?`)) return;
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const result = await api("/api/roster/move-department", {
      method: "POST",
      body: JSON.stringify({ ids: state.selectedMemberIds, department }),
    });
    state.selectedMemberIds = [];
    showToast(`Moved ${result.moved} responder(s) to ${department}.`);
    await loadRoster();
  } catch (error) {
    showToast(error.message, true);
  } finally {
    button.disabled = false;
  }
});

async function saveRankGroupOrder(rankGroupOrder) {
  try {
    await api("/api/roster-layout", {
      method: "PUT",
      body: JSON.stringify({
        columnOrder: state.columnOrder,
        hiddenColumns: state.hiddenColumns,
        rowOrder: state.rowOrder,
        rankGroupOrder,
      }),
    });
    state.rankGroupOrder = rankGroupOrder;
    showToast("Rank group order saved.");
  } catch (error) {
    showToast(error.message, true);
  }
}

async function repairRosterLayout() {
  if (!window.confirm("Repair the roster layout? This resets rank groups and row order to the current hierarchy.")) return;
  try {
    const layout = await api("/api/roster-layout", {
      method: "PUT",
      body: JSON.stringify({
        columnOrder: state.columnOrder,
        hiddenColumns: state.hiddenColumns,
        repair: true,
      }),
    });
    state.rowOrder = layout.rowOrder;
    state.rankGroupOrder = layout.rankGroupOrder;
    renderRoster();
    showToast("Roster layout repaired.");
  } catch (error) {
    showToast(error.message, true);
  }
}

function bindRankGroupDrag() {
  if (!state.isSuperAdmin && !state.permissions.includes("manage_roster_layout")) return;
  document.querySelectorAll("#roster-body tr.rank-group-row [data-move-rank]").forEach((button) => {
    button.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      const header = button.closest("tr.rank-group-row");
      const rank = header?.dataset.rank;
      if (!rank) return;
      const rankNames = [...document.querySelectorAll("#roster-body tr.rank-group-row")]
        .map((item) => item.dataset.rank);
      const sourceIndex = rankNames.indexOf(rank);
      const direction = Number(button.dataset.moveRank);
      const targetIndex = sourceIndex + direction;
      if (sourceIndex < 0 || targetIndex < 0 || targetIndex >= rankNames.length) return;
      rankNames.splice(sourceIndex, 1);
      rankNames.splice(targetIndex, 0, rank);
      await saveRankGroupOrder(rankNames);
      renderRoster();
    });
  });
  let draggedRank = "";
  document.querySelectorAll("#roster-body tr.rank-group-row").forEach((header) => {
    header.addEventListener("dragstart", () => {
      draggedRank = header.dataset.rank;
      header.classList.add("rank-group-dragging");
    });
    header.addEventListener("dragend", () => header.classList.remove("rank-group-dragging"));
    header.addEventListener("dragover", (event) => event.preventDefault());
    header.addEventListener("drop", async (event) => {
      event.preventDefault();
      const targetRank = header.dataset.rank;
      if (!draggedRank || draggedRank === targetRank) return;
      const rankNames = [...document.querySelectorAll("#roster-body tr.rank-group-row")]
        .map((item) => item.dataset.rank);
      const sourceIndex = rankNames.indexOf(draggedRank);
      const targetIndex = rankNames.indexOf(targetRank);
      if (sourceIndex < 0 || targetIndex < 0) return;
      rankNames.splice(sourceIndex, 1);
      rankNames.splice(targetIndex, 0, draggedRank);
      await saveRankGroupOrder(rankNames);
      renderRoster();
    });
  });
}


function clearFilters() {
  state.filters = { query: "", department: "", status: "", shift: "", certification: "" };
  elements.search.value = "";
  elements.department.value = "";
  elements.status.value = "";
  elements.shift.value = "";
  elements.certification.value = "";
  renderRoster();
}

function setFilter(key, value) {
  state.filters[key] = value;
  renderRoster();
}

function showProfile(member) {
  const fields = [
    ["Department", member.department], ["Rank", member.rank], ["Assignment", member.assignment],
    ["Unit ID", member.unitId], ["Shift", member.shift],
    ["Joined", member.joinedAt ? new Date(`${member.joinedAt}T00:00:00`).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "—"],
    ["Qualifications", (member.certifications || []).join(" · ") || "None listed"],
  ];
  const statusClass = member.status === "Active" ? "status-active" : member.status === "Reserve" ? "status-reserve" : "status-loa";
  document.querySelector("#detail-content").innerHTML = `
    <div class="profile-head"><span class="profile-avatar">${escapeHtml(initials(member.name))}</span><div><h2 id="detail-name">${escapeHtml(member.name)}</h2><p>${escapeHtml(member.rank)} · ${escapeHtml(member.department)}</p><span class="status-pill ${statusClass} profile-status">${escapeHtml(member.status)}</span></div></div>
    <div class="profile-grid">${fields.map(([label, value]) => `<div class="profile-field"><span class="profile-label">${escapeHtml(label)}</span><span class="profile-value">${escapeHtml(value)}</span></div>`).join("")}
      ${member.notes ? `<div class="profile-field wide"><span class="profile-label">Notes</span><span class="profile-value profile-notes">${escapeHtml(member.notes)}</span></div>` : ""}
    </div>`;
  elements.detailDialog.showModal();
}

function openColumnEditor() {
  const list = document.querySelector("#column-list");
  if (!list) return;
  const order = [...state.columnOrder];
  for (const key of Object.keys(rosterColumns)) {
    if (!order.includes(key)) order.push(key);
  }
  list.innerHTML = order.map((key) => `
    <div class="column-item" draggable="true" data-column="${key}">
      <span class="column-drag" aria-hidden="true">⋮⋮</span>
      <input type="checkbox" ${state.hiddenColumns.includes(key) ? "" : "checked"} aria-label="Show ${escapeHtml(rosterColumns[key].label)}">
      <span>${escapeHtml(rosterColumns[key].label)}</span>
      <span class="column-controls">
        <button type="button" class="column-arrow" data-move-column="-1" aria-label="Move ${escapeHtml(rosterColumns[key].label)} left">←</button>
        <button type="button" class="column-arrow" data-move-column="1" aria-label="Move ${escapeHtml(rosterColumns[key].label)} right">→</button>
      </span>
    </div>
  `).join("");

  let dragged = null;
  list.querySelectorAll(".column-item").forEach((item) => {
    item.querySelectorAll("[data-move-column]").forEach((button) => {
      button.addEventListener("click", () => {
        const key = item.dataset.column;
        const direction = Number(button.dataset.moveColumn);
        const items = [...list.querySelectorAll(".column-item")];
        const index = items.indexOf(item);
        const targetIndex = index + direction;
        if (targetIndex < 0 || targetIndex >= items.length) return;
        if (direction < 0) list.insertBefore(item, items[targetIndex]);
        else list.insertBefore(items[targetIndex], item);
      });
    });
    item.addEventListener("dragstart", () => {
      dragged = item;
      item.classList.add("dragging");
    });
    item.addEventListener("dragend", () => item.classList.remove("dragging"));
    item.addEventListener("dragover", (event) => {
      event.preventDefault();
      if (!dragged || dragged === item) return;
      const rect = item.getBoundingClientRect();
      list.insertBefore(dragged, event.clientY < rect.top + rect.height / 2 ? item : item.nextSibling);
    });
  });
  document.querySelector("#column-dialog").showModal();
}

function populateMemberPreferences(preferredRank = "") {
  const departmentSelect = elements.memberForm?.elements.department;
  if (departmentSelect) {
    const current = departmentSelect.value;
    const departments = [...new Set([...state.departments, ...state.members.map((member) => member.department)])];
    departmentSelect.innerHTML = departments.map((department) => `<option value="${escapeHtml(department)}">${escapeHtml(department)}</option>`).join("");
    if ([...departmentSelect.options].some((option) => option.value === current)) departmentSelect.value = current;
  }
  const rankSelect = elements.memberForm?.elements.rank;
  const statusSelect = document.querySelector("#member-form [name='status']");
  if (rankSelect) {
    const current = preferredRank || rankSelect.value;
    const department = departmentSelect?.value;
    const configuredRanks = state.departmentRanks[department];
    const ranks = Array.isArray(configuredRanks) && configuredRanks.length
      ? configuredRanks.map((name, index) => ({ name, order: index + 1 }))
      : (state.ranks.length
        ? state.ranks.map((rank) => ({ name: rank.name, order: Number(rank.order) }))
        : Object.entries(rankHierarchy).map(([name, order]) => ({ name, order })));
    if (current && !ranks.some((rank) => rank.name === current)) {
      ranks.push({ name: current, order: Number(elements.memberForm.elements.rankOrder.value) || 99 });
    }
    rankSelect.innerHTML = ranks
      .slice()
      .sort((a, b) => Number(a.order) - Number(b.order))
      .map((rank) => `<option value="${escapeHtml(rank.name)}">${escapeHtml(rank.name)}</option>`)
      .join("");
    if (current && ranks.some((rank) => rank.name === current)) rankSelect.value = current;
    else if (ranks.length) rankSelect.value = ranks[0].name;
  }
  if (statusSelect) {
    const current = statusSelect.value;
    statusSelect.innerHTML = state.statuses
      .map((status) => `<option value="${escapeHtml(status.name)}">${escapeHtml(status.name)}</option>`)
      .join("");
    if ([...statusSelect.options].some((option) => option.value === current)) statusSelect.value = current;
  }
}

function openEditor(member) {
  if (!state.canEditRoster) return;
  const form = elements.memberForm;
  if (!form) return;
  form.reset();
  populateMemberPreferences(member?.rank || "");
  document.querySelector("#member-id").value = member?.id || "";
  document.querySelector("#editor-title").textContent = member ? "Edit responder" : "Add responder";
  document.querySelector("#save-button").textContent = member ? "Save changes" : "Save responder";
  document.querySelector("#delete-button").hidden = !member || !state.canDeleteRoster;
  document.querySelector("#save-button").hidden = !state.canEditRoster;
  document.querySelector("#form-error").hidden = true;
  form.elements.name.value = member?.name || "";
  form.elements.department.value = member?.department || "EMS";
  populateMemberPreferences(member?.rank || "");
  const normalizedRank = member?.rank || state.departmentRanks[form.elements.department.value]?.[0] || state.ranks[0]?.name || "Paramedic";
  form.elements.rank.value = normalizedRank;
  const configuredRanks = state.departmentRanks[form.elements.department.value];
  const departmentRankOrder = Array.isArray(configuredRanks) ? configuredRanks.indexOf(form.elements.rank.value) + 1 : 0;
  form.elements.rankOrder.value = departmentRankOrder || state.ranks.find((rank) => rank.name === form.elements.rank.value)?.order || rankHierarchy[normalizeRank(normalizedRank)] || member?.rankOrder || 10;
  form.elements.assignment.value = member?.assignment || "";
  form.elements.unitId.value = member?.unitId || "";
  form.elements.status.value = member?.status || "Active";
  form.elements.shift.value = member?.shift || "Day";
  form.elements.joinedAt.value = member?.joinedAt || new Date().toISOString().slice(0, 10);
  form.elements.certifications.value = (member?.certifications || []).join(", ");
  form.elements.discordId.value = member?.discordId || "";
  form.elements.notes.value = member?.notes || "";
  elements.memberDialog.showModal();
}

function showToast(message, isError = false) {
  elements.toast.textContent = message;
  elements.toast.classList.toggle("error-toast", isError);
  elements.toast.classList.add("visible");
  window.clearTimeout(showToast.timeout);
  showToast.timeout = window.setTimeout(() => elements.toast.classList.remove("visible"), 3200);
}

async function saveMember(event) {
  event.preventDefault();
  const form = elements.memberForm;
  const id = document.querySelector("#member-id").value;
  const formData = new FormData(form);
  const member = Object.fromEntries(formData.entries());
  const rankPreference = state.ranks.find((rank) => rank.name === member.rank);
  member.rank = member.rank || "Paramedic";
  const departmentRanks = state.departmentRanks[member.department];
  const departmentRankOrder = Array.isArray(departmentRanks) ? departmentRanks.indexOf(member.rank) + 1 : 0;
  member.rankOrder = departmentRankOrder || (rankPreference ? Number(rankPreference.order) : rankHierarchy[normalizeRank(member.rank)] || Number(member.rankOrder) || 20);
  member.certifications = member.certifications.split(",").map((item) => item.trim()).filter(Boolean);
  const errorBox = document.querySelector("#form-error");
  errorBox.hidden = true;
  try {
    await api(id ? `/api/roster/${encodeURIComponent(id)}` : "/api/roster", {
      method: id ? "PATCH" : "POST",
      body: JSON.stringify(member),
    });
    elements.memberDialog.close();
    showToast(id ? "Responder details updated." : "Responder added to the roster.");
    await loadRoster();
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  }
}

async function deleteMember(memberId) {
  const id = memberId || document.querySelector("#member-id").value;
  const member = state.members.find((entry) => entry.id === id);
  if (!member || !window.confirm(`Remove ${member.name} from the roster? This cannot be undone.`)) return;
  try {
    await api(`/api/roster/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (elements.memberDialog.open) elements.memberDialog.close();
    showToast("Responder removed from the roster.");
    await loadRoster();
  } catch (error) {
    if (elements.memberDialog.open) {
      const errorBox = document.querySelector("#form-error");
      errorBox.textContent = error.message;
      errorBox.hidden = false;
    } else {
      showToast(error.message, true);
    }
  }
}

const loginButton = document.querySelector("#login-button");
if (loginButton) loginButton.addEventListener("click", () => {
  window.location.assign("/api/auth/start");
});
const logoutButton = document.querySelector("#logout-button");
if (logoutButton) logoutButton.addEventListener("click", async () => {
  try {
    await api("/api/auth/logout", { method: "POST" });
    showToast("Signed out.");
    await loadRoster();
  } catch (error) {
    showToast(error.message, true);
  }
});
const addButton = document.querySelector("#add-button");
if (addButton) addButton.addEventListener("click", () => openEditor());
const columnButton = document.querySelector("#column-button");
if (columnButton) columnButton.addEventListener("click", openColumnEditor);
const repairLayoutButton = document.querySelector("#repair-layout-button");
if (repairLayoutButton) repairLayoutButton.addEventListener("click", repairRosterLayout);
const importButton = document.querySelector("#import-button");
if (importButton) importButton.addEventListener("click", () => {
  const form = document.querySelector("#import-form");
  const errorBox = document.querySelector("#import-error");
  const dialog = document.querySelector("#import-dialog");
  if (form) form.reset();
  if (errorBox) errorBox.hidden = true;
  if (dialog) dialog.showModal();
});
const importForm = document.querySelector("#import-form");
if (importForm) importForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const file = document.querySelector("#import-file").files[0];
  const mode = document.querySelector("#import-mode").value;
  const department = document.querySelector("#import-department").value;
  const errorBox = document.querySelector("#import-error");
  errorBox.hidden = true;
  if (!file) {
    errorBox.textContent = "Select an Excel or CSV file.";
    errorBox.hidden = false;
    return;
  }
  if (file.size > 9 * 1024 * 1024) {
    errorBox.textContent = "The spreadsheet must be smaller than 9 MB.";
    errorBox.hidden = false;
    return;
  }
  if (!/\.(xlsx|csv)$/i.test(file.name)) {
    errorBox.textContent = "Only .xlsx and .csv files are supported.";
    errorBox.hidden = false;
    return;
  }
  try {
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
      reader.onerror = () => reject(new Error("Could not read the selected file."));
      reader.readAsDataURL(file);
    });
    const result = await api("/api/roster/import", {
      method: "POST",
      body: JSON.stringify({ fileName: file.name, base64, mode, department }),
    });
    document.querySelector("#import-dialog").close();
    showToast(`Imported ${result.imported} responder${result.imported === 1 ? "" : "s"}.`);
    await loadRoster();
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  }
});
const columnForm = document.querySelector("#column-form");
if (columnForm) columnForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const items = [...document.querySelectorAll("#column-list .column-item")];
  const layout = {
    columnOrder: items.map((item) => item.dataset.column),
    hiddenColumns: items.filter((item) => !item.querySelector("input").checked).map((item) => item.dataset.column),
  };
  try {
    await api("/api/roster-layout", {
      method: "PUT",
      body: JSON.stringify({ ...layout, rowOrder: state.rowOrder, rankGroupOrder: state.rankGroupOrder }),
    });
    state.columnOrder = layout.columnOrder;
    state.hiddenColumns = layout.hiddenColumns;
    document.querySelector("#column-dialog").close();
    renderRoster();
    showToast("Roster column layout saved.");
  } catch (error) {
    showToast(error.message, true);
  }
});
const resetColumnsButton = document.querySelector("#reset-columns");
if (resetColumnsButton) resetColumnsButton.addEventListener("click", () => openColumnEditorWithDefault());

function preferenceDialogItem(type, item, index) {
  if (type === "rank") {
    return `<div class="preference-item" data-preference-type="rank">
      <span>${index + 1}</span>
      <input type="text" value="${escapeHtml(item.name)}" maxlength="100" aria-label="Rank name">
      <input type="number" min="1" max="99" value="${Number(item.order) || index + 1}" aria-label="Rank order">
      <button type="button" class="column-arrow" data-remove-preference aria-label="Remove rank">×</button>
    </div>`;
  }
  return `<div class="preference-item status-item" data-preference-type="status">
    <input type="color" value="${escapeHtml(item.color || "#ffffff")}" aria-label="Status color">
    <input type="text" value="${escapeHtml(item.name)}" maxlength="100" aria-label="Status name">
    <input type="color" value="${escapeHtml(item.textColor || "#111111")}" aria-label="Status text color">
    <button type="button" class="column-arrow" data-remove-preference aria-label="Remove status">×</button>
  </div>`;
}

function openPreferenceDialog() {
  const rankList = document.querySelector("#rank-preference-list");
  const statusList = document.querySelector("#status-preference-list");
  const departmentList = document.querySelector("#department-preference-list");
  if (!rankList || !statusList || !departmentList) return;
  rankList.innerHTML = state.ranks.map((item, index) => preferenceDialogItem("rank", item, index)).join("");
  statusList.innerHTML = state.statuses.map((item, index) => preferenceDialogItem("status", item, index)).join("");
  const defaultRanks = state.ranks.length
    ? state.ranks.slice().sort((a, b) => Number(a.order) - Number(b.order)).map((rank) => rank.name)
    : ["Director", "Assistant Director", "Operations Lead", "Lieutenant", "Senior Doctor", "Doctor", "Attending", "Senior Paramedic", "Lead Paramedic", "Paramedic", "Resident", "EMT"];
  departmentList.innerHTML = state.departments.map((name, index) => preferenceDepartmentItem(name, index, state.departmentRanks[name]?.length ? state.departmentRanks[name] : defaultRanks)).join("");
  refreshDepartmentPreferenceOrder();
  document.querySelector("#preference-dialog")?.showModal();
}

const preferenceButton = document.querySelector("#preference-button");
if (preferenceButton) preferenceButton.addEventListener("click", openPreferenceDialog);

const addRankPreference = document.querySelector("#add-rank-preference");
if (addRankPreference) addRankPreference.addEventListener("click", () => {
  const list = document.querySelector("#rank-preference-list");
  const index = list.querySelectorAll(".preference-item").length;
  list.insertAdjacentHTML("beforeend", preferenceDialogItem("rank", { name: "", order: index + 1 }, index));
});

const addStatusPreference = document.querySelector("#add-status-preference");
if (addStatusPreference) addStatusPreference.addEventListener("click", () => {
  const list = document.querySelector("#status-preference-list");
  list.insertAdjacentHTML("beforeend", preferenceDialogItem("status", { name: "", color: "#ffffff", textColor: "#111111" }, 0));
});

function preferenceDepartmentItem(name, index, ranks = []) {
  return `<div class="preference-item department-item">
    <div class="department-item-heading">
      <span class="department-position">${index + 1}</span>
      <input type="text" value="${escapeHtml(name)}" maxlength="100" aria-label="Department name" placeholder="Department">
      <button type="button" class="column-arrow" data-move-department="-1" aria-label="Move department up">↑</button>
      <button type="button" class="column-arrow" data-move-department="1" aria-label="Move department down">↓</button>
      <button type="button" class="column-arrow" data-remove-preference aria-label="Remove department">×</button>
    </div>
    <div class="department-rank-section">
      <div class="department-rank-heading"><span>Rank hierarchy <small>Highest rank first</small></span><button type="button" class="button button-outline rank-add-button" data-add-department-rank>+ Add rank</button></div>
      <div class="department-rank-list">${ranks.map((rank, rankIndex) => preferenceDepartmentRankItem(rank, rankIndex)).join("")}</div>
    </div>
  </div>`;
}

function preferenceDepartmentRankItem(rank, index) {
  return `<div class="department-rank-item">
    <span class="department-rank-position">${index + 1}</span>
    <input type="text" value="${escapeHtml(rank)}" maxlength="100" aria-label="Rank name" placeholder="Rank">
    <button type="button" class="column-arrow" data-move-department-rank="-1" aria-label="Move rank up">↑</button>
    <button type="button" class="column-arrow" data-move-department-rank="1" aria-label="Move rank down">↓</button>
    <button type="button" class="column-arrow" data-remove-department-rank aria-label="Remove rank">×</button>
  </div>`;
}

function refreshDepartmentPreferenceOrder() {
  const departmentItems = [...document.querySelectorAll("#department-preference-list > .department-item")];
  departmentItems.forEach((item, index) => {
    item.querySelector(".department-position").textContent = String(index + 1);
    item.querySelector('[data-move-department="-1"]').disabled = index === 0;
    item.querySelector('[data-move-department="1"]').disabled = index === departmentItems.length - 1;
    const rankItems = [...item.querySelectorAll(".department-rank-item")];
    rankItems.forEach((rankItem, rankIndex) => {
      rankItem.querySelector(".department-rank-position").textContent = String(rankIndex + 1);
      rankItem.querySelector('[data-move-department-rank="-1"]').disabled = rankIndex === 0;
      rankItem.querySelector('[data-move-department-rank="1"]').disabled = rankIndex === rankItems.length - 1;
    });
  });
}

document.querySelector("#add-department-preference")?.addEventListener("click", () => {
  const list = document.querySelector("#department-preference-list");
  const index = list.querySelectorAll(".preference-item").length;
  list.insertAdjacentHTML("beforeend", preferenceDepartmentItem("", index, []));
  refreshDepartmentPreferenceOrder();
});

document.querySelector("#preference-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const ranks = [...document.querySelectorAll("#rank-preference-list .preference-item")].map((item, index) => ({
    name: item.querySelectorAll("input")[0].value.trim(),
    order: Number(item.querySelectorAll("input")[1].value) || index + 1,
  })).filter((item) => item.name);
  const statuses = [...document.querySelectorAll("#status-preference-list .preference-item")].map((item) => ({
    name: item.querySelectorAll("input")[1].value.trim(),
    color: item.querySelectorAll("input")[0].value,
    textColor: item.querySelectorAll("input")[2].value,
  })).filter((item) => item.name);
  const departments = [];
  const departmentRanks = {};
  for (const item of document.querySelectorAll("#department-preference-list .preference-item")) {
    const name = item.querySelector(".department-item-heading input").value.trim();
    if (!name) continue;
    departments.push(name);
    departmentRanks[name] = [...new Set([...item.querySelectorAll(".department-rank-item input")]
      .map((input) => input.value.trim()).filter(Boolean))];
  }
  try {
    await api("/api/preferences", {
      method: "PUT",
      body: JSON.stringify({ ranks, statuses, departments, departmentRanks }),
    });
    state.ranks = ranks;
    state.statuses = statuses;
    state.departments = departments;
    state.departmentRanks = departmentRanks;
    document.querySelector("#preference-dialog")?.close();
    populateMemberPreferences();
    populateFilters();
    renderRoster();
    showToast("Rank structure and statuses saved. Use Repair layout to apply the new order.");
  } catch (error) {
    showToast(error.message, true);
  }
});

document.addEventListener("click", (event) => {
  const addDepartmentRank = event.target.closest("[data-add-department-rank]");
  if (addDepartmentRank) {
    const rankList = addDepartmentRank.closest(".department-item").querySelector(".department-rank-list");
    const index = rankList.querySelectorAll(".department-rank-item").length;
    rankList.insertAdjacentHTML("beforeend", preferenceDepartmentRankItem("", index));
    refreshDepartmentPreferenceOrder();
    return;
  }
  const moveDepartment = event.target.closest("[data-move-department]");
  if (moveDepartment) {
    const item = moveDepartment.closest(".department-item");
    const items = [...item.parentElement.querySelectorAll(":scope > .department-item")];
    const index = items.indexOf(item);
    const targetIndex = index + Number(moveDepartment.dataset.moveDepartment);
    if (targetIndex >= 0 && targetIndex < items.length) {
      if (targetIndex < index) item.parentElement.insertBefore(item, items[targetIndex]);
      else item.parentElement.insertBefore(items[targetIndex], item);
      refreshDepartmentPreferenceOrder();
    }
    return;
  }
  const moveDepartmentRank = event.target.closest("[data-move-department-rank]");
  if (moveDepartmentRank) {
    const item = moveDepartmentRank.closest(".department-rank-item");
    const items = [...item.parentElement.querySelectorAll(".department-rank-item")];
    const index = items.indexOf(item);
    const targetIndex = index + Number(moveDepartmentRank.dataset.moveDepartmentRank);
    if (targetIndex >= 0 && targetIndex < items.length) {
      if (targetIndex < index) item.parentElement.insertBefore(item, items[targetIndex]);
      else item.parentElement.insertBefore(items[targetIndex], item);
      refreshDepartmentPreferenceOrder();
    }
    return;
  }
  const removeDepartmentRank = event.target.closest("[data-remove-department-rank]");
  if (removeDepartmentRank) {
    removeDepartmentRank.closest(".department-rank-item").remove();
    refreshDepartmentPreferenceOrder();
    return;
  }
  const removeButton = event.target.closest("[data-remove-preference]");
  if (removeButton) {
    removeButton.closest(".preference-item")?.remove();
    refreshDepartmentPreferenceOrder();
  }
});

function openColumnEditorWithDefault() {
  state.columnOrder = ["number", "name", "department", "rank", "assignment", "unitId", "shift", "status", "certifications"];
  state.hiddenColumns = [];
  openColumnEditor();
}
const retryButton = document.querySelector("#retry-button");
if (retryButton) retryButton.addEventListener("click", loadRoster);
const clearFiltersButton = document.querySelector("#clear-filters");
if (clearFiltersButton) clearFiltersButton.addEventListener("click", clearFilters);
const emptyClearButton = document.querySelector("#empty-clear");
if (emptyClearButton) emptyClearButton.addEventListener("click", clearFilters);
elements.search.addEventListener("input", (event) => setFilter("query", event.target.value));
elements.department.addEventListener("change", (event) => setFilter("department", event.target.value));
elements.status.addEventListener("change", (event) => setFilter("status", event.target.value));
elements.shift.addEventListener("change", (event) => setFilter("shift", event.target.value));
elements.certification.addEventListener("change", (event) => setFilter("certification", event.target.value));
if (elements.memberForm) {
  elements.memberForm.addEventListener("submit", saveMember);
  const rankSelect = elements.memberForm.elements.rank;
  if (rankSelect) rankSelect.addEventListener("change", () => {
    const rank = rankSelect.value;
    const departmentRanks = state.departmentRanks[elements.memberForm.elements.department.value];
    const departmentOrder = Array.isArray(departmentRanks) ? departmentRanks.indexOf(rank) + 1 : 0;
    const globalOrder = state.ranks.find((item) => item.name === rank)?.order;
    if (departmentOrder || globalOrder || rankHierarchy[rank]) {
      elements.memberForm.elements.rankOrder.value = departmentOrder || globalOrder || rankHierarchy[rank];
    }
  });
  elements.memberForm.elements.department.addEventListener("change", () => {
    const previousRank = rankSelect.value;
    populateMemberPreferences();
    const departmentRanks = state.departmentRanks[elements.memberForm.elements.department.value];
    if (Array.isArray(departmentRanks) && departmentRanks.length && !departmentRanks.includes(previousRank)) {
      rankSelect.value = departmentRanks[0];
    }
    const rank = rankSelect.value;
    const departmentOrder = Array.isArray(departmentRanks) ? departmentRanks.indexOf(rank) + 1 : 0;
    elements.memberForm.elements.rankOrder.value = departmentOrder || state.ranks.find((item) => item.name === rank)?.order || rankHierarchy[rank] || 20;
  });
}
const deleteButton = document.querySelector("#delete-button");
if (deleteButton) deleteButton.addEventListener("click", deleteMember);
document.querySelectorAll("[data-close]").forEach((button) => {
  button.addEventListener("click", () => document.querySelector(`#${button.dataset.close}`).close());
});
const rosterBody = document.querySelector("#roster-body");
if (rosterBody) rosterBody.addEventListener("click", (event) => {
  const selectCheckbox = event.target.closest("[data-select-member]");
  if (selectCheckbox) {
    event.stopPropagation();
    return;
  }
  const editButton = event.target.closest("[data-action='edit']");
  if (editButton) {
    event.stopPropagation();
    openEditor(state.members.find((member) => member.id === editButton.dataset.id));
    return;
  }
  const removeButton = event.target.closest("[data-action='delete']");
  if (removeButton) {
    event.stopPropagation();
    deleteMember(removeButton.dataset.id);
    return;
  }
  const row = event.target.closest(".member-row");
  if (row) showProfile(state.members.find((member) => member.id === row.dataset.id));
});
if (rosterBody) rosterBody.addEventListener("keydown", (event) => {
  if ((event.key === "Enter" || event.key === " ") && event.target.matches(".member-row")) {
    event.preventDefault();
    showProfile(state.members.find((member) => member.id === event.target.dataset.id));
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) {
    event.preventDefault();
    elements.search.focus();
  }
});

const oauthError = new URLSearchParams(window.location.search).get("auth_error");
if (oauthError) {
  showToast("Discord sign-in could not be completed. Please try again.", true);
  const cleanUrl = `${window.location.origin}${window.location.pathname}`;
  window.history.replaceState({}, document.title, cleanUrl);
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    void refreshPendingApplicationBadge();
    refreshRosterIfNeeded();
  }
});

function refreshRosterIfNeeded() {
  if (document.hidden || Date.now() - lastRosterLoadAt < 15_000) return;
  if (document.querySelector("dialog[open]") || state.selectedMemberIds.length) return;
  if (document.querySelector("#bulk-department-target")?.value) return;
  void loadRoster();
}

window.addEventListener("focus", refreshRosterIfNeeded);
window.setInterval(refreshRosterIfNeeded, 60_000);
loadRoster();
