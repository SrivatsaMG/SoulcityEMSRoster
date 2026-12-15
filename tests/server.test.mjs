import test from "node:test";
import assert from "node:assert/strict";
import { memberHasAdminRole, validateMember } from "../server.mjs";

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
