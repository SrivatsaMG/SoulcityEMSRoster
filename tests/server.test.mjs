import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRosterChangeWebhookPayloads,
  buildRosterRepairOrder,
  buildLoaWebhookPayload,
  createAppServer,
  discordAvatarUrl,
  discordUserId,
  isCronAuthorized,
  isSheetSyncAuthorized,
  isSuperAdmin,
  memberFromRow,
  memberHasAdminRole,
  memberToRow,
  mayExtendLoa,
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

test("accepts custom status values configured in roster preferences", () => {
  const member = validateMember({ ...validMember, status: "On Duty" });
  assert.equal(member.status, "On Duty");
});

test("preserves department-specific ordering for standard and custom ranks", () => {
  const director = validateMember({ ...validMember, rank: "Director" });
  assert.equal(director.rankOrder, validMember.rankOrder);
  const emt = validateMember({ ...validMember, rank: "EMT", rankOrder: 99 });
  assert.equal(emt.rankOrder, 99);
  const custom = validateMember({ ...validMember, rank: "Captain", rankOrder: 99 });
  assert.equal(custom.rank, "Captain");
  assert.equal(custom.rankOrder, 99);
});

test("repairs roster layout using each department's configured rank structure", () => {
  const roster = [
    { id: "emt", name: "EMT", department: "EMS", rank: "EMT", rankOrder: 1 },
    { id: "consultant", name: "Consultant", department: "Medical Command", rank: "Consultant", rankOrder: 1 },
    { id: "director", name: "Director", department: "EMS", rank: "Director", rankOrder: 99 },
    { id: "chief-medical-officer", name: "Chief Medical Officer", department: "Medical Command", rank: "Chief Medical Officer", rankOrder: 99 },
  ];
  assert.deepEqual(
    buildRosterRepairOrder(roster, ["Medical Command", "EMS"], {
      EMS: ["Director", "Lieutenant", "EMT"],
      "Medical Command": ["Chief Medical Officer", "Consultant"],
    }),
    {
      rowOrder: ["chief-medical-officer", "consultant", "director", "emt"],
      rankGroupOrder: ["Chief Medical Officer", "Consultant", "Director", "EMT"],
    },
  );
});

test("builds readable roster change logs with actor and before/after values", () => {
  const [payload] = buildRosterChangeWebhookPayloads([{
    action: "Updated",
    before: { id: "member-1", name: "Morgan Hayes", department: "EMS" },
    after: { id: "member-1", name: "Morgan Hayes", department: "Medical Command" },
  }], {
    actor: {
      identities: [{ provider: "discord", id: "manager-1" }],
      user_metadata: { global_name: "Roster Manager" },
    },
    source: "Roster member edited",
  });
  assert.equal(payload.embeds[0].title, "ROSTER A-Z CHANGE LOG");
  assert.match(payload.embeds[0].description, /Roster member edited/);
  assert.match(payload.embeds[0].description, /Roster Manager/);
  assert.ok(payload.embeds[0].fields.some((field) => (
    field.name.includes("Department")
    && field.value === "Before: EMS\nAfter: Medical Command"
  )));
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
});

test("builds readable roster configuration and layout change logs", () => {
  const [payload] = buildRosterChangeWebhookPayloads([{
    action: "Updated",
    subject: "Roster display layout",
    subjectId: "layout",
    fields: [
      { label: "Member order", before: ["Morgan Hayes"], after: ["Morgan Hayes", "Alex Smith"] },
    ],
  }], { source: "Roster display layout updated" });
  assert.match(payload.embeds[0].description, /Roster display layout updated/);
  assert.equal(payload.embeds[0].fields[0].name, "Updated: Roster display layout [layout] - Member order");
  assert.equal(payload.embeds[0].fields[0].value, "Before: Morgan Hayes\nAfter: Morgan Hayes, Alex Smith");
});

test("accepts departments configured outside the default list", () => {
  const member = validateMember({ ...validMember, department: "Fire & Rescue" });
  assert.equal(member.department, "Fire & Rescue");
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

test("builds Discord avatar URLs only from Discord CDN metadata", () => {
  const user = {
    identities: [{ provider: "discord", id: "123456789" }],
    user_metadata: { avatar_url: "https://cdn.discordapp.com/avatars/123456789/hash.png?size=64" },
  };
  assert.equal(discordAvatarUrl(user), "https://cdn.discordapp.com/avatars/123456789/hash.png?size=64");
  assert.equal(discordAvatarUrl({
    ...user,
    user_metadata: { avatar_url: "https://example.com/avatar.png" },
  }), "");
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

test("requires the exact Google Sheet sync secret", () => {
  assert.equal(isSheetSyncAuthorized({ headers: { "x-sheet-sync-secret": "sheet-secret" } }, "sheet-secret"), true);
  assert.equal(isSheetSyncAuthorized({ headers: { "x-sheet-sync-secret": "wrong" } }, "sheet-secret"), false);
  assert.equal(isSheetSyncAuthorized({ headers: {} }, "sheet-secret"), false);
});

test("validates the Vercel cron bearer secret", () => {
  assert.equal(isCronAuthorized({ headers: { authorization: "Bearer cron-secret" } }, "cron-secret"), true);
  assert.equal(isCronAuthorized({ headers: { authorization: "Bearer wrong" } }, "cron-secret"), false);
  assert.equal(isCronAuthorized({ headers: {} }, "cron-secret"), false);
  assert.equal(isCronAuthorized({ headers: { authorization: "Bearer cron-secret" } }, ""), false);
});

test("allows LOA requesters and request managers to extend active approved LOAs", () => {
  const activeLoa = { request_type: "loa", status: "approved", discord_id: "applicant-id" };
  assert.equal(mayExtendLoa(activeLoa, "applicant-id", false), true);
  assert.equal(mayExtendLoa(activeLoa, "manager-id", true), true);
  assert.equal(mayExtendLoa(activeLoa, "other-id", false), false);
  assert.equal(mayExtendLoa({ ...activeLoa, status: "ended" }, "applicant-id", false), false);
  assert.equal(mayExtendLoa({ ...activeLoa, request_type: "resignation" }, "applicant-id", false), false);
});

test("resignation webhooks contain one date and tag the authenticated approver", () => {
  const payload = buildLoaWebhookPayload({
    id: "request-1",
    request_type: "resignation",
    start_date: "2026-12-30",
    end_date: null,
    reviewer_name: "Roster Manager",
    reviewer_discord_id: "123456789",
  }, "approved", "https://roster.example");
  const fields = payload.embeds[0].fields;
  assert.ok(fields.some((field) => field.name === "From" && field.value === "2026-12-30"));
  assert.equal(fields.some((field) => field.name === "To"), false);
  assert.ok(fields.some((field) => field.name === "Approved By" && field.value.includes("<@123456789>")));
  assert.equal(payload.content, "<@123456789> approved this resignation request.");
  assert.deepEqual(payload.allowed_mentions, { parse: ["users"] });
});

test("reinitiated resignation webhooks identify the request manager", () => {
  const payload = buildLoaWebhookPayload({
    id: "request-1",
    request_type: "resignation",
    start_date: "2026-12-30",
    reinitiated_by_name: "Roster Manager",
    reinitiated_by_discord_id: "123456789",
  }, "reinitiated", "https://roster.example");
  assert.equal(payload.embeds[0].title, "RESIGNATION REINITIATED");
  assert.ok(payload.embeds[0].fields.some((field) => (
    field.name === "Reinitiated By" && field.value === "Roster Manager (<@123456789>)"
  )));
  assert.equal(payload.content, "<@123456789> reinitiated this resignation request. The applicant may submit a new resignation.");
  assert.deepEqual(payload.allowed_mentions, { parse: ["users"] });
});

test("LOA approval webhooks tag the approver under Approved By", () => {
  const payload = buildLoaWebhookPayload({
    id: "request-2",
    request_type: "loa",
    reviewer_name: "Roster Manager",
    reviewer_discord_id: "123456789",
  }, "approved", "https://roster.example");
  assert.ok(payload.embeds[0].fields.some((field) => (
    field.name === "Approved By" && field.value === "Roster Manager (<@123456789>)"
  )));
  assert.equal(payload.content, "<@123456789> approved this loa request.");
  assert.deepEqual(payload.allowed_mentions, { parse: ["users"] });
});

test("LOA end reminders tag only configured notification roles", () => {
  const loa = {
    id: "request-3",
    request_type: "loa",
    applicant_name: "Morgan Hayes",
    start_date: "2026-12-01",
    end_date: "2027-01-15",
  };
  const roleIds = ["123456789012345678"];
  const payload = buildLoaWebhookPayload(loa, "ending_tomorrow", "https://roster.example", roleIds);
  assert.equal(payload.embeds[0].title, "LOA ENDS TOMORROW");
  assert.equal(payload.content, "<@&123456789012345678> This LOA ends tomorrow.");
  assert.deepEqual(payload.allowed_mentions, { roles: roleIds });

  const ended = buildLoaWebhookPayload(loa, "ended", "https://roster.example", roleIds);
  assert.equal(ended.embeds[0].title, "LOA ENDED");
  assert.equal(ended.content, "<@&123456789012345678> This LOA has ended.");
  assert.deepEqual(ended.allowed_mentions, { roles: roleIds });
});

test("LOA extension webhook reports the new and previous end dates", () => {
  const payload = buildLoaWebhookPayload({
    id: "request-2",
    request_type: "loa",
    start_date: "2026-12-01",
    end_date: "2027-01-15",
    previous_end_date: "2027-01-01",
  }, "extended", "https://roster.example");
  const fields = payload.embeds[0].fields;
  assert.ok(fields.some((field) => field.name === "To" && field.value === "2027-01-15"));
  assert.ok(fields.some((field) => field.name === "Previous end date" && field.value === "2027-01-01"));
});

test("LOA extension requests notify the team and include the approving reviewer", () => {
  const request = {
    id: "request-3",
    request_type: "loa",
    applicant_name: "Roster User",
    discord_id: "applicant-id",
    start_date: "2026-12-01",
    end_date: "2027-01-15",
    extension_status: "pending",
    extension_requested_end_date: "2027-01-22",
    extension_reason: "I need more time to recover.",
    extension_requested_by_name: "Roster User",
    extension_decision_note: "Approved by the team.",
  };
  const roles = ["123456789012345678"];
  const submitted = buildLoaWebhookPayload(request, "extension_requested", "https://roster.example", roles);
  assert.equal(submitted.embeds[0].title, "LOA EXTENSION REQUESTED");
  assert.equal(submitted.embeds[0].url, "https://roster.example/requests?request=request-3");
  assert.ok(submitted.embeds[0].fields.some((field) => (
    field.name === "Current end date" && field.value === "2027-01-15"
  )));
  assert.ok(submitted.embeds[0].fields.some((field) => (
    field.name === "Requested end date" && field.value === "2027-01-22"
  )));
  assert.ok(submitted.embeds[0].fields.some((field) => (
    field.name === "Extension reason" && field.value === "I need more time to recover."
  )));
  assert.ok(submitted.content.includes("<@&123456789012345678>"));
  assert.deepEqual(submitted.allowed_mentions, { roles });

  const approved = buildLoaWebhookPayload({
    ...request,
    end_date: "2027-01-22",
    previous_end_date: "2027-01-15",
    extension_reviewer_name: "Roster Manager",
    extension_reviewer_discord_id: "manager-id",
  }, "extension_approved", "https://roster.example", roles);
  assert.equal(approved.embeds[0].title, "LOA EXTENSION APPROVED");
  assert.ok(approved.embeds[0].fields.some((field) => (
    field.name === "Approved By" && field.value === "Roster Manager (<@manager-id>)"
  )));
  assert.equal(approved.content, "<@manager-id> approved this LOA extension request.");
  assert.deepEqual(approved.allowed_mentions, { parse: ["users"] });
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

test("does not expose Supabase configuration or SDK assets to the browser", async (t) => {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));

  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  for (const path of ["/config.js", "/api/config", "/supabase.js"]) {
    const response = await fetch(`${baseUrl}${path}`);
    assert.equal(response.status, 404, `${path} should not be exposed`);
  }
  for (const pagePath of ["/", "/access", "/loa", "/requests", "/radio"]) {
    const page = await fetch(`${baseUrl}${pagePath}`);
    assert.equal(page.status, 200);
    assert.doesNotMatch(await page.text(), /config\.js|supabase\.js/, `${pagePath} should not load browser auth assets`);
  }
  for (const [legacyPath, cleanPath] of [
    ["/radio.html", "/radio"],
    ["/loa.html", "/loa"],
    ["/requests.html?request=example", "/requests?request=example"],
    ["/access.html", "/access"],
    ["/index.html", "/"],
  ]) {
    const redirect = await fetch(`${baseUrl}${legacyPath}`, { redirect: "manual" });
    assert.equal(redirect.status, 308, `${legacyPath} should redirect`);
    assert.equal(redirect.headers.get("location"), cleanPath);
  }
  const profileScript = await fetch(`${baseUrl}/nav-profile.js?v=1`);
  assert.equal(profileScript.status, 200);
  assert.match(profileScript.headers.get("content-type") || "", /javascript/);
});
