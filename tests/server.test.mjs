import test from "node:test";
import assert from "node:assert/strict";
import {
  createAppServer,
  discordUserId,
  isBrowserSupabaseKey,
  isSheetSyncAuthorized,
  isSuperAdmin,
  memberFromRow,
  memberHasAdminRole,
  memberToRow,
  parseSamsRoster3Rows,
  validateMember,
} from "../server.mjs";

const validMember = {
  name: "Morgan Hayes",
  department: "EMS",
  rank: "Paramedic",
  rankOrder: 7,
  assignment: "Field Operations",
  unitId: "MED-31",
  status: "Active",
  shift: "Day",
  certifications: ["ALS", "BLS"],
  joinedAt: "2026-05-04",
};

test("validates and trims a complete roster record", () => {
  const member = validateMember({ ...validMember, name: "  Morgan Hayes  " });
  assert.equal(member.name, "Morgan Hayes");
  assert.deepEqual(member.certifications, ["ALS", "BLS"]);
});

test("rejects unknown status values", () => {
  assert.throws(() => validateMember({ ...validMember, status: "On Duty" }), /status must be/);
});

test("forces approved ranks to their hierarchy order and allows custom ranks", () => {
  const director = validateMember({ ...validMember, rank: "Director" });
  assert.equal(director.rankOrder, 1);
  const emt = validateMember({ ...validMember, rank: "EMT", rankOrder: 99 });
  assert.equal(emt.rankOrder, 12);
  const custom = validateMember({ ...validMember, rank: "Captain", rankOrder: 99 });
  assert.equal(custom.rank, "Captain");
  assert.equal(custom.rankOrder, 99);
});

test("rejects removed Fire & Rescue department", () => {
  assert.throws(
    () => validateMember({ ...validMember, department: "Fire & Rescue" }),
    /department must be EMS or Medical Command/,
  );
});

test("maps SAMS Roster 3.0 rows to the roster model", () => {
  const rows = [
    [],
    [],
    [],
    [],
    [],
    [],
    ["", "SAMS", "RANK", "BADGE", "NAME", "TITLES", "STATUS", "", "CID", "CONTACT", "DEPT JOINING DATE", "DUTY", "LAST PROMOTION", "STRIKE", "", "SURGERY", "VET", "PHARMACY", "FORENSICS", "", "SPECIALIZATION", "", "DISCORD ID"],
    ["", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "SURGERY", "VET", "PHARMACY", "FORENSICS", "", "SPECIALIZATION", "", "DISCORD ID"],
    ["Lieutenant", "", "LT-210", "Dr. Nitish Sonthalia", "COMMAND", "Active", "1342", "", "Private", "17/03/2026", "", "13/11/2026", "", "", "", "True", "True", "True", "True", "", "Forensics, General Surgery", "", "rider24_gaming"],
  ];
  const [member] = parseSamsRoster3Rows(rows);
  assert.equal(member.name, "Dr. Nitish Sonthalia");
  assert.equal(member.department, "EMS");
  assert.equal(member.rank, "Lieutenant");
  assert.equal(member.unitId, "LT-210");
  assert.equal(member.status, "Active");
  assert.equal(member.joinedAt, "2026-03-17");
  assert.equal(member.discordId, "rider24_gaming");
  assert.ok(member.certifications.includes("Surgery"));
  assert.ok(member.certifications.includes("Forensics"));
});

test("validates partial updates without requiring omitted fields", () => {
  assert.deepEqual(validateMember({ status: "LOA" }, { partial: true }), { status: "LOA" });
});

test("rejects invalid rank ordering and malformed certifications", () => {
  assert.throws(() => validateMember({ ...validMember, rankOrder: 0 }), /rankOrder must be/);
  assert.throws(() => validateMember({ ...validMember, certifications: "ALS" }), /certifications must be/);
});

test("grants admin access only when the configured role is present", () => {
  assert.equal(memberHasAdminRole({ roles: ["medic", "admin"] }, "admin"), true);
  assert.equal(memberHasAdminRole({ roles: ["medic"] }, "admin"), false);
  assert.equal(memberHasAdminRole({ roles: ["admin"] }, ""), false);
  assert.equal(memberHasAdminRole({ roles: "admin" }, "admin"), false);
  assert.equal(memberHasAdminRole(null, "admin"), false);
});

test("grants full access to the configured super administrator", () => {
  const superAdmin = {
    identities: [{ provider: "discord", id: "1102116373703954513" }],
  };
  assert.equal(isSuperAdmin(superAdmin), true);
  assert.equal(isSuperAdmin({ identities: [{ provider: "discord", id: "another-user" }] }), false);
});

test("maps roster fields to and from Supabase column names", () => {
  const member = {
    ...validMember,
    id: "responder-001",
    discordId: "discord-user",
    notes: "Internal note",
  };
  assert.deepEqual(memberFromRow(memberToRow(member)), member);
});

test("rejects secret Supabase keys for browser configuration", () => {
  assert.equal(isBrowserSupabaseKey("sb_secret_do-not-expose"), false);
  assert.equal(isBrowserSupabaseKey("sb_publishable_safe-for-browser"), true);
  assert.equal(isBrowserSupabaseKey(""), false);
});

test("requires the exact Google Sheet sync secret", () => {
  assert.equal(isSheetSyncAuthorized({ headers: { "x-sheet-sync-secret": "sheet-secret" } }, "sheet-secret"), true);
  assert.equal(isSheetSyncAuthorized({ headers: { "x-sheet-sync-secret": "wrong" } }, "sheet-secret"), false);
  assert.equal(isSheetSyncAuthorized({ headers: {} }, "sheet-secret"), false);
});

test("binds Discord role checks to the Supabase user's Discord identity", () => {
  assert.equal(
    discordUserId({ identities: [{ provider: "discord", id: "discord-user" }] }),
    "discord-user",
  );
  assert.equal(
    discordUserId({
      app_metadata: { provider: "discord" },
      user_metadata: { provider_id: "discord-user" },
    }),
    "discord-user",
  );
  assert.equal(discordUserId({ app_metadata: { provider: "google" }, user_metadata: { sub: "wrong-user" } }), "");
});

test("serves runtime Supabase configuration through the serverless API route", async (t) => {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));

  const address = server.address();
  const response = await fetch(`http://127.0.0.1:${address.port}/api/config`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/javascript/);
  assert.match(await response.text(), /^window\.SOULCITY_CONFIG = \{.*\};$/);
});
