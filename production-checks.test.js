"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const checks = require("./studio/production-checks");

test("File storage check uploads, reads back, deletes and confirms deletion", async () => {
  const env = { STUDIO_FILES_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "studio-check-")) };
  const result = await checks.blobCheck(env, async () => { throw new Error("no network"); });
  assert.equal(result.ok, true, JSON.stringify(result.steps));
  assert.deepEqual(result.steps.map((s) => s.name), ["Upload", "Read back", "Delete", "Confirm deleted"]);
  const left = fs.readdirSync(env.STUDIO_FILES_DIR, { recursive: true }).filter((f) => f.endsWith(".png"));
  assert.deepEqual(left, [], "nothing is left behind");
});

function mockShopify({ status = "DRAFT", refuseVariantFiles = false, mediaAfter = 1 } = {}) {
  const state = { product: null, sets: [], deletes: 0, reads: 0 };
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith("/admin/oauth/access_token")) return Response.json({ access_token: "shpat_x", scope: "write_products", expires_in: 86399 });
    const { query, variables } = JSON.parse(init.body);
    if (/products\(first/.test(query)) return Response.json({ data: { products: { nodes: state.product ? [state.product] : [] } } });
    if (/productSet/.test(query)) {
      state.sets.push(variables.input);
      if (refuseVariantFiles && variables.input.variants.some((v) => v.file)) return Response.json({ errors: [{ message: "invalid value for variants.0.file" }] });
      state.product = { id: "gid://shopify/Product/77", title: variables.input.title, status, tags: variables.input.tags, input: variables.input };
      return Response.json({ data: { productSet: { product: { id: state.product.id, status: "DRAFT", variants: { nodes: [] } }, userErrors: [] } } });
    }
    if (/product\(id/.test(query)) {
      state.reads += 1;
      const input = state.product.input;
      const ready = state.reads >= mediaAfter ? "READY" : "PROCESSING";
      const media = input.files.map((f, i) => ({ id: `m${i}`, alt: f.alt, mediaContentType: "IMAGE", status: ready }));
      return Response.json({ data: { product: {
        id: state.product.id, title: input.title, status: "DRAFT", publishedAt: null, onlineStoreUrl: null, tags: input.tags, media: { nodes: media },
        variants: { nodes: input.variants.map((v, i) => ({ id: `v${i}`, title: v.optionValues[0].name, sku: v.sku, media: { nodes: v.file ? [media.find((m) => m.alt === v.file.alt)] : [] } })) }
      } } });
    }
    if (/productDelete/.test(query)) {
      state.deletes += 1;
      state.product = null;
      return Response.json({ data: { productDelete: { deletedProductId: variables.input.id, userErrors: [] } } });
    }
    throw new Error(`unexpected query ${query.slice(0, 40)}`);
  };
  return { state, fetchImpl };
}

const env = (n) => ({ SHOPIFY_STORE_DOMAIN: `iconic-check-${n}.myshopify.com`, SHOPIFY_ADMIN_CLIENT_ID: "cid", SHOPIFY_ADMIN_CLIENT_SECRET: "csecret" });

test("Shopify image check makes one draft test product, waits for media and checks every variant has its own image", async () => {
  const { state, fetchImpl } = mockShopify({ mediaAfter: 2 });
  const result = await checks.shopifyImageCheck(env(1), fetchImpl, { waitMs: 1 });
  assert.equal(result.ok, true, JSON.stringify(result.steps));
  assert.equal(state.sets[0].status, "DRAFT");
  assert.ok(state.sets[0].tags.includes(checks.TEST_TAG));
  assert.equal(state.sets[0].variants.length, 2);
  assert.ok(state.sets[0].variants.every((v) => v.file?.originalSource));
  assert.equal(state.reads, 2, "polled until Shopify finished processing");
  assert.match(result.adminUrl, /admin\/products\/77$/);

  const again = await checks.shopifyImageCheck(env(1), fetchImpl, { waitMs: 1 });
  assert.match(again.steps[1].name, /Update/, "a second run updates the same product instead of making another");
  assert.equal(state.sets.length, 2);

  assert.equal((await checks.removeTestProduct(env(1), fetchImpl)).removed, true);
  assert.equal(state.deletes, 1);
  assert.equal((await checks.removeTestProduct(env(1), fetchImpl)).removed, false);
});

test("Shopify image check reports the gallery-only fallback as a failure of the variant-image step", async () => {
  const { fetchImpl } = mockShopify({ refuseVariantFiles: true });
  const result = await checks.shopifyImageCheck(env(2), fetchImpl, { waitMs: 1 });
  assert.equal(result.fellBack, true);
  assert.equal(result.ok, false);
  assert.equal(result.steps.find((s) => /own image/.test(s.name)).ok, false);
});

test("Shopify checks never touch a tagged product that isn't a draft", async () => {
  const { state, fetchImpl } = mockShopify();
  await checks.shopifyImageCheck(env(3), fetchImpl, { waitMs: 1 });
  state.product.status = "ACTIVE";
  const result = await checks.shopifyImageCheck(env(3), fetchImpl, { waitMs: 1 });
  assert.equal(result.ok, false);
  assert.equal(state.sets.length, 1, "no update sent");
  await assert.rejects(checks.removeTestProduct(env(3), fetchImpl), /left alone/);
  assert.equal(state.deletes, 0);
});

test("Production check routes need sign-in and an explicit confirmation", async (context) => {
  const crypto = require("node:crypto");
  const auth = require("./studio/auth");
  const { createServer } = require("./server");
  const env = {
    STUDIO_PASSWORD_HASH: auth.hashPassword("pw-123456789012"), STUDIO_SESSION_SECRET: crypto.randomBytes(32).toString("base64url"),
    STUDIO_DB_MEMORY: "1", STUDIO_DB_INSTANCE: crypto.randomUUID(), STUDIO_FILES_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "studio-check-"))
  };
  const server = createServer({ env, fetchImpl: async () => { throw new Error("no network"); } });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body, cookie) => fetch(`${origin}/api/studio${p}`, { method: "POST", headers: { ...(cookie ? { Cookie: cookie } : {}), Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await post("/checks/blob", { confirm: true })).status, 401);
  const login = await fetch(`${origin}/api/studio/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: "pw-123456789012" }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.equal((await post("/checks/blob", {}, cookie)).status, 400, "confirmation required");
  const ran = await (await post("/checks/blob", { confirm: true }, cookie)).json();
  assert.equal(ran.ok, true);
  assert.equal(ran.access, "local");
  assert.equal((await post("/checks/shopify-images", { confirm: true }, cookie)).status, 503, "Shopify not configured here");
});
