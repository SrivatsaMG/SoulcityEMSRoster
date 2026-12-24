function toast(message, isError = false) {
  const element = document.querySelector("#access-toast");
  element.textContent = message;
  element.classList.toggle("error-toast", isError);
  element.classList.add("visible");
  window.clearTimeout(toast.timeout);
  toast.timeout = window.setTimeout(() => element.classList.remove("visible"), 3200);
}

async function api(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...options.headers };
  const response = await fetch(path, {
    ...options,
    credentials: "same-origin",
    headers,
  });
  const responseText = await response.text();
  let result = {};
  if (responseText) {
    try {
      result = JSON.parse(responseText);
    } catch {
      const detail = responseText.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
      throw new Error(`${path} returned an unexpected response (HTTP ${response.status})${detail ? `: ${detail}` : "."}`);
    }
  }
  if (!response.ok) throw new Error(result.error || "Request failed.");
  return result;
}

function permissionValues() {
  return Object.fromEntries(
    [...document.querySelectorAll("#access-permissions-form input")].map((input) => [
      input.value,
      input.checked,
    ]),
  );
}

function setPermissionValues(permissions = {}) {
  document.querySelectorAll("#access-permissions-form input").forEach((input) => {
    input.checked = Boolean(permissions[input.value]);
  });
}

async function loadUsers() {
  const result = await api("/api/access");
  accessUsers = result.users || [];
  const body = document.querySelector("#access-list-body");
  renderRoles();
  if (!accessUsers.length) {
    body.innerHTML = '<tr><td colspan="12" class="access-empty">No users have been granted custom access yet.</td></tr>';
    return;
  }
  body.innerHTML = accessUsers.map((entry) => `
    <tr>
      <td><strong>${escapeHtml(entry.displayName || entry.discordId)}</strong><br><span class="account-name">${escapeHtml(entry.discordId)}</span></td>
      <td>${roles.map((role) => `<label class="role-row-check"><input type="checkbox" ${(entry.roleIds || []).includes(role.id) ? "checked" : ""} data-user-role="${escapeHtml(role.id)}" data-discord-id="${escapeHtml(entry.discordId)}"> ${escapeHtml(role.name)}</label>`).join("") || "—"}</td>
      <td>${renderEffectivePermissions(entry)}</td>
      ${["manage_access", "manage_requests", "edit_roster", "delete_roster", "manage_staff_roles", "manage_roster_layout", "sync_google_sheet", "view_internal_notes"].map((key) =>
        `<td><input type="checkbox" ${entry.permissions[key] ? "checked" : ""} data-user-permission="${escapeHtml(key)}" data-discord-id="${escapeHtml(entry.discordId)}"></td>`
      ).join("")}
      <td><button class="button button-danger" type="button" data-remove-user="${escapeHtml(entry.discordId)}">Remove</button></td>
    </tr>
  `).join("");
}

async function loadAccessAudit() {
  const result = await api("/api/access-audit");
  const list = document.querySelector("#access-audit-list");
  list.innerHTML = result.entries?.length ? result.entries.map((entry) => `
    <article class="access-audit-entry">
      <div><strong>${escapeHtml(entry.action)}</strong><span>${escapeHtml(entry.target_type)} · ${escapeHtml(entry.target_name || entry.target_id)}</span></div>
      <div><strong>${escapeHtml(entry.actor_name || entry.actor_discord_id)}</strong><span>${escapeHtml(entry.actor_discord_id)} · ${escapeHtml(new Date(entry.created_at).toLocaleString())}</span></div>
      <details><summary>Before / after</summary><pre>${escapeHtml(JSON.stringify({ before: entry.before_state, after: entry.after_state }, null, 2))}</pre></details>
    </article>
  `).join("") : '<p class="access-empty">No access changes have been logged yet.</p>';
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

async function saveEntry(discordId, displayName, permissions, roleIds = []) {
  await api(`/api/access/${encodeURIComponent(discordId)}`, {
    method: "PUT",
    body: JSON.stringify({ displayName, permissions, roleIds }),
  });
}

let roles = [];
let accessUsers = [];
let lastAccessDataLoadAt = 0;
const permissionLabels = {
  manage_access: "Manage access",
  manage_requests: "Manage requests",
  edit_roster: "Edit roster",
  delete_roster: "Delete entries",
  manage_staff_roles: "Manage staff roles",
  manage_roster_layout: "Arrange columns",
  sync_google_sheet: "Sync Google Sheet",
  view_internal_notes: "View internal notes",
};

function effectivePermissions(entry) {
  const effective = { ...(entry.permissions || {}) };
  for (const role of roles) {
    if ((entry.roleIds || []).includes(role.id)) {
      for (const [permission, allowed] of Object.entries(role.permissions || {})) {
        if (allowed) effective[permission] = true;
      }
    }
  }
  return effective;
}

function renderEffectivePermissions(entry) {
  const permissions = effectivePermissions(entry);
  const granted = Object.keys(permissionLabels).filter((permission) => permissions[permission]);
  return granted.length
    ? `<div class="effective-permissions">${granted.map((permission) => `<span>${escapeHtml(permissionLabels[permission])}</span>`).join("")}</div>`
    : '<span class="no-effective-permissions">No permissions</span>';
}

async function loadRoles() {
  lastAccessDataLoadAt = Date.now();
  const result = await api("/api/access-roles");
  roles = result.roles || [];
  renderRoles();
  renderRoleAssignment();
}

function renderRoles() {
  const list = document.querySelector("#role-list");
  if (!list) return;
  list.innerHTML = roles.map((role) => {
    const permissionCount = Object.values(role.permissions || {}).filter(Boolean).length;
    const members = accessUsers.filter((user) => (user.roleIds || []).includes(role.id));
    const memberList = members.length
      ? members.map((user) => `<li><strong>${escapeHtml(user.displayName || user.discordId)}</strong><span>${escapeHtml(user.discordId)}</span></li>`).join("")
      : '<li class="role-no-members">No users assigned</li>';
    return `<article class="role-card">
      <div class="role-card-heading"><strong>${escapeHtml(role.name)}</strong><span>${permissionCount} permissions</span></div>
      <button class="button button-outline" type="button" data-edit-role="${escapeHtml(role.id)}">Edit role name</button>
      <form class="role-name-edit" data-role-name-form="${escapeHtml(role.id)}" hidden>
        <label>Role name<input name="name" maxlength="100" required value="${escapeHtml(role.name)}"></label>
        <div><button class="button button-primary" type="submit">Save name</button><button class="button button-outline" type="button" data-cancel-role-name>Cancel</button></div>
      </form>
      <div class="role-members"><span class="role-members-title">Assigned users (${members.length})</span><ul>${memberList}</ul></div>
      <button class="button button-danger" type="button" data-delete-role="${escapeHtml(role.id)}">Delete role</button>
    </article>`;
  }).join("");
}

function renderRoleAssignment(selectedRoleIds = []) {
  const container = document.querySelector("#role-assignment");
  if (!container) return;
  container.innerHTML = roles.map((role) => `
    <label><input type="checkbox" value="${escapeHtml(role.id)}" ${selectedRoleIds.includes(role.id) ? "checked" : ""}> ${escapeHtml(role.name)}</label>
  `).join("");
}

document.querySelector("#access-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const discordId = document.querySelector("#access-discord-id").value.trim();
  const displayName = document.querySelector("#access-display-name").value.trim();
  const roleIds = [...document.querySelectorAll("#role-assignment input:checked")].map((input) => input.value);
  if (!/^[0-9]{5,32}$/.test(discordId)) {
    toast("Enter a valid numeric Discord user ID.", true);
    return;
  }
  try {
    await saveEntry(discordId, displayName, permissionValues(), roleIds);
    toast("Access updated.");
    document.querySelector("#access-form").reset();
    setPermissionValues();
    renderRoleAssignment();
    await loadUsers();
  } catch (error) {
    toast(error.message, true);
  }
});

document.querySelector("#access-list-body").addEventListener("change", async (event) => {
  const permissionCheckbox = event.target.closest("[data-user-permission]");
  const roleCheckbox = event.target.closest("[data-user-role]");
  if (!permissionCheckbox && !roleCheckbox) return;
  try {
    const checkbox = permissionCheckbox || roleCheckbox;
    const discordId = checkbox.dataset.discordId;
    const row = checkbox.closest("tr");
    const permissions = {};
    row.querySelectorAll("[data-user-permission]").forEach((input) => {
      permissions[input.dataset.userPermission] = input.checked;
    });
    const roleIds = [...row.querySelectorAll("[data-user-role]:checked")].map((input) => input.dataset.userRole);
    const displayName = row.querySelector("strong").textContent;
    await saveEntry(discordId, displayName, permissions, roleIds);
    toast("Permission updated.");
    await loadUsers();
  } catch (error) {
    toast(error.message, true);
    await loadUsers();
  }
});

document.querySelector("#access-list-body").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-remove-user]");
  if (!button) return;
  if (!window.confirm("Remove this user's custom permissions?")) return;
  try {
    await api(`/api/access/${encodeURIComponent(button.dataset.removeUser)}`, { method: "DELETE" });
    toast("Access removed.");
    await loadUsers();
  } catch (error) {
    toast(error.message, true);
  }
});

document.querySelector("#role-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = document.querySelector("#role-name").value.trim();
  if (!name) return;
  const permissions = Object.fromEntries(
    [...document.querySelectorAll("#role-permissions input")].map((input) => [input.value, input.checked]),
  );
  try {
    await api("/api/access-roles", {
      method: "POST",
      body: JSON.stringify({ name, permissions }),
    });
    toast("Role created.");
    document.querySelector("#role-form").reset();
    await loadRoles();
    await loadUsers();
  } catch (error) {
    toast(error.message, true);
  }
});

document.querySelector("#role-list").addEventListener("click", async (event) => {
  const editButton = event.target.closest("[data-edit-role]");
  if (editButton) {
    const form = editButton.closest(".role-card")?.querySelector("[data-role-name-form]");
    if (form) {
      form.hidden = false;
      form.querySelector("input").focus();
    }
    return;
  }
  if (event.target.closest("[data-cancel-role-name]")) {
    const form = event.target.closest("[data-role-name-form]");
    if (form) {
      const role = roles.find((item) => item.id === form.dataset.roleNameForm);
      form.querySelector("input").value = role?.name || "";
      form.hidden = true;
    }
    return;
  }
  const button = event.target.closest("[data-delete-role]");
  if (!button) return;
  if (!window.confirm("Delete this role? Users assigned to it will lose inherited permissions.")) return;
  try {
    await api(`/api/access-roles/${encodeURIComponent(button.dataset.deleteRole)}`, { method: "DELETE" });
    toast("Role deleted.");
    await loadRoles();
    await loadUsers();
  } catch (error) {
    toast(error.message, true);
  }
});

document.querySelector("#role-list").addEventListener("submit", async (event) => {
  const form = event.target.closest("[data-role-name-form]");
  if (!form) return;
  event.preventDefault();
  const name = form.querySelector("input").value.trim();
  if (!name) {
    toast("Enter a role name.", true);
    return;
  }
  try {
    await api(`/api/access-roles/${encodeURIComponent(form.dataset.roleNameForm)}`, {
      method: "PUT",
      body: JSON.stringify({ name }),
    });
    toast("Role name updated.");
    await loadRoles();
    await loadUsers();
  } catch (error) {
    toast(error.message, true);
  }
});

document.querySelector("#migrate-sheet-button").addEventListener("click", async () => {
  if (!window.confirm("Copy the current Google Sheet roster into Supabase once?")) return;
  try {
    const result = await api("/api/roster/migrate-sheet", { method: "POST", body: "{}" });
    toast(`Migrated ${result.migrated} roster entries to Supabase.`);
  } catch (error) {
    toast(error.message, true);
  }
});

document.querySelector("#access-signout").addEventListener("click", async () => {
  try {
    await api("/api/auth/logout", { method: "POST" });
    window.location.href = "/";
  } catch (error) {
    toast(error.message, true);
  }
});

document.querySelector("#refresh-access-audit").addEventListener("click", async () => {
  try { await loadAccessAudit(); }
  catch (error) { toast(error.message, true); }
});

function hasUnsavedAccessChanges() {
  const activeElement = document.activeElement;
  if (activeElement.matches("input, textarea, select")
    && activeElement.closest("#role-form, #access-form, #role-list")) return true;
  if (document.querySelector(".role-name-edit:not([hidden])")) return true;
  if (document.querySelector("#role-name").value.trim()) return true;
  if (document.querySelector("#access-discord-id").value.trim()
    || document.querySelector("#access-display-name").value.trim()) return true;
  return document.querySelector(
    "#role-permissions input:checked, #role-assignment input:checked",
  ) !== null;
}

async function refreshAccessDataIfSafe() {
  if (document.hidden || Date.now() - lastAccessDataLoadAt < 15_000 || hasUnsavedAccessChanges()) return;
  lastAccessDataLoadAt = Date.now();
  try {
    await loadRoles();
    await Promise.all([loadUsers(), loadAccessAudit()]);
  } catch (error) {
    console.warn("Could not refresh access management data.", error);
  }
}

function startAccessDataRefresh() {
  window.setInterval(refreshAccessDataIfSafe, 60_000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void refreshAccessDataIfSafe();
  });
  window.addEventListener("focus", refreshAccessDataIfSafe);
}

async function initialize() {
  try {
    const me = await api("/api/me");
    if (!me.isSuperAdmin && !me.permissions?.includes("manage_access")) {
      window.location.href = "/";
      return;
    }
    renderDiscordProfile("#access-profile", me, me.username);
    document.querySelector("#access-signout").hidden = false;
    await loadRoles();
    await loadUsers();
    await loadAccessAudit();
    startAccessDataRefresh();
  } catch (error) {
    toast(error.message, true);
  }
}

initialize();
