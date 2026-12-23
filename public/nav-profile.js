function renderDiscordProfile(element, user, displayName = user?.username || "") {
  const profile = typeof element === "string" ? document.querySelector(element) : element;
  if (!profile) return;

  const avatar = profile.querySelector("[data-profile-avatar]");
  const fallback = profile.querySelector("[data-profile-fallback]");
  const name = profile.querySelector("[data-profile-name]");
  const label = String(displayName || "").trim();
  const initials = label.split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("").toUpperCase();

  profile.hidden = !user?.authenticated;
  if (name) name.textContent = label;
  if (fallback) fallback.textContent = initials || "D";
  if (avatar) {
    const url = user?.avatarUrl || "";
    avatar.hidden = !url;
    avatar.onerror = () => {
      avatar.hidden = true;
      if (fallback) fallback.hidden = false;
    };
    if (url) {
      avatar.src = url;
      if (fallback) fallback.hidden = true;
    } else {
      avatar.removeAttribute("src");
      if (fallback) fallback.hidden = false;
    }
  }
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
