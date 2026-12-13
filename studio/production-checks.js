"use strict";

// Owner-run production checks (Studio → Settings → Production checks). Each check runs only when the owner
// presses its button and confirms. Nothing here publishes, orders, buys or changes prices.
//   POST /checks/blob             : upload a 70-byte test file, read it back, delete it, confirm it's gone.
//   POST /checks/shopify-images   : create or update ONE draft test product (two colors, one image each) and
//                                   read back what Shopify stored for the product and each variant.
//   POST /checks/shopify-images/remove : delete that test product (only if it is still a tagged draft).

const storage = require("./storage");
const shopify = require("./shopify-admin");
const { redact } = require("./redact");

const TEST_TAG = "iconic-studio-selftest";
const TEST_TITLE = "Iconic Studio test: image check (draft, do not publish)";
// 1×1 PNG.
const TEST_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const SITE = "https://www.iconicdesignstudios.com";

class CheckError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// The exact error, as the Blob SDK or Shopify reported it (error class, HTTP status, message, cause).
// Credentials never appear in these messages: the SDK doesn't echo tokens, and env values are never read here.
function describeError(error) {
  const parts = [];
  if (error?.name && error.name !== "Error") parts.push(error.name);
  if (error?.status) parts.push(`HTTP ${error.status}`);
  parts.push(String(error?.message || error));
  if (error?.cause?.message) parts.push(`cause: ${error.cause.message}`);
  return redact(parts.join(" · "));
}

async function step(steps, name, fn, { warnOnly = false } = {}) {
  const started = Date.now();
  try {
    const detail = await fn();
    steps.push({ name, ok: true, ms: Date.now() - started, detail: detail || "" });
    return true;
  } catch (error) {
    const detail = describeError(error);
    if (!warnOnly) console.error(`Production check step failed: ${name}: ${detail}`);
    steps.push({ name, ok: warnOnly, warning: warnOnly || undefined, ms: Date.now() - started, detail });
    return false;
  }
}

// Which Blob settings are present, by NAME only (values are never read out or returned).
function blobConnection(env) {
  const present = ["BLOB_READ_WRITE_TOKEN", "BLOB_STORE_ID", "VERCEL_OIDC_TOKEN", "BLOB_ACCESS"].filter((name) => String(env[name] || "").trim());
  const auth = storage.blobAuth(env);
  return {
    mode: storage.storageMode(env),
    auth: auth === "token" ? "read-write token" : auth === "oidc" ? "store ID + Vercel OIDC" : "none",
    variablesPresent: present,
    accessOrder: storage.storageMode(env) === "blob" ? storage.blobAccessOrder(env, "selftest") : null,
    environment: env.VERCEL_ENV || (env.VERCEL ? "vercel" : "local")
  };
}

async function blobCheck(env, fetchImpl) {
  const connection = blobConnection(env);
  const mode = connection.mode;
  const steps = [];
  const finish = (extra = {}) => {
    const failed = steps.find((s) => !s.ok);
    return { ok: !failed, failedStep: failed?.name || null, error: failed?.detail || null, mode, connection, ...extra, steps };
  };
  await step(steps, "Store connection", async () => {
    if (mode === "none") throw new Error("No Blob settings found in this deployment (BLOB_READ_WRITE_TOKEN or BLOB_STORE_ID).");
    return mode === "blob" ? `Vercel Blob via ${connection.auth} · settings present: ${connection.variablesPresent.join(", ") || "none"} · ${connection.environment}` : "local disk (development)";
  });
  if (mode === "none") return finish();
  let file = null;
  await step(steps, "Upload", async () => {
    file = await storage.putFile(env, { kind: "selftest", body: TEST_PNG, contentType: "image/png" });
    return `${file.bytes} bytes → ${file.key}${file.access ? ` · stored as ${file.access}` : ""}`;
  });
  if (!file) return finish();
  const access = mode !== "blob" ? "local" : storage.isPrivateBlobUrl(file.url) ? "private" : "public";
  const readOnce = async () => {
    if (mode !== "blob") return { status: 200, body: storage.readLocalFile(file.key, env).body };
    const res = await fetchImpl(await storage.signedReadUrl(env, file.url, { ttlMs: 60000 }), { cache: "no-store", signal: AbortSignal.timeout(15000) });
    const body = Buffer.from(await res.arrayBuffer().catch(() => new ArrayBuffer(0)));
    return { status: res.status, body, cache: res.headers.get("x-vercel-cache") || res.headers.get("cf-cache-status") || null };
  };
  await step(steps, "Read back", async () => {
    const { status, body } = await readOnce();
    if (status !== 200) throw new Error(`${access === "private" ? "signed link" : "public link"} returned HTTP ${status}`);
    if (!body.equals(TEST_PNG)) throw new Error(`content differs (${body.length} bytes)`);
    return `content matches (${access === "private" ? "via a 1-minute signed link" : access === "public" ? "via the public link" : "from disk"})`;
  });
  await step(steps, "Delete", async () => {
    await storage.deleteFile(env, { storage: file.storage, url: file.url, storage_key: file.key });
    return "deleted";
  });
  await step(steps, "Confirm deleted", async () => {
    if (mode === "blob") {
      // head() asks the store itself (not the CDN), so it's the authoritative answer.
      const { head } = storage.blobSdk();
      const still = await head(file.url, storage.blobOptions(env)).then(() => true, (error) => {
        if (/not.?found|does not exist/i.test(`${error.name} ${error.message}`)) return false;
        throw error;
      });
      if (still) throw new Error("the store still lists the file");
      return "the store no longer has it";
    }
    try {
      storage.readLocalFile(file.key, env);
    } catch {
      return "no longer on disk";
    }
    throw new Error("file still exists");
  });
  if (mode === "blob") {
    // Informational: a CDN can keep serving a cached copy for a while after deletion. Never fails the check.
    await step(steps, "Cached copy after delete", async () => {
      const { status, cache } = await readOnce();
      if (status === 200) throw new Error(`a cached copy was still served (HTTP 200${cache ? `, cache ${cache}` : ""}); it expires on its own`);
      return `link no longer works (HTTP ${status})`;
    }, { warnOnly: true });
  }
  return finish({ access, operations: mode === "blob" ? "1 upload, 2 reads, 1 delete, 1 lookup" : "local disk" });
}

async function findTestProduct(env, fetchImpl) {
  const data = await shopify.graphql(env, fetchImpl, `query($q: String!) { products(first: 5, query: $q) { nodes { id title status tags } } }`, { q: `tag:${TEST_TAG}` });
  return data.products.nodes.find((p) => p.tags.includes(TEST_TAG)) || null;
}

const PRODUCT_QUERY = `query($id: ID!) {
  product(id: $id) {
    id title status publishedAt onlineStoreUrl tags
    media(first: 10) { nodes { id alt mediaContentType status } }
    variants(first: 10) { nodes { id title sku media(first: 3) { nodes { id alt status } } } }
  }
}`;

function testListing(site) {
  const images = [
    { url: `${site}/images/shirts.jpg`, alt: `${TEST_TITLE} - Navy`, color: "Navy" },
    { url: `${site}/images/tumblers.jpg`, alt: `${TEST_TITLE} - White`, color: "White" }
  ];
  return {
    title: TEST_TITLE,
    descriptionHtml: "<p>Created by Studio → Settings → Production checks to confirm that product and variant images reach Shopify. Safe to delete.</p>",
    productType: "Test",
    vendor: "Iconic Design Studios",
    tags: [TEST_TAG],
    seoTitle: TEST_TITLE,
    seoDescription: "Internal test product.",
    options: [{ name: "Color", values: ["Navy", "White"] }],
    variants: images.map((image, index) => ({
      optionValues: [{ optionName: "Color", name: image.color }], price: "1.00", sku: `SELFTEST-${index + 1}`, imageUrl: image.url
    })),
    images,
    requiresShipping: false
  };
}

async function shopifyImageCheck(env, fetchImpl, { site = SITE, waitMs = 3000, attempts = 8 } = {}) {
  if (!shopify.adminConfig(env).configured) throw new CheckError(503, "Shopify Admin access isn't set up.");
  const steps = [];
  let product = null;
  let existing = null;
  let fellBack = false;
  await step(steps, "Find earlier test product", async () => {
    existing = await findTestProduct(env, fetchImpl);
    if (existing && existing.status !== "DRAFT") throw new Error(`the test product is ${existing.status}, not a draft: not touching it`);
    return existing ? `updating ${existing.id}` : "none: creating one";
  });
  if (existing && existing.status !== "DRAFT") return { ok: false, steps };
  const listing = testListing(site);
  await step(steps, existing ? "Update draft test product" : "Create draft test product", async () => {
    // Detect the fallback: if Shopify refuses variant images, upsertDraftProduct retries without them.
    const spy = async (url, init) => {
      const response = await fetchImpl(url, init);
      if (init?.body && /variants/.test(init.body) && !/"file"/.test(init.body)) fellBack = true;
      return response;
    };
    product = await shopify.upsertDraftProduct(env, spy, listing, { productId: existing?.id || null });
    if (product.status !== "DRAFT") throw new Error(`status ${product.status}`);
    return `${product.id} (DRAFT)${fellBack ? ": Shopify refused variant images, so it was saved with gallery images only" : ""}`;
  });
  if (!product) return { ok: false, steps };
  let details = null;
  await step(steps, "Shopify processed the images", async () => {
    for (let i = 0; i < attempts; i += 1) {
      details = (await shopify.graphql(env, fetchImpl, PRODUCT_QUERY, { id: product.id })).product;
      const states = details.media.nodes.map((m) => m.status);
      if (states.length && states.every((s) => s === "READY" || s === "FAILED")) break;
      if (i < attempts - 1) await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    const states = details.media.nodes.map((m) => m.status);
    if (states.some((s) => s === "FAILED")) throw new Error(`media states: ${states.join(", ")}`);
    if (!states.length) throw new Error("no media on the product");
    return `${states.length} image${states.length === 1 ? "" : "s"}: ${states.join(", ")}`;
  });
  await step(steps, "Each color variant has its own image", async () => {
    if (!details) throw new Error("product not read");
    const rows = details.variants.nodes.map((v) => `${v.title}: ${v.media.nodes.length ? v.media.nodes[0].alt || "image" : "no image"}`);
    const missing = details.variants.nodes.filter((v) => !v.media.nodes.length);
    if (missing.length) throw new Error(rows.join("; "));
    const distinct = new Set(details.variants.nodes.map((v) => v.media.nodes[0].id));
    if (distinct.size !== details.variants.nodes.length) throw new Error(`variants share an image (${rows.join("; ")})`);
    return rows.join("; ");
  });
  await step(steps, "Still an unpublished draft", async () => {
    if (!details) throw new Error("product not read");
    if (details.status !== "DRAFT" || details.publishedAt || details.onlineStoreUrl) throw new Error(`status ${details.status}, published ${details.publishedAt || "no"}`);
    return "DRAFT, not published";
  });
  return { ok: steps.every((s) => s.ok), productId: product.id, adminUrl: shopify.adminProductUrl(env, product.id), fellBack, steps };
}

async function removeTestProduct(env, fetchImpl) {
  const existing = await findTestProduct(env, fetchImpl);
  if (!existing) return { removed: false, detail: "No test product found." };
  if (existing.status !== "DRAFT" || !existing.tags.includes(TEST_TAG) || existing.title !== TEST_TITLE) {
    throw new CheckError(409, "The product tagged for testing isn't an untouched draft test product, so it was left alone.");
  }
  const data = await shopify.graphql(env, fetchImpl, `mutation($input: ProductDeleteInput!) { productDelete(input: $input) { deletedProductId userErrors { message } } }`, { input: { id: existing.id } });
  if (data.productDelete.userErrors?.length) throw new CheckError(400, `Shopify: ${data.productDelete.userErrors[0].message}`);
  return { removed: true, productId: data.productDelete.deletedProductId };
}

async function handleProductionChecks({ request, route, method, env, fetchImpl, db, repo, send, readJson, response }) {
  if (!route.startsWith("/checks/")) return false;
  if (method !== "POST") throw new CheckError(405, "Method not allowed.");
  const body = await readJson(request);
  if (body?.confirm !== true) throw new CheckError(400, "Confirm the check first.");
  let result;
  if (route === "/checks/blob") result = await blobCheck(env, fetchImpl);
  else if (route === "/checks/shopify-images") result = await shopifyImageCheck(env, fetchImpl);
  else if (route === "/checks/shopify-images/remove") result = await removeTestProduct(env, fetchImpl);
  else if (route.startsWith("/checks/personalization/")) {
    result = await require("./personalization-checks").handlePersonalizationChecks({ route, env, fetchImpl, db, repo, body });
    if (!result) return false;
  } else return false;
  await repo.logApproval("production_check", route.replace("/checks/", ""), "run", "approved", null, { ok: result.ok ?? result.removed });
  await send(response, 200, result);
  return true;
}

module.exports = { handleProductionChecks, blobCheck, shopifyImageCheck, removeTestProduct, CheckError, TEST_TAG, TEST_TITLE };
