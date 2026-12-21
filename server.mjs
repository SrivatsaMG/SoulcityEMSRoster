import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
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
const DATA_FILE = path.resolve(ROOT, process.env.ROSTER_FILE || "data/roster.json");
const ACCESS_FILE = path.resolve(ROOT, process.env.ACCESS_FILE || "data/access.json");
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const ROLE_CHECK_CACHE_MS = 60 * 1000;
const VALID_STATUSES = new Set(["Active", "Reserve", "LOA"]);
const VALID_DEPARTMENTS = new Set(["EMS", "Medical Command"]);
const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || "";
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const DISCORD_GUILD_ID = process.env.DISCORD_GUILD_ID || "";
const DISCORD_ADMIN_ROLE_ID = process.env.DISCORD_ADMIN_ROLE_ID || "";
const SUPER_ADMIN_DISCORD_ID = process.env.SUPER_ADMIN_DISCORD_ID || "1102116373703954513";
const ROSTER_DATA_SOURCE = (process.env.ROSTER_DATA_SOURCE || "google_sheet").toLowerCase();
const GOOGLE_SHEET_SYNC_URL = process.env.GOOGLE_SHEET_SYNC_URL || "";
const GOOGLE_SHEET_SYNC_SECRET = process.env.GOOGLE_SHEET_SYNC_SECRET || "";
const supabaseOrigin = SUPABASE_URL ? new URL(SUPABASE_URL).origin : "";
const supabaseAuthEnabled = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
const supabaseDatabaseEnabled = Boolean(SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY);
const adminRoleCache = new Map();
let writeQueue = Promise.resolve();

export function memberHasAdminRole(member, roleId) {
  return Boolean(roleId && Array.isArray(member?.roles) && member.roles.includes(roleId));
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

  if (result.status && !VALID_STATUSES.has(result.status)) {
    throw new Error("status must be Active, Reserve, or LOA.");
  }

  if (result.department && !VALID_DEPARTMENTS.has(result.department)) {
    throw new Error("department must be EMS or Medical Command.");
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

function getDiscordProviderToken(request) {
  const token = request.headers["x-discord-provider-token"];
  if (token === undefined) return "";
  if (typeof token !== "string" || token.length > 8192) {
    throw Object.assign(new Error("Invalid Discord provider token header."), { status: 400 });
  }
  return token;
}

async function authenticateUser(request) {
  const authorization = request.headers.authorization || "";
  const token = authorization.match(/^Bearer\s+(\S+)$/i)?.[1];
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

export function isSuperAdmin(user, superAdminDiscordId = SUPER_ADMIN_DISCORD_ID) {
  return Boolean(superAdminDiscordId && discordUserId(user) === superAdminDiscordId);
}

async function hasPermission(user, permission, providerToken = "") {
  if (!user) return false;
  if (isSuperAdmin(user)) return true;
  const discordId = discordUserId(user);
  if (!discordId) return false;
  const entries = await loadAccessEntries();
  const entry = entries.find((item) => item.discordId === discordId);
  if (entry?.permissions?.[permission]) return true;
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
  if (!response.ok) {
    console.error(`Supabase roster request failed (HTTP ${response.status}).`);
    if (response.status === 401) {
      throw Object.assign(
        new Error("Supabase rejected the service-role key. Replace SUPABASE_SERVICE_ROLE_KEY in Vercel, then redeploy."),
        { status: 503 },
      );
    }
    throw Object.assign(new Error(`Supabase roster request failed (HTTP ${response.status}).`), {
      status: 503,
    });
  }
  const text = await response.text();
  return text ? JSON.parse(text) : [];
}

const ACCESS_PERMISSION_KEYS = [
  "edit_roster",
  "delete_roster",
  "manage_staff_roles",
  "sync_google_sheet",
  "view_internal_notes",
];

function accessRowToEntry(row) {
  return {
    discordId: row.discord_id,
    displayName: row.display_name || "",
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
    edit_roster: Boolean(permissions.edit_roster),
    delete_roster: Boolean(permissions.delete_roster),
    manage_staff_roles: Boolean(permissions.manage_staff_roles),
    sync_google_sheet: Boolean(permissions.sync_google_sheet),
    view_internal_notes: Boolean(permissions.view_internal_notes),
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
  if (!response.ok) {
    if (response.status === 401) {
      throw Object.assign(
        new Error("Supabase rejected the service-role key. Replace SUPABASE_SERVICE_ROLE_KEY in Vercel, then redeploy."),
        { status: 503 },
      );
    }
    throw Object.assign(new Error(`Access permission request failed (HTTP ${response.status}).`), { status: 503 });
  }
  const text = await response.text();
  return text ? JSON.parse(text) : [];
}

async function loadAccessEntries() {
  if (supabaseDatabaseEnabled) {
    const rows = await supabaseAccessRequest("GET");
    return rows.map(accessRowToEntry);
  }
  try {
    const data = await readFile(ACCESS_FILE, "utf8");
    const entries = JSON.parse(data);
    return Array.isArray(entries) ? entries : [];
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function saveAccessEntries(entries) {
  await mkdir(path.dirname(ACCESS_FILE), { recursive: true });
  await writeFile(ACCESS_FILE, `${JSON.stringify(entries, null, 2)}\n`);
}

async function loadRoster() {
  if (ROSTER_DATA_SOURCE === "google_sheet") {
    if (!GOOGLE_SHEET_SYNC_URL || !GOOGLE_SHEET_SYNC_SECRET) {
      throw Object.assign(new Error("Google Sheet roster sync is not configured."), { status: 503 });
    }
    let url;
    try {
      url = new URL(GOOGLE_SHEET_SYNC_URL);
      url.searchParams.set("secret", GOOGLE_SHEET_SYNC_SECRET);
    } catch {
      throw Object.assign(new Error("GOOGLE_SHEET_SYNC_URL is invalid."), { status: 503 });
    }
    let response;
    try {
      response = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      throw Object.assign(new Error("Google Sheet roster is temporarily unavailable."), {
        status: 503,
        cause: error,
      });
    }
    if (!response.ok) {
      throw Object.assign(new Error(`Google Sheet roster request failed (HTTP ${response.status}).`), {
        status: 503,
      });
    }
    const payload = await response.json();
    if (!Array.isArray(payload.members)) {
      throw Object.assign(new Error("Google Sheet returned invalid roster data."), { status: 502 });
    }
    return payload.members;
  }
  if (supabaseDatabaseEnabled) {
    const rows = await supabaseRosterRequest("GET", { order: "rank_order.asc" });
    return rows.map(memberFromRow);
  }
  if (process.env.VERCEL) {
    throw Object.assign(new Error("Supabase database credentials are required for Vercel deployments."), {
      status: 503,
    });
  }

  try {
    const data = await readFile(DATA_FILE, "utf8");
    const roster = JSON.parse(data);
    if (!Array.isArray(roster)) throw new Error("Roster data must be a JSON array.");
    return roster;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const seed = await readFile(path.join(ROOT, "data", "roster.json"), "utf8");
    const roster = JSON.parse(seed);
    await writeRosterFile(roster);
    return roster;
  }
}

async function writeRosterFile(roster) {
  await mkdir(path.dirname(DATA_FILE), { recursive: true });
  const temporaryFile = `${DATA_FILE}.${randomUUID()}.tmp`;
  await writeFile(temporaryFile, `${JSON.stringify(roster, null, 2)}\n`, { flag: "wx" });
  await rename(temporaryFile, DATA_FILE);
}

async function changeRoster(mutator) {
  const operation = writeQueue.then(async () => {
    const roster = await loadRoster();
    const result = mutator(roster);
    if (result !== null) await writeRosterFile(roster);
    return result;
  });
  writeQueue = operation.catch(() => {});
  return operation;
}

async function addRosterMember(member) {
  if (ROSTER_DATA_SOURCE === "google_sheet") {
    await googleSheetRosterRequest({ action: "upsert", member });
    return member;
  }
  if (supabaseDatabaseEnabled) {
    const rows = await supabaseRosterRequest("POST", {}, memberToRow(member));
    if (!rows[0]) throw Object.assign(new Error("Supabase did not return the saved responder."), { status: 503 });
    return memberFromRow(rows[0]);
  }
  return changeRoster((roster) => {
    roster.push(member);
    return member;
  });
}

async function updateRosterMember(id, patch) {
  if (ROSTER_DATA_SOURCE === "google_sheet") {
    const roster = await loadRoster();
    const existing = roster.find((member) => member.id === id);
    if (!existing) return null;
    const updated = { ...existing, ...patch };
    await googleSheetRosterRequest({ action: "upsert", member: updated });
    return updated;
  }
  if (supabaseDatabaseEnabled) {
    const rows = await supabaseRosterRequest("PATCH", { id: `eq.${id}` }, memberPatchToRow(patch));
    return rows[0] ? memberFromRow(rows[0]) : null;
  }
  return changeRoster((roster) => {
    const index = roster.findIndex((member) => member.id === id);
    if (index < 0) return null;
    const member = { ...roster[index], ...patch };
    roster[index] = member;
    return member;
  });
}

async function deleteRosterMember(id) {
  if (ROSTER_DATA_SOURCE === "google_sheet") {
    const roster = await loadRoster();
    if (!roster.some((member) => member.id === id)) return false;
    await googleSheetRosterRequest({ action: "delete", id });
    return true;
  }
  if (supabaseDatabaseEnabled) {
    const rows = await supabaseRosterRequest("DELETE", { id: `eq.${id}` });
    return rows.length > 0;
  }
  return changeRoster((roster) => {
    const index = roster.findIndex((member) => member.id === id);
    if (index < 0) return null;
    roster.splice(index, 1);
    return true;
  });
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

function parseXlsxRows(buffer) {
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
  const firstSheet = workbookXml.match(/<sheet\b[^>]*r:id="([^"]+)"/i);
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

async function parseRosterImport(fileName, base64) {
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
    rows = parseXlsxRows(buffer);
  }
  if (rows.length < 2) {
    throw Object.assign(new Error("The spreadsheet must contain a header row and at least one responder."), { status: 400 });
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

async function applyRosterImport(imported, mode) {
  const current = await loadRoster();
  let finalRoster;
  if (mode === "replace") {
    finalRoster = imported.map((member) => ({ ...member, id: member.id || randomUUID() }));
  } else {
    const byId = new Map(current.map((member) => [member.id, member]));
    for (const member of imported) byId.set(member.id, member);
    finalRoster = [...byId.values()];
  }

  if (ROSTER_DATA_SOURCE === "google_sheet") {
    await googleSheetRosterRequest({ action: "replace", members: finalRoster });
  } else if (supabaseDatabaseEnabled) {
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
  } else {
    await writeRosterFile(finalRoster);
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
  if (ROSTER_DATA_SOURCE === "google_sheet") return;
  if (!GOOGLE_SHEET_SYNC_URL || !GOOGLE_SHEET_SYNC_SECRET) return;
  const roster = await loadRoster();
  try {
    const response = await fetch(GOOGLE_SHEET_SYNC_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Sheet-Sync-Secret": GOOGLE_SHEET_SYNC_SECRET,
      },
      body: JSON.stringify({ action: "replace", members: roster }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      const text = await response.text();
      console.warn(`Google Sheet sync failed (HTTP ${response.status}): ${text}`);
    }
  } catch (error) {
    console.warn("Google Sheet sync is temporarily unavailable.", error);
  }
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
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const [, year, month, day] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

async function handleApi(request, response, url) {
  if (request.method === "GET" && url.pathname === "/api/config") {
    sendSupabaseConfig(response);
    return true;
  }

  if (url.pathname === "/api/sheet-sync" && request.method === "POST") {
    if (!isSheetSyncAuthorized(request)) {
      throw Object.assign(new Error("Invalid Google Sheet sync secret."), { status: 401 });
    }
    const payload = await readJson(request);
    if (ROSTER_DATA_SOURCE === "google_sheet") {
      sendJson(response, 200, { ok: true, source: "google_sheet" });
      return true;
    }
    if (payload.action === "replace") {
      await syncRosterToSheet();
      sendJson(response, 200, { ok: true });
      return true;
    }
    if (payload.action === "upsert") {
      const member = payload.member;
      if (!member?.id) throw Object.assign(new Error("Sheet member must include an id."), { status: 400 });
      const existing = (await loadRoster()).find((entry) => entry.id === member.id);
      if (existing) {
        const patch = validateMember(member, { partial: true });
        const updated = await updateRosterMember(member.id, patch);
        if (!updated) throw Object.assign(new Error("Responder not found."), { status: 404 });
        sendJson(response, 200, updated);
      } else {
        const created = validateMember(member);
        created.id = member.id;
        if (!isValidDate(created.joinedAt)) throw Object.assign(new Error("joinedAt must be a valid YYYY-MM-DD date."), { status: 400 });
        sendJson(response, 201, await addRosterMember(created));
      }
      return true;
    }
    if (payload.action === "delete") {
      if (!payload.id) throw Object.assign(new Error("Sheet delete must include an id."), { status: 400 });
      sendJson(response, 200, { ok: await deleteRosterMember(payload.id) });
      return true;
    }
    throw Object.assign(new Error("Unknown Google Sheet sync action."), { status: 400 });
  }

  if (request.method === "GET" && url.pathname === "/api/roster") {
    const roster = await loadRoster();
    const user = await authenticateUser(request);
    const isAdmin = await hasAdminRole(user, getDiscordProviderToken(request));
    const canViewInternal = isAdmin
      || await hasPermission(user, "view_internal_notes", getDiscordProviderToken(request));
    sendJson(response, 200, {
      members: canViewInternal
        ? roster
        : roster.map(({ discordId, notes, ...publicMember }) => publicMember),
      summary: {
        total: roster.length,
        active: roster.filter((member) => member.status === "Active").length,
        reserve: roster.filter((member) => member.status === "Reserve").length,
        loa: roster.filter((member) => member.status === "LOA").length,
      },
    });
    return true;
  }

  if (request.method === "GET" && url.pathname === "/api/me") {
    const user = await authenticateUser(request);
    const roleAdmin = await hasAdminRole(user, getDiscordProviderToken(request));
    const superAdmin = isSuperAdmin(user);
    let permissions = [];
    if (superAdmin) {
      permissions = ["edit_roster", "delete_roster", "manage_staff_roles", "sync_google_sheet", "view_internal_notes", "all"];
    } else {
      for (const permission of ["edit_roster", "delete_roster", "manage_staff_roles", "sync_google_sheet", "view_internal_notes"]) {
        if (await hasPermission(user, permission, getDiscordProviderToken(request))) permissions.push(permission);
      }
    }
    const isAdmin = superAdmin
      || roleAdmin
      || permissions.includes("edit_roster")
      || permissions.includes("delete_roster")
      || permissions.includes("manage_staff_roles");
    sendJson(response, 200, {
      authenticated: Boolean(user),
      isAdmin,
      isSuperAdmin: superAdmin,
      permissions,
      username: user?.user_metadata?.global_name
        || user?.user_metadata?.full_name
        || user?.user_metadata?.name
        || user?.email
        || "",
      discordEnabled: supabaseAuthEnabled,
      roleCheckEnabled: Boolean(DISCORD_GUILD_ID && DISCORD_ADMIN_ROLE_ID),
      storageBackend: ROSTER_DATA_SOURCE === "google_sheet"
        ? "google_sheet"
        : supabaseDatabaseEnabled
          ? "supabase"
          : "local",
    });
    return true;
  }

  if (url.pathname === "/api/access" && request.method === "GET") {
    await requireSuperAdmin(request);
    sendJson(response, 200, { users: await loadAccessEntries() });
    return true;
  }

  const accessMatch = url.pathname.match(/^\/api\/access\/([0-9]+)$/);
  if (accessMatch && request.method === "PUT") {
    await requireSuperAdmin(request);
    const discordId = accessMatch[1];
    const payload = await readJson(request);
    if (typeof payload.displayName !== "string" || payload.displayName.length > 100) {
      throw Object.assign(new Error("displayName must be a string of at most 100 characters."), { status: 400 });
    }
    if (!payload.permissions || typeof payload.permissions !== "object" || Array.isArray(payload.permissions)) {
      throw Object.assign(new Error("permissions must be an object."), { status: 400 });
    }
    const entry = {
      discordId,
      displayName: payload.displayName.trim(),
      permissions: Object.fromEntries(
        ACCESS_PERMISSION_KEYS.map((key) => [key, Boolean(payload.permissions[key])]),
      ),
    };
    if (supabaseDatabaseEnabled) {
      await supabaseAccessRequest("POST", { on_conflict: "discord_id" }, accessEntryToRow(entry));
    } else {
      const entries = await loadAccessEntries();
      const index = entries.findIndex((item) => item.discordId === discordId);
      if (index >= 0) entries[index] = entry;
      else entries.push(entry);
      await saveAccessEntries(entries);
    }
    sendJson(response, 200, entry);
    return true;
  }

  if (accessMatch && request.method === "DELETE") {
    await requireSuperAdmin(request);
    if (supabaseDatabaseEnabled) {
      await supabaseAccessRequest("DELETE", { discord_id: `eq.${accessMatch[1]}` });
    } else {
      const entries = await loadAccessEntries();
      await saveAccessEntries(entries.filter((item) => item.discordId !== accessMatch[1]));
    }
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
    const roster = await applyRosterImport(imported, payload.mode);
    sendJson(response, 200, {
      imported: imported.length,
      total: roster.length,
      members: roster,
    });
    return true;
  }

  if (url.pathname === "/api/roster" && request.method === "POST") {
    requireSameOrigin(request);
    await requirePermission(request, "edit_roster");
    const member = validateMember(await readJson(request));
    member.id = randomUUID();
    if (member.joinedAt && !isValidDate(member.joinedAt)) {
      throw Object.assign(new Error("joinedAt must be a valid YYYY-MM-DD date."), { status: 400 });
    }
    const created = await addRosterMember(member);
    await syncRosterToSheet();
    sendJson(response, 201, created);
    return true;
  }

  const match = url.pathname.match(/^\/api\/roster\/([a-zA-Z0-9-]+)$/);
  if (match && ["PATCH", "DELETE"].includes(request.method)) {
    requireSameOrigin(request);
    if (request.method === "DELETE") {
      await requirePermission(request, "delete_roster");
      const deleted = await deleteRosterMember(match[1]);
      if (!deleted) {
        sendJson(response, 404, { error: "Responder not found." });
        return true;
      }
      await requirePermission(request, "edit_roster");
      await syncRosterToSheet();
      sendJson(response, 200, { ok: true });
      return true;
    }

    const patch = validateMember(await readJson(request), { partial: true });
    if (patch.joinedAt && !isValidDate(patch.joinedAt)) {
      throw Object.assign(new Error("joinedAt must be a valid YYYY-MM-DD date."), { status: 400 });
    }
    const updated = await updateRosterMember(match[1], patch);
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

export function isBrowserSupabaseKey(key) {
  if (typeof key !== "string" || key.length === 0 || key.startsWith("sb_secret_")) return false;
  if (key.startsWith("eyJ")) {
    try {
      const payload = JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString("utf8"));
      if (payload.role === "service_role") return false;
    } catch {
      return false;
    }
  }
  return true;
}

function sendSupabaseConfig(response) {
  const browserSupabaseKey = isBrowserSupabaseKey(SUPABASE_ANON_KEY) ? SUPABASE_ANON_KEY : "";
  const config = {
    url: SUPABASE_URL,
    anonKey: browserSupabaseKey,
    redirectUrl: getPublicBaseUrl(),
    roleCheckEnabled: Boolean(DISCORD_GUILD_ID && DISCORD_ADMIN_ROLE_ID),
  };
  response.writeHead(200, {
    "Content-Type": "text/javascript; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(`window.SOULCITY_CONFIG = ${JSON.stringify(config)};`);
}

async function serveStatic(response, pathname) {
  if (pathname === "/config.js") {
    sendSupabaseConfig(response);
    return;
  }

  const files = {
    "/": ["index.html", "text/html; charset=utf-8"],
    "/access.html": ["access.html", "text/html; charset=utf-8"],
    "/access.js": ["access.js", "text/javascript; charset=utf-8"],
    "/styles.css": ["styles.css", "text/css; charset=utf-8"],
    "/app.js": ["app.js", "text/javascript; charset=utf-8"],
    "/supabase.js": ["supabase.js", "text/javascript; charset=utf-8"],
    "/assets/soulcity-logo.png": ["assets/soulcity-logo.png", "image/png"],
  };
  const entry = files[pathname];
  if (!entry) {
    sendText(response, 404, "Not found.");
    return;
  }
  try {
    let contents;
    try {
      contents = await readFile(path.join(PUBLIC_DIR, entry[0]));
    } catch (error) {
      if (pathname !== "/supabase.js" || error.code !== "ENOENT") throw error;
      contents = await readFile(
        path.join(ROOT, "node_modules", "@supabase", "supabase-js", "dist", "umd", "supabase.js"),
      );
    }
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
  const connectSources = ["'self'", supabaseOrigin, "https://discord.com"].filter(Boolean).join(" ");
  response.setHeader(
    "Content-Security-Policy",
    `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src ${connectSources}; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'`,
  );
  response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  try {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) {
      if (!(await handleApi(request, response, url))) sendJson(response, 404, { error: "API route not found." });
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      sendText(response, 405, "Method not allowed.");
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
    if (!supabaseDatabaseEnabled) console.warn("Supabase database is not configured; roster data uses local JSON.");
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
