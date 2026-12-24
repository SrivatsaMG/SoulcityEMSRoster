import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync } from "fflate";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

try {
  const envFile = readFileSync(path.join(ROOT, ".env"), "utf8");
  for (const line of envFile.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match || Object.hasOwn(process.env, match[1])) continue;
    const value = match[2].replace(/^(["'])(.*)\1$/, "$2");
    process.env[match[1]] = value;
  }
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const PUBLIC_DIR = path.join(ROOT, "public");
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const ROLE_CHECK_CACHE_MS = 60 * 1000;
const RANK_HIERARCHY = Object.freeze({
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
});
const DEFAULT_ROSTER_RANKS = [
  { name: "Director", order: 1 }, { name: "Assistant Director", order: 2 },
  { name: "Operations Lead", order: 3 }, { name: "Lieutenant", order: 4 },
  { name: "Senior Doctor", order: 5 }, { name: "Doctor", order: 6 },
  { name: "Attending", order: 7 }, { name: "Senior Paramedic", order: 8 },
  { name: "Lead Paramedic", order: 9 }, { name: "Paramedic", order: 10 },
  { name: "Resident", order: 11 }, { name: "EMT", order: 12 },
];
const DEFAULT_ROSTER_STATUSES = [
  { name: "Active", color: "#ffffff", textColor: "#0b0e1c" },
  { name: "Suspended", color: "#962318", textColor: "#ffffff" },
  { name: "LOA", color: "#111111", textColor: "#ffffff" },
  { name: "Inactive", color: "#ead6df", textColor: "#111111" },
  { name: "Vacant", color: "#ffffff", textColor: "#111111" },
  { name: "Spc. Course", color: "#d8f4e4", textColor: "#111111" },
];
const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || "";
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const UPSTASH_REST_URL = (
  process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || ""
).replace(/\/$/, "");
const UPSTASH_REST_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
const PUBLIC_ROSTER_CACHE_KEY = "soulcity:public-roster:v1";
const PUBLIC_ROSTER_CACHE_TTL_SECONDS = 30;
const DISCORD_GUILD_ID = process.env.DISCORD_GUILD_ID || "";
const DISCORD_ADMIN_ROLE_ID = process.env.DISCORD_ADMIN_ROLE_ID || "";
const SUPER_ADMIN_DISCORD_ID = process.env.SUPER_ADMIN_DISCORD_ID || "1102116373703954513";
const GOOGLE_SHEET_SYNC_URL = process.env.GOOGLE_SHEET_SYNC_URL || "";
const GOOGLE_SHEET_SYNC_SECRET = process.env.GOOGLE_SHEET_SYNC_SECRET || "";
const DISCORD_LOA_WEBHOOK_URL = process.env.DISCORD_LOA_WEBHOOK_URL || "";
const DISCORD_LOA_REMINDER_WEBHOOK_URL = process.env.DISCORD_LOA_REMINDER_WEBHOOK_URL || "";
const DISCORD_ROSTER_CHANGE_WEBHOOK_URL = process.env.DISCORD_ROSTER_CHANGE_WEBHOOK_URL || "";
const CRON_SECRET = process.env.CRON_SECRET || "";
const configuredLoaRoleIds = (process.env.DISCORD_LOA_NOTIFY_ROLE_IDS || "")
  .split(",")
  .map((roleId) => roleId.trim())
  .filter(Boolean);
const validLoaRoleIds = configuredLoaRoleIds.filter((roleId) => /^\d{17,20}$/.test(roleId));
const uniqueLoaRoleIds = [...new Set(validLoaRoleIds)];
const DISCORD_LOA_NOTIFY_ROLE_IDS = uniqueLoaRoleIds.slice(0, 50);
const configuredLoaReminderRoleIds = (process.env.DISCORD_LOA_REMINDER_ROLE_IDS || "")
  .split(",")
  .map((roleId) => roleId.trim())
  .filter(Boolean);
const validLoaReminderRoleIds = configuredLoaReminderRoleIds.filter((roleId) => /^\d{17,20}$/.test(roleId));
const uniqueLoaReminderRoleIds = [...new Set(validLoaReminderRoleIds)];
const DISCORD_LOA_REMINDER_ROLE_IDS = uniqueLoaReminderRoleIds.slice(0, 50);
const DISCORD_BOT_TOKEN = process.env.DISCORD_BOT_TOKEN || "";
if (configuredLoaRoleIds.length !== validLoaRoleIds.length) {
  console.warn("Invalid DISCORD_LOA_NOTIFY_ROLE_IDS entries were ignored; provide comma-separated Discord role IDs.");
}
if (uniqueLoaRoleIds.length > DISCORD_LOA_NOTIFY_ROLE_IDS.length) {
  console.warn("Only the first 50 DISCORD_LOA_NOTIFY_ROLE_IDS entries will be mentioned.");
}
if (configuredLoaReminderRoleIds.length !== validLoaReminderRoleIds.length) {
  console.warn("Invalid DISCORD_LOA_REMINDER_ROLE_IDS entries were ignored; provide comma-separated Discord role IDs.");
}
if (uniqueLoaReminderRoleIds.length > DISCORD_LOA_REMINDER_ROLE_IDS.length) {
  console.warn("Only the first 50 DISCORD_LOA_REMINDER_ROLE_IDS entries will be mentioned.");
}
const supabaseAuthEnabled = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
const supabaseDatabaseEnabled = Boolean(SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY);
const upstashCacheEnabled = Boolean(UPSTASH_REST_URL && UPSTASH_REST_TOKEN);
if (Boolean(UPSTASH_REST_URL) !== Boolean(UPSTASH_REST_TOKEN)) {
  console.warn("Upstash cache requires both KV_REST_API_URL and KV_REST_API_TOKEN; caching is disabled.");
}
const SESSION_COOKIE_NAME = "soulcity_session";
const PKCE_COOKIE_NAME = "soulcity_pkce";
const SESSION_COOKIE_MAX_AGE = 30 * 24 * 60 * 60;
const SESSION_REFRESH_MARGIN_SECONDS = 60;
const SESSION_SIGNING_KEY = SUPABASE_SERVICE_ROLE_KEY
  ? createHash("sha256").update("Soulcity EMS session cookie v1\0").update(SUPABASE_SERVICE_ROLE_KEY).digest()
  : null;
const adminRoleCache = new Map();

export function memberHasAdminRole(member, roleId) {
  return Boolean(roleId && Array.isArray(member?.roles) && member.roles.includes(roleId));
}

export function buildRosterRepairOrder(roster, departments, departmentRanks) {
  const configuredDepartments = Array.isArray(departments)
    ? [...new Set(departments.filter((department) => typeof department === "string" && department))]
    : [];
  const unconfiguredDepartments = [...new Set(
    roster.map((member) => member.department).filter((department) => typeof department === "string" && department),
  )]
    .filter((department) => !configuredDepartments.includes(department))
    .sort((a, b) => a.localeCompare(b));
  const departmentOrder = new Map(
    [...configuredDepartments, ...unconfiguredDepartments].map((department, index) => [department, index]),
  );
  const rankPosition = (member) => {
    const configuredRanks = departmentRanks?.[member.department];
    const configuredPosition = Array.isArray(configuredRanks) ? configuredRanks.indexOf(member.rank) : -1;
    if (configuredPosition >= 0) return configuredPosition + 1;
    const savedPosition = Number(member.rankOrder);
    return Number.isFinite(savedPosition) && savedPosition > 0 ? savedPosition : 99;
  };
  const departmentPosition = (member) => departmentOrder.get(member.department) ?? Number.MAX_SAFE_INTEGER;
  const compareMembers = (a, b) => departmentPosition(a) - departmentPosition(b)
    || rankPosition(a) - rankPosition(b)
    || String(a.name || "").localeCompare(String(b.name || ""))
    || String(a.id || "").localeCompare(String(b.id || ""));
  const orderedMembers = [...roster].sort(compareMembers);
  const rankPositions = new Map();
  for (const member of roster) {
    if (!member.rank) continue;
    const position = [departmentPosition(member), rankPosition(member)];
    const current = rankPositions.get(member.rank);
    if (!current || position[0] < current[0] || (position[0] === current[0] && position[1] < current[1])) {
      rankPositions.set(member.rank, position);
    }
  }
  const rankGroupOrder = [...rankPositions.keys()].sort((a, b) => {
    const aPosition = rankPositions.get(a);
    const bPosition = rankPositions.get(b);
    return aPosition[0] - bPosition[0] || aPosition[1] - bPosition[1] || a.localeCompare(b);
  });
  return {
    rowOrder: orderedMembers.map((member) => member.id),
    rankGroupOrder,
  };
}

export function validateMember(input, { partial = false } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Member data must be an object.");
  }

  const fields = ["name", "department", "rank", "assignment", "unitId", "status", "shift", "joinedAt"];
  const result = {};
  for (const field of fields) {
    const value = input[field];
    if (value === undefined && partial) continue;
    if (typeof value !== "string" || value.trim().length === 0 || value.length > 100) {
      throw new Error(`${field} must be a non-empty string of at most 100 characters.`);
    }
    result[field] = value.trim();
  }

  const rankOrder = input.rankOrder;
  if (rankOrder !== undefined || !partial) {
    if (!Number.isInteger(rankOrder) || rankOrder < 1 || rankOrder > 99) {
      throw new Error("rankOrder must be an integer between 1 and 99.");
    }
    result.rankOrder = rankOrder;
  }

  if (input.certifications !== undefined || !partial) {
    if (
      !Array.isArray(input.certifications) ||
      input.certifications.length > 20 ||
      input.certifications.some((item) => typeof item !== "string" || item.trim().length === 0 || item.length > 50)
    ) {
      throw new Error("certifications must be an array of up to 20 non-empty strings.");
    }
    result.certifications = [...new Set(input.certifications.map((item) => item.trim()))];
  }

  if (result.status && result.status.length > 100) throw new Error("status must be at most 100 characters.");

  if (result.department && result.department.length > 100) throw new Error("department must be at most 100 characters.");

  if (result.rank && result.rank.length > 100) throw new Error("rank must be at most 100 characters.");
  if (result.rank) {
    result.rankOrder = Number.isInteger(result.rankOrder) && result.rankOrder > 0 && result.rankOrder <= 99
      ? result.rankOrder
      : (RANK_HIERARCHY[result.rank] || 20);
  }

  if (input.discordId !== undefined || !partial) {
    if (typeof (input.discordId ?? "") !== "string" || (input.discordId ?? "").length > 32) {
      throw new Error("discordId must be a string of at most 32 characters.");
    }
    result.discordId = (input.discordId || "").trim();
  }

  if (input.notes !== undefined || !partial) {
    if (typeof (input.notes ?? "") !== "string" || (input.notes ?? "").length > 500) {
      throw new Error("notes must be a string of at most 500 characters.");
    }
    result.notes = (input.notes || "").trim();
  }

  return result;
}

function getCookie(request, name) {
  const header = request.headers.cookie;
  if (typeof header !== "string") return "";
  const prefix = `${name}=`;
  const part = header.split(";").map((item) => item.trim()).find((item) => item.startsWith(prefix));
  return part ? part.slice(prefix.length) : "";
}

function appendSetCookie(response, cookie) {
  const existing = response.getHeader("Set-Cookie");
  const cookies = Array.isArray(existing) ? existing : existing ? [existing] : [];
  response.setHeader("Set-Cookie", [...cookies, cookie]);
}

function cookieAttributes(request, maxAge) {
  const forwardedProto = request.headers["x-forwarded-proto"];
  const isSecure = Boolean(process.env.VERCEL)
    || (typeof forwardedProto === "string" && forwardedProto.split(",")[0].trim() === "https");
  return `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isSecure ? "; Secure" : ""}`;
}

function encryptCookieValue(value) {
  if (!SESSION_SIGNING_KEY) {
    throw Object.assign(new Error("Server-side session signing is not configured."), { status: 503 });
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", SESSION_SIGNING_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return [
    iv.toString("base64url"),
    encrypted.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
  ].join(".");
}

function readEncryptedCookie(request, name) {
  if (!SESSION_SIGNING_KEY) return null;
  const value = getCookie(request, name);
  const [encodedIv, encodedEncrypted, encodedTag] = value.split(".");
  if (!encodedIv || !encodedEncrypted || !encodedTag) return null;
  try {
    const iv = Buffer.from(encodedIv, "base64url");
    const encrypted = Buffer.from(encodedEncrypted, "base64url");
    const tag = Buffer.from(encodedTag, "base64url");
    if (iv.length !== 12 || tag.length !== 16) return null;
    const decipher = createDecipheriv("aes-256-gcm", SESSION_SIGNING_KEY, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
    return JSON.parse(plaintext);
  } catch {
    return null;
  }
}

function setEncryptedCookie(response, request, name, value, maxAge) {
  appendSetCookie(response, `${name}=${encryptCookieValue(value)}; ${cookieAttributes(request, maxAge)}`);
}

function clearCookie(response, request, name) {
  appendSetCookie(
    response,
    `${name}=; ${cookieAttributes(request, 0)}; Expires=Thu, 01 Jan 1970 00:00:00 GMT`,
  );
}

function makeSession(payload, currentSession = null) {
  if (
    typeof payload?.access_token !== "string"
    || typeof payload?.refresh_token !== "string"
    || !payload.access_token
    || !payload.refresh_token
  ) {
    return null;
  }
  const expiresIn = Number(payload.expires_in);
  const expiresAt = Number(payload.expires_at) || Math.floor(Date.now() / 1000) + (Number.isFinite(expiresIn) ? expiresIn : 3600);
  return {
    access_token: payload.access_token,
    refresh_token: payload.refresh_token,
    provider_token: typeof payload.provider_token === "string"
      ? payload.provider_token
      : currentSession?.provider_token || "",
    expires_at: expiresAt,
  };
}

async function prepareAuthSession(request, response) {
  request.authSession = null;
  const encodedCookie = getCookie(request, SESSION_COOKIE_NAME);
  const session = readEncryptedCookie(request, SESSION_COOKIE_NAME);
  if (!session) {
    if (encodedCookie) clearCookie(response, request, SESSION_COOKIE_NAME);
    return;
  }
  if (
    typeof session.access_token !== "string"
    || typeof session.refresh_token !== "string"
    || typeof session.expires_at !== "number"
  ) {
    clearCookie(response, request, SESSION_COOKIE_NAME);
    return;
  }
  if (session.expires_at > Math.floor(Date.now() / 1000) + SESSION_REFRESH_MARGIN_SECONDS) {
    request.authSession = session;
    return;
  }

  let refreshResponse;
  try {
    refreshResponse = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: session.refresh_token }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    throw Object.assign(new Error("Supabase session refresh is temporarily unavailable."), {
      status: 503,
      cause: error,
    });
  }
  if ([400, 401, 403].includes(refreshResponse.status)) {
    clearCookie(response, request, SESSION_COOKIE_NAME);
    return;
  }
  if (!refreshResponse.ok) {
    throw Object.assign(new Error(`Supabase session refresh failed (HTTP ${refreshResponse.status}).`), {
      status: 503,
    });
  }
  const refreshed = makeSession(await refreshResponse.json(), session);
  if (!refreshed) {
    throw Object.assign(new Error("Supabase returned an invalid refreshed session."), { status: 503 });
  }
  setEncryptedCookie(response, request, SESSION_COOKIE_NAME, refreshed, SESSION_COOKIE_MAX_AGE);
  request.authSession = refreshed;
}

function getDiscordProviderToken(request) {
  const token = request.authSession?.provider_token || "";
  if (typeof token !== "string" || token.length > 8192) {
    throw Object.assign(new Error("Invalid Discord provider token in session."), { status: 401 });
  }
  return token;
}

async function authenticateUser(request) {
  const token = request.authSession?.access_token || "";
  if (!token) return null;
  if (token.length > 8192) {
    throw Object.assign(new Error("Invalid Supabase access token."), { status: 401 });
  }
  if (!supabaseAuthEnabled) {
    throw Object.assign(new Error("Supabase authentication is not configured."), { status: 503 });
  }

  let response;
  try {
    response = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    throw Object.assign(new Error("Supabase authentication is temporarily unavailable."), {
      status: 503,
      cause: error,
    });
  }
  if (response.status === 401 || response.status === 403) {
    throw Object.assign(new Error("Your Supabase session is invalid. Sign in again."), { status: 401 });
  }
  if (!response.ok) {
    throw Object.assign(new Error(`Supabase authentication failed (HTTP ${response.status}).`), {
      status: 503,
    });
  }
  const user = await response.json();
  if (!user || typeof user.id !== "string") {
    throw Object.assign(new Error("Supabase returned an invalid user session."), { status: 401 });
  }
  return user;
}

export function discordUserId(user) {
  if (!user || typeof user !== "object") return "";
  const identity = Array.isArray(user.identities)
    ? user.identities.find((entry) => entry.provider === "discord")
    : null;
  const identityDataId = identity?.identity_data?.provider_id || identity?.identity_data?.sub;
  if (identityDataId || identity?.id) return identityDataId || identity.id;
  if (user.app_metadata?.provider !== "discord") return "";
  return user.user_metadata?.provider_id || user.user_metadata?.sub || "";
}

export function discordAvatarUrl(user) {
  const discordId = discordUserId(user);
  const metadata = user?.user_metadata;
  if (!discordId || !metadata || typeof metadata !== "object") return "";

  if (typeof metadata.avatar === "string" && /^[a-zA-Z0-9_]+$/.test(metadata.avatar)) {
    const format = metadata.avatar.startsWith("a_") ? "gif" : "png";
    return `https://cdn.discordapp.com/avatars/${encodeURIComponent(discordId)}/${metadata.avatar}.${format}?size=64`;
  }

  for (const candidate of [metadata.avatar_url, metadata.picture]) {
    if (typeof candidate !== "string") continue;
    try {
      const avatar = new URL(candidate);
      if (
        avatar.protocol === "https:"
        && avatar.hostname === "cdn.discordapp.com"
        && avatar.pathname.startsWith(`/avatars/${encodeURIComponent(discordId)}/`)
      ) {
        return avatar.href;
      }
    } catch {
      continue;
    }
  }
  return "";
}

export function isSuperAdmin(user, superAdminDiscordId = SUPER_ADMIN_DISCORD_ID) {
  return Boolean(superAdminDiscordId && discordUserId(user) === superAdminDiscordId);
}

async function hasPermission(user, permission, providerToken = "") {
  if (!user) return false;
  if (isSuperAdmin(user)) return true;
  const discordId = discordUserId(user);
  if (!discordId) return false;
  const entry = await loadAccessEntry(discordId);
  if (entry?.permissions?.[permission]) return true;
  if (entry?.roleIds?.length) {
    const roles = await loadRoles();
    if (roles.some((role) => entry.roleIds.includes(role.id) && role.permissions?.[permission])) return true;
  }
  if (permission === "edit_roster" || permission === "delete_roster" || permission === "view_internal_notes") {
    return await hasAdminRole(user, providerToken);
  }
  return false;
}

async function requirePermission(request, permission) {
  const user = await authenticateUser(request);
  if (!await hasPermission(user, permission, getDiscordProviderToken(request))) {
    throw Object.assign(new Error("Your Discord account does not have permission for this action."), { status: 403 });
  }
  return user;
}

async function requireSuperAdmin(request) {
  const user = await authenticateUser(request);
  if (!isSuperAdmin(user)) {
    throw Object.assign(new Error("Only the super administrator can manage access."), { status: 403 });
  }
  return user;
}

async function requireAccessManager(request) {
  const user = await authenticateUser(request);
  if (!isSuperAdmin(user) && !await hasPermission(user, "manage_access", getDiscordProviderToken(request))) {
    throw Object.assign(new Error("Only users granted Manage access can manage access control."), { status: 403 });
  }
  return user;
}

async function hasAdminRole(user, providerToken) {
  if (!user) return false;

  if (isSuperAdmin(user)) return true;
  if (!providerToken || !DISCORD_GUILD_ID || !DISCORD_ADMIN_ROLE_ID) return false;

  const cacheKey = createHash("sha256")
    .update(user.id)
    .update("\0")
    .update(providerToken)
    .digest("hex");
  const now = Date.now();
  for (const [key, entry] of adminRoleCache) {
    if (entry.checkedAt <= now - ROLE_CHECK_CACHE_MS) adminRoleCache.delete(key);
  }
  const cached = adminRoleCache.get(cacheKey);
  if (cached && cached.checkedAt > now - ROLE_CHECK_CACHE_MS) return cached.isAdmin;

  const expectedDiscordId = discordUserId(user);
  if (!expectedDiscordId) {
    adminRoleCache.set(cacheKey, { isAdmin: false, checkedAt: now });
    return false;
  }

  async function discordRequest(url) {
    try {
      return await fetch(url, {
        headers: { Authorization: `Bearer ${providerToken}` },
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw Object.assign(new Error("Discord role verification is temporarily unavailable."), {
        status: 503,
        cause: error,
      });
    }
  }

  const profileResponse = await discordRequest("https://discord.com/api/users/@me");
  if (profileResponse.status === 401 || profileResponse.status === 403) {
    adminRoleCache.set(cacheKey, { isAdmin: false, checkedAt: now });
    return false;
  }
  if (!profileResponse.ok) {
    throw Object.assign(new Error(`Discord identity verification failed (HTTP ${profileResponse.status}).`), {
      status: 503,
    });
  }
  const profile = await profileResponse.json();
  if (profile.id !== expectedDiscordId) {
    adminRoleCache.set(cacheKey, { isAdmin: false, checkedAt: now });
    return false;
  }

  const memberResponse = await discordRequest(
    `https://discord.com/api/users/@me/guilds/${encodeURIComponent(DISCORD_GUILD_ID)}/member`,
  );
  if (memberResponse.status === 401 || memberResponse.status === 403 || memberResponse.status === 404) {
    adminRoleCache.set(cacheKey, { isAdmin: false, checkedAt: now });
    return false;
  }
  if (!memberResponse.ok) {
    throw Object.assign(new Error(`Discord role verification failed (HTTP ${memberResponse.status}).`), {
      status: 503,
    });
  }

  const member = await memberResponse.json();
  const isAdmin = memberHasAdminRole(member, DISCORD_ADMIN_ROLE_ID);
  adminRoleCache.set(cacheKey, { isAdmin, checkedAt: now });
  return isAdmin;
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(value));
}

function sendText(response, status, text) {
  response.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(text);
}

function redirectResponse(response, location, status = 303) {
  response.writeHead(status, {
    Location: location,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end();
}

function redirectAuthError(response) {
  redirectResponse(response, "/?auth_error=sign-in-failed");
}

async function handleAuthRequest(request, response, url) {
  if (request.method === "GET" && url.pathname === "/api/auth/start") {
    if (!supabaseAuthEnabled || !SESSION_SIGNING_KEY) {
      sendJson(response, 503, { error: "Server-side Discord sign-in is not configured." });
      return true;
    }
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const callbackUrl = `${getPublicBaseUrl()}/api/auth/callback`;
    const authorizeUrl = new URL(`${SUPABASE_URL}/auth/v1/authorize`);
    authorizeUrl.searchParams.set("provider", "discord");
    authorizeUrl.searchParams.set("redirect_to", callbackUrl);
    authorizeUrl.searchParams.set("scopes", DISCORD_GUILD_ID && DISCORD_ADMIN_ROLE_ID
      ? "identify guilds.members.read"
      : "identify");
    authorizeUrl.searchParams.set("code_challenge", challenge);
    authorizeUrl.searchParams.set("code_challenge_method", "s256");
    setEncryptedCookie(response, request, PKCE_COOKIE_NAME, { verifier }, 10 * 60);
    redirectResponse(response, authorizeUrl.toString(), 302);
    return true;
  }

  if (request.method === "GET" && url.pathname === "/api/auth/callback") {
    const pkce = readEncryptedCookie(request, PKCE_COOKIE_NAME);
    clearCookie(response, request, PKCE_COOKIE_NAME);
    if (url.searchParams.has("error") || !url.searchParams.get("code") || !pkce?.verifier) {
      redirectAuthError(response);
      return true;
    }
    let tokenResponse;
    try {
      tokenResponse = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=pkce`, {
        method: "POST",
        headers: { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({
          auth_code: url.searchParams.get("code"),
          code_verifier: pkce.verifier,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      console.warn("Supabase OAuth code exchange is temporarily unavailable.", error);
      redirectAuthError(response);
      return true;
    }
    if (!tokenResponse.ok) {
      console.warn(`Supabase OAuth code exchange failed (HTTP ${tokenResponse.status}).`);
      redirectAuthError(response);
      return true;
    }
    let tokenPayload;
    try {
      tokenPayload = await tokenResponse.json();
    } catch (error) {
      console.warn("Supabase OAuth code exchange returned invalid JSON.", error);
      redirectAuthError(response);
      return true;
    }
    const session = makeSession(tokenPayload);
    if (!session) {
      console.warn("Supabase OAuth code exchange returned an invalid session.");
      redirectAuthError(response);
      return true;
    }
    setEncryptedCookie(response, request, SESSION_COOKIE_NAME, session, SESSION_COOKIE_MAX_AGE);
    redirectResponse(response, "/");
    return true;
  }

  if (request.method === "POST" && url.pathname === "/api/auth/logout") {
    const session = readEncryptedCookie(request, SESSION_COOKIE_NAME);
    clearCookie(response, request, SESSION_COOKIE_NAME);
    clearCookie(response, request, PKCE_COOKIE_NAME);
    if (session?.access_token) {
      try {
        const logoutResponse = await fetch(`${SUPABASE_URL}/auth/v1/logout`, {
          method: "POST",
          headers: {
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${session.access_token}`,
          },
          signal: AbortSignal.timeout(10_000),
        });
        if (!logoutResponse.ok) {
          console.warn(`Supabase sign-out failed (HTTP ${logoutResponse.status}); local session was cleared.`);
        }
      } catch (error) {
        console.warn("Supabase sign-out failed; local session was cleared.", error);
      }
    }
    sendJson(response, 200, { ok: true });
    return true;
  }

  return false;
}

async function readJson(request) {
  if (request.body !== undefined) {
    const body = request.body;
    const serialized = typeof body === "string" || Buffer.isBuffer(body)
      ? body.toString()
      : JSON.stringify(body);
    if (Buffer.byteLength(serialized) > MAX_BODY_BYTES) {
      throw Object.assign(new Error("Request body is too large."), { status: 413 });
    }
    if (typeof body === "string" || Buffer.isBuffer(body)) {
      try {
        return JSON.parse(serialized);
      } catch {
        throw Object.assign(new Error("Request body must be valid JSON."), { status: 400 });
      }
    }
    if (body && typeof body === "object") return body;
    throw Object.assign(new Error("Request body must be valid JSON."), { status: 400 });
  }

  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error("Request body is too large."), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Request body must be valid JSON."), { status: 400 });
  }
}

export function memberFromRow(row) {
  return {
    id: row.id,
    name: row.name,
    department: row.department,
    rank: row.rank,
    rankOrder: row.rank_order,
    assignment: row.assignment,
    unitId: row.unit_id,
    status: row.status,
    shift: row.shift,
    certifications: row.certifications || [],
    joinedAt: row.joined_at,
    discordId: row.discord_id || "",
    notes: row.notes || "",
  };
}

export function memberToRow(member) {
  return {
    id: member.id,
    name: member.name,
    department: member.department,
    rank: member.rank,
    rank_order: member.rankOrder,
    assignment: member.assignment,
    unit_id: member.unitId,
    status: member.status,
    shift: member.shift,
    certifications: member.certifications,
    joined_at: member.joinedAt,
    discord_id: member.discordId,
    notes: member.notes,
  };
}

function memberPatchToRow(patch) {
  const fieldMap = {
    name: "name",
    department: "department",
    rank: "rank",
    rankOrder: "rank_order",
    assignment: "assignment",
    unitId: "unit_id",
    status: "status",
    shift: "shift",
    certifications: "certifications",
    joinedAt: "joined_at",
    discordId: "discord_id",
    notes: "notes",
  };
  return Object.fromEntries(
    Object.entries(patch)
      .filter(([field]) => field in fieldMap)
      .map(([field, value]) => [fieldMap[field], value]),
  );
}

async function supabaseRosterRequest(method, filters = {}, body) {
  if (!supabaseDatabaseEnabled) {
    throw Object.assign(new Error("Supabase database is not configured."), { status: 503 });
  }

  const url = new URL(`${SUPABASE_URL}/rest/v1/roster_members`);
  url.searchParams.set("select", "*");
  for (const [key, value] of Object.entries(filters)) url.searchParams.set(key, value);

  const headers = {
    apikey: SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
    Accept: "application/json",
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (method !== "GET") headers.Prefer = "return=representation";

  let response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    throw Object.assign(new Error("Supabase roster storage is temporarily unavailable."), {
      status: 503,
      cause: error,
    });
  }
  const responseText = await response.text();
  if (!response.ok) {
    let backendMessage = "";
    try {
      const backendError = JSON.parse(responseText);
      backendMessage = [backendError.message, backendError.details, backendError.hint].filter(Boolean).join(" ");
    } catch {
      backendMessage = responseText;
    }
    console.error(`Supabase roster request failed (HTTP ${response.status}): ${backendMessage.slice(0, 300)}`);
    if (response.status === 401) {
      throw Object.assign(
        new Error("Supabase rejected the service-role key. Replace SUPABASE_SERVICE_ROLE_KEY in Vercel, then redeploy."),
        { status: 503 },
      );
    }
    if (/roster_members_department_check|department.*check constraint|check constraint.*department/i.test(backendMessage)) {
      throw Object.assign(new Error("Supabase still has the old department restriction. Run supabase/access-permissions-migration.sql in the Supabase SQL Editor, then retry."), { status: 503 });
    }
    const safeDetail = backendMessage.replace(/\s+/g, " ").trim().slice(0, 240);
    throw Object.assign(new Error(`Supabase roster request failed (HTTP ${response.status})${safeDetail ? `: ${safeDetail}` : "."}`), {
      status: 503,
    });
  }
  return responseText ? JSON.parse(responseText) : [];
}

const ACCESS_PERMISSION_KEYS = [
  "manage_access",
  "manage_requests",
  "edit_roster",
  "delete_roster",
  "manage_staff_roles",
  "manage_roster_layout",
  "sync_google_sheet",
  "view_internal_notes",
];

function accessRowToEntry(row) {
  return {
    discordId: row.discord_id,
    displayName: row.display_name || "",
    roleIds: Array.isArray(row.role_ids) ? row.role_ids : [],
    permissions: Object.fromEntries(
      ACCESS_PERMISSION_KEYS.map((key) => [key, Boolean(row[key])]),
    ),
  };
}

function accessEntryToRow(entry) {
  const permissions = entry.permissions || {};
  return {
    discord_id: entry.discordId,
    display_name: entry.displayName || "",
    manage_access: Boolean(permissions.manage_access),
    manage_requests: Boolean(permissions.manage_requests),
    edit_roster: Boolean(permissions.edit_roster),
    delete_roster: Boolean(permissions.delete_roster),
    manage_staff_roles: Boolean(permissions.manage_staff_roles),
    manage_roster_layout: Boolean(permissions.manage_roster_layout),
    sync_google_sheet: Boolean(permissions.sync_google_sheet),
    view_internal_notes: Boolean(permissions.view_internal_notes),
    role_ids: Array.isArray(entry.roleIds) ? entry.roleIds : [],
  };
}

async function supabaseAccessRequest(method, filters = {}, body) {
  if (!supabaseDatabaseEnabled) {
    throw Object.assign(new Error("Supabase database is not configured for access permissions."), { status: 503 });
  }
  const url = new URL(`${SUPABASE_URL}/rest/v1/access_permissions`);
  url.searchParams.set("select", "*");
  for (const [key, value] of Object.entries(filters)) url.searchParams.set(key, value);
  const headers = {
    apikey: SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
    Accept: "application/json",
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET") {
    headers.Prefer = filters.on_conflict
      ? "resolution=merge-duplicates,return=representation"
      : "return=representation";
  }
  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  if (!response.ok) {
    if (response.status === 401) {
      throw Object.assign(
        new Error("Supabase rejected the service-role key. Replace SUPABASE_SERVICE_ROLE_KEY in Vercel, then redeploy."),
        { status: 503 },
      );
    }
    if (/role_ids|schema cache|column .* does not exist/i.test(text)) {
      throw Object.assign(
        new Error("Supabase is missing the access-role assignment schema. Run supabase/access-permissions-migration.sql in the Supabase SQL Editor, then retry."),
        { status: 503 },
      );
    }
    throw Object.assign(new Error(`Access permission request failed (HTTP ${response.status}).`), { status: 503 });
  }
  return text ? JSON.parse(text) : [];
}

async function supabaseRoleRequest(method, filters = {}, body) {
  if (!supabaseDatabaseEnabled) {
    throw Object.assign(new Error("Supabase database is not configured for access roles."), { status: 503 });
  }
  const url = new URL(`${SUPABASE_URL}/rest/v1/access_roles`);
  url.searchParams.set("select", "*");
  for (const [key, value] of Object.entries(filters)) url.searchParams.set(key, value);
  const headers = {
    apikey: SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
    Accept: "application/json",
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET") headers.Prefer = "resolution=merge-duplicates,return=representation";
  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw Object.assign(new Error(`Access role request failed (HTTP ${response.status}).`), { status: 503 });
  }
  const text = await response.text();
  return text ? JSON.parse(text) : [];
}

async function writeAccessAudit(user, event) {
  if (!supabaseDatabaseEnabled) {
    throw Object.assign(new Error("Supabase is required to store access audit logs."), { status: 503 });
  }
  const url = new URL(`${SUPABASE_URL}/rest/v1/access_audit_logs`);
  const response = await fetch(url, {
    method: "POST",
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify({
      actor_discord_id: discordUserId(user),
      actor_name: user.user_metadata?.global_name || user.user_metadata?.name || user.user_metadata?.full_name || "Discord user",
      action: event.action,
      target_type: event.targetType,
      target_id: event.targetId,
      target_name: event.targetName || "",
      before_state: event.beforeState ?? null,
      after_state: event.afterState ?? null,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw Object.assign(new Error("Access changed but audit logging failed. Do not repeat the change; contact an administrator."), { status: 503 });
  }
}

async function loadAccessAudit() {
  if (!supabaseDatabaseEnabled) throw Object.assign(new Error("Supabase database is not configured for access audit logs."), { status: 503 });
  const url = new URL(`${SUPABASE_URL}/rest/v1/access_audit_logs`);
  url.searchParams.set("select", "*");
  url.searchParams.set("order", "created_at.desc");
  url.searchParams.set("limit", "200");
  const response = await fetch(url, {
    headers: { apikey: SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw Object.assign(new Error(`Access audit request failed (HTTP ${response.status}).`), { status: 503 });
  return response.json();
}

async function loadRoles() {
  const rows = await supabaseRoleRequest("GET");
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    permissions: row.permissions || {},
  }));
}

async function loadRosterLayout() {
  if (!supabaseDatabaseEnabled) {
    throw Object.assign(new Error("Supabase database is required to store roster layout."), { status: 503 });
  }
  const url = new URL(`${SUPABASE_URL}/rest/v1/site_preferences`);
  url.searchParams.set("select", "value");
  url.searchParams.set("key", "eq.roster_layout");
  const response = await fetch(url, {
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw Object.assign(new Error(`Roster layout request failed (HTTP ${response.status}).`), { status: 503 });
  const rows = await response.json();
  return rows[0]?.value || {
    columnOrder: ["number", "name", "department", "rank", "assignment", "unitId", "shift", "status", "certifications"],
    hiddenColumns: [],
    rowOrder: [],
    rankGroupOrder: [],
  };
}

async function saveRosterLayout(layout) {
  if (!supabaseDatabaseEnabled) {
    throw Object.assign(new Error("Supabase database is required to store roster layout."), { status: 503 });
  }
  const url = new URL(`${SUPABASE_URL}/rest/v1/site_preferences`);
  url.searchParams.set("on_conflict", "key");
  const response = await fetch(url, {
    method: "POST",
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=representation",
    },
    body: JSON.stringify({ key: "roster_layout", value: layout }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw Object.assign(new Error(`Roster layout save failed (HTTP ${response.status}).`), { status: 503 });
}

async function loadSitePreference(key, fallback) {
  if (!supabaseDatabaseEnabled) return fallback;
  const url = new URL(`${SUPABASE_URL}/rest/v1/site_preferences`);
  url.searchParams.set("select", "value");
  url.searchParams.set("key", `eq.${key}`);
  const response = await fetch(url, {
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw Object.assign(new Error(`Preference request failed (HTTP ${response.status}).`), { status: 503 });
  const rows = await response.json();
  return rows[0]?.value ?? fallback;
}

async function saveSitePreference(key, value) {
  if (!supabaseDatabaseEnabled) {
    throw Object.assign(new Error("Supabase database is required to store preferences."), { status: 503 });
  }
  const url = new URL(`${SUPABASE_URL}/rest/v1/site_preferences`);
  url.searchParams.set("on_conflict", "key");
  const response = await fetch(url, {
    method: "POST",
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=representation",
    },
    body: JSON.stringify({ key, value }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw Object.assign(new Error(`Preference save failed (HTTP ${response.status}).`), { status: 503 });
}

async function loadAccessEntries() {
  if (supabaseDatabaseEnabled) {
    const rows = await supabaseAccessRequest("GET");
    return rows.map(accessRowToEntry);
  }
  throw Object.assign(new Error("Supabase database is required to store access permissions."), { status: 503 });
}

async function loadAccessEntry(discordId) {
  const rows = await supabaseAccessRequest("GET", { discord_id: `eq.${discordId}` });
  return rows[0] ? accessRowToEntry(rows[0]) : null;
}

async function saveAccessEntries(entries) {
  if (!supabaseDatabaseEnabled) {
    throw Object.assign(new Error("Supabase database is required to store access permissions."), { status: 503 });
  }
  for (const entry of entries) {
    await supabaseAccessRequest("POST", { on_conflict: "discord_id" }, accessEntryToRow(entry));
  }
}

async function supabaseLoaRequest(method, filters = {}, body) {
  if (!supabaseDatabaseEnabled) {
    throw Object.assign(new Error("Supabase database is not configured for LOA requests."), { status: 503 });
  }
  const url = new URL(`${SUPABASE_URL}/rest/v1/loa_requests`);
  url.searchParams.set("select", "*");
  for (const [key, value] of Object.entries(filters)) url.searchParams.set(key, value);
  if (filters.order) url.searchParams.set("order", filters.order);
  const headers = {
    apikey: SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
    Accept: "application/json",
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET") headers.Prefer = "return=representation";
  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw Object.assign(new Error(`LOA request failed (HTTP ${response.status}).`), { status: 503 });
  }
  const text = await response.text();
  return text ? JSON.parse(text) : [];
}

export function buildLoaWebhookPayload(
  request,
  event = "",
  baseUrl = getPublicBaseUrl(),
  notifyRoleIds = DISCORD_LOA_NOTIFY_ROLE_IDS,
) {
  const roleIds = Array.isArray(notifyRoleIds) ? [...new Set(notifyRoleIds)].slice(0, 50) : [];
  const typeName = request.request_type === "resignation" ? "RESIGNATION" : "LOA";
  const eventTitles = {
    approved: `${typeName} APPROVED`,
    rejected: `${typeName} REJECTED`,
    ended: "LOA ENDED",
    extended: "LOA EXTENDED",
    ending_tomorrow: "LOA ENDS TOMORROW",
    extension_requested: "LOA EXTENSION REQUESTED",
    extension_approved: "LOA EXTENSION APPROVED",
    extension_rejected: "LOA EXTENSION REJECTED",
    reinitiated: "RESIGNATION REINITIATED",
  };
  const title = eventTitles[event] || `NEW ${typeName} REQUEST`;
  const color = event === "approved" ? 3066993
    : event === "rejected" ? 15158332
      : event === "ended" ? 9807270
        : event === "extended" ? 3447003
          : event === "reinitiated" ? 3447003
          : event === "extension_approved" ? 3066993
            : event === "extension_rejected" ? 15158332
              : event === "ending_tomorrow" ? 15105570 : 16705372;
  const requestUrl = event === "approved" || event === "rejected" || event === "ended" || event === "ending_tomorrow"
    ? `${baseUrl}/loa`
    : `${baseUrl}/requests?request=${encodeURIComponent(request.id || "")}`;
  const isResignation = request.request_type === "resignation";
  const approvedBy = request.reviewer_discord_id
    ? `${request.reviewer_name || "Administrator"} (<@${request.reviewer_discord_id}>)`
    : request.reviewer_name || "Unknown";
  const extensionReviewer = request.extension_reviewer_discord_id
    ? `${request.extension_reviewer_name || "Administrator"} (<@${request.extension_reviewer_discord_id}>)`
    : request.extension_reviewer_name || "Unknown";
  const isEndNotice = event === "ended" || event === "ending_tomorrow";
  const isExtensionDecision = event === "extension_approved" || event === "extension_rejected";
  const roleMentions = roleIds.map((roleId) => `<@&${roleId}>`).join(" ");
  const fields = [
    { name: "Applicant", value: request.applicant_name || "Unknown", inline: true },
    { name: "Roster role", value: request.applicant_rank || "Not found on roster", inline: true },
    { name: "Discord ID", value: request.discord_id || "Unknown", inline: true },
    { name: "From", value: request.start_date || "Unknown", inline: true },
    ...(!isResignation && (event === "extension_requested" || event === "extension_rejected")
      ? [
        { name: "Current end date", value: request.end_date || "Unknown", inline: true },
        { name: "Requested end date", value: request.extension_requested_end_date || "Unknown", inline: true },
        ...(event === "extension_requested"
          ? [{ name: "Requested By", value: request.extension_requested_by_name || "LOA applicant", inline: true }]
          : []),
      ]
      : !isResignation
        ? [{ name: event === "ended" || event === "ending_tomorrow" ? "End date" : "To", value: request.end_date || "Unknown", inline: true }]
        : []),
    ...(event === "extension_approved" && request.previous_end_date
      ? [{ name: "Previous end date", value: request.previous_end_date, inline: true }]
      : []),
    ...(event === "extended" && request.previous_end_date
      ? [{ name: "Previous end date", value: request.previous_end_date, inline: true }]
      : []),
    ...(event === "ended" && request.ended_at
      ? [{ name: "Ended on", value: request.ended_at.slice(0, 10), inline: true }]
      : []),
    ...(event === "reinitiated"
      ? [{
        name: "Reinitiated By",
        value: request.reinitiated_by_discord_id
          ? `${request.reinitiated_by_name || "Request manager"} (<@${request.reinitiated_by_discord_id}>)`
          : request.reinitiated_by_name || "Request manager",
        inline: true,
      }]
      : []),
    { name: "Reason", value: request.reason || "Not provided", inline: false },
    ...((event === "extension_requested" || isExtensionDecision)
      ? [{ name: "Extension reason", value: request.extension_reason || "Not provided", inline: false }]
      : []),
    ...(event === "approved"
      ? [{ name: "Approved By", value: approvedBy, inline: true }]
      : []),
    ...(event === "extension_approved"
      ? [{ name: "Approved By", value: extensionReviewer, inline: true }]
      : []),
    ...(event === "extension_rejected"
      ? [{ name: "Reviewed By", value: extensionReviewer, inline: true }]
      : []),
    ...((event === "approved" || event === "rejected")
      ? [{ name: "Decision note", value: request.decision_note || "No note", inline: false }]
      : []),
    ...(isExtensionDecision
      ? [{ name: "Decision note", value: request.extension_decision_note || "No note", inline: false }]
      : []),
  ];
  return {
    ...(event === "extension_requested"
      ? {
        content: `${roleMentions ? `${roleMentions} ` : ""}An LOA extension request needs team approval.`,
        allowed_mentions: { roles: roleIds },
      }
      : event === "extension_approved" && request.extension_reviewer_discord_id
        ? {
          content: `<@${request.extension_reviewer_discord_id}> approved this LOA extension request.`,
          allowed_mentions: { parse: ["users"] },
        }
        : event === "approved" && request.reviewer_discord_id
      ? {
        content: `<@${request.reviewer_discord_id}> approved this ${typeName.toLowerCase()} request.`,
        allowed_mentions: { parse: ["users"] },
      }
      : event === "reinitiated" && request.reinitiated_by_discord_id
        ? {
          content: `<@${request.reinitiated_by_discord_id}> reinitiated this resignation request. The applicant may submit a new resignation.`,
          allowed_mentions: { parse: ["users"] },
        }
      : isEndNotice
        ? {
          content: `${roleMentions ? `${roleMentions} ` : ""}${event === "ended" ? "This LOA has ended." : "This LOA ends tomorrow."}`,
          allowed_mentions: { roles: roleIds },
        }
        : event === "extension_rejected"
          ? {
            content: "An LOA extension request was rejected.",
            allowed_mentions: { parse: [] },
          }
          : {}),
    embeds: [{
      title,
      url: requestUrl,
      color,
      fields,
      timestamp: new Date().toISOString(),
    }],
  };
}

const rosterChangeFields = [
  ["name", "Name"],
  ["department", "Department"],
  ["rank", "Rank"],
  ["rankOrder", "Rank order"],
  ["assignment", "Assignment"],
  ["unitId", "Unit ID"],
  ["status", "Status"],
  ["shift", "Shift"],
  ["certifications", "Certifications"],
  ["joinedAt", "Joined date"],
  ["discordId", "Discord ID"],
  ["notes", "Notes"],
];

function rosterLogValue(value) {
  const text = Array.isArray(value)
    ? value.map(rosterLogValue).join(", ")
    : value && typeof value === "object"
      ? Object.entries(value).map(([key, entry]) => `${key}: ${rosterLogValue(entry)}`).join("; ")
      : String(value ?? "");
  return text.replace(/[\r\n]+/g, " ").trim() || "(empty)";
}

function rosterValuesEqual(left, right) {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

export function buildRosterChangeWebhookPayloads(changes, { actor = null, source = "Roster update" } = {}) {
  const actorDiscordId = discordUserId(actor);
  const actorName = actor?.user_metadata?.global_name
    || actor?.user_metadata?.name
    || actor?.user_metadata?.full_name
    || "System";
  const safeActorName = rosterLogValue(actorName);
  const safeSource = rosterLogValue(source);
  const fields = [];
  for (const change of changes) {
    const member = change.after || change.before || {};
    const action = change.action || "Updated";
    const memberName = rosterLogValue(change.subject || member.name || "Unnamed member");
    const memberId = rosterLogValue(change.subjectId || member.id || "Unknown ID").slice(0, 40);
    const changesToLog = change.fields
      ? change.fields.map((field) => ({
        ...field,
        beforeExists: Object.hasOwn(field, "before"),
        afterExists: Object.hasOwn(field, "after"),
      }))
      : rosterChangeFields.map(([key, label]) => ({
        label,
        before: change.before?.[key],
        after: change.after?.[key],
        beforeExists: Boolean(change.before) && Object.hasOwn(change.before, key),
        afterExists: Boolean(change.after) && Object.hasOwn(change.after, key),
      }));
    for (const item of changesToLog) {
      const { label, before, after, beforeExists, afterExists } = item;
      if (beforeExists && afterExists && rosterValuesEqual(before, after)) continue;
      if (!beforeExists && !afterExists) continue;

      const fieldName = `${action}: ${memberName} [${memberId}] - ${label}`;
      const beforeValue = beforeExists ? rosterLogValue(before) : null;
      const afterValue = afterExists ? rosterLogValue(after) : null;
      const value = beforeExists && afterExists
        ? `Before: ${beforeValue}\nAfter: ${afterValue}`
        : beforeExists ? `Before: ${beforeValue}` : `After: ${afterValue}`;
      if (value.length <= 1024) {
        fields.push({ name: fieldName, value, inline: false });
      } else {
        if (beforeExists) fields.push({ name: `${fieldName} (before)`, value: `Before: ${beforeValue}`, inline: false });
        if (afterExists) fields.push({ name: `${fieldName} (after)`, value: `After: ${afterValue}`, inline: false });
      }
    }
  }
  if (!fields.length) return [];

  const title = "ROSTER A-Z CHANGE LOG";
  const description = `**Source:** ${safeSource}\n**Changed by:** ${safeActorName}${actorDiscordId ? ` (<@${actorDiscordId}>)` : ""}`;
  const timestamp = new Date().toISOString();
  const payloads = [];
  let batch = [];
  let batchLength = title.length + description.length;
  for (const field of fields) {
    const fieldLength = field.name.length + field.value.length;
    if (batch.length && (batch.length >= 25 || batchLength + fieldLength > 5500)) {
      payloads.push({
        allowed_mentions: { parse: [] },
        embeds: [{ title, description, color: 3447003, fields: batch, timestamp }],
      });
      batch = [];
      batchLength = title.length + description.length;
    }
    batch.push(field);
    batchLength += fieldLength;
  }
  if (batch.length) {
    payloads.push({
      allowed_mentions: { parse: [] },
      embeds: [{ title, description, color: 3447003, fields: batch, timestamp }],
    });
  }
  return payloads;
}

function getRosterChangeEntries(beforeRoster, afterRoster) {
  const beforeById = new Map(beforeRoster.map((member) => [member.id, member]));
  const afterById = new Map(afterRoster.map((member) => [member.id, member]));
  const changes = [];
  for (const before of beforeRoster) {
    const after = afterById.get(before.id);
    if (!after) {
      changes.push({ action: "Removed", before, after: null });
    } else if (rosterChangeFields.some(([key]) => !rosterValuesEqual(before[key], after[key]))) {
      changes.push({ action: "Updated", before, after });
    }
  }
  for (const after of afterRoster) {
    if (!beforeById.has(after.id)) changes.push({ action: "Added", before: null, after });
  }
  return changes;
}

async function sendRosterChangeWebhook(changes, details = {}) {
  const payloads = buildRosterChangeWebhookPayloads(changes, details);
  if (!payloads.length) return true;
  if (!DISCORD_ROSTER_CHANGE_WEBHOOK_URL) {
    console.warn("Roster changes were saved but DISCORD_ROSTER_CHANGE_WEBHOOK_URL is not configured.");
    return false;
  }

  let delivered = true;
  for (const payload of payloads) {
    try {
      const response = await fetch(DISCORD_ROSTER_CHANGE_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        console.warn(`Roster change webhook delivery failed (HTTP ${response.status}).`);
        delivered = false;
      }
    } catch (error) {
      console.warn("Roster change webhook delivery failed.", error);
      delivered = false;
    }
  }
  return delivered;
}

async function sendLoaWebhook(request, event = "") {
  const isReminder = event === "ending_tomorrow";
  const webhookUrl = isReminder
    ? DISCORD_LOA_REMINDER_WEBHOOK_URL || DISCORD_LOA_WEBHOOK_URL
    : DISCORD_LOA_WEBHOOK_URL;
  if (!webhookUrl) return false;
  const reminderRoleIds = DISCORD_LOA_REMINDER_ROLE_IDS.length
    ? DISCORD_LOA_REMINDER_ROLE_IDS
    : DISCORD_LOA_NOTIFY_ROLE_IDS;
  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildLoaWebhookPayload(
        request,
        event,
        getPublicBaseUrl(),
        isReminder ? reminderRoleIds : DISCORD_LOA_NOTIFY_ROLE_IDS,
      )),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      console.warn(`Discord LOA webhook delivery failed (HTTP ${response.status}).`);
      return false;
    }
    return true;
  } catch (error) {
    console.warn("Discord LOA webhook delivery failed.", error);
    return false;
  }
}

function addUtcDays(date, days) {
  const result = new Date(`${date}T00:00:00.000Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

async function processLoaReminders() {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const tomorrow = addUtcDays(today, 1);
  let remindersSent = 0;
  let endedNotificationsSent = 0;
  let automaticallyEnded = 0;
  let failures = 0;

  const reminderRequests = await supabaseLoaRequest("GET", {
    request_type: "eq.loa",
    status: "eq.approved",
    end_date: `eq.${tomorrow}`,
    end_reminder_sent_at: "is.null",
  });
  for (const loa of reminderRequests) {
    if (!await sendLoaWebhook(loa, "ending_tomorrow")) {
      failures += 1;
      continue;
    }
    await supabaseLoaRequest("PATCH", {
      id: `eq.${loa.id}`,
      request_type: "eq.loa",
      status: "eq.approved",
      end_date: `eq.${tomorrow}`,
      end_reminder_sent_at: "is.null",
    }, { end_reminder_sent_at: now.toISOString() });
    remindersSent += 1;
  }

  const expiredRequests = await supabaseLoaRequest("GET", {
    request_type: "eq.loa",
    status: "eq.approved",
    end_date: `lte.${today}`,
  });
  for (const loa of expiredRequests) {
    const endUpdate = {
      status: "ended",
      ended_at: now.toISOString(),
      ...(loa.extension_status === "pending"
        ? {
          extension_status: "rejected",
          extension_reviewer_name: "System",
          extension_decision_note: "The LOA ended before the team approved the extension.",
          extension_decided_at: now.toISOString(),
        }
        : {}),
    };
    const rows = await supabaseLoaRequest("PATCH", {
      id: `eq.${loa.id}`,
      request_type: "eq.loa",
      status: "eq.approved",
      end_date: `lte.${today}`,
    }, endUpdate);
    if (rows[0]) automaticallyEnded += 1;
  }

  const endedRequests = await supabaseLoaRequest("GET", {
    request_type: "eq.loa",
    status: "eq.ended",
    ended_notification_sent_at: "is.null",
  });
  for (const loa of endedRequests) {
    if (!loa.roster_status_restored_at) {
      if (loa.roster_member_id) {
        await updateRosterMember(loa.roster_member_id, {
          status: loa.roster_status_before_loa || "Active",
        }, { source: "LOA ended automatically" });
      }
      await supabaseLoaRequest("PATCH", {
        id: `eq.${loa.id}`,
        request_type: "eq.loa",
        status: "eq.ended",
        roster_status_restored_at: "is.null",
      }, { roster_status_restored_at: now.toISOString() });
    }
    if (!await sendLoaWebhook(loa, "ended")) {
      failures += 1;
      continue;
    }
    const rows = await supabaseLoaRequest("PATCH", {
      id: `eq.${loa.id}`,
      request_type: "eq.loa",
      status: "eq.ended",
      ended_notification_sent_at: "is.null",
    }, { ended_notification_sent_at: now.toISOString() });
    if (rows[0]) endedNotificationsSent += 1;
  }

  return { today, remindersSent, automaticallyEnded, endedNotificationsSent, failures };
}

async function sendLoaDecisionDm(request) {
  if (!DISCORD_BOT_TOKEN || !request.discord_id) return;
  const typeName = request.request_type === "resignation" ? "resignation" : "LOA";
  const status = request.status === "approved" ? "approved" : "rejected";
  const content = `Your ${typeName} request has been ${status}.\nFrom: ${request.start_date}${request.request_type === "resignation" ? "" : ` to ${request.end_date}`}\n${request.decision_note ? `Note: ${request.decision_note}\n` : ""}View your requests: ${getPublicBaseUrl()}/loa`;
  try {
    const channelResponse = await fetch("https://discord.com/api/v10/users/@me/channels", {
      method: "POST",
      headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ recipient_id: request.discord_id }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!channelResponse.ok) {
      console.warn(`Discord LOA DM channel creation failed (HTTP ${channelResponse.status}).`);
      return;
    }
    const channel = await channelResponse.json();
    const messageResponse = await fetch(`https://discord.com/api/v10/channels/${encodeURIComponent(channel.id)}/messages`, {
      method: "POST",
      headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!messageResponse.ok) console.warn(`Discord LOA DM delivery failed (HTTP ${messageResponse.status}).`);
  } catch (error) {
    console.warn("Discord LOA DM delivery failed.", error);
  }
}

async function upstashCommand(command, ...args) {
  const response = await fetch(`${UPSTASH_REST_URL}/pipeline`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${UPSTASH_REST_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify([[command, ...args]]),
    signal: AbortSignal.timeout(1500),
  });
  if (!response.ok) {
    throw new Error(`Upstash Redis returned HTTP ${response.status}.`);
  }
  const results = await response.json();
  const result = Array.isArray(results) ? results[0] : null;
  if (!result || result.error || !Object.hasOwn(result, "result")) {
    throw new Error(result?.error || "Upstash Redis returned an invalid command response.");
  }
  return result.result;
}

async function readPublicRosterCache() {
  if (!upstashCacheEnabled) return null;
  try {
    const cached = await upstashCommand("GET", PUBLIC_ROSTER_CACHE_KEY);
    if (typeof cached !== "string") return null;
    const payload = JSON.parse(cached);
    if (!Array.isArray(payload?.members) || !payload.summary) {
      throw new Error("The cached public roster has an invalid shape.");
    }
    return payload;
  } catch (error) {
    console.warn("Upstash roster cache read failed; falling back to Supabase.", error);
    return null;
  }
}

async function writePublicRosterCache(payload) {
  if (!upstashCacheEnabled) return;
  try {
    await upstashCommand(
      "SET",
      PUBLIC_ROSTER_CACHE_KEY,
      JSON.stringify(payload),
      "EX",
      String(PUBLIC_ROSTER_CACHE_TTL_SECONDS),
    );
  } catch (error) {
    console.warn("Upstash roster cache write failed; serving from Supabase.", error);
  }
}

async function invalidatePublicRosterCache() {
  if (!upstashCacheEnabled) return;
  try {
    await upstashCommand("DEL", PUBLIC_ROSTER_CACHE_KEY);
  } catch (error) {
    console.warn("Upstash roster cache invalidation failed; cached data will expire by TTL.", error);
  }
}

function publicRosterResponse(roster) {
  return {
    members: roster.map(({ discordId, notes, ...publicMember }) => publicMember),
    summary: {
      total: roster.length,
      active: roster.filter((member) => member.status === "Active").length,
      reserve: roster.filter((member) => member.status === "Reserve").length,
      loa: roster.filter((member) => member.status === "LOA").length,
    },
  };
}

async function loadRoster() {
  if (supabaseDatabaseEnabled) {
    const rows = await supabaseRosterRequest("GET", { order: "rank_order.asc" });
    return rows.map(memberFromRow);
  }
  throw Object.assign(new Error("Supabase database credentials are required."), { status: 503 });
}

async function addRosterMember(member, details = {}) {
  if (supabaseDatabaseEnabled) {
    const rows = await supabaseRosterRequest("POST", {}, memberToRow(member));
    if (!rows[0]) throw Object.assign(new Error("Supabase did not return the saved responder."), { status: 503 });
    await invalidatePublicRosterCache();
    const created = memberFromRow(rows[0]);
    await sendRosterChangeWebhook([{ action: "Added", before: null, after: created }], details);
    return created;
  }
  throw Object.assign(new Error("Supabase database is required to save roster members."), { status: 503 });
}

async function updateRosterMember(id, patch, details = {}) {
  if (supabaseDatabaseEnabled) {
    const before = (await loadRoster()).find((member) => member.id === id) || null;
    const rows = await supabaseRosterRequest("PATCH", { id: `eq.${id}` }, memberPatchToRow(patch));
    if (rows[0]) await invalidatePublicRosterCache();
    const updated = rows[0] ? memberFromRow(rows[0]) : null;
    if (updated) await sendRosterChangeWebhook([{ action: "Updated", before, after: updated }], details);
    return updated;
  }
  throw Object.assign(new Error("Supabase database is required to update roster members."), { status: 503 });
}

async function deleteRosterMember(id, details = {}) {
  if (supabaseDatabaseEnabled) {
    const before = (await loadRoster()).find((member) => member.id === id) || null;
    const rows = await supabaseRosterRequest("DELETE", { id: `eq.${id}` });
    if (rows.length) {
      await invalidatePublicRosterCache();
      if (before) await sendRosterChangeWebhook([{ action: "Removed", before, after: null }], details);
    }
    return rows.length > 0;
  }
  throw Object.assign(new Error("Supabase database is required to delete roster members."), { status: 503 });
}

function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"') {
      if (quoted && text[index + 1] === '"') {
        value += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === "," && !quoted) {
      row.push(value);
      value = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      row.push(value);
      rows.push(row);
      row = [];
      value = "";
    } else {
      value += character;
    }
  }
  if (value || row.length) {
    row.push(value);
    rows.push(row);
  }
  return rows;
}

function decodeXml(value) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function columnIndex(reference) {
  const letters = String(reference).match(/[A-Z]+/i)?.[0] || "A";
  let index = 0;
  for (const character of letters.toUpperCase()) {
    index = index * 26 + character.charCodeAt(0) - 64;
  }
  return index;
}

function excelSerialToIso(value) {
  if (!/^\d+(?:\.\d+)?$/.test(value)) return value;
  const serial = Number(value);
  if (!Number.isFinite(serial) || serial < 1) return value;
  const milliseconds = Math.round((serial - 25569) * 86400 * 1000);
  const date = new Date(milliseconds);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString().slice(0, 10);
}

export function parseSamsRoster3Rows(rows) {
  const normalized = rows.map((row) => row.map((value) => normalizeImportHeader(value)));
  const headerIndex = normalized.findIndex((row) =>
    row.includes("badge") && row.includes("name") && row.includes("status"),
  );
  if (headerIndex < 0) return null;

  const rankColumn = 0;
  const badgeColumn = 2;
  const nameColumn = 3;
  const titlesColumn = 4;
  const statusColumn = 5;
  const joinedColumn = 9;
  const discordFound = normalized[headerIndex].findIndex((value) => value === "discordid");
  const discordColumn = discordFound >= 0 ? discordFound : 22;
  const specializationColumn = 20;

  const rankOrderByName = {
    director: 1,
    "asstdirector": 2,
    "operationlead": 3,
    lieutenant: 4,
    "srdocotor": 5,
    "srdoctor": 5,
    doctor: 6,
    attending: 7,
    "srparamedic": 8,
    "leadparamedic": 9,
    paramedic: 10,
    resident: 11,
    emt: 12,
    "emtintern": 13,
  };
  const statusValues = new Set(["active", "loa", "spccourse", "inactive"]);

  const subDepartmentColumns = [];
  for (const index of [15, 16, 17, 18]) subDepartmentColumns.push(index);

  function rankFromBadge(rankText, badge) {
    const direct = String(rankText || "").trim();
    if (direct && !/^sams$/i.test(direct) && direct !== badge && !/^\d+(?:\.\d+)?$/.test(direct)) {
      return direct;
    }
    if (/^X-200$/i.test(badge)) return "Director";
    if (/^X-201$/i.test(badge)) return "Assistant Director";
    if (/^OL-/i.test(badge)) return "Operation Lead";
    if (/^LT-/i.test(badge)) return "Lieutenant";
    if (/^D-/i.test(badge)) return "Doctor";
    if (/^A-/i.test(badge)) return "Attending";
    if (/^SP-/i.test(badge)) return "Senior Paramedic";
    if (/^LP-/i.test(badge)) return "Lead Paramedic";
    if (/^P-/i.test(badge)) return "Paramedic";
    if (/^R-/i.test(badge)) return "Resident";
    if (/^E-/i.test(badge)) return "EMT";
    if (/^IN-/i.test(badge)) return "EMT Intern";
    return "Staff";
  }

  const members = [];
  for (const row of rows.slice(headerIndex + 1)) {
    const rankA = String(row[rankColumn] ?? "").trim();
    const rankB = String(row[1] ?? "").trim();
    const rank = rankA && /^sams$/i.test(rankA) ? rankB : rankA || rankB;
    const badge = String(row[badgeColumn] ?? "").trim();
    const name = String(row[nameColumn] ?? "").trim();
    if (!name || /^vacant$/i.test(name) || /^\d+(?:\.\d+)?$/.test(name)) continue;
    const finalRank = rankFromBadge(rank, badge);

    const rawStatus = normalizeImportHeader(row[statusColumn]);
    let status = "Active";
    if (rawStatus === "loa") status = "LOA";
    else if (rawStatus === "inactive") status = "LOA";
    else if (rawStatus === "spccourse") status = "Reserve";
    else if (rawStatus === "active") status = "Active";
    else if (statusValues.has(rawStatus)) status = "Active";

    const joinedRaw = joinedColumn >= 0 ? String(row[joinedColumn] ?? "").trim() : "";
    let joinedAt = normalizeRosterDate(joinedRaw);
    if (!joinedAt) joinedAt = new Date().toISOString().slice(0, 10);

    const certifications = subDepartmentColumns
      .filter((column) => /^(true|1)$/i.test(String(row[column] ?? "").trim()))
      .map((column) => ["Surgery", "Vet", "Pharmacy", "Forensics"][subDepartmentColumns.indexOf(column)])
      .filter(Boolean);
    const specialization = specializationColumn >= 0
      ? String(row[specializationColumn] ?? "").trim()
      : "";
    if (specialization && !/^\d+(?:\.\d+)?$/.test(specialization)) {
      certifications.push(...specialization.split(/[,/]/).map((item) => item.trim()).filter(Boolean));
    }

    const rankKey = normalizeImportHeader(finalRank);
    const rankOrder = rankOrderByName[rankKey] || 20;
    const title = titlesColumn >= 0 ? String(row[titlesColumn] ?? "").trim() : "";
    const discordId = discordColumn >= 0 ? String(row[discordColumn] ?? "").trim().slice(0, 32) : "";

    const member = {
      id: randomUUID(),
      name,
      department: "EMS",
      rank: finalRank,
      rankOrder,
      assignment: title || "SAMS",
      unitId: badge,
      status,
      shift: "Rotating",
      certifications: [...new Set(certifications)].slice(0, 20),
      joinedAt,
      discordId,
      notes: "",
    };
    members.push(validateMember(member));
  }
  return members;
}

function normalizeRosterDate(value) {
  const text = String(value ?? "").trim();
  if (!text || text === "-") return "";
  if (/^\d{4}-\d{2}-\d{2}(?:[ T].*)?$/.test(text)) return text.slice(0, 10);
  if (/^\d{2}[/-]\d{2}[/-]\d{4}$/.test(text)) {
    const [day, month, year] = text.split(/[/-]/);
    return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  }
  const excelDate = excelSerialToIso(text);
  if (/^\d{4}-\d{2}-\d{2}$/.test(excelDate)) return excelDate;
  return "";
}

export function parseXlsxRows(buffer, sheetName) {
  let archive;
  try {
    archive = unzipSync(new Uint8Array(buffer));
  } catch {
    throw Object.assign(new Error("Could not read the selected Excel file."), { status: 400 });
  }

  const readXml = (name) => archive[name] ? strFromU8(archive[name]) : "";
  const sharedXml = readXml("xl/sharedStrings.xml");
  const sharedStrings = [...sharedXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/gi)].map((match) =>
    [...match[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)]
      .map((textMatch) => decodeXml(textMatch[1]))
      .join(""),
  );

  const workbookXml = readXml("xl/workbook.xml");
  const relationshipXml = readXml("xl/_rels/workbook.xml.rels");
  const sheets = [...workbookXml.matchAll(/<sheet\b([^>]*)>/gi)].map((match) => {
    const attributes = match[1];
    return {
      name: decodeXml(attributes.match(/\bname="([^"]+)"/i)?.[1] || ""),
      relationshipId: attributes.match(/\br:id="([^"]+)"/i)?.[1] || "",
    };
  });
  const selectedSheet = sheetName
    ? sheets.find((sheet) => sheet.name === sheetName) || sheets.find((sheet) => sheet.name.toLowerCase().includes("roster 3"))
    : sheets[0];
  const firstSheet = selectedSheet
    ? { 1: selectedSheet.relationshipId }
    : null;
  let sheetPath = "xl/worksheets/sheet1.xml";
  if (firstSheet) {
    const relationshipId = firstSheet[1];
    const relationship = [...relationshipXml.matchAll(/<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/gi)]
      .find((match) => match[1] === relationshipId);
    if (relationship) {
      sheetPath = relationship[2].replace(/^\/+/, "");
      if (!sheetPath.startsWith("xl/")) sheetPath = `xl/${sheetPath}`;
    }
  }

  const sheetXml = readXml(sheetPath);
  if (!sheetXml) {
    throw Object.assign(new Error("The Excel file does not contain a readable worksheet."), { status: 400 });
  }

  const rows = [];
  for (const rowMatch of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/gi)) {
    const row = [];
    for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/gi)) {
      const attributes = cellMatch[1];
      const reference = attributes.match(/\br="([^"]+)"/i)?.[1] || "";
      const type = attributes.match(/\bt="([^"]+)"/i)?.[1] || "";
      const cellXml = cellMatch[2];
      const inline = [...cellXml.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)]
        .map((match) => decodeXml(match[1]))
        .join("");
      const valueMatch = cellXml.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i);
      let value = "";
      if (type === "s" && valueMatch) value = sharedStrings[Number(valueMatch[1])] || "";
      else if (type === "inlineStr") value = inline;
      else if (valueMatch) value = decodeXml(valueMatch[1]);
      if (reference) {
        const column = columnIndex(reference);
        row[column - 1] = value;
      }
    }
    rows.push(row);
  }
  return rows;
}

function normalizeImportHeader(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function importText(value) {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object" && value.richText) {
    return value.richText.map((part) => part.text).join("");
  }
  return String(value).trim();
}

export async function parseRosterImport(fileName, base64) {
  let buffer;
  try {
    buffer = Buffer.from(base64, "base64");
  } catch {
    throw Object.assign(new Error("The selected spreadsheet is not valid."), { status: 400 });
  }
  if (buffer.length === 0 || buffer.length > 9 * 1024 * 1024) {
    throw Object.assign(new Error("Import file must be between 1 byte and 9 MB."), { status: 413 });
  }

  let rows;
  if (/\.csv$/i.test(fileName)) {
    rows = parseCsvRows(buffer.toString("utf8"));
  } else {
    rows = parseXlsxRows(buffer, "SAMS Roster 3.0");
  }
  if (rows.length < 2) {
    throw Object.assign(new Error("The spreadsheet must contain a header row and at least one responder."), { status: 400 });
  }

  if (!/\.csv$/i.test(fileName)) {
    const samsMembers = parseSamsRoster3Rows(rows);
    if (samsMembers) return samsMembers;
  }

  const headerAliases = {
    id: ["id"],
    name: ["name", "respondername", "responder"],
    department: ["department"],
    rank: ["rank"],
    rankOrder: ["rankorder"],
    assignment: ["assignment"],
    unitId: ["unitid", "unit"],
    status: ["status"],
    shift: ["shift"],
    certifications: ["certifications", "qualifications"],
    joinedAt: ["joinedat", "joineddate", "joindate"],
    discordId: ["discordid", "discorduserid"],
    notes: ["notes"],
  };
  const headers = rows[0].map(normalizeImportHeader);
  const fieldByColumn = {};
  for (const [field, aliases] of Object.entries(headerAliases)) {
    const column = headers.findIndex((header) => aliases.includes(header));
    if (column >= 0) fieldByColumn[field] = column + 1;
  }
  if (!fieldByColumn.name) {
    throw Object.assign(new Error('The spreadsheet header must include a "Name" column.'), { status: 400 });
  }

  const imported = [];
  for (const row of rows.slice(1)) {
    const values = {};
    for (const [field, column] of Object.entries(fieldByColumn)) {
      values[field] = String(row[column - 1] ?? "").trim();
    }
    if (values.joinedAt) values.joinedAt = excelSerialToIso(values.joinedAt);
    if (!values.name) continue;
    const member = {
      id: values.id || randomUUID(),
      name: values.name,
      department: values.department || "EMS",
      rank: values.rank || "",
      rankOrder: Number(values.rankOrder || 7),
      assignment: values.assignment || "",
      unitId: values.unitId || "",
      status: values.status || "Active",
      shift: values.shift || "Day",
      certifications: String(values.certifications || "").split(",").map((item) => item.trim()).filter(Boolean),
      joinedAt: values.joinedAt || new Date().toISOString().slice(0, 10),
      discordId: values.discordId || "",
      notes: values.notes || "",
    };
    const validated = validateMember(member);
    validated.id = member.id;
    imported.push(validated);
  }
  if (!imported.length) {
    throw Object.assign(new Error("No valid responder rows were found."), { status: 400 });
  }
  return imported;
}

async function applyRosterImport(imported, mode, actor) {
  const current = await loadRoster();
  const normalizedImported = imported.map((member) => ({
    ...member,
    id: typeof member.id === "string" && member.id.trim() ? member.id.trim() : randomUUID(),
  }));
  let finalRoster;
  if (mode === "replace") {
    finalRoster = normalizedImported;
  } else {
    const byId = new Map(current.map((member) => [member.id, member]));
    for (const member of normalizedImported) byId.set(member.id, member);
    finalRoster = [...byId.values()];
  }

  if (supabaseDatabaseEnabled) {
    if (mode === "replace") {
      for (const member of current) {
        if (!finalRoster.some((entry) => entry.id === member.id)) {
          await supabaseRosterRequest("DELETE", { id: `eq.${member.id}` });
        }
      }
    }
    for (const member of finalRoster) {
      const existing = current.some((entry) => entry.id === member.id);
      if (existing) await supabaseRosterRequest("PATCH", { id: `eq.${member.id}` }, memberPatchToRow(member));
      else await supabaseRosterRequest("POST", {}, memberToRow(member));
    }
    await invalidatePublicRosterCache();
    await sendRosterChangeWebhook(getRosterChangeEntries(current, finalRoster), {
      actor,
      source: `Roster import (${mode})`,
    });
  } else {
    throw Object.assign(new Error("Supabase database is required to save imported roster data."), { status: 503 });
  }
  return finalRoster;
}

export function isSheetSyncAuthorized(request, secret = GOOGLE_SHEET_SYNC_SECRET) {
  if (!secret) return false;
  const provided = request.headers["x-sheet-sync-secret"];
  if (typeof provided !== "string") return false;
  const expected = Buffer.from(secret);
  const actual = Buffer.from(provided);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function isCronAuthorized(request, secret = CRON_SECRET) {
  const authorization = request.headers.authorization;
  const token = typeof authorization === "string"
    ? authorization.match(/^Bearer\s+(\S+)$/i)?.[1]
    : "";
  if (!secret || !token) return false;
  const expected = Buffer.from(secret);
  const actual = Buffer.from(token);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function mayExtendLoa(request, discordId, canManageRequests) {
  return request?.request_type === "loa"
    && request.status === "approved"
    && (request.discord_id === discordId || canManageRequests);
}

async function googleSheetRosterRequest(payload) {
  if (!GOOGLE_SHEET_SYNC_URL || !GOOGLE_SHEET_SYNC_SECRET) {
    throw Object.assign(new Error("Google Sheet roster sync is not configured."), { status: 503 });
  }
  let response;
  try {
    response = await fetch(GOOGLE_SHEET_SYNC_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Sheet-Sync-Secret": GOOGLE_SHEET_SYNC_SECRET,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    throw Object.assign(new Error("Google Sheet roster is temporarily unavailable."), {
      status: 503,
      cause: error,
    });
  }
  if (!response.ok) {
    throw Object.assign(new Error(`Google Sheet roster update failed (HTTP ${response.status}).`), {
      status: 503,
    });
  }
  return response.json().catch(() => ({ ok: true }));
}

async function syncRosterToSheet() {
  return;
}

function requireSameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) {
    throw Object.assign(new Error("A same-origin request is required."), { status: 403 });
  }
  try {
    if (new URL(origin).host !== request.headers.host) {
      throw Object.assign(new Error("Cross-origin requests are not allowed."), { status: 403 });
    }
  } catch (error) {
    if (error.status) throw error;
    throw Object.assign(new Error("Invalid request origin."), { status: 403 });
  }
}

async function requireAdmin(request) {
  const user = await authenticateUser(request);
  const isAdmin = await hasAdminRole(user, getDiscordProviderToken(request));
  if (!user || !isAdmin) {
    throw Object.assign(new Error("Sign in with a Discord account that has the configured admin role."), {
      status: 401,
    });
  }
  return user;
}

function isValidDate(value) {
  if (typeof value !== "string") return false;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const [, year, month, day] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

async function handleApi(request, response, url) {
  if (await handleAuthRequest(request, response, url)) return true;

  if (request.method === "GET" && url.pathname === "/api/loa/reminders") {
    if (!CRON_SECRET) {
      throw Object.assign(new Error("LOA reminder cron is not configured."), { status: 503 });
    }
    if (!isCronAuthorized(request)) {
      throw Object.assign(new Error("Unauthorized cron request."), { status: 401 });
    }
    if (!DISCORD_LOA_WEBHOOK_URL) {
      throw Object.assign(new Error("Discord LOA webhook is not configured."), { status: 503 });
    }
    const result = await processLoaReminders();
    if (result.failures) {
      throw Object.assign(new Error(`LOA reminders had ${result.failures} webhook delivery failure(s).`), {
        status: 503,
      });
    }
    sendJson(response, 200, result);
    return true;
  }

  if (url.pathname === "/api/loa" && ["GET", "POST"].includes(request.method)) {
    if (request.method === "POST") {
      const user = await authenticateUser(request);
      if (!user) throw Object.assign(new Error("Sign in with Discord to submit an LOA request."), { status: 401 });
      const discordId = discordUserId(user);
      if (!discordId) throw Object.assign(new Error("Your Discord identity could not be verified."), { status: 401 });
      const payload = await readJson(request);
      const requestType = payload.requestType === "resignation" ? "resignation" : "loa";
      const roster = await loadRoster();
      const rosterMember = roster.find((member) => member.discordId === discordId);
      const applicantName = rosterMember?.name
        || user.user_metadata?.global_name
        || user.user_metadata?.name
        || user.user_metadata?.full_name
        || "Discord member";
      const applicantRank = rosterMember?.rank || "Not found on roster";
      let startDate = payload.startDate;
      let endDate = payload.endDate;
      if (requestType === "resignation") {
        startDate = payload.startDate || payload.resignationDate;
        endDate = null;
      }
      if (!isValidDate(startDate)) {
        throw Object.assign(new Error("From date must use YYYY-MM-DD format."), { status: 400 });
      }
      if (requestType !== "resignation") {
        if (!isValidDate(endDate)) {
          throw Object.assign(new Error("End date must use YYYY-MM-DD format."), { status: 400 });
        }
        if (endDate < startDate) {
          throw Object.assign(new Error("End date cannot be before start date."), { status: 400 });
        }
      }
      if (typeof payload.reason !== "string" || payload.reason.trim().length < 5) {
        throw Object.assign(new Error("A reason of at least 5 characters is required."), { status: 400 });
      }
      if (requestType === "loa") {
        const latestLoaRequests = await supabaseLoaRequest("GET", {
          discord_id: `eq.${discordId}`,
          request_type: "eq.loa",
          order: "created_at.desc",
          limit: "1",
        });
        if (["pending", "approved"].includes(latestLoaRequests[0]?.status)) {
          throw Object.assign(new Error("You already have a pending or active LOA request."), { status: 409 });
        }
      } else {
        const priorResignations = await supabaseLoaRequest("GET", {
          discord_id: `eq.${discordId}`,
          request_type: "eq.resignation",
          order: "created_at.desc",
        });
        if (priorResignations[0] && priorResignations[0].status !== "reinitiated") {
          throw Object.assign(new Error("A resignation has already been submitted. Ask the team to reinitiate it before submitting another."), { status: 409 });
        }
      }
      const requestRow = {
        discord_id: discordId,
        applicant_name: applicantName,
        applicant_rank: applicantRank,
        roster_member_id: rosterMember?.id || null,
        request_type: requestType,
        reason: payload.reason.trim(),
        start_date: startDate,
        end_date: endDate,
        status: "pending",
      };
      const rows = await supabaseLoaRequest("POST", {}, requestRow);
      const loa = rows[0];
      await sendLoaWebhook({
        id: loa.id,
        request_type: loa.request_type,
        applicant_name: loa.applicant_name,
        applicant_rank: loa.applicant_rank,
        discord_id: loa.discord_id,
        start_date: loa.start_date,
        ...(loa.end_date ? { end_date: loa.end_date } : {}),
        reason: loa.reason,
      });
      sendJson(response, 201, loa);
      return true;
    }

    const user = await authenticateUser(request);
    if (!user) throw Object.assign(new Error("Sign in with Discord to view LOA requests."), { status: 401 });
    const discordId = discordUserId(user);
    const isAdmin = await hasAdminRole(user, getDiscordProviderToken(request))
      || await hasPermission(user, "manage_requests", getDiscordProviderToken(request));
    const superAdmin = isSuperAdmin(user);
    if (url.searchParams.get("view") === "pending-count") {
      if (!isAdmin && !superAdmin) {
        throw Object.assign(new Error("Only request managers can view pending application counts."), { status: 403 });
      }
      const [requests, extensions] = await Promise.all([
        supabaseLoaRequest("GET", { select: "id", status: "eq.pending" }),
        supabaseLoaRequest("GET", {
          select: "id",
          request_type: "eq.loa",
          status: "eq.approved",
          extension_status: "eq.pending",
        }),
      ]);
      sendJson(response, 200, { count: requests.length + extensions.length });
      return true;
    }
    const roster = await loadRoster();
    const rosterMember = roster.find((member) => member.discordId === discordId);
    const profile = {
      discordId,
      name: rosterMember?.name || user.user_metadata?.global_name || user.user_metadata?.name || "Discord member",
      rank: rosterMember?.rank || "Not found on roster",
      department: rosterMember?.department || "",
    };
    if (isAdmin || superAdmin) {
      const rows = await supabaseLoaRequest("GET", { order: "created_at.desc" });
      sendJson(response, 200, { requests: rows, profile });
    } else {
      const rows = await supabaseLoaRequest("GET", { discord_id: `eq.${discordId}`, order: "created_at.desc" });
      sendJson(response, 200, { requests: rows, profile });
    }
    return true;
  }

  const loaMatch = url.pathname.match(/^\/api\/loa\/([0-9a-f-]+)$/);
  if (loaMatch && request.method === "PATCH") {
    const user = await authenticateUser(request);
    if (!user) throw Object.assign(new Error("Sign in with Discord to update LOA requests."), { status: 401 });
    const actorDiscordId = discordUserId(user);
    if (!actorDiscordId) throw Object.assign(new Error("Your Discord identity could not be verified."), { status: 401 });
    const payload = await readJson(request);

    if (payload.action === "reinitiate_resignation") {
      const isRequestManager = isSuperAdmin(user)
        || await hasAdminRole(user, getDiscordProviderToken(request))
        || await hasPermission(user, "manage_requests", getDiscordProviderToken(request));
      if (!isRequestManager) {
        throw Object.assign(new Error("Only request managers can reinitiate a resignation."), { status: 403 });
      }
      const currentRows = await supabaseLoaRequest("GET", { id: `eq.${loaMatch[1]}` });
      const current = currentRows[0];
      if (!current) throw Object.assign(new Error("Resignation request not found."), { status: 404 });
      if (current.request_type !== "resignation") {
        throw Object.assign(new Error("This resignation cannot be reinitiated."), { status: 409 });
      }
      if (current.status !== "approved") {
        throw Object.assign(new Error("Only approved resignations can be reinitiated."), { status: 409 });
      }
      const rows = await supabaseLoaRequest("PATCH", {
        id: `eq.${loaMatch[1]}`,
        request_type: "eq.resignation",
        status: "eq.approved",
      }, { status: "reinitiated" });
      if (!rows[0]) throw Object.assign(new Error("This resignation has already been updated."), { status: 409 });
      if (current.status === "approved") {
        const roster = await loadRoster();
        const rosterMember = roster.find((member) => member.id === current.roster_member_id)
          || roster.find((member) => member.discordId === current.discord_id);
        if (rosterMember) {
          await updateRosterMember(rosterMember.id, {
            status: current.roster_status_before_loa || "Active",
          }, { actor: user, source: "Resignation reinitiated" });
        }
      }
      const webhookSent = current.status === "reinitiated"
        ? null
        : await sendLoaWebhook({
          ...rows[0],
          reinitiated_by_discord_id: actorDiscordId,
          reinitiated_by_name: user.user_metadata?.global_name
            || user.user_metadata?.name
            || user.user_metadata?.full_name
            || "Request manager",
        }, "reinitiated");
      sendJson(response, 200, { ...rows[0], webhookSent });
      return true;
    }

    if (payload.action === "end") {
      const currentRows = await supabaseLoaRequest("GET", { id: `eq.${loaMatch[1]}` });
      const current = currentRows[0];
      if (!current) throw Object.assign(new Error("LOA request not found."), { status: 404 });
      if (current.discord_id !== actorDiscordId) {
        throw Object.assign(new Error("Only the person who submitted this LOA can end it."), { status: 403 });
      }
      if (current.request_type !== "loa" || current.status !== "approved") {
        throw Object.assign(new Error("Only an approved, active LOA can be ended."), { status: 409 });
      }
      const endedAt = new Date().toISOString();
      const rows = await supabaseLoaRequest("PATCH", {
        id: `eq.${loaMatch[1]}`,
        status: "eq.approved",
        request_type: "eq.loa",
      }, {
        status: "ended",
        ended_at: endedAt,
        ...(current.extension_status === "pending"
          ? {
            extension_status: "rejected",
            extension_reviewer_name: "System",
            extension_decision_note: "The LOA ended before the team approved the extension.",
            extension_decided_at: endedAt,
          }
          : {}),
      });
      if (!rows[0]) throw Object.assign(new Error("This LOA has already been updated. Refresh and try again."), { status: 409 });
      if (rows[0].roster_member_id) {
        await updateRosterMember(rows[0].roster_member_id, {
          status: rows[0].roster_status_before_loa || "Active",
        }, { actor: user, source: "LOA ended by applicant" });
      }
      await supabaseLoaRequest("PATCH", {
        id: `eq.${loaMatch[1]}`,
        request_type: "eq.loa",
        status: "eq.ended",
        roster_status_restored_at: "is.null",
      }, { roster_status_restored_at: endedAt });
      if (await sendLoaWebhook(rows[0], "ended")) {
        await supabaseLoaRequest("PATCH", {
          id: `eq.${loaMatch[1]}`,
          request_type: "eq.loa",
          status: "eq.ended",
          ended_notification_sent_at: "is.null",
        }, { ended_notification_sent_at: new Date().toISOString() });
      }
      sendJson(response, 200, rows[0]);
      return true;
    }

    if (payload.action === "request_extension") {
      if (!isValidDate(payload.endDate)) {
        throw Object.assign(new Error("New end date must use YYYY-MM-DD format."), { status: 400 });
      }
      const currentRows = await supabaseLoaRequest("GET", {
        id: `eq.${loaMatch[1]}`,
      });
      const current = currentRows[0];
      if (!current) throw Object.assign(new Error("LOA request not found."), { status: 404 });
      if (current.request_type !== "loa" || current.status !== "approved") {
        throw Object.assign(new Error("Only an approved, active LOA can be extended."), { status: 409 });
      }
      const isRequester = current.discord_id === actorDiscordId;
      const isAdmin = !isRequester && (
        isSuperAdmin(user)
        || await hasAdminRole(user, getDiscordProviderToken(request))
        || await hasPermission(user, "manage_requests", getDiscordProviderToken(request))
      );
      if (!mayExtendLoa(current, actorDiscordId, isAdmin)) {
        throw Object.assign(new Error("Only the person who submitted this LOA or a request manager can extend it."), { status: 403 });
      }
      if (typeof payload.reason !== "string" || payload.reason.trim().length < 5 || payload.reason.trim().length > 500) {
        throw Object.assign(new Error("An extension reason of 5 to 500 characters is required."), { status: 400 });
      }
      if (payload.endDate <= current.end_date) {
        throw Object.assign(new Error("The new end date must be later than the current end date."), { status: 400 });
      }
      if (payload.endDate < current.start_date) {
        throw Object.assign(new Error("End date cannot be before the LOA start date."), { status: 400 });
      }
      if (current.extension_status === "pending") {
        throw Object.assign(new Error("An extension request is already waiting for team approval."), { status: 409 });
      }
      const currentExtensionStatus = current.extension_status == null
        ? "is.null"
        : `eq.${current.extension_status}`;
      const extensionRequesterName = user.user_metadata?.global_name
        || user.user_metadata?.name
        || user.user_metadata?.full_name
        || "Discord member";
      const requestedAt = new Date().toISOString();
      const rows = await supabaseLoaRequest("PATCH", {
        id: `eq.${loaMatch[1]}`,
        request_type: "eq.loa",
        status: "eq.approved",
        end_date: `eq.${current.end_date}`,
        extension_status: currentExtensionStatus,
      }, {
        extension_status: "pending",
        extension_requested_end_date: payload.endDate,
        extension_reason: payload.reason.trim(),
        extension_requested_by: actorDiscordId,
        extension_requested_by_name: extensionRequesterName,
        extension_requested_at: requestedAt,
        extension_reviewer_discord_id: null,
        extension_reviewer_name: null,
        extension_decision_note: "",
        extension_decided_at: null,
      });
      if (!rows[0]) throw Object.assign(new Error("This LOA has already been updated. Refresh and try again."), { status: 409 });
      const teamNotified = await sendLoaWebhook(rows[0], "extension_requested");
      sendJson(response, 200, { ...rows[0], teamNotified });
      return true;
    }

    if (payload.action === "review_extension") {
      const isAdmin = isSuperAdmin(user)
        || await hasAdminRole(user, getDiscordProviderToken(request))
        || await hasPermission(user, "manage_requests", getDiscordProviderToken(request));
      if (!isAdmin) {
        throw Object.assign(new Error("Only request managers can approve or reject LOA extensions."), { status: 403 });
      }
      if (!["approved", "rejected"].includes(payload.status)) {
        throw Object.assign(new Error("status must be approved or rejected."), { status: 400 });
      }
      const currentRows = await supabaseLoaRequest("GET", { id: `eq.${loaMatch[1]}` });
      const current = currentRows[0];
      if (!current) throw Object.assign(new Error("LOA request not found."), { status: 404 });
      if (current.request_type !== "loa" || current.status !== "approved" || current.extension_status !== "pending") {
        throw Object.assign(new Error("This LOA has no extension waiting for approval."), { status: 409 });
      }
      if (current.extension_requested_by === actorDiscordId) {
        throw Object.assign(new Error("You cannot approve your own extension request."), { status: 403 });
      }
      if (!isValidDate(current.extension_requested_end_date) || current.extension_requested_end_date <= current.end_date) {
        throw Object.assign(new Error("The requested extension date is no longer valid."), { status: 409 });
      }
      const extensionReviewerName = user.user_metadata?.global_name
        || user.user_metadata?.name
        || user.user_metadata?.full_name
        || "Administrator";
      const decidedAt = new Date().toISOString();
      const extensionDecisionNote = typeof payload.note === "string" ? payload.note.trim().slice(0, 500) : "";
      const rows = await supabaseLoaRequest("PATCH", {
        id: `eq.${loaMatch[1]}`,
        request_type: "eq.loa",
        status: "eq.approved",
        end_date: `eq.${current.end_date}`,
        extension_status: "eq.pending",
      }, {
        extension_status: payload.status,
        extension_reviewer_discord_id: actorDiscordId,
        extension_reviewer_name: extensionReviewerName,
        extension_decision_note: extensionDecisionNote,
        extension_decided_at: decidedAt,
        ...(payload.status === "approved"
          ? {
            end_date: current.extension_requested_end_date,
            end_reminder_sent_at: null,
          }
          : {}),
      });
      if (!rows[0]) throw Object.assign(new Error("This extension has already been reviewed. Refresh and try again."), { status: 409 });
      await sendLoaWebhook({
        ...rows[0],
        previous_end_date: current.end_date,
      }, payload.status === "approved" ? "extension_approved" : "extension_rejected");
      sendJson(response, 200, rows[0]);
      return true;
    }

    const isAdmin = await hasAdminRole(user, getDiscordProviderToken(request))
      || await hasPermission(user, "manage_requests", getDiscordProviderToken(request));
    if (!isAdmin && !isSuperAdmin(user)) {
      throw Object.assign(new Error("Only roster administrators can approve or reject LOA requests."), { status: 403 });
    }

    if (!["approved", "rejected"].includes(payload.status)) {
      throw Object.assign(new Error("status must be approved or rejected."), { status: 400 });
    }
    const reviewerName = user.user_metadata?.global_name
      || user.user_metadata?.name
      || user.user_metadata?.full_name
      || "Administrator";
    let previousRosterStatus = null;
    const currentRows = await supabaseLoaRequest("GET", { id: `eq.${loaMatch[1]}` });
    const current = currentRows[0];
    if (!current) throw Object.assign(new Error("LOA request not found."), { status: 404 });
    if (current.status !== "pending") {
      throw Object.assign(new Error("This request has already been reviewed."), { status: 409 });
    }
    let resolvedRosterMemberId = current.roster_member_id || null;
    if (payload.status === "approved" && ["loa", "resignation"].includes(current.request_type)) {
      const roster = await loadRoster();
      const member = roster.find((entry) => entry.id === current.roster_member_id)
        || roster.find((entry) => entry.discordId === current.discord_id);
      if (member) {
        resolvedRosterMemberId = member.id;
        previousRosterStatus = member.status || null;
      }
    }
    const rows = await supabaseLoaRequest("PATCH", {
      id: `eq.${loaMatch[1]}`,
      status: "eq.pending",
    }, {
      status: payload.status,
      reviewer_discord_id: actorDiscordId,
      reviewer_name: reviewerName,
      decision_note: typeof payload.note === "string" ? payload.note.trim().slice(0, 500) : "",
      decided_at: new Date().toISOString(),
      ...(resolvedRosterMemberId ? { roster_member_id: resolvedRosterMemberId } : {}),
      ...(previousRosterStatus ? { roster_status_before_loa: previousRosterStatus } : {}),
    });
    if (!rows[0]) throw Object.assign(new Error("This request has already been reviewed."), { status: 409 });
    await sendLoaWebhook(rows[0], payload.status);
    await sendLoaDecisionDm(rows[0]);
    if (payload.status === "approved" && resolvedRosterMemberId) {
      await updateRosterMember(resolvedRosterMemberId, {
        status: rows[0].request_type === "resignation" ? "Inactive" : "LOA",
      }, {
        actor: user,
        source: rows[0].request_type === "resignation" ? "Resignation approved" : "LOA approved",
      });
    }
    sendJson(response, 200, rows[0]);
    return true;
  }

  if (url.pathname === "/api/preferences" && ["GET", "PUT"].includes(request.method)) {
    if (request.method === "GET") {
      const ranks = await loadSitePreference("roster_ranks", DEFAULT_ROSTER_RANKS);
      const statuses = await loadSitePreference("roster_statuses", DEFAULT_ROSTER_STATUSES);
      const departments = await loadSitePreference("roster_departments", ["EMS", "Medical Command"]);
      const departmentRanks = await loadSitePreference("roster_department_ranks", {});
      sendJson(response, 200, { ranks, statuses, departments, departmentRanks });
      return true;
    }
    requireSameOrigin(request);
    const actor = await requirePermission(request, "manage_roster_layout");
    const payload = await readJson(request);
    if (!Array.isArray(payload.ranks) || !Array.isArray(payload.statuses) || !Array.isArray(payload.departments)
      || !payload.departmentRanks || typeof payload.departmentRanks !== "object" || Array.isArray(payload.departmentRanks)) {
      throw Object.assign(new Error("Ranks, statuses, departments, and department rank structures are required."), { status: 400 });
    }
    const departments = [...new Set(payload.departments.map((item) => String(item).trim()).filter(Boolean))];
    if (!departments.length || departments.some((name) => name.length > 100)) {
      throw Object.assign(new Error("Add at least one department name (up to 100 characters each)."), { status: 400 });
    }
    const departmentRanks = Object.fromEntries(departments.map((department) => {
      const configuredRanks = payload.departmentRanks[department];
      const ranksForDepartment = Array.isArray(configuredRanks)
        ? [...new Set(configuredRanks.map((rank) => String(rank).trim()).filter(Boolean))].slice(0, 99)
        : [];
      return [department, ranksForDepartment];
    }));
    if (Object.values(departmentRanks).some((ranksForDepartment) => !ranksForDepartment.length)) {
      throw Object.assign(new Error("Add a rank structure for every department before saving."), { status: 400 });
    }
    const before = {
      ranks: await loadSitePreference("roster_ranks", DEFAULT_ROSTER_RANKS),
      statuses: await loadSitePreference("roster_statuses", DEFAULT_ROSTER_STATUSES),
      departments: await loadSitePreference("roster_departments", ["EMS", "Medical Command"]),
      departmentRanks: await loadSitePreference("roster_department_ranks", {}),
    };
    await saveSitePreference("roster_ranks", payload.ranks);
    await saveSitePreference("roster_statuses", payload.statuses);
    await saveSitePreference("roster_departments", departments);
    await saveSitePreference("roster_department_ranks", departmentRanks);
    await sendRosterChangeWebhook([{
      action: "Updated",
      subject: "Roster preferences",
      subjectId: "configuration",
      fields: [
        { label: "Rank options", before: before.ranks, after: payload.ranks },
        { label: "Status options", before: before.statuses, after: payload.statuses },
        { label: "Departments", before: before.departments, after: departments },
        { label: "Ranks by department", before: before.departmentRanks, after: departmentRanks },
      ],
    }], { actor, source: "Roster configuration updated" });
    sendJson(response, 200, { ok: true });
    return true;
  }

  if (url.pathname === "/api/access-roles" && ["GET", "POST"].includes(request.method)) {
    const actor = await requireAccessManager(request);
    if (request.method === "GET") {
      sendJson(response, 200, { roles: await loadRoles() });
      return true;
    }
    const payload = await readJson(request);
    const name = String(payload.name || "").trim();
    if (!name || name.length > 100) {
      throw Object.assign(new Error("Role name must be between 1 and 100 characters."), { status: 400 });
    }
    if (!payload.permissions || typeof payload.permissions !== "object" || Array.isArray(payload.permissions)) {
      throw Object.assign(new Error("Role permissions must be an object."), { status: 400 });
    }
    const permissions = Object.fromEntries(
      ACCESS_PERMISSION_KEYS.map((key) => [key, Boolean(payload.permissions[key])]),
    );
    const id = payload.id && /^[a-zA-Z0-9_-]{1,100}$/.test(payload.id)
      ? payload.id
      : randomUUID();
    const before = payload.id ? (await loadRoles()).find((role) => role.id === id) || null : null;
    const rows = await supabaseRoleRequest("POST", { on_conflict: "id" }, {
      id,
      name,
      permissions,
    });
    const savedRole = rows[0] ? { id: rows[0].id, name: rows[0].name, permissions: rows[0].permissions || {} } : { id, name, permissions };
    await writeAccessAudit(actor, {
      action: before ? "role.updated" : "role.created",
      targetType: "role",
      targetId: id,
      targetName: name,
      beforeState: before,
      afterState: savedRole,
    });
    sendJson(response, payload.id ? 200 : 201, savedRole);
    return true;
  }

  const roleMatch = url.pathname.match(/^\/api\/access-roles\/([a-zA-Z0-9_-]+)$/);
  if (roleMatch && request.method === "PUT") {
    const actor = await requireAccessManager(request);
    const payload = await readJson(request);
    const name = typeof payload.name === "string" ? payload.name.trim() : "";
    if (!name || name.length > 100) {
      throw Object.assign(new Error("Role name must be between 1 and 100 characters."), { status: 400 });
    }
    const roleBefore = (await loadRoles()).find((role) => role.id === roleMatch[1]);
    if (!roleBefore) throw Object.assign(new Error("Access role not found."), { status: 404 });
    const rows = await supabaseRoleRequest("POST", { on_conflict: "id" }, {
      id: roleBefore.id,
      name,
      permissions: roleBefore.permissions,
    });
    const savedRole = rows[0]
      ? { id: rows[0].id, name: rows[0].name, permissions: rows[0].permissions || {} }
      : { ...roleBefore, name };
    await writeAccessAudit(actor, {
      action: "role.updated",
      targetType: "role",
      targetId: roleBefore.id,
      targetName: name,
      beforeState: roleBefore,
      afterState: savedRole,
    });
    sendJson(response, 200, savedRole);
    return true;
  }

  if (roleMatch && request.method === "DELETE") {
    const actor = await requireAccessManager(request);
    const roleBefore = (await loadRoles()).find((role) => role.id === roleMatch[1]) || null;
    const entries = await loadAccessEntries();
    const affectedUsers = [];
    for (const entry of entries) {
      if (!entry.roleIds.includes(roleMatch[1])) continue;
      affectedUsers.push(entry.discordId);
      const updatedEntry = { ...entry, roleIds: entry.roleIds.filter((id) => id !== roleMatch[1]) };
      await supabaseAccessRequest("POST", { on_conflict: "discord_id" }, accessEntryToRow(updatedEntry));
    }
    await supabaseRoleRequest("DELETE", { id: `eq.${roleMatch[1]}` });
    await writeAccessAudit(actor, {
      action: "role.deleted",
      targetType: "role",
      targetId: roleMatch[1],
      targetName: roleBefore?.name || roleMatch[1],
      beforeState: { role: roleBefore, affectedUsers },
      afterState: null,
    });
    sendJson(response, 200, { ok: true });
    return true;
  }

  if (request.method === "GET" && url.pathname === "/api/roster-layout") {
    sendJson(response, 200, await loadRosterLayout());
    return true;
  }

  if (url.pathname === "/api/roster-layout" && request.method === "PUT") {
    requireSameOrigin(request);
    const actor = await requirePermission(request, "manage_roster_layout");
    const before = await loadRosterLayout();
    const layout = await readJson(request);
    const allowed = new Set(["number", "name", "department", "rank", "assignment", "unitId", "shift", "status", "certifications"]);
    if (!Array.isArray(layout.columnOrder) || layout.columnOrder.some((key) => !allowed.has(key))) {
      throw Object.assign(new Error("Invalid roster column layout."), { status: 400 });
    }
    if (!Array.isArray(layout.hiddenColumns) || layout.hiddenColumns.some((key) => !allowed.has(key))) {
      throw Object.assign(new Error("Invalid hidden roster columns."), { status: 400 });
    }
    if (layout.rowOrder !== undefined && (!Array.isArray(layout.rowOrder) || layout.rowOrder.some((id) => typeof id !== "string"))) {
      throw Object.assign(new Error("Invalid roster row order."), { status: 400 });
    }
    if (layout.rankGroupOrder !== undefined && (!Array.isArray(layout.rankGroupOrder) || layout.rankGroupOrder.some((rank) => typeof rank !== "string"))) {
      throw Object.assign(new Error("Invalid rank group order."), { status: 400 });
    }
    let rowOrder = Array.isArray(layout.rowOrder) ? [...new Set(layout.rowOrder)] : [];
    let rankGroupOrder = Array.isArray(layout.rankGroupOrder) ? [...new Set(layout.rankGroupOrder)] : [];
    if (layout.repair === true) {
      const roster = await loadRoster();
      const departments = await loadSitePreference("roster_departments", ["EMS", "Medical Command"]);
      const departmentRanks = await loadSitePreference("roster_department_ranks", {});
      ({ rowOrder, rankGroupOrder } = buildRosterRepairOrder(roster, departments, departmentRanks));
    }
    const after = {
      columnOrder: [...new Set(layout.columnOrder)],
      hiddenColumns: [...new Set(layout.hiddenColumns)],
      rowOrder,
      rankGroupOrder,
    };
    await saveRosterLayout(after);
    const roster = await loadRoster();
    const memberNameById = new Map(roster.map((member) => [member.id, member.name]));
    const readableOrder = (order) => (Array.isArray(order) ? order : [])
      .map((id) => memberNameById.get(id) || id);
    await sendRosterChangeWebhook([{
      action: "Updated",
      subject: "Roster display layout",
      subjectId: "layout",
      fields: [
        { label: "Displayed columns", before: before.columnOrder, after: after.columnOrder },
        { label: "Hidden columns", before: before.hiddenColumns, after: after.hiddenColumns },
        { label: "Member order", before: readableOrder(before.rowOrder), after: readableOrder(after.rowOrder) },
        { label: "Rank group order", before: before.rankGroupOrder, after: after.rankGroupOrder },
      ],
    }], { actor, source: "Roster display layout updated" });
    sendJson(response, 200, { ok: true, rowOrder, rankGroupOrder });
    return true;
  }

  if (url.pathname === "/api/roster/migrate-sheet" && request.method === "POST") {
    const actor = await requireSuperAdmin(request);
    if (!GOOGLE_SHEET_SYNC_URL || !GOOGLE_SHEET_SYNC_SECRET) {
      throw Object.assign(new Error("Google Sheet migration settings are not configured."), { status: 503 });
    }
    const sheetUrl = new URL(GOOGLE_SHEET_SYNC_URL);
    sheetUrl.searchParams.set("secret", GOOGLE_SHEET_SYNC_SECRET);
    const sheetResponse = await fetch(sheetUrl, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!sheetResponse.ok) {
      throw Object.assign(new Error(`Google Sheet migration failed (HTTP ${sheetResponse.status}).`), { status: 502 });
    }
    const sheetPayload = await sheetResponse.json();
    if (!Array.isArray(sheetPayload.members)) {
      throw Object.assign(new Error("Google Sheet migration returned invalid roster data."), { status: 502 });
    }
    const imported = sheetPayload.members.map((member) => {
      const validated = validateMember(member);
      validated.id = member.id || randomUUID();
      return validated;
    });
    const current = await loadRoster();
    const finalById = new Map(current.map((member) => [member.id, member]));
    for (const member of imported) {
      member.id = member.id || randomUUID();
      const existing = current.some((entry) => entry.id === member.id);
      if (existing) {
        await supabaseRosterRequest("PATCH", { id: `eq.${member.id}` }, memberPatchToRow(member));
      } else {
        await supabaseRosterRequest("POST", {}, memberToRow(member));
      }
      finalById.set(member.id, member);
    }
    await invalidatePublicRosterCache();
    await sendRosterChangeWebhook(getRosterChangeEntries(current, [...finalById.values()]), {
      actor,
      source: "Google Sheet migration",
    });
    sendJson(response, 200, { migrated: imported.length });
    return true;
  }

  if (url.pathname === "/api/sheet-sync" && request.method === "POST") {
    if (!isSheetSyncAuthorized(request)) {
      throw Object.assign(new Error("Invalid Google Sheet sync secret."), { status: 401 });
    }
    throw Object.assign(new Error("Google Sheet live syncing is disabled. Supabase is the roster source."), { status: 410 });
  }

  if (request.method === "GET" && url.pathname === "/api/roster") {
    const user = await authenticateUser(request);
    const isAdmin = await hasAdminRole(user, getDiscordProviderToken(request));
    const canViewInternal = isAdmin
      || await hasPermission(user, "view_internal_notes", getDiscordProviderToken(request));
    const rosterResponse = canViewInternal ? null : await readPublicRosterCache();
    if (rosterResponse) {
      sendJson(response, 200, rosterResponse);
      return true;
    }
    const roster = await loadRoster();
    const responsePayload = canViewInternal
      ? {
        members: roster,
        summary: {
          total: roster.length,
          active: roster.filter((member) => member.status === "Active").length,
          reserve: roster.filter((member) => member.status === "Reserve").length,
          loa: roster.filter((member) => member.status === "LOA").length,
        },
      }
      : publicRosterResponse(roster);
    if (!canViewInternal) await writePublicRosterCache(responsePayload);
    sendJson(response, 200, responsePayload);
    return true;
  }

  if (request.method === "GET" && url.pathname === "/api/me") {
    const user = await authenticateUser(request);
    const providerToken = getDiscordProviderToken(request);
    const superAdmin = isSuperAdmin(user);
    const userDiscordId = discordUserId(user);
    const [roleAdmin, accessEntry] = await Promise.all([
      hasAdminRole(user, providerToken),
      user && !superAdmin && userDiscordId ? loadAccessEntry(userDiscordId) : Promise.resolve(null),
    ]);
    let permissions;
    if (superAdmin) {
      permissions = [...ACCESS_PERMISSION_KEYS, "all"];
    } else {
      const assignedRoles = accessEntry?.roleIds?.length ? await loadRoles() : [];
      permissions = ACCESS_PERMISSION_KEYS.filter((permission) => (
        Boolean(accessEntry?.permissions?.[permission])
        || assignedRoles.some((role) => (
          accessEntry.roleIds.includes(role.id) && Boolean(role.permissions?.[permission])
        ))
        || (
          roleAdmin
          && ["edit_roster", "delete_roster", "view_internal_notes"].includes(permission)
        )
      ));
    }
    const isAdmin = superAdmin
      || roleAdmin
      || permissions.includes("edit_roster")
      || permissions.includes("delete_roster");
    sendJson(response, 200, {
      authenticated: Boolean(user),
      isAdmin,
      isSuperAdmin: superAdmin,
      canManageRequests: superAdmin || roleAdmin || permissions.includes("manage_requests"),
      permissions,
      username: user?.user_metadata?.global_name
        || user?.user_metadata?.full_name
        || user?.user_metadata?.name
        || user?.email
        || "",
      discordId: user ? discordUserId(user) : "",
      avatarUrl: user ? discordAvatarUrl(user) : "",
      discordEnabled: supabaseAuthEnabled && Boolean(SESSION_SIGNING_KEY),
      roleCheckEnabled: Boolean(DISCORD_GUILD_ID && DISCORD_ADMIN_ROLE_ID),
      storageBackend: "supabase",
    });
    return true;
  }

  if (url.pathname === "/api/access" && request.method === "GET") {
    await requireAccessManager(request);
    sendJson(response, 200, { users: await loadAccessEntries() });
    return true;
  }

  if (url.pathname === "/api/access-audit" && request.method === "GET") {
    await requireAccessManager(request);
    sendJson(response, 200, { entries: await loadAccessAudit() });
    return true;
  }

  const accessMatch = url.pathname.match(/^\/api\/access\/([0-9]+)$/);
  if (accessMatch && request.method === "PUT") {
    const actor = await requireAccessManager(request);
    const discordId = accessMatch[1];
    const before = (await loadAccessEntries()).find((entry) => entry.discordId === discordId) || null;
    const payload = await readJson(request);
    if (typeof payload.displayName !== "string" || payload.displayName.length > 100) {
      throw Object.assign(new Error("displayName must be a string of at most 100 characters."), { status: 400 });
    }
    if (!payload.permissions || typeof payload.permissions !== "object" || Array.isArray(payload.permissions)) {
      throw Object.assign(new Error("permissions must be an object."), { status: 400 });
    }
    const roleIds = Array.isArray(payload.roleIds)
      ? [...new Set(payload.roleIds.filter((roleId) => typeof roleId === "string"))]
      : [];
    const knownRoleIds = new Set((await loadRoles()).map((role) => role.id));
    if (roleIds.some((roleId) => !knownRoleIds.has(roleId))) {
      throw Object.assign(new Error("One or more selected access roles no longer exist. Refresh the page and try again."), { status: 400 });
    }
    const entry = {
      discordId,
      displayName: payload.displayName.trim(),
      roleIds,
      permissions: Object.fromEntries(
        ACCESS_PERMISSION_KEYS.map((key) => [key, Boolean(payload.permissions[key])]),
      ),
    };
    if (supabaseDatabaseEnabled) {
      await supabaseAccessRequest("POST", { on_conflict: "discord_id" }, accessEntryToRow(entry));
    } else {
      throw Object.assign(new Error("Supabase database is required to save access permissions."), { status: 503 });
    }
    await writeAccessAudit(actor, {
      action: before ? "user.access_updated" : "user.access_granted",
      targetType: "user",
      targetId: discordId,
      targetName: entry.displayName || discordId,
      beforeState: before,
      afterState: entry,
    });
    sendJson(response, 200, entry);
    return true;
  }

  if (accessMatch && request.method === "DELETE") {
    const actor = await requireAccessManager(request);
    const before = (await loadAccessEntries()).find((entry) => entry.discordId === accessMatch[1]) || null;
    if (supabaseDatabaseEnabled) {
      await supabaseAccessRequest("DELETE", { discord_id: `eq.${accessMatch[1]}` });
    } else {
      throw Object.assign(new Error("Supabase database is required to remove access permissions."), { status: 503 });
    }
    await writeAccessAudit(actor, {
      action: "user.access_removed",
      targetType: "user",
      targetId: accessMatch[1],
      targetName: before?.displayName || accessMatch[1],
      beforeState: before,
      afterState: null,
    });
    sendJson(response, 200, { ok: true });
    return true;
  }

  if (url.pathname === "/api/roster/import" && request.method === "POST") {
    requireSameOrigin(request);
    await requirePermission(request, "edit_roster");
    const payload = await readJson(request);
    if (!payload.fileName || !payload.base64) {
      throw Object.assign(new Error("fileName and base64 are required."), { status: 400 });
    }
    if (!["append", "replace"].includes(payload.mode)) {
      throw Object.assign(new Error("mode must be append or replace."), { status: 400 });
    }
    const imported = await parseRosterImport(payload.fileName, payload.base64);
    if (typeof payload.department === "string" && payload.department.trim()) {
      const departments = await loadSitePreference("roster_departments", ["EMS", "Medical Command"]);
      const targetDepartment = payload.department.trim();
      if (!departments.includes(targetDepartment)) {
        throw Object.assign(new Error("The selected import department is no longer configured. Refresh the page and try again."), { status: 400 });
      }
      for (const member of imported) member.department = targetDepartment;
    }
    const roster = await applyRosterImport(imported, payload.mode, actor);
    sendJson(response, 200, {
      imported: imported.length,
      total: roster.length,
      members: roster,
    });
    return true;
  }

  if (url.pathname === "/api/roster" && request.method === "POST") {
    requireSameOrigin(request);
    const actor = await requirePermission(request, "edit_roster");
    const member = validateMember(await readJson(request));
    member.id = randomUUID();
    if (member.joinedAt && !isValidDate(member.joinedAt)) {
      throw Object.assign(new Error("joinedAt must be a valid YYYY-MM-DD date."), { status: 400 });
    }
    const created = await addRosterMember(member, { actor, source: "Roster member created" });
    await syncRosterToSheet();
    sendJson(response, 201, created);
    return true;
  }

  if (url.pathname === "/api/roster/move-department" && request.method === "POST") {
    requireSameOrigin(request);
    const actor = await requirePermission(request, "edit_roster");
    const payload = await readJson(request);
    const ids = Array.isArray(payload.ids) ? [...new Set(payload.ids)] : [];
    if (!ids.length || ids.length > 200 || ids.some((id) => typeof id !== "string" || !/^[a-zA-Z0-9-]{1,100}$/.test(id))) {
      throw Object.assign(new Error("Select between 1 and 200 valid roster members to move."), { status: 400 });
    }
    const department = typeof payload.department === "string" ? payload.department.trim() : "";
    const departments = await loadSitePreference("roster_departments", ["EMS", "Medical Command"]);
    if (!departments.includes(department)) {
      throw Object.assign(new Error("Choose a currently configured department."), { status: 400 });
    }
    const before = await loadRoster();
    const beforeSelected = before.filter((member) => ids.includes(member.id));
    const rows = await supabaseRosterRequest("PATCH", { id: `in.(${ids.join(",")})` }, { department });
    await invalidatePublicRosterCache();
    if (rows.length !== ids.length) {
      throw Object.assign(new Error(`Moved ${rows.length} of ${ids.length} selected members. Refresh the roster and verify their departments.`), { status: 409 });
    }
    await sendRosterChangeWebhook(getRosterChangeEntries(beforeSelected, rows.map(memberFromRow)), {
      actor,
      source: `Department changed to ${department}`,
    });
    sendJson(response, 200, { moved: rows.length, department });
    return true;
  }

  const match = url.pathname.match(/^\/api\/roster\/([a-zA-Z0-9-]+)$/);
  if (match && ["PATCH", "DELETE"].includes(request.method)) {
    requireSameOrigin(request);
    if (request.method === "DELETE") {
      const actor = await requirePermission(request, "delete_roster");
      const deleted = await deleteRosterMember(match[1], { actor, source: "Roster member deleted" });
      if (!deleted) {
        sendJson(response, 404, { error: "Responder not found." });
        return true;
      }
      await requirePermission(request, "edit_roster");
      await syncRosterToSheet();
      sendJson(response, 200, { ok: true });
      return true;
    }

    const actor = await requirePermission(request, "edit_roster");
    const patch = validateMember(await readJson(request), { partial: true });
    if (patch.joinedAt && !isValidDate(patch.joinedAt)) {
      throw Object.assign(new Error("joinedAt must be a valid YYYY-MM-DD date."), { status: 400 });
    }
    const updated = await updateRosterMember(match[1], patch, { actor, source: "Roster member edited" });
    if (!updated) {
      sendJson(response, 404, { error: "Responder not found." });
      return true;
    }
    await syncRosterToSheet();
    sendJson(response, 200, updated);
    return true;
  }
  return false;
}

function getPublicBaseUrl() {
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL;
  if (process.env.VERCEL) {
    const host = process.env.VERCEL_ENV === "production"
      ? process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL
      : process.env.VERCEL_URL;
    if (host) return `https://${host.replace(/^https?:\/\//, "").replace(/\/$/, "")}`;
  }
  return `http://localhost:${PORT}`;
}

async function serveStatic(response, pathname) {
  const files = {
    "/": ["index.html", "text/html; charset=utf-8"],
    "/radio": ["radio.html", "text/html; charset=utf-8"],
    "/loa": ["loa.html", "text/html; charset=utf-8"],
    "/loa.js": ["loa.js", "text/javascript; charset=utf-8"],
    "/requests": ["requests.html", "text/html; charset=utf-8"],
    "/requests.js": ["requests.js", "text/javascript; charset=utf-8"],
    "/access": ["access.html", "text/html; charset=utf-8"],
    "/access.js": ["access.js", "text/javascript; charset=utf-8"],
    "/auth-cleanup.js": ["auth-cleanup.js", "text/javascript; charset=utf-8"],
    "/nav-profile.js": ["nav-profile.js", "text/javascript; charset=utf-8"],
    "/styles.css": ["styles.css", "text/css; charset=utf-8"],
    "/app.js": ["app.js", "text/javascript; charset=utf-8"],
    "/assets/soulcity-logo.png": ["assets/soulcity-logo.png", "image/png"],
    "/assets/saems-seal.png": ["assets/saems-seal.png", "image/png"],
    "/assets/medical-star.png": ["assets/medical-star.png", "image/png"],
  };
  const entry = files[pathname];
  if (!entry) {
    sendText(response, 404, "Not found.");
    return;
  }
  try {
    const contents = await readFile(path.join(PUBLIC_DIR, entry[0]));
    response.writeHead(200, {
      "Content-Type": entry[1],
      "Cache-Control": pathname === "/" ? "no-cache" : "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(contents);
  } catch (error) {
    if (error.code === "ENOENT") {
      sendText(response, 404, "Not found.");
      return;
    }
    throw error;
  }
}

export async function handleRequest(request, response) {
  response.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
  );
  response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  try {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) {
      if (!url.pathname.startsWith("/api/auth/")) await prepareAuthSession(request, response);
      if (
        !["GET", "HEAD", "OPTIONS"].includes(request.method)
        && url.pathname !== "/api/sheet-sync"
      ) {
        requireSameOrigin(request);
      }
      if (!(await handleApi(request, response, url))) sendJson(response, 404, { error: "API route not found." });
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      sendText(response, 405, "Method not allowed.");
      return;
    }
    const legacyPage = {
      "/radio.html": "/radio",
      "/loa.html": "/loa",
      "/requests.html": "/requests",
      "/access.html": "/access",
      "/index.html": "/",
    }[url.pathname];
    if (legacyPage) {
      response.writeHead(308, { Location: `${legacyPage}${url.search}` });
      response.end();
      return;
    }
    await serveStatic(response, url.pathname);
  } catch (error) {
    const status = error.status || 500;
    if (status === 500) console.error("Request failed:", error);
    if (response.headersSent) {
      response.destroy();
      return;
    }
    sendJson(response, status, {
      error: status === 500 ? "The server could not complete the request." : error.message,
    });
  }
}

export function createAppServer() {
  return createServer(handleRequest);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createAppServer();
  server.listen(PORT, () => {
    console.log(`Soulcity EMS RP roster listening on http://localhost:${PORT}`);
    if (!supabaseAuthEnabled) console.warn("Supabase Auth is not configured; Discord sign-in is disabled.");
    if (!supabaseDatabaseEnabled) console.warn("Supabase database is not configured; roster and access data requests will be unavailable.");
    if (
      Boolean(SUPABASE_URL || SUPABASE_ANON_KEY || SUPABASE_SERVICE_ROLE_KEY)
      && (!supabaseAuthEnabled || !supabaseDatabaseEnabled)
    ) {
      console.warn("Supabase settings are incomplete; check URL, anon key, and service-role key.");
    }
    if (!DISCORD_GUILD_ID || !DISCORD_ADMIN_ROLE_ID) {
      console.warn("Discord server and admin role IDs are not configured; roster admin actions are disabled.");
    }
  });
}
