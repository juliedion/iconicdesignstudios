"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const shopify = require("./studio/shopify-admin");

const env = { SHOPIFY_STORE_DOMAIN: "coll-test.myshopify.com", SHOPIFY_ADMIN_CLIENT_ID: "c", SHOPIFY_ADMIN_CLIENT_SECRET: "s" };

test("renaming a Shopify collection changes only its title", async () => {
  const sent = [];
  const fetchImpl = async (url, init = {}) => {
    if (String(url).endsWith("/admin/oauth/access_token")) return Response.json({ access_token: "shpat_t", scope: "write_products", expires_in: 86399 });
    const { query, variables } = JSON.parse(init.body);
    if (/collectionUpdate/.test(query)) { sent.push(variables.input); return Response.json({ data: { collectionUpdate: { collection: { id: variables.input.id, title: variables.input.title, handle: "coastal-club-test-batch" }, userErrors: [] } } }); }
    if (/collections\(first: 100/.test(query)) return Response.json({ data: { collections: { nodes: [{ id: "gid://shopify/Collection/42", title: "Coastal Club Test Batch", handle: "coastal-club-test-batch", productsCount: { count: 6 } }] } } });
    throw new Error("unexpected");
  };
  const list = await shopify.listCollections(env, fetchImpl);
  assert.deepEqual(list.map((c) => [c.numericId, c.products]), [["42", 6]]);
  const renamed = await shopify.renameCollection(env, fetchImpl, "gid://shopify/Collection/42", "  Coastal   Club ");
  assert.deepEqual(sent, [{ id: "gid://shopify/Collection/42", title: "Coastal Club" }]);
  assert.equal(renamed.handle, "coastal-club-test-batch", "the handle (URL) is unchanged");
  await assert.rejects(shopify.renameCollection(env, fetchImpl, "gid://shopify/Collection/42", "  "), /name/);
  await assert.rejects(shopify.renameCollection(env, fetchImpl, "gid://shopify/Product/1", "X"), /Unknown collection/);
});
