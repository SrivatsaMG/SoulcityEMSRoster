import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, "");
const MAX_BODY_BYTES = 64 * 1024;
const COOKIE_NAME = "soulcity_session";
const SESSION_TTL_SECONDS = 60 * 60 * 8;
const ROLE_CHECK_CACHE_MS = 60 * 1000;
const VALID_STATUSES = new Set(["Active", "Reserve", "LOA"]);

const oauth = {
  clientId: process.env.DISCORD_CLIENT_ID || "",
  clientSecret: process.env.DISCORD_CLIENT_SECRET || "",
  redirectUri: process.env.DISCORD_REDIRECT_URI || `${PUBLIC_BASE_URL}/auth/discord/callback`,
  sessionSecret: process.env.SESSION_SECRET || "",
  guildId: process.env.DISCORD_GUILD_ID || "",
  adminRoleId: process.env.DISCORD_ADMIN_ROLE_ID || "",
};
const oauthEnabled = Boolean(
  oauth.clientId && oauth.clientSecret && oauth.redirectUri && oauth.sessionSecret,
);
const pendingOAuthStates = new Map();
const sessions = new Map();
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

function sign(value) {
  return createHmac("sha256", oauth.sessionSecret).update(value).digest("base64url");
}

function createSession(user) {
  const now = Math.floor(Date.now() / 1000);
  const sid = randomBytes(32).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      sid,
      exp: now + SESSION_TTL_SECONDS,
    }),
  ).toString("base64url");
  for (const [sessionId, session] of sessions) {
    if (session.exp <= now) {
      sessions.delete(sessionId);
      adminRoleCache.delete(sessionId);
    }
  }
  sessions.set(sid, {
    sid,
    id: user.id,
    username: user.username,
    accessToken: user.accessToken,
    exp: now + SESSION_TTL_SECONDS,
  });
  return `${payload}.${sign(payload)}`;
}

function readSession(request) {
  if (!oauthEnabled) return null;
  const cookie = (request.headers.cookie || "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE_NAME}=`))
    ?.slice(COOKIE_NAME.length + 1);
  if (!cookie) return null;
  const [payload, signature] = cookie.split(".");
  if (!payload || !signature) return null;

  const expected = Buffer.from(sign(payload));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

  try {
    const cookieSession = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    const session = sessions.get(cookieSession.sid);
    if (!session || session.exp !== cookieSession.exp || session.exp <= Date.now() / 1000) return null;
    return session;
  } catch {
    return null;
  }
}

async function hasAdminRole(session) {
  if (!session || !oauth.guildId || !oauth.adminRoleId) return false;

  const now = Date.now();
  const cached = adminRoleCache.get(session.sid);
  if (cached && cached.checkedAt > now - ROLE_CHECK_CACHE_MS) return cached.isAdmin;

  let response;
  try {
    response = await fetch(
      `https://discord.com/api/users/@me/guilds/${encodeURIComponent(oauth.guildId)}/member`,
      {
        headers: { Authorization: `Bearer ${session.accessToken}` },
        signal: AbortSignal.timeout(10_000),
      },
    );
  } catch (error) {
    throw Object.assign(new Error("Discord role verification is temporarily unavailable."), {
      status: 503,
      cause: error,
    });
  }

  if (response.status === 404) {
    adminRoleCache.set(session.sid, { isAdmin: false, checkedAt: now });
    return false;
  }
  if (!response.ok) {
    throw Object.assign(new Error(`Discord role verification failed (HTTP ${response.status}).`), {
      status: 503,
    });
  }

  const member = await response.json();
  const isAdmin = memberHasAdminRole(member, oauth.adminRoleId);
  adminRoleCache.set(session.sid, { isAdmin, checkedAt: now });
  return isAdmin;
}

function destroySession(request) {
  const session = readSession(request);
  if (!session) return;
  sessions.delete(session.sid);
  adminRoleCache.delete(session.sid);
}

function setSessionCookie(response, value, maxAge = SESSION_TTL_SECONDS) {
  const secure = process.env.NODE_ENV === "production" || oauth.redirectUri.startsWith("https://");
  response.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=${value}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`,
  );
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

async function loadRoster() {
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
  const session = readSession(request);
  if (!session || !(await hasAdminRole(session))) {
    throw Object.assign(new Error("Sign in with an authorized Discord account to manage the roster."), {
      status: 401,
    });
  }
  return session;
}

function isValidDate(value) {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const [, year, month, day] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

async function handleApi(request, response, url) {
  if (request.method === "GET" && url.pathname === "/api/roster") {
    const roster = await loadRoster();
    const session = readSession(request);
    const isAdmin = await hasAdminRole(session);
    sendJson(response, 200, {
      members: isAdmin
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
    const session = readSession(request);
    sendJson(response, 200, {
      authenticated: Boolean(session),
      isAdmin: await hasAdminRole(session),
      username: session?.username || "",
      discordEnabled: oauthEnabled,
    });
    return true;
  }

  if (url.pathname === "/api/roster" && request.method === "POST") {
    requireSameOrigin(request);
    await requireAdmin(request);
    const member = validateMember(await readJson(request));
    member.id = randomUUID();
    if (member.joinedAt && !isValidDate(member.joinedAt)) {
      throw Object.assign(new Error("joinedAt must be a valid YYYY-MM-DD date."), { status: 400 });
    }
    await changeRoster((roster) => {
      roster.push(member);
      return member;
    });
    sendJson(response, 201, member);
    return true;
  }

  const match = url.pathname.match(/^\/api\/roster\/([a-zA-Z0-9-]+)$/);
  if (match && ["PATCH", "DELETE"].includes(request.method)) {
    requireSameOrigin(request);
    await requireAdmin(request);
    if (request.method === "DELETE") {
      const deleted = await changeRoster((roster) => {
        const index = roster.findIndex((member) => member.id === match[1]);
        if (index < 0) return null;
        roster.splice(index, 1);
        return true;
      });
      if (!deleted) {
        sendJson(response, 404, { error: "Responder not found." });
        return true;
      }
      sendJson(response, 200, { ok: true });
      return true;
    }

    const patch = validateMember(await readJson(request), { partial: true });
    const updated = await changeRoster((roster) => {
      const index = roster.findIndex((member) => member.id === match[1]);
      if (index < 0) return null;
      const member = { ...roster[index], ...patch };
      if (member.joinedAt && !isValidDate(member.joinedAt)) {
        throw Object.assign(new Error("joinedAt must be a valid YYYY-MM-DD date."), { status: 400 });
      }
      roster[index] = member;
      return member;
    });
    if (!updated) {
      sendJson(response, 404, { error: "Responder not found." });
      return true;
    }
    sendJson(response, 200, updated);
    return true;
  }
  return false;
}

async function handleAuth(request, response, url) {
  if (url.pathname === "/auth/discord" && request.method === "GET") {
    if (!oauthEnabled) {
      sendText(response, 503, "Discord sign-in is not configured. Set the OAuth environment variables first.");
      return true;
    }
    for (const [pendingState, expiresAt] of pendingOAuthStates) {
      if (expiresAt < Date.now()) pendingOAuthStates.delete(pendingState);
    }
    const state = randomBytes(24).toString("base64url");
    pendingOAuthStates.set(state, Date.now() + 10 * 60 * 1000);
    const authorizeUrl = new URL("https://discord.com/oauth2/authorize");
    authorizeUrl.searchParams.set("client_id", oauth.clientId);
    authorizeUrl.searchParams.set("redirect_uri", oauth.redirectUri);
    authorizeUrl.searchParams.set("response_type", "code");
    const scopes = ["identify"];
    if (oauth.guildId && oauth.adminRoleId) scopes.push("guilds.members.read");
    authorizeUrl.searchParams.set("scope", scopes.join(" "));
    authorizeUrl.searchParams.set("state", state);
    response.writeHead(302, { Location: authorizeUrl.toString(), "Cache-Control": "no-store" });
    response.end();
    return true;
  }

  if (url.pathname === "/auth/discord/callback" && request.method === "GET") {
    const state = url.searchParams.get("state");
    const expiresAt = state && pendingOAuthStates.get(state);
    pendingOAuthStates.delete(state);
    if (!oauthEnabled || !state || !expiresAt || expiresAt < Date.now()) {
      sendText(response, 400, "Discord sign-in could not be verified. Please try again.");
      return true;
    }
    if (url.searchParams.has("error")) {
      response.writeHead(302, { Location: "/?login=cancelled" });
      response.end();
      return true;
    }

    const code = url.searchParams.get("code");
    if (!code) {
      sendText(response, 400, "Discord did not return an authorization code.");
      return true;
    }
    const tokenResponse = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: oauth.clientId,
        client_secret: oauth.clientSecret,
        grant_type: "authorization_code",
        code,
        redirect_uri: oauth.redirectUri,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!tokenResponse.ok) throw new Error("Discord rejected the OAuth code exchange.");
    const token = await tokenResponse.json();
    const profileResponse = await fetch("https://discord.com/api/users/@me", {
      headers: { Authorization: `Bearer ${token.access_token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!profileResponse.ok) throw new Error("Discord profile lookup failed.");
    const profile = await profileResponse.json();
    setSessionCookie(response, createSession({
      id: profile.id,
      username: profile.global_name || profile.username,
      accessToken: token.access_token,
    }));
    response.writeHead(302, { Location: "/", "Cache-Control": "no-store" });
    response.end();
    return true;
  }

  if (url.pathname === "/auth/logout" && request.method === "POST") {
    requireSameOrigin(request);
    destroySession(request);
    setSessionCookie(response, "", 0);
    sendJson(response, 200, { ok: true });
    return true;
  }
  return false;
}

async function serveStatic(response, pathname) {
  const files = {
    "/": ["index.html", "text/html; charset=utf-8"],
    "/styles.css": ["styles.css", "text/css; charset=utf-8"],
    "/app.js": ["app.js", "text/javascript; charset=utf-8"],
    "/assets/soulcity-logo.png": ["assets/soulcity-logo.png", "image/png"],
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

export function createAppServer() {
  return createServer(async (request, response) => {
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
        if (!(await handleApi(request, response, url))) sendJson(response, 404, { error: "API route not found." });
        return;
      }
      if (url.pathname.startsWith("/auth/")) {
        if (!(await handleAuth(request, response, url))) sendText(response, 404, "Not found.");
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
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createAppServer();
  server.listen(PORT, () => {
    console.log(`Soulcity EMS RP roster listening on http://localhost:${PORT}`);
    if (!oauthEnabled) console.warn("Discord OAuth is not configured; roster admin actions are disabled.");
    else if (!oauth.guildId || !oauth.adminRoleId) {
      console.warn("Discord server and admin role IDs are not configured; roster admin actions are disabled.");
    }
  });
}
