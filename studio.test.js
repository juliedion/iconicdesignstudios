"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createServer } = require("./server");
const yoycol = require("./studio/yoycol");
const auth = require("./studio/auth");
const catalog = require("./studio/catalog");

const PASSWORD = "correct horse battery staple";
const PASSWORD_HASH = auth.hashPassword(PASSWORD);
const SESSION_SECRET = crypto.randomBytes(32).toString("base64url");
const STUDIO_ENV = {
  STUDIO_PASSWORD_HASH: PASSWORD_HASH,
  STUDIO_SESSION_SECRET: SESSION_SECRET,
  YOYCOL_ACCESS_KEY: "test-access",
  YOYCOL_SECRET_KEY: "test-secret"
};

async function startServer(env, fetchImpl) {
  const server = createServer({ env, fetchImpl });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}
const close = (server) => new Promise((resolve) => server.close(resolve));

// Fake Yoycol that verifies every request signature like the real API would.
function fakeYoycol(routes, calls = []) {
  return async (url, init) => {
    const parsed = new URL(url);
    const query = Object.fromEntries(parsed.searchParams.entries());
    const h = init.headers;
    const expected = yoycol.sign(yoycol.buildSignatureData({
      method: init.method, path: parsed.pathname, timestamp: h["X-API-Timestamp"], nonce: h["X-API-Nonce"],
      accessKey: h["X-API-Access-Key"], query
    }), "test-secret");
    calls.push({ method: init.method, path: parsed.pathname, query });
    if (h["X-API-Signature"] !== expected) return Response.json({ code: "300003", msg: "signature invalid" }, { status: 200 });
    const handler = routes[parsed.pathname.replace(yoycol.API_PREFIX, "")];
    if (!handler) return Response.json({ code: "320001", msg: "not found" });
    return Response.json({ code: "100000", msg: "success", data: handler(query) });
  };
}

test("signature data follows Yoycol's documented format with sorted raw params", () => {
  const data = yoycol.buildSignatureData({
    method: "GET", path: "/api/2025/open/v4/catalog/products", timestamp: "1702886400000", nonce: "abc",
    accessKey: "AK", query: { size: 10, query: "t shirt", page: 1, empty: "" }
  });
  assert.equal(data, [
    "method=GET", "path=/api/2025/open/v4/catalog/products", "timestamp=1702886400000", "nonce=abc",
    "accessKey=AK", "algorithm=HmacSHA256", "version=4.0", "params=page=1&query=t shirt&size=10"
  ].join("\n"));
  assert.equal(
    yoycol.sign("hello", "secret"),
    crypto.createHmac("sha256", "secret").update("hello").digest("base64")
  );
});

test("Yoycol client signs requests, unwraps data and surfaces API errors", async () => {
  const calls = [];
  const client = yoycol.createYoycolClient({
    accessKey: "test-access", secretKey: "test-secret", minIntervalMs: 0,
    fetchImpl: fakeYoycol({ "/shipping/levels": () => [{ code: "STD", enName: "Standard" }] }, calls)
  });
  assert.deepEqual(await client.listShippingLevels(), [{ code: "STD", enName: "Standard" }]);
  await assert.rejects(client.getProduct("999"), (error) => error.code === "320001" && error.status === 404);
  await assert.rejects(client.getProduct("../orders"), /numeric/);
  const badKey = yoycol.createYoycolClient({ accessKey: "test-access", secretKey: "wrong", minIntervalMs: 0, fetchImpl: fakeYoycol({}) });
  await assert.rejects(badKey.listShippingLevels(), (error) => error.code === "300003");
});

test("Yoycol client retries busy responses with backoff", async () => {
  let attempts = 0;
  const client = yoycol.createYoycolClient({
    accessKey: "a", secretKey: "b", minIntervalMs: 0, sleep: async () => {},
    fetchImpl: async () => {
      attempts += 1;
      return attempts < 3 ? Response.json({ code: "321006", msg: "busy" }) : Response.json({ code: "100000", data: [] });
    }
  });
  assert.deepEqual(await client.listShippingLevels(), []);
  assert.equal(attempts, 3);
});

test("Yoycol client is read-only: no order, template, mapping or payment calls exist", () => {
  const client = yoycol.createYoycolClient({ accessKey: "a", secretKey: "b", fetchImpl: async () => {} });
  const names = Object.keys(client).join(" ");
  assert.doesNotMatch(names, /order|create|cancel|pay|update|delete|mapping|upsert/i);
});

test("passwords hash with scrypt and sessions reject tampering and expiry", () => {
  assert.equal(auth.verifyPassword(PASSWORD, PASSWORD_HASH), true);
  assert.equal(auth.verifyPassword("wrong password!!", PASSWORD_HASH), false);
  assert.doesNotMatch(PASSWORD_HASH, /\$/);
  const token = auth.createSessionToken(SESSION_SECRET);
  assert.equal(auth.verifySessionToken(token, SESSION_SECRET), true);
  assert.equal(auth.verifySessionToken(`${token}x`, SESSION_SECRET), false);
  assert.equal(auth.verifySessionToken(token, "another-secret-another-secret-123"), false);
  const later = Date.now() + 13 * 60 * 60 * 1000;
  assert.equal(auth.verifySessionToken(token, SESSION_SECRET, { now: () => later }), false);
});

test("catalog categorizes Yoycol product names", () => {
  assert.deepEqual(catalog.categorize("Unisex Heavy Cotton T-Shirt"), { group: "Apparel", subcategory: "T-shirts" });
  assert.deepEqual(catalog.categorize("All-Over Print Hoodie"), { group: "Apparel", subcategory: "Hoodies" });
  assert.deepEqual(catalog.categorize("Kids Crewneck Sweatshirt"), { group: "Kids & baby", subcategory: "Kids & baby" });
  assert.deepEqual(catalog.categorize("20oz Skinny Tumbler"), { group: "Drinkware", subcategory: "Tumblers" });
  assert.deepEqual(catalog.categorize("Sherpa Fleece Blanket"), { group: "Home & living", subcategory: "Blankets & throws" });
  assert.deepEqual(catalog.categorize("Mystery Widget"), { group: "Other", subcategory: "Other" });
  assert.equal(catalog.normalizeProduct({ id: 1, name: "AOP Leggings", placements: [{ placement: "left_leg" }] }).placements[0].label, "Left Leg");
  assert.equal(catalog.normalizeProduct({ id: 1, name: "All Over Print Tee" }).allOverPrint, true);
});

test("Studio pages are served with private, no-index security headers", async (context) => {
  const { server, origin } = await startServer({});
  context.after(() => close(server));
  const page = await fetch(`${origin}/studio`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal(page.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.match(await page.text(), /id="login-form"/);
  const storefront = await fetch(`${origin}/`);
  assert.equal(storefront.status, 200);
  assert.equal(storefront.headers.get("content-security-policy"), null);
});

test("Studio API requires sign-in, blocks cross-site login, and browses Yoycol after login", async (context) => {
  const calls = [];
  const product = (id, name) => ({ id, spuCode: `SPU${id}`, name, spuDisplayImg: `https://img.example/${id}.jpg`, onlineStatus: true, variantCount: 2,
    placements: [{ placement: "front", canvasWidth: 4000, canvasHeight: 4800, printAreaWidth: 3600, printAreaHeight: 4200, printAreaLeft: 200, printAreaTop: 300 }] });
  const records = Array.from({ length: 63 }, (_, index) => product(index + 1, index % 2 ? "Classic T-Shirt" : "Skinny Tumbler"));
  const fetchImpl = fakeYoycol({
    "/shipping/levels": () => [{ code: "STD", enName: "Standard", enDescription: "7-12 days" }],
    "/catalog/products": (query) => {
      const page = Number(query.page), size = Number(query.size);
      return { total: records.length, pages: page, records: records.slice((page - 1) * size, page * size) };
    },
    "/catalog/products/2": () => ({
      product: product(2, "Classic T-Shirt"),
      variants: [
        { id: 21, skuCode: "TS-BLK-M", color: "Black", colorRgb: "#000000", size: "M", salesPrice: 7.5, currency: "USD", onlineStatus: true },
        { id: 22, skuCode: "TS-WHT-L", color: "White", colorRgb: "#FFFFFF", size: "L", salesPrice: 8.25, currency: "USD", onlineStatus: true }
      ]
    }),
    "/catalog/products/2/size_guide": () => ({ sizeGuide: "<table><tr><td>M</td></tr></table>", sizeExplainImage: "" }),
    "/product_templates": () => ({ total: 0, pages: 1, records: [] }),
    "/shipping/sku_quotes": () => [{ regionCode: "US", regionName: "United States", primaryRegion: true,
      levels: [{ levelCode: "STD", levelName: "Standard", firstPrice: 4.99, additionalPrice: 2, timeEffectPriority: 2 }] }]
  }, calls);
  catalog.resetCatalogCache();
  const { server, origin } = await startServer(STUDIO_ENV, fetchImpl);
  context.after(() => close(server));

  const session = await (await fetch(`${origin}/api/studio/session`)).json();
  assert.deepEqual(session, { authenticated: false, configured: { login: true, yoycol: true } });
  assert.equal((await fetch(`${origin}/api/studio/yoycol/catalog`)).status, 401);

  const crossSite = await fetch(`${origin}/api/studio/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example" }, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(crossSite.status, 403);
  const wrong = await fetch(`${origin}/api/studio/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: "nope" }) });
  assert.equal(wrong.status, 401);

  const login = await fetch(`${origin}/api/studio/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie");
  assert.match(cookie, /studio_session=.+; Path=\/; HttpOnly; SameSite=Strict/);
  const headers = { Cookie: cookie.split(";")[0] };

  const status = await (await fetch(`${origin}/api/studio/yoycol/status`, { headers })).json();
  assert.equal(status.ok, true);
  assert.equal(status.shippingLevels[0].name, "Standard");

  const browse = await (await fetch(`${origin}/api/studio/yoycol/catalog?refresh=1`, { headers })).json();
  assert.equal(browse.total, 63);
  assert.deepEqual(browse.facets.categories.map((item) => item.group), ["Apparel", "Drinkware"]);
  assert.equal(calls.filter((call) => call.path.endsWith("/catalog/products")).length >= 2, true);

  const detail = await (await fetch(`${origin}/api/studio/yoycol/products/2`, { headers })).json();
  assert.equal(detail.summary.minPrice, 7.5);
  assert.equal(detail.summary.maxPrice, 8.25);
  assert.equal(detail.product.placements[0].printAreaWidth, 3600);
  assert.match(detail.sizeGuide.content, /<table>/);

  const shipping = await (await fetch(`${origin}/api/studio/yoycol/shipping?sku=TS-BLK-M`, { headers })).json();
  assert.equal(shipping.regions[0].levels[0].firstItem, 4.99);
  assert.equal((await fetch(`${origin}/api/studio/yoycol/shipping?sku=bad%20sku!`, { headers })).status, 400);

  const write = await fetch(`${origin}/api/studio/yoycol/catalog`, { method: "POST", headers: { ...headers, Origin: origin } });
  assert.equal(write.status, 405);
  assert.equal(calls.some((call) => call.method !== "GET"), false);
});
