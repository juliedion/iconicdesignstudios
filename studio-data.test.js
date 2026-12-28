"use strict";

// End-to-end tests for the Studio data API using an in-memory Postgres (PGlite),
// a temporary local file store, and fake Yoycol / Ideogram / Perplexity services.

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createServer } = require("./server");
const auth = require("./studio/auth");
const yoycol = require("./studio/yoycol");
const { closeAll } = require("./studio/db");
const { sanitizePlacements } = require("./studio/api");

const PASSWORD = "correct horse battery staple";
const SESSION_SECRET = crypto.randomBytes(32).toString("base64url");
const PNG_1x1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

function makeEnv(overrides = {}) {
  return {
    STUDIO_PASSWORD_HASH: auth.hashPassword(PASSWORD),
    STUDIO_SESSION_SECRET: SESSION_SECRET,
    YOYCOL_ACCESS_KEY: "test-access",
    YOYCOL_SECRET_KEY: "test-secret",
    STUDIO_DB_MEMORY: "1",
    STUDIO_DB_INSTANCE: crypto.randomUUID(),
    STUDIO_FILES_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "studio-files-")),
    ...overrides
  };
}

// Fake upstream services: Yoycol (signature-checked), Ideogram and Perplexity.
function fakeServices(log) {
  const product = {
    id: 6319, spuCode: "3MTXGT86", name: "All-Over Print Unisex T-Shirt", spuDisplayImg: "https://img.example/6319.jpg", onlineStatus: true, variantCount: 2,
    placements: [
      { placement: "Front", canvasWidth: 1200, canvasHeight: 1200, printAreaWidth: 600, printAreaHeight: 800, printAreaLeft: 300, printAreaTop: 200 },
      { placement: "Back", canvasWidth: 1200, canvasHeight: 1200, printAreaWidth: 600, printAreaHeight: 800, printAreaLeft: 300, printAreaTop: 200 }
    ]
  };
  return async (url, init = {}) => {
    const parsed = new URL(url);
    log.push({ host: parsed.host, method: init.method || "GET", path: parsed.pathname, search: parsed.search, body: init.body });
    if (parsed.host === "www.yoycol.com") {
      const h = init.headers;
      const expected = yoycol.sign(yoycol.buildSignatureData({
        method: init.method, path: parsed.pathname, timestamp: h["X-API-Timestamp"], nonce: h["X-API-Nonce"],
        accessKey: h["X-API-Access-Key"], query: Object.fromEntries(parsed.searchParams.entries())
      }), "test-secret");
      if (h["X-API-Signature"] !== expected) return Response.json({ code: "300003", msg: "bad signature" });
      const route = parsed.pathname.replace(yoycol.API_PREFIX, "");
      const ok = (data) => Response.json({ code: "100000", msg: "success", data });
      if (route === "/catalog/products/6319") return ok({ product, variants: [
        { id: 1, skuCode: "TS-W-M", color: "White", colorRgb: "#FFFFFF", size: "M", salesPrice: 8.79, currency: "USD", onlineStatus: true },
        { id: 2, skuCode: "TS-W-L", color: "White", colorRgb: "#FFFFFF", size: "L", salesPrice: 9.69, currency: "USD", onlineStatus: true }
      ] });
      if (route === "/product_templates" && init.method === "POST") return ok({ taskId: 555 });
      if (route === "/product_templates/tasks/query") return ok([{ taskId: 555, status: "SUCCESS", designCode: "DC-1", dpiResults: [{ placement: "Front", layers: [{ layerNumber: 1, dpi: 300 }] }] }]);
      if (route === "/product_templates" && init.method === "GET") return ok({ total: 1, pages: 1, records: [{ id: 77, designCode: "DC-1" }] });
      if (route === "/product_templates/77") return ok({ id: 77, designCode: "DC-1", variants: [{ skuCode: "TS-W-M", mockupImage: [{ url: "https://mock.example/front.jpg", direction: 1, directionName: "Front" }] }] });
      return Response.json({ code: "320001", msg: "not found" });
    }
    if (parsed.host === "api.ideogram.ai") {
      assert.equal(init.headers["Api-Key"], "ideo-key");
      if (parsed.searchParams.get("dry_run") === "true") return Response.json({ object: "price_quote", quantity: 1, usd_micros: 70000, qualifier: "exact" });
      return Response.json({ generation_id: "gen1", data: [{ url: "https://ideogram.example/img.png", resolution: "1024x1024", is_image_safe: true, seed: 7, prompt: "final" }] });
    }
    if (parsed.host === "ideogram.example") return new Response(PNG_1x1, { headers: { "Content-Type": "image/png" } });
    if (parsed.host === "api.perplexity.ai") {
      return Response.json({ output: [
        { type: "search_results", results: [{ id: 1, url: "https://source.example/a", title: "Source A" }] },
        { type: "message", content: [{ type: "output_text", text: "VERIFIED: stripes are trending.[1]" }] }
      ], usage: { cost: { total_cost: 0.0023 } } });
    }
    throw new Error(`Unexpected fetch ${url}`);
  };
}

async function startStudio(env, fetchImpl) {
  const server = createServer({ env, fetchImpl });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${origin}/api/studio/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async (pathname, { method = "GET", body, headers = {}, raw } = {}) => {
    const response = await fetch(`${origin}/api/studio${pathname}`, {
      method,
      headers: { Cookie: cookie, Origin: origin, ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined)
    });
    const payload = await response.json().catch(() => ({}));
    return { status: response.status, ...payload };
  };
  return { server, origin, call, cookie };
}

test.after(() => closeAll());

test("placements are sanitized and clamped", () => {
  const [placement] = sanitizePlacements([{ placement: "Front", mode: "weird", transform: { x: "12", scale: 9999, rotation: 900 }, printFile: { assetId: "a", left: -5 } }]);
  assert.equal(placement.mode, "none");
  assert.equal(placement.transform.x, 12);
  assert.equal(placement.transform.scale, 200);
  assert.equal(placement.transform.rotation, 360);
  assert.equal(placement.printFile.left, 0);
  assert.throws(() => sanitizePlacements("nope"), /list/);
});

test("artwork-to-mockup workflow: selection, upload, design review, customization, gated Yoycol template, mockups", async (context) => {
  const log = [];
  const env = makeEnv();
  const { server, call, origin, cookie } = await startStudio(env, fakeServices(log));
  context.after(() => new Promise((resolve) => server.close(resolve)));

  const status = await call("/status");
  assert.equal(status.database.kind, "local");
  assert.equal(status.storage.mode, "local");
  assert.equal(status.yoycol.templatesAllowed, false);

  // Select a product: fetched from Yoycol, cached with variants and UNVERIFIED costs.
  const selected = await call("/selections", { method: "POST", body: { productId: "6319" } });
  assert.equal(selected.selections.length, 1);
  const supplierProductId = selected.selections[0].id;
  const product = await call(`/products/${supplierProductId}`);
  assert.equal(product.product.print_areas.length, 2);
  assert.equal(product.variants[0].cost_verified, false);
  assert.equal(product.variants[0].cost_source_field, "salesPrice");

  // Upload artwork (local storage) and register it as an asset + design.
  const upload = await fetch(`${origin}/api/studio/uploads/local?kind=upload`, { method: "POST", headers: { Cookie: cookie, Origin: origin, "Content-Type": "image/png" }, body: PNG_1x1 });
  const file = await upload.json();
  assert.equal(upload.status, 200);
  const { asset } = await call("/assets", { method: "POST", body: { kind: "upload", key: file.key, width: 1, height: 1, hasAlpha: true } });
  const served = await fetch(`${origin}${asset.url}`, { headers: { Cookie: cookie } });
  assert.equal(served.status, 200);
  assert.equal((await fetch(`${origin}${asset.url}`)).status, 401);

  const created = await call("/designs", { method: "POST", body: { name: "Coastal crest", kind: "artwork", assetId: asset.id, tags: ["coastal"] } });
  assert.equal(created.status, 201);
  assert.match(created.design.code, /^IDS-\d{6}$/);
  const approved = await call(`/designs/${created.design.id}/status`, { method: "POST", body: { status: "approved", note: "Looks great" } });
  assert.equal(approved.design.status, "approved");
  const copy = await call(`/designs/${created.design.id}/duplicate`, { method: "POST", body: {} });
  assert.equal(copy.design.status, "draft");
  assert.equal(copy.design.parent_id, created.design.id);

  // Collection with the design.
  const collections = await call("/collections", { method: "POST", body: { name: "Coastal" } });
  const collectionId = collections.collections[0].id;
  await call(`/collections/${collectionId}/designs`, { method: "POST", body: { designId: created.design.id } });

  // Customize: placement with a rendered print file asset.
  const printUpload = await fetch(`${origin}/api/studio/uploads/local?kind=print_file`, { method: "POST", headers: { Cookie: cookie, Origin: origin, "Content-Type": "image/png" }, body: PNG_1x1 });
  const printFile = await printUpload.json();
  const printAsset = (await call("/assets", { method: "POST", body: { kind: "print_file", key: printFile.key, width: 600, height: 800 } })).asset;
  const customized = await call("/customized", { method: "POST", body: {
    supplierProductId, designId: created.design.id, collectionId, name: "Coastal tee",
    placements: [
      { placement: "Front", mode: "artwork", designId: created.design.id, transform: { x: 300, y: 400, scale: 0.5, rotation: 0 }, printFile: { assetId: printAsset.id, url: printAsset.url, width: 600, height: 800, left: 300, top: 200 } },
      { placement: "Back", mode: "none" }
    ]
  } });
  assert.equal(customized.status, 201);
  assert.equal(customized.product.status, "print_files_ready");
  const id = customized.product.id;

  // Yoycol template creation is blocked without approval...
  const blockedConfirm = await call(`/customized/${id}/yoycol-template`, { method: "POST", body: {} });
  assert.equal(blockedConfirm.status, 400);
  const blocked = await call(`/customized/${id}/yoycol-template`, { method: "POST", body: { confirm: true } });
  assert.equal(blocked.status, 403);
  assert.equal(log.some((entry) => entry.method === "POST" && entry.host === "www.yoycol.com"), false);

  // ...and after approval it still requires public https print files (local files are refused).
  await call("/settings", { method: "PUT", body: { yoycolTemplatesAllowed: true } });
  const localRefused = await call(`/customized/${id}/yoycol-template`, { method: "POST", body: { confirm: true } });
  assert.equal(localRefused.status, 400);
  assert.match(localRefused.error, /Vercel Blob/);
  assert.equal(log.some((entry) => entry.method === "POST" && entry.host === "www.yoycol.com"), false);

  // Workflow listing and approval.
  const list = await call(`/collections/${collectionId}`);
  assert.equal(list.products.length, 1);
  assert.equal(list.designs.length, 1);
  const review = await call(`/customized/${id}/approval`, { method: "POST", body: { status: "approved" } });
  assert.equal(review.product.approval_status, "approved");

  // No orders, payments or Shopify calls were ever made.
  assert.equal(log.some((entry) => /orders|shopify/i.test(entry.path)), false);
});

test("Yoycol template + mockups with public print files (Blob-style URLs)", async (context) => {
  const log = [];
  const env = makeEnv();
  const { server, call } = await startStudio(env, fakeServices(log));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const { createRepo } = require("./studio/repo");
  const { getDatabase } = require("./studio/db");
  const repo = createRepo(await getDatabase(env));

  const supplierProductId = (await call("/selections", { method: "POST", body: { productId: "6319" } })).selections[0].id;
  const asset = await repo.createAsset({ kind: "print_file", storage: "blob", key: "studio/print_file/x.png", url: "https://abc.public.blob.vercel-storage.com/studio/print_file/x.png", contentType: "image/png", width: 600, height: 800 });
  const customized = await call("/customized", { method: "POST", body: { supplierProductId, name: "Tee", placements: [
    { placement: "Front", mode: "pattern", designId: null, printFile: { assetId: asset.id, url: asset.url, width: 600, height: 800, left: 300, top: 200 } }
  ] } });
  await call("/settings", { method: "PUT", body: { yoycolTemplatesAllowed: true } });
  const requested = await call(`/customized/${customized.product.id}/yoycol-template`, { method: "POST", body: { confirm: true } });
  assert.equal(requested.status, 202);
  const sent = log.find((entry) => entry.method === "POST" && entry.path.endsWith("/product_templates"));
  assert.deepEqual(JSON.parse(sent.body), { spuCode: "3MTXGT86", placements: [{ placement: "Front", layers: [{ url: asset.url, position: { scale: 1, left: 300, top: 200 } }] }] });

  const refreshed = await call(`/customized/${customized.product.id}/yoycol-template/refresh`, { method: "POST", body: {} });
  assert.equal(refreshed.pending, false);
  assert.equal(refreshed.product.status, "mockup_ready");
  assert.equal(refreshed.product.mockups[0].url, "https://mock.example/front.jpg");
  assert.equal(refreshed.product.supplier_template.design_code, "DC-1");
  assert.equal(refreshed.product.quality.yoycolDpi[0].layers[0].dpi, 300);
});

test("AI generation requires a matching confirmed quote; research is saved with sources and cost", async (context) => {
  const log = [];
  const env = makeEnv({ IDEOGRAM_API_KEY: "ideo-key", PERPLEXITY_API_KEY: "pplx-key" });
  const { server, call } = await startStudio(env, fakeServices(log));
  context.after(() => new Promise((resolve) => server.close(resolve)));

  const noProvider = await call("/ai/quote", { method: "POST", body: { prompt: "Sailboat pennant emblem" } });
  assert.equal(noProvider.status, 503);
  const providers = await call("/ai/providers", { method: "PUT", body: { enabled: { ideogram: true }, defaultProvider: "ideogram" } });
  assert.equal(providers.providers.find((p) => p.id === "ideogram").active, true);
  assert.equal(providers.providers.find((p) => p.id === "recraft").active, false);
  const quote = await call("/ai/quote", { method: "POST", body: { prompt: "Sailboat pennant emblem", transparent: true } });
  assert.equal(quote.quote.usd, 0.07);
  assert.equal(quote.quote.provider, "ideogram");
  assert.equal(log.filter((entry) => entry.host === "api.ideogram.ai" && !entry.search.includes("dry_run")).length, 0);
  const quoteBody = JSON.parse(log.find((entry) => entry.host === "api.ideogram.ai").body);
  assert.match(quoteBody.negative_prompt, /brush script/);

  const unconfirmed = await call("/ai/generate", { method: "POST", body: { prompt: "Sailboat pennant emblem" } });
  assert.equal(unconfirmed.status, 400);
  const tooLow = await call("/ai/generate", { method: "POST", body: { prompt: "Sailboat pennant emblem", confirmedUsd: 0.01 } });
  assert.equal(tooLow.status, 409);
  const generated = await call("/ai/generate", { method: "POST", body: { prompt: "Sailboat pennant emblem", confirmedUsd: 0.07 } });
  assert.equal(generated.status, 201);
  assert.equal(generated.designs[0].status, "needs_review");
  assert.equal(generated.designs[0].kind, "ai");

  const research = await call("/research", { method: "POST", body: { topic: "preppy pinstripe accessories" } });
  assert.equal(research.status, 201);
  assert.equal(research.report.sources[0].url, "https://source.example/a");
  const status = await call("/status");
  const total = status.usage.reduce((sum, item) => sum + item.cost, 0);
  assert.ok(Math.abs(total - 0.0723) < 1e-6);
});

test("Studio data API rejects cross-site writes and requires sign-in", async (context) => {
  const env = makeEnv();
  const { server, origin } = await startStudio(env, fakeServices([]));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  assert.equal((await fetch(`${origin}/api/studio/designs`)).status, 401);
  const login = await fetch(`${origin}/api/studio/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const crossSite = await fetch(`${origin}/api/studio/designs`, { method: "POST", headers: { Cookie: cookie, Origin: "https://evil.example", "Content-Type": "application/json" }, body: JSON.stringify({ name: "x", kind: "artwork" }) });
  assert.equal(crossSite.status, 403);
});

test("signed-link rewriting copies payloads and never mutates frozen objects", async () => {
  const storage = require("./studio/storage");
  const frozen = Object.freeze({ rate: 0.029, nested: Object.freeze({ label: "x" }), list: Object.freeze([1, "a"]) });
  const payload = { defaults: frozen, when: new Date(0) };
  const out = await storage.signUrlsDeep({}, payload, 1000);
  assert.deepEqual(out, { defaults: { rate: 0.029, nested: { label: "x" }, list: [1, "a"] }, when: new Date(0) });
  assert.notEqual(out.defaults, frozen);
});


test("confirmed product removal archives linked Shopify listing, preserves product, and restores Studio only", async (context) => {
  const log = [];
  let shopifyStatus = "ACTIVE", writes = 0;
  const env = makeEnv({ SHOPIFY_STORE_DOMAIN: "archive-test.myshopify.com", SHOPIFY_ADMIN_CLIENT_ID: "cid", SHOPIFY_ADMIN_CLIENT_SECRET: "secret" });
  const gid = "gid://shopify/Product/123";
  const service = fakeServices(log);
  const fetchImpl = async (url, init = {}) => {
    if (new URL(url).host !== env.SHOPIFY_STORE_DOMAIN) return service(url, init);
    if (url.endsWith("/oauth/access_token")) return Response.json({ access_token: "mock", expires_in: 86400 });
    const p = JSON.parse(init.body);
    if (p.query.includes("mutation ArchiveProduct")) {
      assert.deepEqual(p.variables, { product: { id: gid, status: "ARCHIVED" } });
      shopifyStatus = "ARCHIVED"; writes++;
      return Response.json({ data: { productUpdate: { product: { id: gid, status: shopifyStatus }, userErrors: [] } } });
    }
    return Response.json({ data: { product: { id: gid, status: shopifyStatus } } });
  };
  const { server, call } = await startStudio(env, fetchImpl);
  context.after(() => new Promise(resolve => server.close(resolve)));
  const selected = await call("/selections", { method: "POST", body: { productId: "6319" } });
  const { product } = await call("/customized", { method: "POST", body: { supplierProductId: selected.selections[0].id, name: "Archive fixture", placements: [] } });
  const db = await require("./studio/db").getDatabase(env);
  const repo = require("./studio/repo").createRepo(db);
  await repo.saveShopifyMappings(product.id, gid, [], "print_on_demand");
  assert.equal((await call("/customized")).products[0].shopify_linked, true);
  assert.equal((await call(`/customized/${product.id}/archive`, { method: "POST", body: {} })).status, 400);
  assert.equal(writes, 0);
  const result = await call(`/customized/${product.id}/archive`, { method: "POST", body: { confirm: true } });
  assert.equal(result.status, 200, JSON.stringify(result));
  assert.equal(result.product.status, "archived");
  assert.equal(shopifyStatus, "ARCHIVED");
  assert.equal(writes, 1);
  assert.equal((await call("/customized")).products.length, 0);
  assert.equal((await call("/customized?status=archived")).products[0].id, product.id);
  assert.equal((await call(`/customized/${product.id}/approval`, { method: "POST", body: { status: "approved" } })).status, 409);
  const restored = await call(`/customized/${product.id}/restore`, { method: "POST", body: { confirm: true } });
  assert.equal(restored.status, 200);
  assert.equal(restored.product.status, "draft");
  assert.equal(restored.product.approval_status, "pending");
  assert.equal(shopifyStatus, "ARCHIVED");
  assert.equal(writes, 1);
});
