function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function toast(message, isError = false) {
  const element = document.querySelector("#requests-toast");
  element.textContent = message;
  element.classList.toggle("error-toast", isError);
  element.classList.add("visible");
  window.clearTimeout(toast.timeout);
  toast.timeout = window.setTimeout(() => element.classList.remove("visible"), 4000);
}

function followingDate(value) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

let requestState = [];
let lastRequestsLoadAt = 0;

async function api(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...options.headers };
  const response = await fetch(path, { ...options, credentials: "same-origin", headers });
  const text = await response.text();
  let result = {};
  if (text) {
    try { result = JSON.parse(text); }
    catch { throw new Error(`${path} returned an unexpected response (HTTP ${response.status}).`); }
  }
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
  return result;
}

function latestResignationIds(requests) {
  const latestByApplicant = new Map();
  for (const request of requests) {
    if (request.request_type !== "resignation") continue;
    const applicantId = request.discord_id || request.id;
    const current = latestByApplicant.get(applicantId);
    if (!current || Date.parse(request.created_at) > Date.parse(current.created_at)) {
      latestByApplicant.set(applicantId, request);
    }
  }
  return new Set([...latestByApplicant.values()].map((request) => request.id));
}

function renderRequests(requests) {
  requestState = requests;
  const latestResignationRequestIds = latestResignationIds(requests);
  updatePendingApplicationBadge(requests.filter((request) => (
    request.status === "pending" || request.extension_status === "pending"
  )).length);
  const list = document.querySelector("#requests-list");
  if (!requests.length) {
    list.innerHTML = '<section class="access-card request-empty">There are no pending requests.</section>';
    return;
  }
  list.innerHTML = requests.map((request) => {
    const isResignation = request.request_type === "resignation";
    const isLatestResignation = latestResignationRequestIds.has(request.id);
    const extensionPending = request.extension_status === "pending";
    return `<article class="request-review-card">
      <div class="request-review-heading">
        <div><span class="request-kind">${isResignation ? "RESIGNATION" : "LEAVE OF ABSENCE"}</span><h2>${escapeHtml(request.applicant_name)}</h2><span>${escapeHtml(request.applicant_rank || "Role unavailable")}${request.discord_id ? ` · Discord ${escapeHtml(request.discord_id)}` : ""}</span></div>
        <strong class="request-status">${escapeHtml(request.status)}</strong>
      </div>
      <div class="request-review-meta"><span>${isResignation ? "From" : "Away"}: ${escapeHtml(request.start_date)}${isResignation ? "" : ` – ${escapeHtml(request.end_date)}`}</span><span>Submitted ${escapeHtml(new Date(request.created_at).toLocaleString())}</span></div>
      <p>${escapeHtml(request.reason)}</p>
      ${request.status === "approved"
        ? `<p class="request-decision-note">Approved By: ${escapeHtml(request.reviewer_name || "Administrator")}</p>`
        : ""}
      ${request.status === "pending" ? `<label class="request-note-label">Decision note (optional)<textarea maxlength="500" data-note-for="${escapeHtml(request.id)}"></textarea></label><div class="request-review-actions"><button class="button button-outline" type="button" data-decision="rejected" data-request-id="${escapeHtml(request.id)}">Reject</button><button class="button button-primary" type="button" data-decision="approved" data-request-id="${escapeHtml(request.id)}">Approve</button></div>` : `<p class="request-decision-note">${request.decision_note ? `Decision note: ${escapeHtml(request.decision_note)}` : ""}</p>`}
      ${extensionPending
        ? `<div class="request-extension-pending"><strong>Extension approval pending</strong><span>Requested by ${escapeHtml(request.extension_requested_by_name || "LOA applicant")} on ${escapeHtml(new Date(request.extension_requested_at).toLocaleString())}</span><span>Current end date: ${escapeHtml(request.end_date)} · Requested end date: ${escapeHtml(request.extension_requested_end_date)}</span><p>Extension reason: ${escapeHtml(request.extension_reason || "Not provided")}</p><label class="request-note-label">Decision note (optional)<textarea maxlength="500" data-extension-note-for="${escapeHtml(request.id)}"></textarea></label><div class="request-review-actions"><button class="button button-outline" type="button" data-extension-decision="rejected" data-request-id="${escapeHtml(request.id)}">Reject extension</button><button class="button button-primary" type="button" data-extension-decision="approved" data-request-id="${escapeHtml(request.id)}">Approve extension</button></div></div>`
        : ""}
      ${!isResignation && request.status === "approved" && !extensionPending
        ? `<section class="request-extension-box">
            <div class="request-extension-heading"><span>REQUEST ON BEHALF OF APPLICANT</span><small>Current end date: ${escapeHtml(request.end_date)}</small></div>
            <label class="request-note-label">New end date<input type="date" data-extension-date-for="${escapeHtml(request.id)}" value="" min="${escapeHtml(followingDate(request.end_date))}" required></label>
            <div class="request-review-actions"><button class="button button-outline" type="button" data-request-extension="${escapeHtml(request.id)}">Submit extension</button></div>
          </section>`
        : ""}
      ${!extensionPending && request.extension_status === "rejected"
        ? `<p class="request-decision-note">Extension to ${escapeHtml(request.extension_requested_end_date)} rejected by ${escapeHtml(request.extension_reviewer_name || "the team")}.${request.extension_decision_note ? ` ${escapeHtml(request.extension_decision_note)}` : ""}</p>`
        : ""}
      ${!extensionPending && request.extension_status === "approved"
        ? `<p class="request-decision-note">Extension approved by ${escapeHtml(request.extension_reviewer_name || "the team")} through ${escapeHtml(request.end_date)}.</p>`
        : ""}
      ${isResignation && isLatestResignation && request.status === "approved"
        ? `<div class="request-review-actions"><button class="button button-outline" type="button" data-reinitiate-resignation data-request-id="${escapeHtml(request.id)}">Reinitiate resignation</button></div>`
        : ""}
      ${isResignation && isLatestResignation && request.status === "reinitiated"
        ? '<p class="request-decision-note">Applicant may submit a new resignation request.</p>'
        : ""}
    </article>`;
  }).join("");
}

async function loadRequests() {
  lastRequestsLoadAt = Date.now();
  const result = await api("/api/loa");
  renderRequests(result.requests || []);
}

function updatePendingApplicationBadge(pendingCount) {
  const dot = document.querySelector("#requests-notification-dot");
  if (dot) dot.hidden = pendingCount === 0;
  const activeNav = document.querySelector(".nav-link.active");
  if (activeNav) {
    activeNav.title = pendingCount ? `${pendingCount} pending LOA/resignation application${pendingCount === 1 ? "" : "s"}` : "";
    activeNav.setAttribute("aria-label", pendingCount
      ? `LOA/RESIGN Applications, ${pendingCount} pending`
      : "LOA/RESIGN Applications");
  }
}

async function refreshPendingApplicationBadge() {
  const result = await api("/api/loa?view=pending-count");
  updatePendingApplicationBadge(Number(result.count) || 0);
}

function startPendingApplicationPolling() {
  window.setInterval(refreshRequestsIfSafe, 60_000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void refreshRequestsIfSafe();
  });
  window.addEventListener("focus", refreshRequestsIfSafe);
}

function hasUnsavedReviewChanges() {
  const activeElement = document.activeElement;
  if (activeElement.matches("input, textarea")
    && activeElement.closest("#requests-list")) return true;
  if (document.querySelector("#requests-list button:disabled")) return true;
  return [...document.querySelectorAll("#requests-list textarea, #requests-list input[type='date']")]
    .some((field) => field.value.trim());
}

async function refreshRequestsIfSafe() {
  if (document.hidden) return;
  refreshPendingApplicationBadge().catch((error) => {
    console.warn("Could not refresh the pending application indicator.", error);
  });
  if (Date.now() - lastRequestsLoadAt < 15_000 || hasUnsavedReviewChanges()) return;
  lastRequestsLoadAt = Date.now();
  try {
    await loadRequests();
  } catch (error) {
    console.warn("Could not refresh application requests.", error);
  }
}

document.querySelector("#requests-list").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-decision], [data-request-extension], [data-extension-decision], [data-reinitiate-resignation]");
  if (!button) return;
  const requestId = button.dataset.requestId || button.dataset.requestExtension;
  const isResignationReinitiation = button.hasAttribute("data-reinitiate-resignation");
  const isExtensionRequest = Boolean(button.dataset.requestExtension);
  const isExtensionDecision = Boolean(button.dataset.extensionDecision);
  if (isResignationReinitiation
    && !window.confirm("Allow this applicant to submit a new resignation request and restore the member's previous roster status?")) return;
  const note = isExtensionRequest ? ""
    : isExtensionDecision
      ? document.querySelector(`[data-extension-note-for="${CSS.escape(requestId)}"]`)?.value || ""
      : document.querySelector(`[data-note-for="${CSS.escape(requestId)}"]`)?.value || "";
  const endDate = isExtensionRequest
    ? document.querySelector(`[data-extension-date-for="${CSS.escape(requestId)}"]`)?.value
    : "";
  if (isExtensionRequest && !endDate) {
    toast("Choose a new end date for the extension request.", true);
    return;
  }
  button.disabled = true;
  try {
    const result = await api(`/api/loa/${encodeURIComponent(requestId)}`, {
      method: "PATCH",
      body: JSON.stringify(isResignationReinitiation
        ? { action: "reinitiate_resignation" }
        : isExtensionRequest
          ? { action: "request_extension", endDate }
          : isExtensionDecision
            ? { action: "review_extension", status: button.dataset.extensionDecision, note }
            : { status: button.dataset.decision, note }),
    });
    if (!result || typeof result.id !== "string") {
      throw new Error("The server did not return the updated application.");
    }
    const updatedIndex = requestState.findIndex((request) => request.id === result.id);
    if (updatedIndex >= 0) {
      requestState = requestState.map((request, index) => (
        index === updatedIndex ? { ...request, ...result } : request
      ));
    } else {
      requestState = [...requestState, result];
    }
    renderRequests(requestState);
    toast(isResignationReinitiation
      ? result.webhookSent === null
        ? "Applicant may submit a new resignation request; this resignation was already reinitiated."
        : result.webhookSent
          ? "Applicant may submit a new resignation request. Webhook notification sent."
          : "Applicant may submit a new resignation request, but the webhook notification could not be sent."
      : isExtensionRequest
        ? result.teamNotified
          ? "Extension request sent to the team for approval."
          : "Extension request saved, but the team could not be notified. Contact a manager."
        : isExtensionDecision
          ? `LOA extension ${button.dataset.extensionDecision}.`
          : button.dataset.decision === "approved" ? "Request approved." : "Request rejected.",
    (isExtensionRequest && !result.teamNotified)
      || (isResignationReinitiation && result.webhookSent === false));
  } catch (error) {
    button.disabled = false;
    toast(error.message, true);
  }
});

async function initialize() {
  try {
    const me = await api("/api/me");
    if (!me.canManageRequests) {
      document.querySelector("#requests-list").innerHTML = '<section class="access-card">Not found.</section>';
      return;
    }
    renderDiscordProfile("#requests-profile", me);
    await loadRequests();
    startPendingApplicationPolling();
  } catch (error) {
    document.querySelector("#requests-list").innerHTML = '<section class="access-card">Unable to load applications.</section>';
    toast(error.message, true);
  }
}

initialize();
