import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

process.env.SUPABASE_URL = "https://supabase.test";
process.env.SUPABASE_ANON_KEY = "sb_publishable_test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
process.env.DISCORD_GUILD_ID = "test-guild";
process.env.DISCORD_ADMIN_ROLE_ID = "test-admin";
process.env.PUBLIC_BASE_URL = "https://roster.test";
process.env.DISCORD_LOA_WEBHOOK_URL = "https://discord.test/loa-webhook";
process.env.DISCORD_LOA_NOTIFY_ROLE_IDS = "123456789012345678";
process.env.DISCORD_LOA_REMINDER_WEBHOOK_URL = "https://discord.test/loa-reminder-webhook";
process.env.DISCORD_LOA_REMINDER_ROLE_IDS = "223456789012345678";
process.env.DISCORD_ROSTER_CHANGE_WEBHOOK_URL = "https://discord.test/roster-webhook";
process.env.CRON_SECRET = "test-cron-secret";
process.env.VERCEL = "";
process.env.KV_REST_API_URL = "https://redis.test";
process.env.KV_REST_API_TOKEN = "test-redis-token";

function dateOffset(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const today = dateOffset(0);
const tomorrow = dateOffset(1);
const loaRequests = [
  {
    id: "00000000-0000-0000-0000-000000000001",
    discord_id: "discord-user-id",
    applicant_name: "Roster User",
    applicant_rank: "Paramedic",
    request_type: "loa",
    status: "approved",
    created_at: "2026-12-01T00:00:00.000Z",
    start_date: dateOffset(-2),
    end_date: dateOffset(7),
    reason: "Personal leave",
    end_reminder_sent_at: null,
    ended_notification_sent_at: null,
    roster_status_restored_at: null,
    extension_status: null,
  },
  {
    id: "00000000-0000-0000-0000-000000000002",
    discord_id: "another-user-id",
    applicant_name: "Another User",
    applicant_rank: "EMT",
    request_type: "loa",
    status: "approved",
    start_date: dateOffset(-2),
    end_date: dateOffset(7),
    reason: "Personal leave",
    end_reminder_sent_at: null,
    ended_notification_sent_at: null,
    roster_status_restored_at: null,
    extension_status: null,
  },
  {
    id: "00000000-0000-0000-0000-000000000003",
    discord_id: "tomorrow-user-id",
    applicant_name: "Tomorrow User",
    applicant_rank: "Paramedic",
    request_type: "loa",
    status: "approved",
    start_date: today,
    end_date: tomorrow,
    reason: "Personal leave",
    end_reminder_sent_at: null,
    ended_notification_sent_at: null,
    roster_status_restored_at: null,
    extension_status: null,
  },
  {
    id: "00000000-0000-0000-0000-000000000004",
    discord_id: "today-user-id",
    applicant_name: "Today User",
    applicant_rank: "Paramedic",
    roster_member_id: "responder-1",
    roster_status_before_loa: "Reserve",
    request_type: "loa",
    status: "approved",
    start_date: dateOffset(-5),
    end_date: today,
    reason: "Personal leave",
    end_reminder_sent_at: null,
    ended_notification_sent_at: null,
    roster_status_restored_at: null,
    extension_status: "pending",
    extension_requested_end_date: dateOffset(14),
  },
  {
    id: "00000000-0000-0000-0000-000000000005",
    discord_id: "discord-user-id",
    applicant_name: "Roster User",
    applicant_rank: "Paramedic",
    request_type: "loa",
    status: "approved",
    created_at: "2026-11-01T00:00:00.000Z",
    start_date: dateOffset(-60),
    end_date: dateOffset(30),
    reason: "Older personal leave",
    end_reminder_sent_at: null,
    ended_notification_sent_at: null,
    roster_status_restored_at: null,
    extension_status: null,
  },
];
const rosterMember = { id: "responder-1", discordId: "discord-user-id", status: "LOA" };
const rosterRows = [];
const webhookPayloads = [];
const webhookRequests = [];
const accessRoles = [
  { id: "role-1", name: "Original Team", permissions: { manage_requests: true } },
];
const accessAuditRows = [];
const upstashCache = new Map();
let rosterReads = 0;

let exchangedVerifier = "";
const localFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(input);
  if (url.hostname === "redis.test" && url.pathname === "/pipeline") {
    const results = JSON.parse(options.body).map(([command, ...args]) => {
      if (command === "GET") return { result: upstashCache.get(args[0]) ?? null };
      if (command === "SET") {
        upstashCache.set(args[0], args[1]);
        return { result: "OK" };
      }
      if (command === "DEL") return { result: upstashCache.delete(args[0]) ? 1 : 0 };
      throw new Error(`Unexpected Upstash command: ${command}`);
    });
    return new Response(JSON.stringify(results), { status: 200 });
  }
  if (url.hostname === "supabase.test" && url.pathname === "/auth/v1/token" && url.searchParams.get("grant_type") === "pkce") {
    const body = JSON.parse(options.body);
    assert.ok(["test-auth-code", "manager-auth-code"].includes(body.auth_code));
    exchangedVerifier = body.code_verifier;
    const isManager = body.auth_code === "manager-auth-code";
    return new Response(JSON.stringify({
      access_token: isManager ? "manager-supabase-access-token" : "test-supabase-access-token",
      refresh_token: isManager ? "manager-supabase-refresh-token" : "test-supabase-refresh-token",
      expires_in: 3600,
      provider_token: isManager ? "manager-discord-provider-token" : "test-discord-provider-token",
    }), { status: 200 });
  }
  if (url.hostname === "supabase.test" && url.pathname === "/auth/v1/user") {
    const authorization = options.headers?.Authorization || options.headers?.authorization;
    const isManager = authorization === "Bearer manager-supabase-access-token";
    return new Response(JSON.stringify({
      id: isManager ? "manager-supabase-user-id" : "supabase-user-id",
      identities: [{ provider: "discord", id: isManager ? "manager-discord-id" : "discord-user-id" }],
      user_metadata: { global_name: isManager ? "Roster Manager" : "Roster User", avatar: "a_animated" },
    }), { status: 200 });
  }
  if (url.hostname === "supabase.test" && url.pathname === "/rest/v1/access_permissions") {
    const discordFilter = url.searchParams.get("discord_id");
    if (discordFilter && discordFilter !== "eq.manager-discord-id") {
      return new Response("[]", { status: 200 });
    }
    return new Response(JSON.stringify([{
      discord_id: "manager-discord-id",
      display_name: "Roster Manager",
      role_ids: [],
      manage_access: true,
    }]), { status: 200 });
  }
  if (url.hostname === "supabase.test" && url.pathname === "/rest/v1/access_roles") {
    if (options.method === "GET") return new Response(JSON.stringify(accessRoles), { status: 200 });
    if (options.method === "POST") {
      const savedRole = JSON.parse(options.body);
      const existingRoleIndex = accessRoles.findIndex((role) => role.id === savedRole.id);
      if (existingRoleIndex >= 0) accessRoles[existingRoleIndex] = savedRole;
      else accessRoles.push(savedRole);
      return new Response(JSON.stringify([savedRole]), { status: 201 });
    }
    if (options.method === "DELETE") {
      const idFilter = url.searchParams.get("id") || "";
      const index = accessRoles.findIndex((role) => role.id === idFilter.slice(3));
      if (index >= 0) accessRoles.splice(index, 1);
      return new Response(null, { status: 204 });
    }
  }
  if (url.hostname === "supabase.test" && url.pathname === "/rest/v1/access_audit_logs") {
    accessAuditRows.push(JSON.parse(options.body));
    return new Response(null, { status: 201 });
  }
  if (url.hostname === "supabase.test" && url.pathname === "/rest/v1/loa_requests") {
    const method = options.method || "GET";
    const matchesFilters = (row) => [...url.searchParams.entries()].every(([key, value]) => {
      if (key === "select" || key === "order") return true;
      if (value === "is.null") return row[key] === null || row[key] === undefined;
      if (value.startsWith("eq.")) return String(row[key]) === value.slice(3);
      if (value.startsWith("in.(")) return value.slice(4, -1).split(",").includes(String(row[key]));
      if (value.startsWith("lte.")) return String(row[key]) <= value.slice(4);
      return true;
    });
    const matched = loaRequests.filter(matchesFilters);
    if (method === "GET") {
      if (url.searchParams.get("order") === "created_at.desc") {
        matched.sort((left, right) => String(right.created_at || "").localeCompare(String(left.created_at || "")));
      }
      const limit = Number(url.searchParams.get("limit"));
      return new Response(JSON.stringify(limit ? matched.slice(0, limit) : matched), { status: 200 });
    }
    if (method === "POST") {
      const row = {
        ...JSON.parse(options.body),
        id: `00000000-0000-0000-0000-${String(loaRequests.length + 1).padStart(12, "0")}`,
        created_at: new Date(Date.now() + loaRequests.length).toISOString(),
      };
      loaRequests.push(row);
      return new Response(JSON.stringify([row]), { status: 201 });
    }
    if (method === "PATCH") {
      const patch = JSON.parse(options.body);
      for (const row of matched) Object.assign(row, patch);
      return new Response(JSON.stringify(matched), { status: 200 });
    }
  }
  if (url.hostname === "supabase.test" && url.pathname === "/rest/v1/roster_members") {
    if (options.method === "PATCH") {
      const patch = JSON.parse(options.body);
      const idFilter = url.searchParams.get("id") || "";
      const matchingRows = rosterRows.filter((row) => row.id === idFilter.slice(3));
      if (matchingRows.length) {
        for (const row of matchingRows) Object.assign(row, patch);
        return new Response(JSON.stringify(matchingRows), { status: 200 });
      }
      Object.assign(rosterMember, patch);
      return new Response(JSON.stringify([rosterMember]), { status: 200 });
    }
    if (!options.method || options.method === "GET") {
      rosterReads += 1;
      return new Response(JSON.stringify(rosterRows.length
        ? rosterRows
        : [{ ...rosterMember, discord_id: rosterMember.discordId }]), { status: 200 });
    }
  }
  if (url.hostname === "supabase.test" && url.pathname === "/rest/v1/roster_members") {
    return new Response(JSON.stringify([]), { status: 200 });
  }
  if (url.hostname === "supabase.test" && url.pathname === "/auth/v1/logout") {
    return new Response(null, { status: 204 });
  }
  if (url.hostname === "discord.test" && ["/loa-webhook", "/loa-reminder-webhook", "/roster-webhook"].includes(url.pathname)) {
    const payload = JSON.parse(options.body);
    webhookPayloads.push(payload);
    webhookRequests.push({ url: url.href, payload });
    return new Response(null, { status: 204 });
  }
  if (url.hostname === "discord.com" && url.pathname === "/api/users/@me") {
    const authorization = options.headers?.Authorization || options.headers?.authorization;
    return new Response(JSON.stringify({
      id: authorization === "Bearer manager-discord-provider-token" ? "manager-discord-id" : "discord-user-id",
    }), { status: 200 });
  }
  if (url.hostname === "discord.com" && url.pathname === "/api/users/@me/guilds/test-guild/member") {
    const authorization = options.headers?.Authorization || options.headers?.authorization;
    return new Response(JSON.stringify({
      roles: authorization === "Bearer manager-discord-provider-token" ? ["test-admin"] : [],
    }), { status: 200 });
  }
  throw new Error(`Unexpected test outbound request: ${url}`);
};

const { createAppServer } = await import("../server.mjs");

function responseCookies(response) {
  if (typeof response.headers.getSetCookie === "function") return response.headers.getSetCookie();
  return (response.headers.get("set-cookie") || "").split(/, (?=[^;,]+=)/);
}

function cookiePair(cookies, name) {
  const cookie = cookies.find((value) => value.startsWith(`${name}=`));
  assert.ok(cookie, `expected ${name} cookie`);
  return cookie.split(";", 1)[0];
}

test("Discord OAuth uses server-side PKCE and an encrypted HttpOnly session cookie", async (t) => {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const start = await localFetch(`${baseUrl}/api/auth/start`, { redirect: "manual" });
  assert.equal(start.status, 302);
  const authorizeUrl = new URL(start.headers.get("location"));
  assert.equal(authorizeUrl.origin, "https://supabase.test");
  assert.equal(authorizeUrl.searchParams.get("provider"), "discord");
  assert.equal(authorizeUrl.searchParams.get("redirect_to"), "https://roster.test/api/auth/callback");
  assert.equal(authorizeUrl.searchParams.get("code_challenge_method"), "s256");
  const pkceCookie = cookiePair(responseCookies(start), "soulcity_pkce");

  const callback = await localFetch(`${baseUrl}/api/auth/callback?code=test-auth-code`, {
    headers: { Cookie: pkceCookie },
    redirect: "manual",
  });
  assert.equal(callback.status, 303);
  assert.equal(exchangedVerifier.length, 43);
  assert.equal(
    authorizeUrl.searchParams.get("code_challenge"),
    createHash("sha256").update(exchangedVerifier).digest("base64url"),
  );
  const cookies = responseCookies(callback);
  const sessionCookie = cookiePair(cookies, "soulcity_session");
  assert.ok(!sessionCookie.includes("test-supabase-access-token"));
  assert.ok(!sessionCookie.includes("test-discord-provider-token"));
  assert.match(cookies.find((value) => value.startsWith("soulcity_session=")), /HttpOnly; SameSite=Lax/);

  const profile = await localFetch(`${baseUrl}/api/me`, {
    headers: { Cookie: sessionCookie },
  });
  assert.equal(profile.status, 200);
  const me = await profile.json();
  assert.equal(me.authenticated, true);
  assert.equal(me.username, "Roster User");
  assert.equal(me.discordId, "discord-user-id");
  assert.equal(me.avatarUrl, "https://cdn.discordapp.com/avatars/discord-user-id/a_animated.gif?size=64");
  assert.equal(me.canManageRequests, false);

  const pendingCount = await localFetch(`${baseUrl}/api/loa?view=pending-count`, {
    headers: { Cookie: sessionCookie },
  });
  assert.equal(pendingCount.status, 403);

  const otherRequest = await localFetch(`${baseUrl}/api/loa/${loaRequests[1].id}`, {
    method: "PATCH",
    headers: {
      Cookie: sessionCookie,
      Origin: baseUrl,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action: "request_extension", endDate: dateOffset(14) }),
  });
  assert.equal(otherRequest.status, 403);

  const unauthorizedRosterEdit = await localFetch(`${baseUrl}/api/roster/responder-1`, {
    method: "PATCH",
    headers: {
      Cookie: sessionCookie,
      Origin: baseUrl,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ status: "Active" }),
  });
  assert.equal(unauthorizedRosterEdit.status, 403);
  assert.equal(rosterMember.status, "LOA");

  const submitApplication = (body) => localFetch(`${baseUrl}/api/loa`, {
    method: "POST",
    headers: {
      Cookie: sessionCookie,
      Origin: baseUrl,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const duplicateActiveLoa = await submitApplication({
    requestType: "loa",
    startDate: dateOffset(1),
    endDate: dateOffset(7),
    reason: "Another personal leave",
  });
  assert.equal(duplicateActiveLoa.status, 409);
  loaRequests[0].status = "pending";
  const duplicatePendingLoa = await submitApplication({
    requestType: "loa",
    startDate: dateOffset(1),
    endDate: dateOffset(7),
    reason: "Another personal leave",
  });
  assert.equal(duplicatePendingLoa.status, 409);
  loaRequests[0].status = "approved";

  const resignationPayload = {
    requestType: "resignation",
    startDate: dateOffset(2),
    reason: "Resigning from EMS",
  };
  const firstResignation = await submitApplication(resignationPayload);
  assert.equal(firstResignation.status, 201);
  const firstResignationRow = await firstResignation.json();
  assert.equal(firstResignationRow.status, "pending");
  const duplicateResignation = await submitApplication(resignationPayload);
  assert.equal(duplicateResignation.status, 409);
  const unauthorizedReinitiation = await localFetch(`${baseUrl}/api/loa/${firstResignationRow.id}`, {
    method: "PATCH",
    headers: {
      Cookie: sessionCookie,
      Origin: baseUrl,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action: "reinitiate_resignation" }),
  });
  assert.equal(unauthorizedReinitiation.status, 403);

  const initialEndDate = loaRequests[0].end_date;
  const newEndDate = dateOffset(14);
  const missingExtensionReason = await localFetch(`${baseUrl}/api/loa/${loaRequests[0].id}`, {
    method: "PATCH",
    headers: {
      Cookie: sessionCookie,
      Origin: baseUrl,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action: "request_extension", endDate: newEndDate }),
  });
  assert.equal(missingExtensionReason.status, 400);
  const extensionRequest = await localFetch(`${baseUrl}/api/loa/${loaRequests[0].id}`, {
    method: "PATCH",
    headers: {
      Cookie: sessionCookie,
      Origin: baseUrl,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action: "request_extension", endDate: newEndDate, reason: "I need more time to recover." }),
  });
  assert.equal(extensionRequest.status, 200);
  assert.equal((await extensionRequest.json()).teamNotified, true);
  assert.equal(loaRequests[0].end_date, initialEndDate);
  assert.equal(loaRequests[0].extension_status, "pending");
  assert.equal(loaRequests[0].extension_requested_end_date, newEndDate);
  assert.equal(loaRequests[0].extension_reason, "I need more time to recover.");
  assert.equal(loaRequests.length, 6);
  const duplicateExtension = await localFetch(`${baseUrl}/api/loa/${loaRequests[0].id}`, {
    method: "PATCH",
    headers: {
      Cookie: sessionCookie,
      Origin: baseUrl,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action: "request_extension", endDate: dateOffset(21), reason: "I need more recovery time." }),
  });
  assert.equal(duplicateExtension.status, 409);
  const selfApproval = await localFetch(`${baseUrl}/api/loa/${loaRequests[0].id}`, {
    method: "PATCH",
    headers: {
      Cookie: sessionCookie,
      Origin: baseUrl,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action: "review_extension", status: "approved" }),
  });
  assert.equal(selfApproval.status, 403);
  const extensionNotice = webhookPayloads.find((payload) => payload.embeds[0].title === "LOA EXTENSION REQUESTED");
  assert.ok(extensionNotice);
  assert.ok(extensionNotice.content.includes("<@&123456789012345678>"));

  const managerStart = await localFetch(`${baseUrl}/api/auth/start`, { redirect: "manual" });
  const managerPkceCookie = cookiePair(responseCookies(managerStart), "soulcity_pkce");
  const managerCallback = await localFetch(`${baseUrl}/api/auth/callback?code=manager-auth-code`, {
    headers: { Cookie: managerPkceCookie },
    redirect: "manual",
  });
  assert.equal(managerCallback.status, 303);
  const managerSessionCookie = cookiePair(responseCookies(managerCallback), "soulcity_session");
  const pendingCountResponse = await localFetch(`${baseUrl}/api/loa?view=pending-count`, {
    headers: { Cookie: managerSessionCookie },
  });
  assert.equal(pendingCountResponse.status, 200);
  assert.deepEqual(await pendingCountResponse.json(), { count: 3 });
  const unauthorizedRoleRename = await localFetch(`${baseUrl}/api/access-roles/role-1`, {
    method: "PUT",
    headers: {
      Cookie: sessionCookie,
      Origin: baseUrl,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: "Unauthorized Rename" }),
  });
  assert.equal(unauthorizedRoleRename.status, 403);
  const roleRename = await localFetch(`${baseUrl}/api/access-roles/role-1`, {
    method: "PUT",
    headers: {
      Cookie: managerSessionCookie,
      Origin: baseUrl,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: "Updated Team" }),
  });
  assert.equal(roleRename.status, 200);
  assert.deepEqual(await roleRename.json(), {
    id: "role-1",
    name: "Updated Team",
    permissions: { manage_requests: true },
  });
  assert.equal(accessRoles[0].name, "Updated Team");
  assert.ok(accessAuditRows.some((entry) => entry.action === "role.updated" && entry.target_id === "role-1"));

  const extensionApproval = await localFetch(`${baseUrl}/api/loa/${loaRequests[0].id}`, {
    method: "PATCH",
    headers: {
      Cookie: managerSessionCookie,
      Origin: baseUrl,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action: "review_extension", status: "approved", note: "Approved by the team." }),
  });
  assert.equal(extensionApproval.status, 200);
  assert.equal(loaRequests[0].end_date, newEndDate);
  assert.equal(loaRequests[0].extension_status, "approved");
  assert.equal(loaRequests[0].extension_reviewer_discord_id, "manager-discord-id");
  assert.ok(webhookPayloads.some((payload) => payload.embeds[0].title === "LOA EXTENSION APPROVED"));

  rosterMember.status = "Reserve";
  firstResignationRow.roster_member_id = null;
  firstResignationRow.roster_status_before_loa = null;
  const resignationApproval = await localFetch(`${baseUrl}/api/loa/${firstResignationRow.id}`, {
    method: "PATCH",
    headers: {
      Cookie: managerSessionCookie,
      Origin: baseUrl,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ status: "approved", note: "Reinitiation test." }),
  });
  assert.equal(resignationApproval.status, 200);
  assert.equal(rosterMember.status, "Inactive");
  assert.equal(loaRequests.find((row) => row.id === firstResignationRow.id)?.roster_status_before_loa, "Reserve");
  assert.ok(webhookPayloads.some((payload) => (
    payload.embeds[0].title === "ROSTER A-Z CHANGE LOG"
    && payload.embeds[0].fields.some((field) => (
      field.name.includes("Status") && field.value === "Before: Reserve\nAfter: Inactive"
    ))
  )));

  const reinitiation = await localFetch(`${baseUrl}/api/loa/${firstResignationRow.id}`, {
    method: "PATCH",
    headers: {
      Cookie: managerSessionCookie,
      Origin: baseUrl,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action: "reinitiate_resignation" }),
  });
  assert.equal(reinitiation.status, 200);
  const reinitiatedRow = await reinitiation.json();
  assert.equal(reinitiatedRow.status, "reinitiated");
  assert.equal(reinitiatedRow.webhookSent, true);
  assert.equal(rosterMember.status, "Reserve");
  assert.ok(webhookPayloads.some((payload) => payload.embeds[0].title === "RESIGNATION REINITIATED"));
  const alreadyReinitiated = await localFetch(`${baseUrl}/api/loa/${firstResignationRow.id}`, {
    method: "PATCH",
    headers: {
      Cookie: managerSessionCookie,
      Origin: baseUrl,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action: "reinitiate_resignation" }),
  });
  assert.equal(alreadyReinitiated.status, 409);
  const secondResignation = await submitApplication(resignationPayload);
  assert.equal(secondResignation.status, 201);
  const secondResignationRow = await secondResignation.json();
  assert.equal(secondResignationRow.status, "pending");
  const duplicateSecondResignation = await submitApplication(resignationPayload);
  assert.equal(duplicateSecondResignation.status, 409);
  const nextReinitiation = await localFetch(`${baseUrl}/api/loa/${secondResignationRow.id}`, {
    method: "PATCH",
    headers: {
      Cookie: managerSessionCookie,
      Origin: baseUrl,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action: "reinitiate_resignation" }),
  });
  assert.equal(nextReinitiation.status, 409);

  const csrfRejected = await localFetch(`${baseUrl}/api/auth/logout`, {
    method: "POST",
    headers: { Cookie: sessionCookie },
  });
  assert.equal(csrfRejected.status, 403);

  rosterRows.push({
    id: "cache-test-member",
    name: "Cached Responder",
    department: "EMS",
    rank: "Paramedic",
    rank_order: 10,
    assignment: "Medic",
    unit_id: "EMS-1",
    status: "Active",
    shift: "Day",
    certifications: [],
    joined_at: "2026-01-01",
    discord_id: "private-discord-id",
    notes: "private internal note",
  });
  const readsBeforeCache = rosterReads;
  const firstRosterRead = await localFetch(`${baseUrl}/api/roster`, {
    headers: { Cookie: sessionCookie },
  });
  assert.equal(firstRosterRead.status, 200);
  const publicRoster = await firstRosterRead.json();
  assert.equal(rosterReads, readsBeforeCache + 1);
  assert.equal(publicRoster.members.length, 1);
  assert.equal("discordId" in publicRoster.members[0], false);
  assert.equal("notes" in publicRoster.members[0], false);
  const secondRosterRead = await localFetch(`${baseUrl}/api/roster`, {
    headers: { Cookie: sessionCookie },
  });
  assert.equal(secondRosterRead.status, 200);
  assert.equal(rosterReads, readsBeforeCache + 1);

  const endLoa = await localFetch(`${baseUrl}/api/loa/${loaRequests[0].id}`, {
    method: "PATCH",
    headers: {
      Cookie: sessionCookie,
      Origin: baseUrl,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action: "end" }),
  });
  assert.equal(endLoa.status, 200);
  assert.equal(loaRequests[0].status, "ended");
  const nextLoa = await submitApplication({
    requestType: "loa",
    startDate: dateOffset(1),
    endDate: dateOffset(7),
    reason: "A new period of personal leave",
  });
  assert.equal(nextLoa.status, 201);
  assert.equal((await nextLoa.json()).status, "pending");

  const logout = await localFetch(`${baseUrl}/api/auth/logout`, {
    method: "POST",
    headers: {
      Cookie: sessionCookie,
      Origin: baseUrl,
    },
  });
  assert.equal(logout.status, 200);
  assert.ok(responseCookies(logout).some((value) => value.startsWith("soulcity_session=;") && value.includes("Max-Age=0")));
});

test("daily LOA cron sends end reminders and restores staff status on expiry", async (t) => {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const unauthorized = await localFetch(`${baseUrl}/api/loa/reminders`);
  assert.equal(unauthorized.status, 401);

  const readsBeforeCachedRequest = rosterReads;
  const cachedRoster = await localFetch(`${baseUrl}/api/roster`);
  assert.equal(cachedRoster.status, 200);
  assert.equal(rosterReads, readsBeforeCachedRequest);

  const response = await localFetch(`${baseUrl}/api/loa/reminders`, {
    headers: { Authorization: "Bearer test-cron-secret" },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    today,
    remindersSent: 1,
    automaticallyEnded: 1,
    endedNotificationsSent: 1,
    failures: 0,
  });
  assert.ok(loaRequests[2].end_reminder_sent_at);
  assert.equal(loaRequests[3].status, "ended");
  assert.equal(loaRequests[3].extension_status, "rejected");
  assert.match(loaRequests[3].extension_decision_note, /before the team approved/);
  assert.ok(loaRequests[3].ended_notification_sent_at);
  assert.ok(loaRequests[3].roster_status_restored_at);
  assert.equal(rosterMember.status, "Reserve");
  assert.ok(webhookPayloads.some((payload) => payload.embeds[0].title === "LOA ENDS TOMORROW"));
  assert.ok(webhookPayloads.some((payload) => payload.embeds[0].title === "LOA ENDED"));
  const refreshedRoster = await localFetch(`${baseUrl}/api/roster`);
  assert.equal(refreshedRoster.status, 200);
  assert.equal(rosterReads, readsBeforeCachedRequest + 2);
  const endNotices = webhookPayloads.filter((payload) => payload.embeds[0].title === "LOA ENDED");
  assert.ok(endNotices.every((payload) => payload.allowed_mentions?.roles?.includes("123456789012345678")));
  const reminderRequest = webhookRequests.find(({ payload }) => payload.embeds[0].title === "LOA ENDS TOMORROW");
  assert.equal(new URL(reminderRequest.url).pathname, "/loa-reminder-webhook");
  assert.equal(reminderRequest.payload.content, "<@&223456789012345678> This LOA ends tomorrow.");
  assert.deepEqual(reminderRequest.payload.allowed_mentions, { roles: ["223456789012345678"] });
});
