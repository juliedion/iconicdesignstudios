"use strict";

// Shopify connection diagnostics for Studio Settings. Read-only: it checks the connection, compares the
// permissions granted to the app installation with those on a freshly issued token, and tests location access.
// It never returns credentials or tokens, and never changes anything in Shopify.

const shopify = require("./shopify-admin");

const LAST_CHECK_KEY = "shopify_last_connection_check";

// What each permission is used for in the Studio. Read access is implied by the matching write access.
const PERMISSIONS = [
  { scope: "read_products", purpose: "Read Studio drafts" },
  { scope: "write_products", purpose: "Create and update drafts" },
  { scope: "write_files", purpose: "Upload product images" },
  { scope: "read_shipping", purpose: "Read shipping profiles (audit)" },
  { scope: "write_shipping", purpose: "Create the free-shipping profile (only when you approve)" },
  { scope: "read_inventory", purpose: "Check where products are stocked" },
  { scope: "write_inventory", purpose: "Stock products at their provider's location (bulk changes only when you approve)" },
  { scope: "read_locations", purpose: "Read location names (read_markets_home also works)" },
  { scope: "read_publications", purpose: "Check which sales channels products are on" },
  { scope: "read_legal_policies", purpose: "Read your store policies" },
  { scope: "write_legal_policies", purpose: "Update store policies (one at a time, only when you approve)" },
  { scope: "read_orders", purpose: "Personalization: check orders carry a valid personalization and price (read only)" },
  { scope: "write_draft_orders", purpose: "Quotes: create a draft order for a custom quote (never sent automatically)" }
];

async function diagnostics(env, fetchImpl, repo, { refresh = false } = {}) {
  const config = shopify.adminConfig(env);
  const lastSuccess = await repo.getSetting(LAST_CHECK_KEY, null);
  const base = { configured: config.configured, configuredStore: config.domain || null, apiVersion: config.apiVersion, lastSuccess };
  if (!config.configured) {
    return { ...base, connected: false, status: "not_configured", error: "Shopify Admin access isn't set up: SHOPIFY_STORE_DOMAIN, SHOPIFY_ADMIN_CLIENT_ID and SHOPIFY_ADMIN_CLIENT_SECRET are needed in Vercel." };
  }
  if (refresh) shopify.clearToken(env);
  const started = Date.now();
  let check;
  try {
    check = await shopify.connectionCheck(env, fetchImpl);
  } catch (error) {
    return { ...base, connected: false, status: "error", checkedAt: new Date().toISOString(), error: error.message };
  }
  const latencyMs = Date.now() - started;
  const installed = check.grantedScopes || [];
  const token = check.tokenScopes || [];
  const has = (scope) => shopify.hasScope(installed, scope);
  let locationTest;
  try {
    await shopify.graphql(env, fetchImpl, "query { locations(first: 1) { nodes { name } } }");
    locationTest = { ok: true, message: "Shopify allowed a test read of your locations." };
  } catch (error) {
    locationTest = { ok: false, message: error.message };
  }
  const permissions = PERMISSIONS.map(({ scope, purpose }) => {
    let granted = has(scope);
    let note = null;
    if (scope === "read_locations" && !granted) {
      if (has("read_markets_home")) { granted = true; note = "via read_markets_home"; }
      else if (locationTest.ok) { granted = true; note = "location test passed"; }
    }
    return { scope, purpose, granted, onToken: token.length ? shopify.hasScope(token, scope) : null, note };
  });
  const missing = permissions.filter((p) => !p.granted).map((p) => p.scope);
  // The request was sent to the configured domain, so whichever store answered IS the configured store.
  // A different myshopifyDomain just means the configured domain is an alias of the store's permanent one.
  const store = check.shop?.myshopifyDomain || null;
  const storeMatches = Boolean(store);
  const configuredIsAlias = Boolean(store) && store !== config.domain;
  const checkedAt = new Date().toISOString();
  const result = {
    ...base,
    connected: true,
    status: !storeMatches ? "store_unknown" : missing.length ? "missing_permissions" : "ok",
    checkedAt, latencyMs, refreshed: refresh,
    store, storeName: check.shop?.name || null, storeId: check.shop?.id || null, storeMatches, configuredIsAlias, plan: check.shop?.plan?.displayName || null,
    app: check.app, appHandle: check.appHandle || null, embedded: check.embedded,
    installationScopes: installed, tokenScopes: token,
    // Differences ignore write_X standing in for read_X (Shopify tokens list only the write scope).
    onlyInstalled: token.length ? shopify.scopesNotCoveredBy(installed, token) : [],
    onlyInToken: shopify.scopesNotCoveredBy(token, installed),
    permissions, missing, locationTest
  };
  const success = { at: checkedAt, store, app: check.app };
  await repo.setSetting(LAST_CHECK_KEY, success);
  result.lastSuccess = success;
  return result;
}

module.exports = { diagnostics, PERMISSIONS, LAST_CHECK_KEY };
