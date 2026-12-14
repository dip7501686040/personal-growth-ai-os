import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveRole } from "../src/lib/roles";

test("admin wins over everything", () => {
  assert.equal(resolveRole({ isAdmin: true, isDemo: false, hasOrganizations: true }), "admin");
  assert.equal(resolveRole({ isAdmin: true, isDemo: true, hasOrganizations: false }), "admin");
});

test("the demo account is never an organization user and never an admin", () => {
  assert.equal(resolveRole({ isAdmin: false, isDemo: true, hasOrganizations: false }), "demo");
  assert.equal(resolveRole({ isAdmin: false, isDemo: true, hasOrganizations: true }), "demo");
});

test("a member of an organization is an organization user; anyone else has no access", () => {
  assert.equal(resolveRole({ isAdmin: false, isDemo: false, hasOrganizations: true }), "organization");
  assert.equal(resolveRole({ isAdmin: false, isDemo: false, hasOrganizations: false }), "none");
});
