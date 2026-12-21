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
  const html = await homepage.text();
  assert.match(html, /Iconic Design Shoppe/);
  assert.match(html, /DESIGN SHOPPE/);
  assert.match(html, /Be remembered\./);
  assert.doesNotMatch(html, /Iconic Design Studios|DESIGN STUDIOS/);
  for (const name of ["navy", "white"]) {
    const logo = await fetch(`${origin}/brand/iconic-design-shoppe-wordmark-${name}.png`);
    assert.equal(logo.status, 200);
    assert.match(logo.headers.get("content-type"), /image\/png/);
  }
  assert.equal(productPage.status, 200);
  assert.equal((await productPage.text()).includes("id=\"product-dialog\""), true);
  assert.equal(collectionPage.status, 200);
  assert.equal((await collectionPage.text()).includes("id=\"collection-title\""), true);
  assert.equal(nestedPath.status, 404);
  assert.deepEqual(await status.json(), { configured: false, shop: "closed" });
  assert.equal(catalog.status, 200);
  assert.equal((await catalog.json()).closed, true, "an unconfigured, unopened shop shows no products");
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
  assert.deepEqual(await response.json(), { configured: false, shop: "closed" });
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
      SHOPIFY_API_VERSION: "2026-10",
      STOREFRONT_PUBLIC: "open"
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
      SHOPIFY_STOREFRONT_ACCESS_TOKEN: "test-token",
      STOREFRONT_PUBLIC: "open"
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
      SHOPIFY_STOREFRONT_ACCESS_TOKEN: "test-token",
      STOREFRONT_PUBLIC: "open"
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
// ---------- Public purchasing switch ----------
const auth = require("./studio/auth");
const SHOP_ENV = { SHOPIFY_STORE_DOMAIN: "iconic-test.myshopify.com", SHOPIFY_STOREFRONT_ACCESS_TOKEN: "test-token" };
const OWNER_ENV = { ...SHOP_ENV, STUDIO_PASSWORD_HASH: "scrypt:test", STUDIO_SESSION_SECRET: "x".repeat(40) };
const shopifyStub = (calls) => async (_url, options) => {
  calls.push(JSON.parse(options.body).query);
  return new Response(JSON.stringify({ data: {
    products: { nodes: [{ id: "gid://shopify/Product/1", handle: "tote", title: "Tote", descriptionHtml: "<p onclick=\"x()\">Hi</p><script>bad()</script>" }], pageInfo: { hasNextPage: false, endCursor: null } },
    collections: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
    cartCreate: { cart: { id: "gid://shopify/Cart/1", checkoutUrl: "https://checkout.example/test" }, userErrors: [] }
  } }), { status: 200, headers: { "Content-Type": "application/json" } });
};

test("while the shop is closed, shoppers get no products and no cart", async (context) => {
  const calls = [];
  const { server, origin } = await startTestServer({ env: SHOP_ENV, fetchImpl: shopifyStub(calls) });
  context.after(() => closeServer(server));
  const status = await (await fetch(`${origin}/api/status`)).json();
  assert.deepEqual(status, { configured: true, shop: "closed" });
  const catalog = await (await fetch(`${origin}/api/catalog`)).json();
  assert.equal(catalog.closed, true);
  assert.equal(catalog.products.nodes.length, 0);
  for (const method of ["POST", "PATCH", "DELETE"]) {
    const cart = await fetch(`${origin}/api/cart`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lines: [{ merchandiseId: "gid://shopify/ProductVariant/7", quantity: 1 }] }) });
    assert.equal(cart.status, 403, method);
  }
  assert.equal((await fetch(`${origin}/api/cart?id=gid://shopify/Cart/1`)).status, 403);
  assert.equal(calls.length, 0, "Shopify is never asked for products or carts");
  const sitemap = await (await fetch(`${origin}/sitemap.xml`)).text();
  assert.match(sitemap, /<loc>https:\/\/www\.iconicdesignshoppe\.com\/<\/loc>/);
  assert.doesNotMatch(sitemap, /\/products\//, "no product URLs until the shop opens");
});

test("the signed-in owner gets a private preview with products, cart and checkout", async (context) => {
  const calls = [];
  const { server, origin } = await startTestServer({ env: OWNER_ENV, fetchImpl: shopifyStub(calls) });
  context.after(() => closeServer(server));
  const cookie = `${auth.COOKIE_NAME}=${auth.createSessionToken(OWNER_ENV.STUDIO_SESSION_SECRET)}`;
  const status = await (await fetch(`${origin}/api/status`, { headers: { cookie } })).json();
  assert.equal(status.shop, "preview");
  const catalog = await (await fetch(`${origin}/api/catalog`, { headers: { cookie } })).json();
  assert.equal(catalog.products.nodes[0].handle, "tote");
  assert.doesNotMatch(catalog.products.nodes[0].descriptionHtml, /script|onclick/, "description HTML is cleaned");
  const cart = await fetch(`${origin}/api/cart`, { method: "POST", headers: { "Content-Type": "application/json", cookie }, body: JSON.stringify({ lines: [{ merchandiseId: "gid://shopify/ProductVariant/7", quantity: 1 }] }) });
  assert.equal(cart.status, 200);
  assert.equal((await cart.json()).cart.checkoutUrl, "https://checkout.example/test");
  // A forged or missing cookie is just a shopper.
  const forged = await fetch(`${origin}/api/catalog`, { headers: { cookie: `${auth.COOKIE_NAME}=forged.value` } });
  assert.equal((await forged.json()).closed, true);
});

test("the emergency stop closes the shop even when it is open", async (context) => {
  const { server, origin } = await startTestServer({ env: { ...SHOP_ENV, STOREFRONT_PUBLIC: "closed" }, fetchImpl: shopifyStub([]) });
  context.after(() => closeServer(server));
  assert.equal((await (await fetch(`${origin}/api/status`)).json()).shop, "closed");
});


test("public catalog is browse-only and owner retains private preview", async (context) => {
  const calls = [];
  const env = { ...OWNER_ENV, STOREFRONT_PUBLIC: "catalog" };
  const { server, origin } = await startTestServer({ env, fetchImpl: shopifyStub(calls) });
  context.after(() => closeServer(server));
  assert.equal((await (await fetch(`${origin}/api/status`)).json()).shop, "catalog");
  assert.equal((await (await fetch(`${origin}/api/catalog`)).json()).products.nodes[0].handle, "tote");
  const sitemap = await (await fetch(`${origin}/sitemap.xml`)).text();
  assert.match(sitemap, /\/products\/tote/);
  const count = calls.length;
  for (const method of ["GET", "POST", "PATCH", "DELETE"]) {
    const r = await fetch(`${origin}/api/cart`, { method });
    assert.equal(r.status, 403, method);
  }
  assert.equal(calls.length, count);
  const cookie = `${auth.COOKIE_NAME}=${auth.createSessionToken(env.STUDIO_SESSION_SECRET)}`;
  assert.equal((await (await fetch(`${origin}/api/status`, { headers: { cookie } })).json()).shop, "preview");
});


test("catalog-only selection is saved without enabling public purchases", async () => {
  const access = require("./studio/storefront-access");
  let saved;
  const repo = { setSetting: async (_key, next) => { saved = next; }, getSetting: async () => saved, logApproval: async () => {} };
  await access.setPublic(repo, false, false, true);
  const state = await access.settings(repo);
  assert.equal(state.public, false);
  assert.equal(state.catalogPublic, true);
  await access.setPublic(repo, false, false);
  assert.equal((await access.settings(repo)).catalogPublic, false);
  await assert.rejects(access.setPublic(repo, true, false), /Confirm/);
});
