"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const shopify = require("./studio/shopify-admin");

test("a cached Admin token is replaced once the app installation grants new scopes", async () => {
  const env = { SHOPIFY_STORE_DOMAIN: "refresh-test.myshopify.com", SHOPIFY_ADMIN_CLIENT_ID: "id", SHOPIFY_ADMIN_CLIENT_SECRET: "secret" };
  let issued = 0;
  let installed = ["write_products", "write_files"];
  const fetchImpl = async (url) => {
    if (String(url).endsWith("/admin/oauth/access_token")) {
      issued += 1;
      return Response.json({ access_token: `shpat_${issued}`, scope: installed.join(","), expires_in: 86399 });
    }
    return Response.json({ data: { shop: { name: "Test" }, currentAppInstallation: { app: { title: "Iconic Studio", embedded: false }, accessScopes: installed.map((handle) => ({ handle })) } } });
  };
  await shopify.connectionCheck(env, fetchImpl);
  await shopify.connectionCheck(env, fetchImpl);
  assert.equal(issued, 1, "an unchanged installation reuses the cached token");
  installed = ["write_products", "write_files", "write_shipping", "read_inventory"];
  const check = await shopify.connectionCheck(env, fetchImpl);
  assert.ok(check.grantedScopes.includes("write_shipping"));
  assert.equal(await shopify.accessToken(env, fetchImpl), "shpat_2", "the next call gets a token with the new scopes");
});
