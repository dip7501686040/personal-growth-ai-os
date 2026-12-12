import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveRole } from "../src/lib/roles";

test("admin wins over everything", () => {
  assert.equal(resolveRole({ isAdmin: true, isDemo: false, hasShops: true }), "admin");
  assert.equal(resolveRole({ isAdmin: true, isDemo: true, hasShops: false }), "admin");
});

test("the demo account is never a shop user and never an admin", () => {
  assert.equal(resolveRole({ isAdmin: false, isDemo: true, hasShops: false }), "demo");
  assert.equal(resolveRole({ isAdmin: false, isDemo: true, hasShops: true }), "demo");
});

test("a member of a shop is a shop user; anyone else has no access", () => {
  assert.equal(resolveRole({ isAdmin: false, isDemo: false, hasShops: true }), "shop");
  assert.equal(resolveRole({ isAdmin: false, isDemo: false, hasShops: false }), "none");
});
