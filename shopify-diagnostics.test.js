"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { diagnostics } = require("./studio/shopify-diagnostics");

function memoryRepo() {
  const settings = new Map();
  return { getSetting: async (key, fallback) => (settings.has(key) ? settings.get(key) : fallback), setSetting: async (key, value) => { settings.set(key, value); } };
}

function mock({ installed, token = installed, locations = installed.includes("read_locations"), down = false }) {
  let issued = 0;
  const fetchImpl = async (url, init = {}) => {
    if (down) throw new Error("network down");
    if (String(url).endsWith("/admin/oauth/access_token")) {
      issued += 1;
      return Response.json({ access_token: `shpat_secret_${issued}`, scope: token.join(","), expires_in: 86399 });
    }
    const { query } = JSON.parse(init.body);
    if (/currentAppInstallation/.test(query)) return Response.json({ data: { shop: { name: "Iconic Design Studios", myshopifyDomain: "diag-test.myshopify.com", plan: { displayName: "Basic" } }, currentAppInstallation: { app: { id: "gid://shopify/App/1", handle: "iconic-studio", title: "Iconic Studio", embedded: false }, accessScopes: installed.map((handle) => ({ handle })) } } });
    if (/locations\(/.test(query)) return locations ? Response.json({ data: { locations: { nodes: [{ name: "Home" }] } } }) : Response.json({ errors: [{ message: "Access denied for locations field. Required access: `read_locations` access scope or `read_markets_home` access scope." }] });
    throw new Error("unexpected query");
  };
  return { fetchImpl, issued: () => issued };
}

const env = { SHOPIFY_STORE_DOMAIN: "diag-test.myshopify.com", SHOPIFY_ADMIN_CLIENT_ID: "client-id-value", SHOPIFY_ADMIN_CLIENT_SECRET: "shpss_client_secret_value" };
const ALL = ["write_products", "write_files", "write_shipping", "write_inventory", "read_locations", "read_publications", "write_legal_policies", "read_orders", "write_draft_orders"];

test("diagnostics report store, app, permissions and last success without exposing secrets", async () => {
  const repo = memoryRepo();
  const m = mock({ installed: ALL });
  const d = await diagnostics(env, m.fetchImpl, repo, { refresh: true });
  assert.equal(d.status, "ok");
  assert.equal(d.store, "diag-test.myshopify.com");
  assert.equal(d.app, "Iconic Studio");
  assert.deepEqual(d.missing, []);
  assert.deepEqual(d.tokenScopes, ALL);
  assert.ok(d.lastSuccess.at);
  const text = JSON.stringify(d);
  for (const secret of ["shpat_", "shpss_", "client-id-value"]) assert.equal(text.includes(secret), false, `${secret} must not appear`);
});

test("missing permissions are listed, and read_locations is satisfied by a passing location test", async () => {
  const repo = memoryRepo();
  const missing = await diagnostics(env, mock({ installed: ["write_products", "write_files", "write_shipping", "read_inventory"] }).fetchImpl, repo, { refresh: true });
  assert.equal(missing.status, "missing_permissions");
  assert.deepEqual(missing.missing, ["write_inventory", "read_locations", "read_publications", "read_legal_policies", "write_legal_policies", "read_orders", "write_draft_orders"]);
  assert.equal(missing.locationTest.ok, false);
  const probe = await diagnostics(env, mock({ installed: ["write_products", "write_files", "write_shipping", "write_inventory", "read_publications", "write_legal_policies", "read_orders", "write_draft_orders"], locations: true }).fetchImpl, repo, { refresh: true });
  assert.deepEqual(probe.missing, []);
  assert.equal(probe.permissions.find((p) => p.scope === "read_locations").note, "location test passed");
});

test("refresh always requests a new token; a failed check keeps the last success", async () => {
  const repo = memoryRepo();
  const m = mock({ installed: ALL });
  await diagnostics(env, m.fetchImpl, repo, { refresh: true });
  const first = (await repo.getSetting("shopify_last_connection_check")).at;
  await diagnostics(env, m.fetchImpl, repo, { refresh: true });
  assert.equal(m.issued(), 2);
  const failed = await diagnostics(env, mock({ installed: ALL, down: true }).fetchImpl, repo, { refresh: true });
  assert.equal(failed.connected, false);
  assert.equal(failed.status, "error");
  assert.ok(failed.lastSuccess.at >= first, "the last successful check is still reported");
});

test("diagnostics without credentials explain what's missing", async () => {
  const d = await diagnostics({}, async () => { throw new Error("should not call"); }, memoryRepo());
  assert.equal(d.status, "not_configured");
  assert.equal(d.connected, false);
});

test("the production case: alias domain, write scopes standing in for read scopes, read_locations not granted", async () => {
  const installed = ["read_files", "write_files", "read_products", "write_products", "read_shipping", "write_shipping", "read_inventory", "read_publications"];
  const token = ["write_files", "write_products", "write_shipping", "read_inventory", "read_publications"];
  let issued = 0;
  const fetchImpl = async (url, init = {}) => {
    if (String(url).endsWith("/admin/oauth/access_token")) { issued += 1; return Response.json({ access_token: "shpat_x", scope: token.join(","), expires_in: 86399 }); }
    const { query } = JSON.parse(init.body);
    if (/currentAppInstallation/.test(query)) return Response.json({ data: { shop: { id: "gid://shopify/Shop/101747523954", name: "Iconic Design Studios", myshopifyDomain: "606t75-cv.myshopify.com" }, currentAppInstallation: { app: { handle: "iconic-studio", title: "Iconic Studio" }, accessScopes: installed.map((handle) => ({ handle })) } } });
    if (/locations\(/.test(query)) return Response.json({ errors: [{ message: "Access denied for locations field." }] });
    throw new Error("unexpected query");
  };
  const aliasEnv = { SHOPIFY_STORE_DOMAIN: "iconicdesignstudios.myshopify.com", SHOPIFY_ADMIN_CLIENT_ID: "c", SHOPIFY_ADMIN_CLIENT_SECRET: "s" };
  const d = await diagnostics(aliasEnv, fetchImpl, memoryRepo(), { refresh: true });
  assert.equal(d.storeMatches, true);
  assert.equal(d.configuredIsAlias, true);
  assert.equal(d.storeId, "gid://shopify/Shop/101747523954");
  assert.equal(d.status, "missing_permissions");
  assert.deepEqual(d.missing, ["write_inventory", "read_locations", "read_legal_policies", "write_legal_policies", "read_orders", "write_draft_orders"]);
  assert.deepEqual(d.onlyInstalled, [], "read_files/read_products/read_shipping are covered by their write scopes");
  assert.deepEqual(d.onlyInToken, []);
  assert.equal(d.permissions.find((p) => p.scope === "read_products").onToken, true);
  // The cached token is kept between checks instead of being re-issued every time.
  const shopify = require("./studio/shopify-admin");
  await shopify.connectionCheck(aliasEnv, fetchImpl);
  await shopify.connectionCheck(aliasEnv, fetchImpl);
  assert.equal(issued, 1);
});
