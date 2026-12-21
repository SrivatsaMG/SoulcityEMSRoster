const config = window.SOULCITY_CONFIG || {};
const supabase = config.url && config.anonKey && window.supabase?.createClient
  ? window.supabase.createClient(config.url, config.anonKey)
  : null;

function toast(message, isError = false) {
  const element = document.querySelector("#access-toast");
  element.textContent = message;
  element.classList.toggle("error-toast", isError);
  element.classList.add("visible");
  window.clearTimeout(toast.timeout);
  toast.timeout = window.setTimeout(() => element.classList.remove("visible"), 3200);
}

async function api(path, options = {}) {
  let headers = { "Content-Type": "application/json" };
  if (supabase) {
    const { data } = await supabase.auth.getSession();
    if (data.session?.access_token) {
      headers.Authorization = `Bearer ${data.session.access_token}`;
    }
  }
  const response = await fetch(path, { ...options, headers: { ...headers, ...options.headers } });
  const result = await response.json();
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
  const body = document.querySelector("#access-list-body");
  body.innerHTML = result.users.map((entry) => `
    <tr>
      <td><strong>${escapeHtml(entry.displayName || entry.discordId)}</strong><br><span class="account-name">${escapeHtml(entry.discordId)}</span></td>
      ${["edit_roster", "delete_roster", "manage_staff_roles", "manage_roster_layout", "sync_google_sheet", "view_internal_notes"].map((key) =>
        `<td><input type="checkbox" ${entry.permissions[key] ? "checked" : ""} data-user-permission="${escapeHtml(key)}" data-discord-id="${escapeHtml(entry.discordId)}"></td>`
      ).join("")}
      <td><button class="button button-danger" type="button" data-remove-user="${escapeHtml(entry.discordId)}">Remove</button></td>
    </tr>
  `).join("");
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

async function saveEntry(discordId, displayName, permissions) {
  await api(`/api/access/${encodeURIComponent(discordId)}`, {
    method: "PUT",
    body: JSON.stringify({ displayName, permissions }),
  });
}

document.querySelector("#access-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const discordId = document.querySelector("#access-discord-id").value.trim();
  const displayName = document.querySelector("#access-display-name").value.trim();
  if (!/^[0-9]{5,32}$/.test(discordId)) {
    toast("Enter a valid numeric Discord user ID.", true);
    return;
  }
  try {
    await saveEntry(discordId, displayName, permissionValues());
    toast("Access updated.");
    document.querySelector("#access-form").reset();
    setPermissionValues();
    await loadUsers();
  } catch (error) {
    toast(error.message, true);
  }
});

document.querySelector("#access-list-body").addEventListener("change", async (event) => {
  const checkbox = event.target.closest("[data-user-permission]");
  if (!checkbox) return;
  try {
    const discordId = checkbox.dataset.discordId;
    const row = checkbox.closest("tr");
    const permissions = {};
    row.querySelectorAll("[data-user-permission]").forEach((input) => {
      permissions[input.dataset.userPermission] = input.checked;
    });
    const displayName = row.querySelector("strong").textContent;
    await saveEntry(discordId, displayName, permissions);
    toast("Permission updated.");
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
  if (supabase) await supabase.auth.signOut();
  window.location.href = "/";
});

async function initialize() {
  try {
    const me = await api("/api/me");
    if (!me.isSuperAdmin) {
      window.location.href = "/";
      return;
    }
    document.querySelector("#access-account").textContent = `Super admin · ${me.username}`;
    document.querySelector("#access-signout").hidden = false;
    await loadUsers();
  } catch (error) {
    toast(error.message, true);
  }
}

initialize();
