import { test } from "node:test";
import assert from "node:assert/strict";
import { NAV_ITEMS, visibleNav } from "../src/lib/nav";

const business = (isAdmin: boolean) => visibleNav(NAV_ITEMS, isAdmin).find((i) => i.href.startsWith("/business"))!;

test("the admin sees one Business menu with Organizations, Websites, Agents, WhatsApp and Opportunities under it", () => {
  const b = business(true);
  assert.equal(b.label, "Business");
  assert.deepEqual(b.children?.map((c) => c.href), ["/business/organizations", "/business/websites", "/business/agents", "/business/automations", "/business/opportunities"]);
});

test("the demo account sees only Business Opportunities, never the organization pages", () => {
  const b = business(false);
  assert.equal(b.label, "Business Opportunities");
  assert.equal(b.href, "/business/opportunities");
  assert.equal(b.children, undefined);
  assert.ok(!JSON.stringify(visibleNav(NAV_ITEMS, false)).includes("organizations"));
});
