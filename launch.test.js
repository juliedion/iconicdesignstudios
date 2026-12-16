"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const launch = require("./studio/launch");
const shopify = require("./studio/shopify-admin");

function memoryRepo(initial = {}) {
  const settings = new Map(Object.entries(initial));
  return { settings, getSetting: async (k, f) => (settings.has(k) ? settings.get(k) : f), setSetting: async (k, v) => { settings.set(k, v); }, logApproval: async () => {} };
}

function mock(installed, { active = 0, draft = 6, name = "Iconic Design Studios" } = {}) {
  const writes = [];
  const fetchImpl = async (url, init = {}) => {
    if (String(url).endsWith("/admin/oauth/access_token")) return Response.json({ access_token: "shpat_t", scope: installed.join(","), expires_in: 86399 });
    const { query, variables } = JSON.parse(init.body);
    if (/mutation/.test(query)) { writes.push(query); throw new Error("launch readiness must not write to Shopify"); }
    if (/currentAppInstallation/.test(query)) return Response.json({ data: { shop: { name, myshopifyDomain: "606t75-cv.myshopify.com" }, currentAppInstallation: { app: { title: "Iconic Studio" }, accessScopes: installed.map((handle) => ({ handle })) } } });
    if (/locations\(/.test(query)) return Response.json({ data: { locations: { nodes: [{ name: "Shop location" }] } } });
    if (/productsCount/.test(query)) return Response.json({ data: { active: { count: active }, draft: { count: draft } } });
    if (/shopPolicies/.test(query)) return Response.json({ data: { shop: { shopPolicies: [] } } });
    throw new Error(`unexpected ${query.slice(0, 40)} ${JSON.stringify(variables || {})}`);
  };
  return { fetchImpl, writes };
}

const env = { SHOPIFY_STORE_DOMAIN: "iconicdesignstudios.myshopify.com", SHOPIFY_ADMIN_CLIENT_ID: "c", SHOPIFY_ADMIN_CLIENT_SECRET: "s" };
const ALL = ["write_products", "write_files", "write_shipping", "write_inventory", "read_locations", "read_publications", "write_legal_policies", "read_orders", "write_draft_orders"];

test("readiness groups tasks by status, links to the exact Shopify settings, and never writes", async (t) => {
  shopify.clearToken(env);
  const m = mock(ALL);
  const r = await launch.readiness(env, m.fetchImpl, memoryRepo());
  assert.deepEqual(m.writes, []);
  assert.equal(r.admin, "https://admin.shopify.com/store/606t75-cv");
  const byId = Object.fromEntries(r.tasks.map((task) => [task.id, task]));
  assert.equal(byId["app-permissions"].status, "completed", "write_inventory etc. already granted: nothing requested again");
  assert.equal(byId["store-name"].status, "completed");
  assert.equal(byId["payments"].status, "blocked");
  assert.equal(byId["payments"].link.href, "https://admin.shopify.com/store/606t75-cv/settings/payments");
  for (const id of ["ein", "extra-carriers"]) assert.equal(byId[id].status, "deferred", id);
  for (const id of ["business-registration", "sales-tax", "payments", "test-order", "products-published", "checkout-settings", "policy-refund_policy", "privacy-policy", "privacy-additions", "catalog-pricing", "catalog-drafts"]) assert.equal(byId[id].blocker, true, id);
  for (const id of ["catalog-products", "checkout-branding", "email-templates", "local-delivery", "in-house-rates", "return-rules", "app-permissions", "ein"]) assert.equal(byId[id].blocker, false, id);
  assert.match(byId["catalog-products"].title, /25 products minimum, 50–100 target/);
  assert.equal(byId["privacy-policy"].status, "pending");
  assert.equal(byId["sales-tax"].status, "pending", "tax registration is a launch blocker, not deferred");
  assert.equal(byId["app-permissions"].status, "completed");
  assert.ok(r.blockersLeft.every((b) => byId[b.id].blocker && byId[b.id].status !== "completed"));
  for (const id of ["business-registration", "payments", "products-published", "sales-tax", "test-order", "privacy-policy"]) assert.ok(r.blockersLeft.some((b) => b.id === id), id);
  assert.equal(byId["catalog-products"].detail, "Catalog counts unavailable.");
  assert.equal(byId["yoycol-location"].status, "pending");
  assert.equal(byId["free-shipping-profile"].status, "blocked");
  assert.equal(byId["products-published"].status, "pending");
  assert.match(byId["products-published"].detail, /never publishes/);
  assert.equal(byId["policy-refund_policy"].status, "pending");
  const total = Object.values(r.counts).reduce((a, b) => a + b, 0);
  assert.equal(total, r.tasks.length);
});

test("only the permissions Shopify hasn't granted are requested", async () => {
  shopify.clearToken(env);
  const r = await launch.readiness(env, mock(ALL.filter((s) => s !== "write_legal_policies")).fetchImpl, memoryRepo());
  const task = r.tasks.find((t) => t.id === "app-permissions");
  assert.equal(task.status, "pending");
  assert.match(task.detail, /read_legal_policies, write_legal_policies/);
  assert.doesNotMatch(task.detail, /write_inventory/);
  assert.equal(task.link.href, "https://dev.shopify.com/dashboard");
});

test("saved settings mark tasks complete, and manual check-offs are limited to manual tasks", async () => {
  shopify.clearToken(env);
  const repo = memoryRepo({
    fulfillment_locations: { routes: { yoycol: { locationId: "gid://shopify/Location/9", locationName: "Yoycol — Print on Demand", profileId: "gid://shopify/DeliveryProfile/3", profileName: "Free" } }, suppliers: {} },
    local_delivery: { enabled: true, mode: "radius", homeState: "NY", zones: [{ name: "Zone 1", upToMiles: 6, fee: 5, minOrder: 20 }, { name: "Zone 2", upToMiles: 15, fee: 20, minOrder: 20 }] }
  });
  await launch.setManual(repo, "payments", "completed");
  await assert.rejects(launch.setManual(repo, "store-name", "completed"), /automatically/);
  await assert.rejects(launch.setManual(repo, "payments", "done"), /Unknown status/);
  await assert.rejects(launch.setManual(repo, "sales-tax", "deferred"), /launch blocker/);
  await assert.rejects(launch.setManual(repo, "nope", "deferred"), /Unknown task/);
  // Nonessential tasks can be deferred, automatic ones included; policy drafts stay available.
  await assert.rejects(launch.setManual(repo, "policy-refund_policy", "deferred"), /launch blocker/);
  await assert.rejects(launch.setManual(repo, "catalog-drafts", "deferred"), /launch blocker/);
  await launch.setManual(repo, "storefront-policies", "deferred");
  await launch.setManual(repo, "checkout-branding", "deferred");
  const r = await launch.readiness(env, mock(ALL).fetchImpl, repo);
  const byId = Object.fromEntries(r.tasks.map((task) => [task.id, task]));
  assert.equal(byId["yoycol-location"].status, "completed");
  assert.equal(byId["free-shipping-profile"].status, "completed");
  assert.equal(byId["payments"].status, "completed");
  assert.equal(byId["test-order"].status, "pending", "unblocked once payments are done");
  assert.equal(byId["storefront-policies"].status, "deferred");
  assert.equal(byId["storefront-policies"].deferredByYou, true);
  assert.equal(byId["checkout-branding"].status, "deferred");
  assert.equal(byId["yoycol-location"].status, "completed", "a completed task is never shown as deferred");
  await launch.setManual(repo, "storefront-policies", null);
  const again = await launch.readiness(env, mock(ALL).fetchImpl, repo);
  assert.equal(again.tasks.find((t) => t.id === "storefront-policies").status, "pending");
  assert.equal(byId["local-delivery"].status, "completed");
  assert.match(byId["local-delivery"].detail, /Up to 6 mi \$5 \(min \$20\), 6–15 mi \$20 \(min \$20\)/);
});

test("policies live on the storefront count as done even when the Admin app can't read legal policies", async () => {
  shopify.clearToken(env);
  const storefrontEnv = { ...env, SHOPIFY_STOREFRONT_PRIVATE_TOKEN: "sf_private" };
  const repo = memoryRepo();
  const policies = require("./studio/policies");
  await policies.saveDraft(repo, "REFUND_POLICY", "Made-to-order items are final sale. Damaged items are covered.");
  await policies.setApproval(repo, "REFUND_POLICY", true);
  const base = mock(ALL.filter((s) => s !== "write_legal_policies"));
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    if (/\/api\/\d{4}-\d{2}\/graphql\.json$/.test(String(url)) && !/\/admin\//.test(String(url))) {
      seen.push(init.headers["Shopify-Storefront-Private-Token"]);
      assert.doesNotMatch(JSON.parse(init.body).query, /mutation|body/, "reads only which policies exist");
      return Response.json({ data: { shop: { privacyPolicy: { id: "p" }, refundPolicy: { id: "r" }, shippingPolicy: null, termsOfService: null } } });
    }
    return base.fetchImpl(url, init);
  };
  const r = await launch.readiness(storefrontEnv, fetchImpl, repo);
  const byId = Object.fromEntries(r.tasks.map((t) => [t.id, t]));
  assert.deepEqual(seen, ["sf_private"]);
  assert.equal(byId["policy-refund_policy"].status, "completed", "approved and live");
  assert.equal(byId["privacy-policy"].status, "completed");
  assert.equal(byId["storefront-policies"].status, "completed");
  assert.notEqual(byId["policy-shipping_policy"].status, "completed", "not live, not approved");
  assert.equal(base.writes.length, 0);

  // No storefront token: nothing changes (the Admin read stays the source).
  shopify.clearToken(env);
  const plain = await launch.readiness(env, mock(ALL.filter((s) => s !== "write_legal_policies")).fetchImpl, repo);
  assert.equal(plain.tasks.find((t) => t.id === "policy-refund_policy").status, "blocked");
});
