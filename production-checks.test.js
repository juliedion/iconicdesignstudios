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
  assert.deepEqual(result.steps.map((s) => s.name), ["Store connection", "Upload", "Read back", "Delete", "Confirm deleted"]);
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

// ---- Vercel Blob (simulated store: access mode fixed at creation, like the real service) ----
function fakeBlob(storeAccess, { failPut = null, failDel = false, cdnKeeps = false } = {}) {
  const files = new Map();
  const calls = { put: [], del: 0, head: 0 };
  const host = storeAccess === "private" ? "store1.private.blob.vercel-storage.com" : "store1.public.blob.vercel-storage.com";
  const notFound = () => Object.assign(new Error("Vercel Blob: The requested blob does not exist"), { name: "BlobNotFoundError" });
  const sdk = {
    async put(key, body, opts) {
      calls.put.push(opts.access);
      if (failPut) throw failPut;
      if (opts.access !== storeAccess) throw Object.assign(new Error(`Vercel Blob: Cannot use ${opts.access} access on a ${storeAccess} store.`), { name: "BlobError" });
      const url = `https://${host}/${key}`;
      files.set(url, Buffer.from(body));
      return { pathname: key, url };
    },
    async head(url) { calls.head += 1; if (!files.has(url)) throw notFound(); return { url }; },
    async del(url) { calls.del += 1; if (failDel) throw Object.assign(new Error("Vercel Blob: Access denied, please provide a valid token for this resource."), { name: "BlobAccessError" }); if (!cdnKeeps) files.delete(url); else files.set(url, { gone: true, body: files.get(url) }); },
    async issueSignedToken() { return "delegation"; },
    async presignUrl(token, { pathname }) { return { presignedUrl: `https://${host}/${pathname}?signed=1` }; }
  };
  // Reads go through the CDN: with cdnKeeps, a deleted file is still served from cache.
  const fetchImpl = async (url) => {
    const key = String(url).split("?")[0];
    const entry = files.get(key);
    if (!entry) return new Response("not found", { status: 404 });
    if (entry.gone) return new Response(entry.body, { status: 200, headers: { "x-vercel-cache": "HIT" } });
    return new Response(entry, { status: 200 });
  };
  // head() asks the store, not the CDN.
  const realHead = sdk.head;
  sdk.head = async (url) => { const entry = files.get(url); if (entry?.gone) { calls.head += 1; throw notFound(); } return realHead(url); };
  return { sdk, files, calls, fetchImpl };
}

const storage = require("./studio/storage");
const blobEnv = { BLOB_STORE_ID: "store_secret_value_123", VERCEL: "1", VERCEL_ENV: "production" };

test("Private Blob store: server uploads are stored private, read through a signed link, deleted and confirmed gone", async (context) => {
  const fake = fakeBlob("private");
  storage._setBlobSdkForTests(fake.sdk);
  context.after(() => storage._setBlobSdkForTests(null));
  const result = await checks.blobCheck(blobEnv, fake.fetchImpl);
  assert.equal(result.ok, true, JSON.stringify(result.steps, null, 1));
  assert.deepEqual(fake.calls.put, ["private"], "private is tried first, so nothing is ever made public by mistake");
  assert.equal(result.access, "private");
  assert.equal(fake.files.size, 0);
  assert.deepEqual(result.steps.map((s) => s.name), ["Store connection", "Upload", "Read back", "Delete", "Confirm deleted", "Cached copy after delete"]);
  assert.equal(result.connection.auth, "store ID + Vercel OIDC");
  assert.ok(!JSON.stringify(result).includes("store_secret_value_123"), "setting values are never returned");
});

test("Public Blob store: the refused private attempt stores nothing, then public is used and remembered", async (context) => {
  const fake = fakeBlob("public");
  storage._setBlobSdkForTests(fake.sdk);
  context.after(() => storage._setBlobSdkForTests(null));
  const result = await checks.blobCheck(blobEnv, fake.fetchImpl);
  assert.equal(result.ok, true, JSON.stringify(result.steps, null, 1));
  assert.deepEqual(fake.calls.put, ["private", "public"]);
  await storage.putFile(blobEnv, { kind: "selftest", body: Buffer.from("x"), contentType: "image/png" });
  assert.deepEqual(fake.calls.put.slice(2), ["public"], "detected mode is reused");
  assert.deepEqual(storage.blobAccessOrder({ ...blobEnv, BLOB_ACCESS: "private" }), ["private"], "BLOB_ACCESS overrides detection");
});

test("Storage check names the failing step and shows the exact error", async (context) => {
  context.after(() => storage._setBlobSdkForTests(null));
  const denied = Object.assign(new Error("Vercel Blob: Access denied, please provide a valid token for this resource."), { name: "BlobAccessError" });
  let fake = fakeBlob("private", { failPut: denied });
  storage._setBlobSdkForTests(fake.sdk);
  let result = await checks.blobCheck(blobEnv, fake.fetchImpl);
  assert.equal(result.ok, false);
  assert.equal(result.failedStep, "Upload");
  assert.match(result.error, /^BlobAccessError · Vercel Blob: Access denied/);
  assert.deepEqual(fake.calls.put, ["private"], "only access-mode refusals are retried");

  fake = fakeBlob("private", { failDel: true });
  storage._setBlobSdkForTests(fake.sdk);
  result = await checks.blobCheck(blobEnv, fake.fetchImpl);
  assert.equal(result.failedStep, "Delete");
  assert.equal(result.steps.find((s) => s.name === "Confirm deleted").ok, false, "a file that wasn't deleted is reported as still there");

  fake = fakeBlob("public", { cdnKeeps: true });
  storage._setBlobSdkForTests(fake.sdk);
  result = await checks.blobCheck(blobEnv, fake.fetchImpl);
  assert.equal(result.ok, true, "a cached CDN copy is a warning, not a failure");
  const cached = result.steps.find((s) => s.name === "Cached copy after delete");
  assert.equal(cached.warning, true);
  assert.match(cached.detail, /cached copy was still served/);

  result = await checks.blobCheck({ VERCEL: "1" }, fake.fetchImpl);
  assert.equal(result.failedStep, "Store connection");
});

test("Sensitive files are private only: no public fallback, and BLOB_ACCESS can't make them public", async (context) => {
  context.after(() => storage._setBlobSdkForTests(null));
  const fake = fakeBlob("public");
  storage._setBlobSdkForTests(fake.sdk);
  for (const kind of ["upload", "ai", "print_file", "preview", "license_proof", "mockup_base", "customer_upload"]) {
    await assert.rejects(storage.putFile(blobEnv, { kind, body: Buffer.from("x"), contentType: "image/png" }), (error) => error.status === 503 && /must be stored privately/.test(error.message), kind);
    await assert.rejects(storage.putFile({ ...blobEnv, BLOB_ACCESS: "public" }, { kind, body: Buffer.from("x"), contentType: "image/png" }), /must be stored privately/, `${kind} with BLOB_ACCESS=public`);
  }
  assert.ok(fake.calls.put.every((access) => access === "private"), "a sensitive file is never even attempted as public");
  assert.equal(fake.files.size, 0, "nothing was stored");
  const thumb = await storage.putFile(blobEnv, { kind: "thumbnail", body: Buffer.from("x"), contentType: "image/png" });
  assert.equal(thumb.access, "public", "designated non-sensitive kinds may use a public store");
  assert.deepEqual([...storage.PUBLIC_FALLBACK_KINDS].sort(), ["mockup_render", "selftest", "thumbnail"]);
});

test("AI images and supplier photo imports now save to a private store", async (context) => {
  context.after(() => storage._setBlobSdkForTests(null));
  const fake = fakeBlob("private");
  storage._setBlobSdkForTests(fake.sdk);
  const source = async () => new Response(Buffer.from("png-bytes"), { status: 200, headers: { "content-type": "image/png" } });
  const ai = await storage.fetchToStorage(blobEnv, { kind: "ai", url: "https://images.example/ai.png", fetchImpl: source });
  const photo = await storage.fetchToStorage(blobEnv, { kind: "upload", url: "https://supplier.example/photo.png", maxBytes: 20 * 1024 * 1024, fetchImpl: source });
  for (const file of [ai, photo]) {
    assert.equal(file.access, "private");
    assert.match(file.url, /\.private\.blob\.vercel-storage\.com\//);
  }
  assert.deepEqual(fake.calls.put, ["private", "private"]);
  // Existing signed links keep working for stored private files.
  assert.match(await storage.signedReadUrl(blobEnv, ai.url), /\?signed=1$/);
});

test("Errors and logs are scrubbed of tokens, signed links and contact details", () => {
  const { redact } = require("./studio/redact");
  const raw = [
    "GET https://store1.private.blob.vercel-storage.com/studio/upload/a.png?vercel-blob-signature=abc123&expires=1",
    "token vercel_blob_rw_ABCdef123_456XYZ failed", "shpat_0123456789abcdef", "Authorization: Bearer abc.def.ghi",
    "client_secret=s3cr3t", '{"password":"hunter2"}', "jane.doe@example.com called 518-555-0142",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"
  ].join("\n");
  const clean = redact(raw);
  for (const secret of ["abc123", "vercel_blob_rw_ABCdef123", "shpat_0123", "abc.def.ghi", "s3cr3t", "hunter2", "jane.doe@example.com", "518-555-0142", "sflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV"]) {
    assert.ok(!clean.includes(secret), `${secret} leaked: ${clean}`);
  }
  assert.match(clean, /studio\/upload\/a\.png\?\[redacted\]/, "the file path stays readable");
  assert.equal(redact("Upgraded 2026-12-13 from version 6 to 7"), "Upgraded 2026-12-13 from version 6 to 7", "dates survive");
});
