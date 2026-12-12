"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const { after, test } = require("node:test");
const { createServer } = require("./server");
const { createVercelHandler } = require("./vercel-handler");

async function startTestServer(options = {}) {
  const server = createServer(options);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

function closeServer(server) {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

test("demo mode serves the storefront and does not expose server files", async (context) => {
  const { server, origin } = await startTestServer({ env: {} });
  context.after(() => closeServer(server));

  const [homepage, productPage, collectionPage, nestedPath, status, catalog, serverSource, envFile] = await Promise.all([
    fetch(`${origin}/`),
    fetch(`${origin}/products/the-everyday-tee`),
    fetch(`${origin}/collections/shirts`),
    fetch(`${origin}/collections/shirts/extra`),
    fetch(`${origin}/api/status`),
    fetch(`${origin}/api/catalog`),
    fetch(`${origin}/server.js`),
    fetch(`${origin}/.env`)
  ]);

  assert.equal(homepage.status, 200);
  assert.equal((await homepage.text()).includes("Iconic Design Studios"), true);
  assert.equal(productPage.status, 200);
  assert.equal((await productPage.text()).includes("id=\"product-dialog\""), true);
  assert.equal(collectionPage.status, 200);
  assert.equal((await collectionPage.text()).includes("id=\"collection-title\""), true);
  assert.equal(nestedPath.status, 404);
  assert.deepEqual(await status.json(), { configured: false });
  assert.equal(catalog.status, 503);
  assert.equal(serverSource.status, 404);
  assert.equal(envFile.status, 404);
});

test("Vercel API adapter routes status requests through the shared handler", async (context) => {
  const server = http.createServer(createVercelHandler("/api/status", { env: {} }));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  context.after(() => closeServer(server));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/status`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { configured: false });
});

test("catalog uses server environment credentials and returns Shopify collections", async (context) => {
  const privateToken = "test-storefront-token-do-not-return";
  let upstreamHeaders;
  let upstreamUrl;
  let upstreamBody;
  const { server, origin } = await startTestServer({
    env: {
      SHOPIFY_STORE_DOMAIN: "iconic-test.myshopify.com",
      SHOPIFY_STOREFRONT_PRIVATE_TOKEN: privateToken,
      SHOPIFY_API_VERSION: "2026-10"
    },
    fetchImpl: async (url, options) => {
      upstreamUrl = url;
      upstreamHeaders = options.headers;
      upstreamBody = JSON.parse(options.body);
      return new Response(JSON.stringify({
        data: {
          products: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
          collections: { nodes: [{ id: "gid://shopify/Collection/1", handle: "apparel", title: "Apparel" }], pageInfo: { hasNextPage: false, endCursor: "collection-cursor" } }
        }
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
  });
  context.after(() => closeServer(server));

  const response = await fetch(`${origin}/api/catalog?collectionCursor=next-page`);
  const responseText = await response.text();
  const catalog = JSON.parse(responseText);

  assert.equal(response.status, 200);
  assert.match(upstreamUrl, /iconic-test\.myshopify\.com\/api\/2026-10\/graphql\.json$/);
  assert.equal(upstreamHeaders["Shopify-Storefront-Private-Token"], privateToken);
  assert.equal(upstreamBody.variables.collectionCursor, "next-page");
  assert.equal(responseText.includes(privateToken), false);
  assert.equal(catalog.collections.nodes[0].handle, "apparel");
});

test("cart creation validates variant IDs and returns Shopify checkout URL", async (context) => {
  let upstreamBody;
  const { server, origin } = await startTestServer({
    env: {
      SHOPIFY_STORE_DOMAIN: "iconic-test.myshopify.com",
      SHOPIFY_STOREFRONT_ACCESS_TOKEN: "test-token"
    },
    fetchImpl: async (_url, options) => {
      upstreamBody = JSON.parse(options.body);
      return new Response(JSON.stringify({
        data: {
          cartCreate: {
            cart: { id: "gid://shopify/Cart/cart-1", checkoutUrl: "https://checkout.shopify.com/test", totalQuantity: 1 },
            userErrors: []
          }
        }
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
  });
  context.after(() => closeServer(server));

  const invalid = await fetch(`${origin}/api/cart`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lines: [{ merchandiseId: "not-a-variant-id", quantity: 1 }] })
  });
  assert.equal(invalid.status, 400);

  const response = await fetch(`${origin}/api/cart`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lines: [{ merchandiseId: "gid://shopify/ProductVariant/7", quantity: 1 }] })
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.match(upstreamBody.query, /cartCreate/);
  assert.equal(result.cart.checkoutUrl, "https://checkout.shopify.com/test");
});

test("cart line quantity updates and removals are proxied", async (context) => {
  const operations = [];
  const { server, origin } = await startTestServer({
    env: {
      SHOPIFY_STORE_DOMAIN: "iconic-test.myshopify.com",
      SHOPIFY_STOREFRONT_ACCESS_TOKEN: "test-token"
    },
    fetchImpl: async (_url, options) => {
      const query = JSON.parse(options.body).query;
      operations.push(query);
      const payload = query.includes("cartLinesUpdate") ? "cartLinesUpdate" : "cartLinesRemove";
      return new Response(JSON.stringify({
        data: {
          [payload]: {
            cart: { id: "gid://shopify/Cart/cart-1", checkoutUrl: "https://checkout.shopify.com/test" },
            userErrors: []
          }
        }
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
  });
  context.after(() => closeServer(server));

  const cartId = "gid://shopify/Cart/cart-1";
  const lineId = "gid://shopify/CartLine/line-1";
  const update = await fetch(`${origin}/api/cart`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cartId, lines: [{ id: lineId, quantity: 2 }] })
  });
  const remove = await fetch(`${origin}/api/cart`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cartId, lineIds: [lineId] })
  });

  assert.equal(update.status, 200);
  assert.equal(remove.status, 200);
  assert.match(operations[0], /cartLinesUpdate/);
  assert.match(operations[1], /cartLinesRemove/);
});