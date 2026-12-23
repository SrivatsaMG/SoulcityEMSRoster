const profilePermissionLabels = {
  manage_access: "Manage access",
  manage_requests: "Manage applications",
  edit_roster: "Edit roster",
  delete_roster: "Remove responders",
  manage_staff_roles: "Manage staff roles",
  manage_roster_layout: "Manage layout",
  sync_google_sheet: "Sync roster",
  view_internal_notes: "View internal notes",
};

function ensureProfileMenu(profile) {
  if (profile.dataset.profileMenuReady === "true") return;
  const panelId = `${profile.id || "discord-profile"}-panel`;
  profile.classList.add("profile-menu");
  profile.innerHTML = `
    <button class="profile-trigger" type="button" aria-expanded="false" aria-controls="${panelId}">
      <span class="profile-trigger-avatar">
        <img class="discord-avatar" data-profile-avatar alt="" hidden>
        <span class="discord-avatar-fallback" data-profile-fallback aria-hidden="true"></span>
      </span>
      <span class="profile-trigger-copy">
        <span class="account-name" data-profile-name></span>
        <span class="profile-trigger-role" data-profile-role></span>
      </span>
      <span class="profile-chevron" aria-hidden="true">⌄</span>
    </button>
    <section class="profile-panel" id="${panelId}" aria-label="Discord profile" hidden>
      <div class="profile-panel-heading">
        <img class="discord-avatar profile-panel-avatar" data-profile-avatar alt="" hidden>
        <span class="discord-avatar-fallback profile-panel-avatar" data-profile-fallback aria-hidden="true"></span>
        <div class="profile-panel-identity">
          <strong data-profile-display></strong>
          <span>Signed in with Discord</span>
        </div>
      </div>
      <dl class="profile-details">
        <div><dt>Account access</dt><dd data-profile-account-type></dd></div>
        <div><dt>Discord user ID</dt><dd class="profile-user-id" data-profile-discord-id></dd></div>
      </dl>
      <div class="profile-permissions" data-profile-permissions hidden></div>
    </section>
  `;
  const trigger = profile.querySelector(".profile-trigger");
  const panel = profile.querySelector(".profile-panel");
  const closeMenu = () => {
    trigger.setAttribute("aria-expanded", "false");
    panel.hidden = true;
    profile.classList.remove("profile-menu-open");
  };
  trigger.addEventListener("click", () => {
    const opening = trigger.getAttribute("aria-expanded") !== "true";
    trigger.setAttribute("aria-expanded", String(opening));
    panel.hidden = !opening;
    profile.classList.toggle("profile-menu-open", opening);
  });
  document.addEventListener("click", (event) => {
    if (!profile.contains(event.target)) closeMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden) {
      closeMenu();
      trigger.focus();
    }
  });
  profile.dataset.profileMenuReady = "true";
}

function profileAccessLabel(user) {
  if (user?.isSuperAdmin) return "Super administrator";
  if (user?.isAdmin) return "Roster administrator";
  if (user?.canManageRequests) return "Request manager";
  if (user?.permissions?.length) return "Authorized staff";
  return "EMS community member";
}

function renderDiscordProfile(element, user, displayName = user?.username || "") {
  const profile = typeof element === "string" ? document.querySelector(element) : element;
  if (!profile) return;
  ensureProfileMenu(profile);

  const label = String(displayName || "").trim();
  const initials = label.split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("").toUpperCase();
  const avatarUrl = user?.avatarUrl || "";
  profile.hidden = !user?.authenticated;
  profile.querySelectorAll("[data-profile-name]").forEach((name) => {
    name.textContent = label;
  });
  profile.querySelector("[data-profile-role]").textContent = profileAccessLabel(user);
  profile.querySelector("[data-profile-display]").textContent = user?.username || label || "Discord member";
  profile.querySelector("[data-profile-account-type]").textContent = profileAccessLabel(user);
  profile.querySelector("[data-profile-discord-id]").textContent = user?.discordId || "Unavailable";

  const permissionContainer = profile.querySelector("[data-profile-permissions]");
  const permissionLabels = user?.isSuperAdmin
    ? ["Full administrator access"]
    : (user?.permissions || []).map((permission) => profilePermissionLabels[permission]).filter(Boolean);
  permissionContainer.replaceChildren();
  permissionLabels.forEach((permission) => {
    const badge = document.createElement("span");
    badge.className = "profile-permission-badge";
    badge.textContent = permission;
    permissionContainer.append(badge);
  });
  permissionContainer.hidden = permissionLabels.length === 0;

  profile.querySelectorAll("[data-profile-fallback]").forEach((fallback) => {
    fallback.textContent = initials || "D";
    fallback.hidden = Boolean(avatarUrl);
  });
  profile.querySelectorAll("[data-profile-avatar]").forEach((avatar) => {
    avatar.onerror = () => {
      avatar.hidden = true;
      const fallback = avatar.parentElement.querySelector("[data-profile-fallback]");
      if (fallback) fallback.hidden = false;
    };
    avatar.hidden = !avatarUrl;
    if (avatarUrl) avatar.src = avatarUrl;
    else avatar.removeAttribute("src");
  });
}

const autoProfile = document.querySelector("[data-auto-discord-profile]");
if (autoProfile) {
  fetch("/api/me", { credentials: "same-origin" })
    .then(async (response) => {
      if (!response.ok) throw new Error(`Profile request failed (${response.status}).`);
      return response.json();
    })
    .then((user) => renderDiscordProfile(autoProfile, user))
    .catch((error) => console.warn("Could not load the Discord profile.", error));
}
