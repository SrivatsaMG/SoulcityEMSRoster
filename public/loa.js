const config = window.SOULCITY_CONFIG || {};
const supabaseClient = config.url && config.anonKey && window.supabase?.createClient
  ? window.supabase.createClient(config.url, config.anonKey)
  : null;

function toast(message, isError = false) {
  const element = document.querySelector("#loa-toast");
  element.textContent = message;
  element.classList.toggle("error-toast", isError);
  element.classList.add("visible");
  window.clearTimeout(toast.timeout);
  toast.timeout = window.setTimeout(() => element.classList.remove("visible"), 3200);
}

async function api(path, options = {}) {
  let headers = {};
  if (supabaseClient) {
    const { data } = await supabaseClient.auth.getSession();
    if (data.session?.access_token) headers.Authorization = `Bearer ${data.session.access_token}`;
  }
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...headers, ...options.headers },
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

async function loadHistory() {
  const result = await api("/api/loa");
  const profile = result.profile || {};
  document.querySelector("#loa-profile").innerHTML = `Signed in as <strong>${escapeHtml(profile.name || "Discord member")}</strong> · ${escapeHtml(profile.rank || "Role unavailable")}${profile.department ? ` · ${escapeHtml(profile.department)}` : ""}`;
  document.querySelector("#loa-history").innerHTML = result.requests.map((request) => `
    <article class="loa-request-card">
      <strong>${escapeHtml((request.request_type === "resignation" ? "RESIGNATION · " : "LOA · ") + request.status.toUpperCase())}</strong>
      <span>${escapeHtml(request.applicant_name)} · ${escapeHtml(request.applicant_rank || "Role unavailable")}</span>
      <span>${escapeHtml(request.request_type === "resignation"
        ? `From: ${request.start_date}`
        : `${request.start_date} to ${request.end_date}`)}</span>
      <p>${escapeHtml(request.reason)}</p>
      ${request.request_type === "resignation" && request.status === "approved"
        ? `<small>Approved By: ${escapeHtml(request.reviewer_name || "Administrator")}</small>`
        : ""}
      ${request.decision_note ? `<small>${escapeHtml(request.decision_note)}</small>` : ""}
      ${request.request_type === "loa" && request.status === "approved" && request.discord_id === profile.discordId
        ? `<button class="button button-outline" type="button" data-end-loa="${escapeHtml(request.id)}">End my LOA</button>`
        : ""}
    </article>
  `).join("") || "<p>No LOA requests submitted.</p>";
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

document.querySelector("#loa-tab").addEventListener("click", () => selectRequest("loa"));
document.querySelector("#resignation-tab").addEventListener("click", () => selectRequest("resignation"));

document.querySelector("#loa-history").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-end-loa]");
  if (!button || !window.confirm("End this LOA and restore your previous roster status?")) return;
  button.disabled = true;
  try {
    await api(`/api/loa/${encodeURIComponent(button.dataset.endLoa)}`, {
      method: "PATCH",
      body: JSON.stringify({ action: "end" }),
    });
    toast("Your LOA has ended.");
    await loadHistory();
  } catch (error) {
    button.disabled = false;
    toast(error.message, true);
  }
});

document.querySelector("#loa-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const startDate = document.querySelector("#loa-start").value;
  const endDate = document.querySelector("#loa-end").value;
  if (endDate < startDate) {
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
    toast(error.message, true);
  }
});

document.querySelector("#resignation-form").addEventListener("submit", async (event) => {
  event.preventDefault();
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
    toast(error.message, true);
  }
});

async function initialize() {
  try {
    const me = await api("/api/me");
    if (!me.authenticated) {
      window.location.href = "/";
      return;
    }
    document.querySelector("#loa-account").textContent = me.username;
    await loadHistory();
  } catch (error) {
    toast(error.message, true);
  }
}

initialize();
