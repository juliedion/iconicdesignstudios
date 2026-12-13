"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fulfillment = require("./studio/fulfillment");

function shopifyMock({ scopes, products, failProduct = null, tokenScopes = scopes, locationsAllowed = scopes.includes("read_locations") || scopes.includes("read_markets_home") }) {
  const queries = [];
  let issued = 0;
  const fetchImpl = async (url, init = {}) => {
    if (String(url).endsWith("/admin/oauth/access_token")) {
      issued += 1;
      return Response.json({ access_token: `shpat_${issued}`, scope: tokenScopes.join(","), expires_in: 86399 });
    }
    const { query, variables } = JSON.parse(init.body);
    queries.push(query);
    if (/currentAppInstallation/.test(query)) return Response.json({ data: { shop: { name: "T", myshopifyDomain: "audit-test.myshopify.com" }, currentAppInstallation: { app: { id: "gid://shopify/App/1", handle: "iconic-studio", title: "Iconic Studio", embedded: false }, accessScopes: scopes.map((handle) => ({ handle })) } } });
    if (/deliveryProfiles/.test(query)) return Response.json({ data: { deliveryProfiles: { nodes: [{ id: "gid://shopify/DeliveryProfile/1", name: "General profile", default: true, activeMethodDefinitionsCount: 2, zoneCountryCount: 1, productVariantsCount: { count: 40 } }] } } });
    if (/locations\(/.test(query)) {
      if (!locationsAllowed) return Response.json({ errors: [{ message: "Access denied for locations field. Required access: `read_locations` access scope or `read_markets_home` access scope." }] });
      return Response.json({ data: { locations: { nodes: [{ id: "gid://shopify/Location/1", name: "Home studio", isActive: true, isFulfillmentService: false, fulfillmentService: null }] } } });
    }
    if (/inventoryLevels/.test(query)) {
      if (!locationsAllowed) return Response.json({ errors: [{ message: "Access denied for name field. Required access: `read_locations` access scope or `read_markets_home` access scope." }] });
      return Response.json({ data: { product: { variants: { nodes: [{ inventoryItem: { inventoryLevels: { nodes: [{ location: { name: "Home studio", isFulfillmentService: false, fulfillmentService: null } }] } } }] } } } });
    }
    if (/metafield\(/.test(query)) {
      if (variables.id === failProduct) return Response.json({ errors: [{ message: "Throttled" }] });
      return Response.json({ data: { product: products[variables.id] || null } });
    }
    throw new Error(`Unexpected query ${query.slice(0, 80)}`);
  };
  return { fetchImpl, queries, issued: () => issued };
}

const env = { SHOPIFY_STORE_DOMAIN: "audit-test.myshopify.com", SHOPIFY_ADMIN_CLIENT_ID: "c", SHOPIFY_ADMIN_CLIENT_SECRET: "s" };
const studio = [
  { code: "ICP-000001", supplier_id: "yoycol", productGid: "gid://shopify/Product/1" },
  { code: "ICP-000002", supplier_id: "yoycol", productGid: "gid://shopify/Product/2" },
  { code: "ICP-000003", supplier_id: "yoycol", productGid: "gid://shopify/Product/3" }
];
const shopifyProducts = {
  "gid://shopify/Product/1": { id: "gid://shopify/Product/1", title: "Tumbler", status: "DRAFT", metafield: { value: "yoycol" } },
  "gid://shopify/Product/2": { id: "gid://shopify/Product/2", title: "Tote", status: "DRAFT", metafield: null }
};

test("audit without read_locations still reads status and route tags, and reports stock as not checked", async () => {
  const mock = shopifyMock({ scopes: ["write_products", "write_files", "write_shipping", "read_inventory"], products: shopifyProducts, failProduct: "gid://shopify/Product/3" });
  const result = await fulfillment.audit(env, mock.fetchImpl, studio);
  assert.ok(result.scopes.missing.includes("read_locations"));
  assert.deepEqual(result.scopes.token, ["write_products", "write_files", "write_shipping", "read_inventory"]);
  assert.equal(result.locations, null);
  const [one, two, three] = result.products;
  assert.equal(one.tag, "tagged");
  assert.equal(one.status, "DRAFT");
  assert.equal(one.ok, true);
  assert.match(one.locationsError, /read_locations/);
  assert.equal(two.tag, "missing", "a readable product with no tag is reported as missing");
  assert.equal(three.tag, "unknown", "a failed query is reported as unknown, not missing");
  assert.match(three.error, /Throttled/);
  assert.equal(mock.queries.some((q) => /inventoryLevels/.test(q)), false, "no location query is sent without read_locations");
});

test("audit with read_locations lists stock locations and always uses a fresh token", async () => {
  const mock = shopifyMock({ scopes: ["write_products", "write_files", "write_shipping", "read_inventory", "read_locations"], products: shopifyProducts });
  const first = await fulfillment.audit(env, mock.fetchImpl, studio.slice(0, 1));
  assert.deepEqual(first.products[0].locations, ["Home studio"]);
  assert.equal(first.locations.ok, true);
  await fulfillment.audit(env, mock.fetchImpl, studio.slice(0, 1));
  assert.equal(mock.issued(), 2, "each audit run requests a new token");
});

test("audit flags a product that is no longer a draft", async () => {
  const mock = shopifyMock({ scopes: ["write_products", "read_inventory", "read_locations"], products: { "gid://shopify/Product/1": { ...shopifyProducts["gid://shopify/Product/1"], status: "ACTIVE" } } });
  const result = await fulfillment.audit(env, mock.fetchImpl, studio.slice(0, 1));
  assert.equal(result.products[0].ok, false);
  assert.ok(result.issues.some((i) => /ACTIVE in Shopify, not a draft/.test(i.message)));
});

test("audit explains a scope that isn't granted to the installation and shows the identity it used", async () => {
  const mock = shopifyMock({ scopes: ["write_products", "write_shipping", "read_inventory", "read_publications"], products: shopifyProducts });
  const result = await fulfillment.audit(env, mock.fetchImpl, studio.slice(0, 1));
  assert.equal(result.connection.store, "audit-test.myshopify.com");
  assert.equal(result.connection.storeMatches, true);
  assert.equal(result.connection.appHandle, "iconic-studio");
  assert.equal(result.scopes.locationTest.ok, false);
  assert.match(result.scopes.locationTest.message, /read_markets_home/);
  assert.ok(result.issues.some((i) => /missing from both the installation and a freshly issued token/.test(i.message)));
  assert.equal(result.products[0].tag, "tagged", "route and draft checks are unaffected");
  assert.equal(JSON.stringify(result).includes("shpat_"), false, "no token is exposed");
});

test("read_markets_home, or a passing live test, counts as location access", async () => {
  const viaMarkets = await fulfillment.audit(env, shopifyMock({ scopes: ["write_products", "read_inventory", "read_markets_home"], products: shopifyProducts }).fetchImpl, studio.slice(0, 1));
  assert.equal(viaMarkets.scopes.missing.includes("read_locations"), false);
  assert.deepEqual(viaMarkets.products[0].locations, ["Home studio"]);
  const viaProbe = await fulfillment.audit(env, shopifyMock({ scopes: ["write_products", "read_inventory"], locationsAllowed: true, products: shopifyProducts }).fetchImpl, studio.slice(0, 1));
  assert.equal(viaProbe.scopes.locationTest.ok, true);
  assert.equal(viaProbe.scopes.missing.includes("read_locations"), false);
});

test("audit lists scopes that differ between the installation and the token", async () => {
  const mock = shopifyMock({ scopes: ["write_products", "read_inventory", "read_locations"], tokenScopes: ["write_products", "read_inventory"], products: shopifyProducts });
  const result = await fulfillment.audit(env, mock.fetchImpl, studio.slice(0, 1));
  assert.deepEqual(result.scopes.onlyInstalled, ["read_locations"]);
  assert.deepEqual(result.scopes.onlyInToken, []);
});
