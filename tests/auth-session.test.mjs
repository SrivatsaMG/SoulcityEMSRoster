import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

process.env.SUPABASE_URL = "https://supabase.test";
process.env.SUPABASE_ANON_KEY = "sb_publishable_test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
process.env.DISCORD_GUILD_ID = "test-guild";
process.env.DISCORD_ADMIN_ROLE_ID = "test-admin";
process.env.PUBLIC_BASE_URL = "https://roster.test";
process.env.VERCEL = "";

let exchangedVerifier = "";
const localFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(input);
  if (url.hostname === "supabase.test" && url.pathname === "/auth/v1/token" && url.searchParams.get("grant_type") === "pkce") {
    const body = JSON.parse(options.body);
    assert.equal(body.auth_code, "test-auth-code");
    exchangedVerifier = body.code_verifier;
    return new Response(JSON.stringify({
      access_token: "test-supabase-access-token",
      refresh_token: "test-supabase-refresh-token",
      expires_in: 3600,
      provider_token: "test-discord-provider-token",
    }), { status: 200 });
  }
  if (url.hostname === "supabase.test" && url.pathname === "/auth/v1/user") {
    return new Response(JSON.stringify({
      id: "supabase-user-id",
      identities: [{ provider: "discord", id: "discord-user-id" }],
      user_metadata: { global_name: "Roster User" },
    }), { status: 200 });
  }
  if (url.hostname === "supabase.test" && url.pathname === "/rest/v1/access_permissions") {
    return new Response("[]", { status: 200 });
  }
  if (url.hostname === "supabase.test" && url.pathname === "/auth/v1/logout") {
    return new Response(null, { status: 204 });
  }
  if (url.hostname === "discord.com" && url.pathname === "/api/users/@me") {
    return new Response(JSON.stringify({ id: "discord-user-id" }), { status: 200 });
  }
  if (url.hostname === "discord.com" && url.pathname === "/api/users/@me/guilds/test-guild/member") {
    return new Response(JSON.stringify({ roles: ["test-admin"] }), { status: 200 });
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
  assert.equal(me.canManageRequests, true);

  const csrfRejected = await localFetch(`${baseUrl}/api/auth/logout`, {
    method: "POST",
    headers: { Cookie: sessionCookie },
  });
  assert.equal(csrfRejected.status, 403);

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
