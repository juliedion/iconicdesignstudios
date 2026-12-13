"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const drafts = require("./studio/policy-drafts");
const policies = require("./studio/policies");
const { createServer } = require("./server");

function memoryRepo() {
  const settings = new Map();
  const approvals = [];
  return { approvals, getSetting: async (k, f) => (settings.has(k) ? settings.get(k) : f), setSetting: async (k, v) => { settings.set(k, v); }, logApproval: async (...args) => { approvals.push(args); } };
}

function adminMock(scopes) {
  const sent = [];
  const fetchImpl = async (url, init = {}) => {
    if (String(url).endsWith("/admin/oauth/access_token")) return Response.json({ access_token: "shpat_t", scope: scopes.join(","), expires_in: 86399 });
    const { query, variables } = JSON.parse(init.body);
    if (/currentAppInstallation/.test(query)) return Response.json({ data: { shop: { myshopifyDomain: "pol-test.myshopify.com" }, currentAppInstallation: { app: { title: "Iconic Studio" }, accessScopes: scopes.map((handle) => ({ handle })) } } });
    if (/shopPolicies/.test(query)) return Response.json({ data: { shop: { shopPolicies: [{ id: "1", type: "PRIVACY_POLICY", title: "Privacy policy", body: "<p>Auto</p>", url: "https://x/policies/privacy-policy", updatedAt: "2026-12-01T00:00:00Z" }] } } });
    if (/shopPolicyUpdate/.test(query)) { sent.push(variables.policy); return Response.json({ data: { shopPolicyUpdate: { shopPolicy: { id: "2", type: variables.policy.type, title: "x", url: "https://x/policies/refund-policy" }, userErrors: [] } } }); }
    throw new Error(`unexpected ${query.slice(0, 50)}`);
  };
  return { fetchImpl, sent };
}

const env = { SHOPIFY_STORE_DOMAIN: "pol-test.myshopify.com", SHOPIFY_ADMIN_CLIENT_ID: "c", SHOPIFY_ADMIN_CLIENT_SECRET: "s" };
const ALL = ["write_products", "read_legal_policies", "write_legal_policies"];

test("drafts follow the business rules and never invent business details", () => {
  const refund = drafts.DRAFTS.REFUND_POLICY.body;
  assert.match(refund, /final sale/);
  assert.match(refund, /within 30 days of delivery/);
  assert.match(refund, /you're responsible for the cost of return shipping/);
  assert.match(refund, /replacement or issue a refund/);
  const shipping = drafts.DRAFTS.SHIPPING_POLICY.body;
  assert.match(shipping, /Up to 6 miles: \$5/);
  assert.match(shipping, /6 to 15 miles: \$20/);
  assert.match(shipping, /Minimum order of \$20/);
  assert.match(shipping, /Print-on-demand products aren't eligible for local delivery/);
  for (const draft of Object.values(drafts.DRAFTS)) {
    assert.doesNotMatch(draft.body, /\b\d+\s*(?:-|–|to)?\s*\d*\s*business days\b/i, "no invented delivery timelines");
    assert.match(draft.body + drafts.SUPPORT_EMAIL, /julie@iconicdesignstudios\.com/);
  }
  // Business details are optional sections: blank details drop out instead of blocking the policy.
  const blank = drafts.fill(drafts.DRAFTS.TERMS_OF_SERVICE.body, {});
  assert.deepEqual(drafts.placeholders(blank), []);
  assert.match(blank, /operated by Iconic Design Studios \("we"/);
  assert.doesNotMatch(blank, /Governing law/);
  const contactBlank = drafts.fill(drafts.DRAFTS.CONTACT_INFORMATION.body, {});
  assert.doesNotMatch(contactBlank, /Mailing address|Legal business name/);
  const filled = drafts.fill(drafts.DRAFTS.TERMS_OF_SERVICE.body, { LEGAL_BUSINESS_NAME: "Example LLC", GOVERNING_STATE: "New York" });
  assert.match(filled, /Example LLC, doing business as Iconic Design Studios/);
  assert.match(filled, /laws of the State of New York/);
  assert.equal(drafts.fill("{{LEGAL_BUSINESS_NAME}}", { LEGAL_BUSINESS_NAME: "A & <B>" }), "A &amp; &lt;B&gt;");
  assert.match(drafts.DRAFTS.REFUND_POLICY.body, /may be canceled before production begins, subject to applicable consumer protection laws/);
});

test("privacy additions state only verified facts and make no data-sale claims", () => {
  const text = drafts.PRIVACY_ADDITIONS.body;
  for (const fact of [/Vercel/, /Google Fonts/, /session storage/, /Shopify's secure checkout/, /production partner/, /julie@iconicdesignstudios\.com/]) assert.match(text, fact);
  assert.doesNotMatch(text, /\b(sell|sale|sold)\b/i);
  // The storefront really loads no analytics or advertising scripts (the additions say so).
  const fs = require("node:fs");
  for (const file of ["public/index.html", "public/policy.html", "public/app.js"]) assert.doesNotMatch(fs.readFileSync(`${__dirname}/${file}`, "utf8"), /gtag|googletagmanager|fbq\(|analytics\.js|pixel/i, file);
  assert.ok(drafts.PRIVACY_GAPS.some((gap) => /can't verify/.test(gap)));
});

test("a policy goes draft → approved → sent, and only approved text is ever sent", async () => {
  const repo = memoryRepo();
  const ok = adminMock(ALL);
  await assert.rejects(policies.applyPolicy(env, ok.fetchImpl, repo, { type: "REFUND_POLICY" }), /Confirm/);
  await assert.rejects(policies.applyPolicy(env, ok.fetchImpl, repo, { type: "REFUND_POLICY", confirm: true }), /Approve this policy/);
  await assert.rejects(policies.applyPolicy(env, ok.fetchImpl, repo, { type: "PRIVACY_POLICY", confirm: true }), /Unknown policy type/, "the privacy policy is never sent");
  await assert.rejects(policies.applyPolicy(env, ok.fetchImpl, repo, { type: "PRIVACY_ADDITIONS", confirm: true }), /Unknown policy type/, "the additions are pasted by hand");
  // Save an edit (scripts stripped), approve it, then edit again: approval is withdrawn.
  await policies.saveDraft(repo, "REFUND_POLICY", `${drafts.DRAFTS.REFUND_POLICY.body}<script>alert(1)</script><a onclick="x()">y</a>`);
  let state = await policies.setApproval(repo, "REFUND_POLICY", true);
  assert.equal(state.status, "approved");
  await policies.saveDraft(repo, "REFUND_POLICY", `${drafts.DRAFTS.REFUND_POLICY.body}<p>changed</p>`);
  await assert.rejects(policies.applyPolicy(env, ok.fetchImpl, repo, { type: "REFUND_POLICY", confirm: true }), /Approve this policy/);
  await policies.setApproval(repo, "REFUND_POLICY", true);
  await assert.rejects(policies.applyPolicy(env, adminMock(["write_products"]).fetchImpl, repo, { type: "REFUND_POLICY", confirm: true }), /write_legal_policies/);
  await policies.applyPolicy(env, ok.fetchImpl, repo, { type: "REFUND_POLICY", confirm: true });
  assert.equal(ok.sent.length, 1);
  assert.match(ok.sent[0].body, /<p>changed<\/p>$/);
  assert.doesNotMatch(ok.sent[0].body, /<script|onclick/);
  // Resetting returns to the template and clears approval.
  await policies.resetDraft(repo, "REFUND_POLICY");
  await assert.rejects(policies.applyPolicy(env, ok.fetchImpl, repo, { type: "REFUND_POLICY", confirm: true }), /Approve this policy/);
});

test("drafts can be saved and approved with no business details and no Shopify policy permissions", async () => {
  const repo = memoryRepo();
  const o = await policies.overview(env, adminMock(["write_products"]).fetchImpl, repo);
  assert.deepEqual(o.missingPermissions, ["read_legal_policies", "write_legal_policies"]);
  assert.ok(o.policies.every((p) => p.status === "draft" && p.placeholders.length === 0));
  const state = await policies.setApproval(repo, "TERMS_OF_SERVICE", true);
  assert.equal(state.status, "approved");
  const additions = await policies.setApproval(repo, "PRIVACY_ADDITIONS", true);
  assert.equal(additions.status, "approved");
});

test("overview fills saved details and shows live status", async () => {
  const repo = memoryRepo();
  await policies.saveDetails(repo, { LEGAL_BUSINESS_NAME: "Example LLC", GOVERNING_STATE: "New York", IGNORED: "x" });
  const o = await policies.overview(env, adminMock(ALL).fetchImpl, repo);
  const terms = o.policies.find((p) => p.type === "TERMS_OF_SERVICE");
  assert.match(terms.draft, /Example LLC/);
  assert.equal(terms.status, "draft");
  assert.equal(o.privacy.exists, true);
  assert.equal(o.privacy.additions.status, "draft");
  assert.ok(o.privacy.gaps.some((gap) => /Yoycol/.test(gap)));
  assert.deepEqual(o.missingPermissions, []);
});

test("storefront serves policy pages and Shopify's policy text with scripts removed", async (context) => {
  const fetchImpl = async () => Response.json({ data: { shop: {
    refundPolicy: { title: "Refund policy", handle: "refund-policy", body: "<p>Returns</p><script>bad()</script><img src=x onerror=\"bad()\">" },
    shippingPolicy: { title: "Shipping policy", handle: "shipping-policy", body: "<p>Ships</p>" },
    privacyPolicy: null, termsOfService: { title: "Terms", handle: "terms-of-service", body: "" }
  } } });
  const server = createServer({ env: { SHOPIFY_STORE_DOMAIN: "pol-test.myshopify.com", SHOPIFY_STOREFRONT_PRIVATE_TOKEN: "t" }, fetchImpl });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const { policies: list } = await (await fetch(`${origin}/api/policies`)).json();
  assert.deepEqual(list.map((p) => p.handle), ["shipping-policy", "refund-policy"], "empty and missing policies are left out");
  assert.doesNotMatch(list[1].body, /script|onerror/);
  const page = await fetch(`${origin}/policies/refund-policy`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /policy-body/);
  const home = await (await fetch(`${origin}/`)).text();
  assert.match(home, /href="\/policies\/refund-policy"/);
});
