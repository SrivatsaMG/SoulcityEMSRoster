function toast(message, isError = false) {
  const element = document.querySelector("#loa-toast");
  element.textContent = message;
  element.classList.toggle("error-toast", isError);
  element.classList.add("visible");
  window.clearTimeout(toast.timeout);
  toast.timeout = window.setTimeout(() => element.classList.remove("visible"), 3200);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...options.headers },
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

function followingDate(value) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

let lastHistoryLoadAt = 0;

async function loadHistory() {
  lastHistoryLoadAt = Date.now();
  const result = await api("/api/loa");
  const profile = result.profile || {};
  const requests = result.requests || [];
  const latestLoa = requests.find((request) => (
    request.request_type === "loa" && request.discord_id === profile.discordId
  ));
  const hasOpenLoa = ["pending", "approved"].includes(latestLoa?.status);
  const latestResignation = requests.find((request) => request.request_type === "resignation");
  setRequestFormAvailability(
    document.querySelector("#loa-form"),
    document.querySelector("#loa-lock-message"),
    !hasOpenLoa,
    "You already have a pending or active LOA request. You can apply again after it has been rejected or ended.",
  );
  setRequestFormAvailability(
    document.querySelector("#resignation-form"),
    document.querySelector("#resignation-lock-message"),
    !latestResignation || latestResignation.status === "reinitiated",
    "A resignation has already been submitted. Ask the team to reinitiate it before submitting another.",
  );
  document.querySelector("#loa-profile").innerHTML = `Signed in as <strong>${escapeHtml(profile.name || "Discord member")}</strong> · ${escapeHtml(profile.rank || "Role unavailable")}${profile.department ? ` · ${escapeHtml(profile.department)}` : ""}`;
  document.querySelector("#loa-history").innerHTML = requests.map((request) => `
    <article class="loa-request-card">
      <strong>${escapeHtml((request.request_type === "resignation" ? "RESIGNATION · " : "LOA · ") + request.status.toUpperCase())}</strong>
      <span>${escapeHtml(request.applicant_name)} · ${escapeHtml(request.applicant_rank || "Role unavailable")}</span>
      <span>${escapeHtml(request.request_type === "resignation"
        ? `From: ${request.start_date}`
        : `${request.start_date} to ${request.end_date}`)}</span>
      <p>${escapeHtml(request.reason)}</p>
      ${request.status === "approved"
        ? `<small>Approved By: ${escapeHtml(request.reviewer_name || "Administrator")}</small>`
        : ""}
      ${request.decision_note ? `<small>${escapeHtml(request.decision_note)}</small>` : ""}
      ${request.extension_status === "pending"
        ? `<p class="extension-status-note">Extension to ${escapeHtml(request.extension_requested_end_date)} is waiting for team approval.</p>`
        : request.extension_status === "approved"
          ? `<p class="extension-status-note">Extension approved through ${escapeHtml(request.end_date)} by ${escapeHtml(request.extension_reviewer_name || "the team")}.</p>`
          : request.extension_status === "rejected"
            ? `<p class="extension-status-note">Extension to ${escapeHtml(request.extension_requested_end_date || "the requested date")} was not approved.${request.extension_decision_note ? ` ${escapeHtml(request.extension_decision_note)}` : ""}</p>`
            : ""}
      ${request.extension_reason
        ? `<p class="extension-status-note">Extension reason: ${escapeHtml(request.extension_reason)}</p>`
        : ""}
      ${request.request_type === "loa" && request.status === "approved" && request.discord_id === profile.discordId
        ? `${request.extension_status !== "pending"
          ? `<section class="loa-extension-box">
              <div class="loa-extension-heading">
                <div><span>LOA EXTENSION</span><strong>Need more time?</strong></div>
                <small>Current end date: ${escapeHtml(request.end_date)}</small>
              </div>
              <div class="loa-extension-grid">
                <label>New end date<input type="date" data-extension-date-for="${escapeHtml(request.id)}" min="${escapeHtml(followingDate(request.end_date))}" required></label>
                <label class="loa-reason">Reason for extension<textarea data-extension-reason-for="${escapeHtml(request.id)}" maxlength="500" minlength="5" placeholder="Briefly explain why you need an extension." required></textarea></label>
              </div>
              <div class="loa-extension-actions">
                <button class="button button-outline" type="button" data-end-loa="${escapeHtml(request.id)}">End my LOA</button>
                <button class="button button-primary" type="button" data-request-extension="${escapeHtml(request.id)}">Submit extension</button>
              </div>
            </section>`
          : `<div class="loa-extension-actions loa-extension-ended"><button class="button button-outline" type="button" data-end-loa="${escapeHtml(request.id)}">End my LOA</button></div>`}`
        : ""}
    </article>
  `).join("") || "<p>No LOA requests submitted.</p>";
}

function hasUnsavedRequestChanges() {
  const fields = document.querySelectorAll(
    "#loa-form input, #loa-form textarea, #resignation-form input, #resignation-form textarea, #loa-history input, #loa-history textarea",
  );
  if ([...fields].some((field) => field.value.trim())) return true;
  return document.activeElement.matches("input, textarea")
    && document.activeElement.closest("#loa-form, #resignation-form, #loa-history");
}

async function refreshHistoryIfSafe(force = false) {
  if (document.hidden || (!force && Date.now() - lastHistoryLoadAt < 5_000) || hasUnsavedRequestChanges()) return;
  lastHistoryLoadAt = Date.now();
  try {
    await loadHistory();
  } catch (error) {
    console.warn("Could not refresh LOA request history.", error);
  }
}

function startHistoryRefresh() {
  window.setInterval(refreshHistoryIfSafe, 5_000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void refreshHistoryIfSafe(true);
  });
  window.addEventListener("focus", () => void refreshHistoryIfSafe(true));
}

function setRequestFormAvailability(form, messageElement, allowed, message) {
  form.querySelectorAll("input, textarea, button").forEach((control) => {
    control.disabled = !allowed;
  });
  messageElement.textContent = allowed ? "" : message;
  messageElement.hidden = allowed;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function selectRequest(type) {
  const isLoa = type === "loa";
  document.querySelector("#loa-form").hidden = !isLoa;
  document.querySelector("#resignation-form").hidden = isLoa;
  document.querySelector("#loa-tab").className = `button ${isLoa ? "button-primary" : "button-outline"}`;
  document.querySelector("#resignation-tab").className = `button ${isLoa ? "button-outline" : "button-primary"}`;
}

document.querySelector("#loa-tab").addEventListener("click", () => {
  selectRequest("loa");
  void refreshHistoryIfSafe(true);
});
document.querySelector("#resignation-tab").addEventListener("click", () => {
  selectRequest("resignation");
  void refreshHistoryIfSafe(true);
});

document.querySelector("#loa-history").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-end-loa], [data-request-extension]");
  if (!button) return;
  const isExtensionRequest = Boolean(button.dataset.requestExtension);
  const requestId = button.dataset.requestExtension || button.dataset.endLoa;
  const endDate = isExtensionRequest
    ? document.querySelector(`[data-extension-date-for="${CSS.escape(requestId)}"]`)?.value
    : "";
  const reason = isExtensionRequest
    ? document.querySelector(`[data-extension-reason-for="${CSS.escape(requestId)}"]`)?.value.trim()
    : "";
  if (isExtensionRequest && !endDate) {
    toast("Choose a new end date for your extension request.", true);
    return;
  }
  if (isExtensionRequest && (!reason || reason.length < 5)) {
    toast("Enter a reason of at least 5 characters for your extension request.", true);
    return;
  }
  if (!isExtensionRequest && !window.confirm("End this LOA and restore your previous roster status?")) return;
  button.disabled = true;
  try {
    const result = await api(`/api/loa/${encodeURIComponent(requestId)}`, {
      method: "PATCH",
      body: JSON.stringify(isExtensionRequest ? { action: "request_extension", endDate, reason } : { action: "end" }),
    });
    toast(isExtensionRequest
      ? result.teamNotified
        ? "Your extension request was sent to the team for approval."
        : "Your extension request was saved, but the team could not be notified. Contact a manager."
      : "Your LOA has ended.", isExtensionRequest && !result.teamNotified);
    await loadHistory();
  } catch (error) {
    button.disabled = false;
    toast(error.message, true);
  }
});

document.querySelector("#loa-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (form.dataset.submitting === "true") return;
  form.dataset.submitting = "true";
  const submitButton = form.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  const startDate = document.querySelector("#loa-start").value;
  const endDate = document.querySelector("#loa-end").value;
  if (endDate < startDate) {
    delete form.dataset.submitting;
    submitButton.disabled = false;
    toast("End date cannot be before start date.", true);
    return;
  }
  try {
    await api("/api/loa", {
      method: "POST",
      body: JSON.stringify({
        requestType: "loa",
        startDate,
        endDate,
        reason: document.querySelector("#loa-reason").value,
      }),
    });
    toast("LOA request submitted.");
    document.querySelector("#loa-form").reset();
    await loadHistory();
  } catch (error) {
    submitButton.disabled = false;
    toast(error.message, true);
  } finally {
    delete form.dataset.submitting;
  }
});

document.querySelector("#resignation-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (form.dataset.submitting === "true") return;
  form.dataset.submitting = "true";
  const submitButton = form.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  try {
    await api("/api/loa", {
      method: "POST",
      body: JSON.stringify({
        requestType: "resignation",
        startDate: document.querySelector("#resignation-date").value,
        reason: document.querySelector("#resignation-reason").value,
      }),
    });
    toast("Resignation submitted.");
    document.querySelector("#resignation-form").reset();
    await loadHistory();
  } catch (error) {
    submitButton.disabled = false;
    toast(error.message, true);
  } finally {
    delete form.dataset.submitting;
  }
});

async function initialize() {
  try {
    const me = await api("/api/me");
    if (!me.authenticated) {
      window.location.href = "/";
      return;
    }
    renderDiscordProfile("#loa-profile-chip", me);
    await loadHistory();
    startHistoryRefresh();
  } catch (error) {
    toast(error.message, true);
  }
}

initialize();
