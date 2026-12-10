import assert from "node:assert/strict";
import { test } from "node:test";
import { safeNextPath } from "../src/lib/auth-redirect.ts";
import { fileResponseHeaders } from "../src/lib/http/file-response.ts";
import { GITHUB_REPO_RE } from "../src/tool-calling/connectors/github/repo-name.ts";

test("safeNextPath keeps same-app paths", () => {
  assert.equal(safeNextPath("/skills"), "/skills");
  assert.equal(safeNextPath("/projects/abc?tab=x#y"), "/projects/abc?tab=x#y");
  assert.equal(safeNextPath(null), "/dashboard");
});

test("safeNextPath rejects open-redirect payloads", () => {
  for (const bad of [
    "@evil.com",
    "//evil.com",
    "/\\evil.com",
    "https://evil.com",
    "javascript:alert(1)",
    "evil.com",
    "",
  ]) {
    assert.equal(safeNextPath(bad), "/dashboard", bad);
  }
});

test("HTML/SVG are sandboxed, PDFs are not, filename is escaped", () => {
  const html = fileResponseHeaders({ filename: "resume.html", contentType: "text/html", inline: true });
  assert.equal(html["Content-Security-Policy"], "sandbox");
  assert.equal(html["X-Content-Type-Options"], "nosniff");
  const svg = fileResponseHeaders({ filename: "a.SVG", contentType: "image/svg+xml", inline: true });
  assert.equal(svg["Content-Security-Policy"], "sandbox");
  const pdf = fileResponseHeaders({ filename: "cv.pdf", contentType: "application/pdf", inline: true });
  assert.equal(pdf["Content-Security-Policy"], undefined);
  const evil = fileResponseHeaders({ filename: 'x".html;\r\nSet-Cookie: a=b', contentType: "text/html", inline: false });
  assert.ok(!/[\r\n]/.test(evil["Content-Disposition"]));
  assert.ok(!evil["Content-Disposition"].includes('x"'));
});

test("GitHub repo regex blocks path traversal", () => {
  assert.ok(GITHUB_REPO_RE.test("vercel/next.js"));
  assert.ok(GITHUB_REPO_RE.test("my-org/some_repo.v2"));
  for (const bad of ["../x", "a/..", "a/.", "../..", "a/b/c", "a", "/a/b", "a/b?x=1"]) {
    assert.ok(!GITHUB_REPO_RE.test(bad), bad);
  }
});
