const config = window.SOULCITY_CONFIG || {};
const supabaseClient = config.url && config.anonKey && window.supabase?.createClient
  ? window.supabase.createClient(config.url, config.anonKey)
  : null;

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

async function api(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...options.headers };
  if (supabaseClient) {
    const { data } = await supabaseClient.auth.getSession();
    if (data.session?.access_token) headers.Authorization = `Bearer ${data.session.access_token}`;
  }
  const response = await fetch(path, { ...options, headers });
  const text = await response.text();
  let result = {};
  if (text) {
    try { result = JSON.parse(text); }
    catch { throw new Error(`${path} returned an unexpected response (HTTP ${response.status}).`); }
  }
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
  return result;
}

function renderRequests(requests) {
  const list = document.querySelector("#requests-list");
  if (!requests.length) {
    list.innerHTML = '<section class="access-card request-empty">There are no pending requests.</section>';
    return;
  }
  list.innerHTML = requests.map((request) => {
    const isResignation = request.request_type === "resignation";
    return `<article class="request-review-card">
      <div class="request-review-heading">
        <div><span class="request-kind">${isResignation ? "RESIGNATION" : "LEAVE OF ABSENCE"}</span><h2>${escapeHtml(request.applicant_name)}</h2><span>${escapeHtml(request.applicant_rank || "Role unavailable")}${request.discord_id ? ` · Discord ${escapeHtml(request.discord_id)}` : ""}</span></div>
        <strong class="request-status">${escapeHtml(request.status)}</strong>
      </div>
      <div class="request-review-meta"><span>${isResignation ? "Requested final day" : "Away"}: ${escapeHtml(request.start_date)}${isResignation ? "" : ` – ${escapeHtml(request.end_date)}`}</span><span>Submitted ${escapeHtml(new Date(request.created_at).toLocaleString())}</span></div>
      <p>${escapeHtml(request.reason)}</p>
      ${request.status === "pending" ? `<label class="request-note-label">Decision note (optional)<textarea maxlength="500" data-note-for="${escapeHtml(request.id)}"></textarea></label><div class="request-review-actions"><button class="button button-outline" type="button" data-decision="rejected" data-request-id="${escapeHtml(request.id)}">Reject</button><button class="button button-primary" type="button" data-decision="approved" data-request-id="${escapeHtml(request.id)}">Approve</button></div>` : `<p class="request-decision-note">${request.decision_note ? `Decision note: ${escapeHtml(request.decision_note)}` : ""}</p>`}
    </article>`;
  }).join("");
}

async function loadRequests() {
  const result = await api("/api/loa");
  renderRequests(result.requests || []);
}

document.querySelector("#requests-list").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-decision]");
  if (!button) return;
  const requestId = button.dataset.requestId;
  const note = document.querySelector(`[data-note-for="${CSS.escape(requestId)}"]`)?.value || "";
  button.disabled = true;
  try {
    await api(`/api/loa/${encodeURIComponent(requestId)}`, {
      method: "PATCH",
      body: JSON.stringify({ status: button.dataset.decision, note }),
    });
    toast(button.dataset.decision === "approved" ? "Request approved." : "Request rejected.");
    await loadRequests();
  } catch (error) {
    button.disabled = false;
    toast(error.message, true);
  }
});

async function initialize() {
  try {
    const me = await api("/api/me");
    if (!me.isSuperAdmin && !me.permissions?.includes("manage_staff_roles")) {
      document.querySelector("#requests-list").innerHTML = '<section class="access-card">Not found.</section>';
      return;
    }
    document.querySelector("#requests-account").textContent = me.username;
    await loadRequests();
  } catch (error) {
    document.querySelector("#requests-list").innerHTML = '<section class="access-card">Unable to load staff requests.</section>';
    toast(error.message, true);
  }
}

initialize();
