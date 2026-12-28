"use strict";

// Studio data API (designs, collections, customized products, uploads, AI, research).
// Called by routes.js only after the session check. Mutations require same-origin requests.

const { getDatabase, databaseUrl } = require("./db");
const { createRepo } = require("./repo");
const storage = require("./storage");
const ideogram = require("./ideogram");
const perplexity = require("./research");
const { createYoycolClient, createYoycolTemplateWriter, readCredentials } = require("./yoycol");
const { normalizeProduct } = require("./catalog");
const { handleCommerceApi } = require("./commerce");
const imageProviders = require("./image-providers");
const { handleWorkflowApi } = require("./workflow");
const { handleAutomationApi } = require("./automation");
const { handleLibraryApi, present: presentDesign, approve: approveDesign } = require("./library-api");
const designLibrary = require("./design-library");
const { profilesForProduct } = require("./placements");
const shopifyAdmin = require("./shopify-admin");
const { sanitizeIdentity } = require("./identity");
const productLibrary = require("./product-library");
const { handleProductLibraryApi } = require("./product-library-api");
const { handleMockupsApi } = require("./mockups-api");
const { handleProductionChecks } = require("./production-checks");
const { handlePersonalizationStudio } = require("./personalization-api");
const { handleOrdersApi } = require("./orders-api");

const MAX_JSON_BYTES = 256 * 1024;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readBody(request, limit = MAX_JSON_BYTES) {
  if (request.body && typeof request.body === "object" && !Buffer.isBuffer(request.body)) return request.body;
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new ApiError(413, "Request body is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(request, limit = MAX_JSON_BYTES) {
  const raw = await readBody(request, Math.min(limit, 3 * 1024 * 1024));
  if (!Buffer.isBuffer(raw)) return raw;
  if (!raw.length) return {};
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    throw new ApiError(400, "Request body must be valid JSON.");
  }
}

function yoycolCredentials(env) {
  const credentials = readCredentials(env);
  if (!credentials) throw new ApiError(503, "Yoycol API keys are not configured.");
  return credentials;
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

// Cleans the placement data saved for a customized product.
function sanitizePlacements(placements) {
  if (!Array.isArray(placements)) throw new ApiError(400, "Placements must be a list.");
  return placements.slice(0, 20).map((item) => {
    const mode = ["artwork", "pattern", "none"].includes(item?.mode) ? item.mode : "none";
    const printFile = item?.printFile && item.printFile.assetId
      ? {
        assetId: String(item.printFile.assetId),
        url: String(item.printFile.url || "").split("?")[0],
        width: Math.round(clampNumber(item.printFile.width, 1, 30000, 0)),
        height: Math.round(clampNumber(item.printFile.height, 1, 30000, 0)),
        left: Math.round(clampNumber(item.printFile.left, 0, 60000, 0)),
        top: Math.round(clampNumber(item.printFile.top, 0, 60000, 0))
      }
      : null;
    return {
      placement: String(item?.placement || "").slice(0, 60),
      label: String(item?.label || item?.placement || "").slice(0, 60),
      mode,
      designId: item?.designId ? String(item.designId) : null,
      transform: {
        x: clampNumber(item?.transform?.x, -60000, 60000, 0),
        y: clampNumber(item?.transform?.y, -60000, 60000, 0),
        scale: clampNumber(item?.transform?.scale, 0.001, 200, 1),
        rotation: clampNumber(item?.transform?.rotation, -360, 360, 0)
      },
      pattern: {
        scale: clampNumber(item?.pattern?.scale, 0.01, 200, 1),
        rotation: clampNumber(item?.pattern?.rotation, -360, 360, 0),
        offsetX: clampNumber(item?.pattern?.offsetX, -60000, 60000, 0),
        offsetY: clampNumber(item?.pattern?.offsetY, -60000, 60000, 0)
      },
      dpiEstimate: item?.dpiEstimate === null || item?.dpiEstimate === undefined ? null : Math.round(clampNumber(item.dpiEstimate, 0, 100000, 0)),
      printFile
    };
  }).filter((item) => item.placement);
}

// Fetches a Yoycol product (with print areas and variants) and caches it in the database.
async function syncYoycolProduct(env, fetchImpl, repo, externalId) {
  const client = createYoycolClient({ ...yoycolCredentials(env), fetchImpl });
  const detail = await client.getProduct(externalId, { includeVariants: true });
  if (!detail?.product) throw new ApiError(404, "Yoycol product not found.");
  const product = normalizeProduct(detail.product);
  const saved = await repo.upsertSupplierProduct("yoycol", product);
  await repo.upsertVariants(saved.id, (detail.variants || []).map((variant) => ({
    id: variant.id, skuCode: variant.skuCode, color: variant.color, colorRgb: variant.colorRgb, size: variant.size,
    price: variant.salesPrice, currency: variant.currency, sellable: variant.onlineStatus !== false, weightKg: variant.weight
  })));
  return saved;
}

async function serviceStatus(env, repo) {
  return {
    database: { connected: true, kind: databaseUrl(env) ? "neon" : "local" },
    storage: { mode: storage.storageMode(env), auth: storage.blobAuth(env) },
    ideogram: { configured: Boolean(ideogram.readKey(env)) },
    imageProviders: await imageProviders.listProviders(env, repo),
    perplexity: { configured: Boolean(String(env.PERPLEXITY_API_KEY || "").trim()) },
    yoycol: { configured: Boolean(readCredentials(env)), templatesAllowed: (await repo.getSetting("yoycol_templates_allowed", false)) === true },
    shopify: { configured: shopifyAdmin.adminConfig(env).configured, domain: shopifyAdmin.adminConfig(env).domain || null },
    salesPriceVerified: (await repo.getSetting("salesprice_verified", false)) === true,
    stats: await repo.stats(),
    usage: await repo.usageSummary()
  };
}

async function handleDataApi({ request, response, route, url, env, fetchImpl, send: rawSend, assertSameOrigin }) {
  const method = request.method;
  // Private Blob files are returned as short-lived signed links (stored URLs stay permanent).
  const send = async (res, status, payload, headers) => rawSend(res, status, storage.storageMode(env) === "blob" ? await storage.signUrlsDeep(env, payload, 60 * 60 * 1000) : payload, headers);
  if (method !== "GET") assertSameOrigin(request);

  // Local file serving (only when Blob isn't connected).
  const fileMatch = route.match(/^\/files\/(studio\/.+)$/);
  if (method === "GET" && fileMatch) {
    const { body, contentType } = storage.readLocalFile(decodeURIComponent(fileMatch[1]), env);
    response.writeHead(200, { "Content-Type": contentType, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" });
    response.end(body);
    return true;
  }

  // Vercel Blob direct browser uploads: the server issues a short-lived, path-scoped
  // presigned upload (works with both token and OIDC store credentials).
  if (method === "POST" && route === "/uploads/blob") {
    if (storage.storageMode(env) !== "blob") throw new ApiError(503, "Vercel Blob isn't connected.");
    const body = await readJson(request);
    if (body?.type !== "blob.generate-presigned-url") throw new ApiError(400, "Unsupported upload request.");
    const { handleUploadPresigned } = require("@vercel/blob/client");
    const { issueSignedToken } = require("@vercel/blob");
    const allowedContentTypes = Object.keys(storage.ALLOWED_TYPES);
    const result = await handleUploadPresigned({
      body,
      request,
      getSignedToken: async (pathname) => {
        if (!/^studio\/[a-z_]+\/[\w.-]+$/.test(pathname)) throw new ApiError(400, "Invalid upload path.");
        const token = await issueSignedToken({
          pathname, operations: ["put"], allowedContentTypes, maximumSizeInBytes: storage.MAX_FILE_BYTES,
          validUntil: Date.now() + 15 * 60 * 1000, ...storage.blobOptions(env)
        });
        return { token, urlOptions: { addRandomSuffix: true, allowedContentTypes, maximumSizeInBytes: storage.MAX_FILE_BYTES } };
      }
    });
    await send(response, 200, result);
    return true;
  }

  // Local uploads (development): raw file body.
  if (method === "POST" && route === "/uploads/local") {
    if (storage.storageMode(env) !== "local") throw new ApiError(400, "Use direct Blob uploads in production.");
    const contentType = String(request.headers["content-type"] || "").split(";")[0].trim();
    const body = await readBody(request, storage.MAX_FILE_BYTES);
    const kind = String(url.searchParams.get("kind") || "upload");
    await send(response, 200, await storage.putFile(env, { kind, body, contentType }));
    return true;
  }

  const db = await getDatabase(env);
  const repo = createRepo(db);

  // Live end-to-end checks of every integration. Read-only: nothing is created or saved.
  if (method === "GET" && route === "/services/check") {
    const timed = async (fn) => {
      const started = Date.now();
      try { return { ok: true, ms: Date.now() - started, ...(await fn()), ms: Date.now() - started }; }
      catch (error) { return { ok: false, ms: Date.now() - started, error: error.message }; }
    };
    const checks = {
      database: await timed(async () => ({ detail: (await db.query("SELECT count(*)::int AS n FROM designs"))[0].n + " designs" })),
      storage: await timed(async () => {
        if (storage.storageMode(env) !== "blob") return { detail: `mode: ${storage.storageMode(env)}` };
        const asset = (await db.query("SELECT url FROM assets ORDER BY created_at DESC LIMIT 1"))[0];
        if (!asset) return { detail: "connected (no files yet)" };
        const signed = await storage.signedReadUrl(env, asset.url, { ttlMs: 60000 });
        // GET (the link is signed for "get"; Blob signs HEAD separately), fetching only the first byte.
        const res = await fetchImpl(signed, { method: "GET", headers: { Range: "bytes=0-0" }, signal: AbortSignal.timeout(15000) });
        if (!res.ok) throw new Error(`Signed file link returned HTTP ${res.status}`);
        await res.arrayBuffer().catch(() => null);
        return { detail: "signed private file link works over HTTPS" };
      }),
      yoycol: await timed(async () => {
        const client = createYoycolClient({ ...yoycolCredentials(env), fetchImpl });
        return { detail: `${(await client.listShippingLevels()).length} shipping levels` };
      }),
      shopify: await timed(async () => {
        const check = await shopifyAdmin.connectionCheck(env, fetchImpl);
        if (check.missingScopes.length) throw new Error(`Missing scopes: ${check.missingScopes.join(", ")}`);
        return { detail: `${check.shop.myshopifyDomain} via ${check.app}${check.embedded ? " — WARNING: app is embedded; turn embedding off" : ", not embedded"}`, embedded: check.embedded };
      }),
      perplexity: await timed(async () => {
        const key = String(env.PERPLEXITY_API_KEY || "").trim();
        if (!key) throw new Error("PERPLEXITY_API_KEY not set");
        const res = await fetchImpl("https://api.perplexity.ai/v1/agent", {
          method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body: JSON.stringify({ preset: "fast", stream: false, input: [{ type: "message", role: "user", content: "Reply with the single word OK. Do not search the web." }] }),
          signal: AbortSignal.timeout(60000)
        });
        if (!res.ok) throw new Error(`Perplexity HTTP ${res.status}`);
        return { detail: "API key accepted" };
      }),
      ideogram: { ok: Boolean(ideogram.readKey(env)), detail: ideogram.readKey(env) ? "key present (not called: generation costs money)" : "not connected" }
    };
    await send(response, 200, { checkedAt: new Date().toISOString(), checks });
    return true;
  }

  // Upgrade log and current row counts (owner only).
  if (method === "GET" && route === "/database/status") {
    const { PROTECTED_TABLES } = require("./db");
    const counts = {};
    for (const table of PROTECTED_TABLES) counts[table] = Number((await db.query(`SELECT count(*)::int AS n FROM ${table}`, []))[0].n);
    await send(response, 200, { schemaVersion: await repo.getSetting("schema_version", null), migration: await repo.getSetting("migration_log", null), counts });
    return true;
  }

  if (method === "GET" && route === "/status") {
    await send(response, 200, await serviceStatus(env, repo));
    return true;
  }

  if (route === "/settings") {
    if (method === "PUT") {
      const body = await readJson(request);
      if (typeof body.yoycolTemplatesAllowed === "boolean") {
        await repo.setSetting("yoycol_templates_allowed", body.yoycolTemplatesAllowed);
        await repo.logApproval("setting", "yoycol_templates_allowed", "change", body.yoycolTemplatesAllowed ? "approved" : "rejected");
      }
    }
    await send(response, 200, { yoycolTemplatesAllowed: (await repo.getSetting("yoycol_templates_allowed", false)) === true });
    return true;
  }

  // ---------- assets ----------
  if (method === "POST" && route === "/assets") {
    const body = await readJson(request);
    const kind = ["upload", "ai", "typography", "pattern_tile", "pattern_svg", "print_file", "preview", "license_proof", "mockup", "mockup_base", "mockup_render", "thumbnail"].includes(body.kind) ? body.kind : null;
    if (!kind) throw new ApiError(400, "Invalid asset type.");
    let file;
    if (storage.storageMode(env) === "blob") file = await storage.describeBlobUpload(env, body.url);
    else {
      const key = String(body.key || "");
      const local = storage.readLocalFile(key, env);
      file = { storage: "local", key, url: `/api/studio/files/${key}`, bytes: local.body.length, contentType: local.contentType };
    }
    const asset = await repo.createAsset({
      kind, ...file,
      width: Number(body.width) || null, height: Number(body.height) || null,
      hasAlpha: typeof body.hasAlpha === "boolean" ? body.hasAlpha : null,
      meta: typeof body.meta === "object" && body.meta ? body.meta : {}
    });
    await send(response, 201, { asset });
    return true;
  }

  // ---------- selections ----------
  if (route === "/selections") {
    if (method === "POST") {
      const body = await readJson(request);
      const ids = (Array.isArray(body.productIds) ? body.productIds : [body.productId]).map(String).filter((id) => /^\d{1,20}$/.test(id)).slice(0, 50);
      if (!ids.length) throw new ApiError(400, "Choose a product.");
      for (const id of ids) {
        const product = (await repo.findSupplierProduct("yoycol", id)) || (await syncYoycolProduct(env, fetchImpl, repo, id));
        await repo.addSelection(product.id);
      }
    } else if (method !== "GET") throw new ApiError(405, "Method not allowed.");
    await send(response, 200, { selections: await repo.listSelections() });
    return true;
  }
  const selectionMatch = route.match(/^\/selections\/(\d+)$/);
  if (selectionMatch && method === "DELETE") {
    await repo.removeSelection(Number(selectionMatch[1]));
    await send(response, 200, { selections: await repo.listSelections() });
    return true;
  }

  // Product (print areas + variants + recorded costs), refreshed from Yoycol when needed.
  const productMatch = route.match(/^\/products\/(\d+)$/);
  if (productMatch && method === "GET") {
    let product = await repo.getSupplierProduct(Number(productMatch[1]));
    if (!product) throw new ApiError(404, "Product not found.");
    if (product.supplier_id === "yoycol" && (url.searchParams.get("refresh") === "1" || !product.print_areas?.length)) {
      product = await syncYoycolProduct(env, fetchImpl, repo, product.external_id);
    }
    // Placement profiles (verified / measured / default zones) travel with the product so every
    // placement tool uses the same library.
    await send(response, 200, { product: { ...product, placementProfiles: await profilesForProduct(db, product) }, variants: await repo.listVariantsWithCosts(product.id) });
    return true;
  }

  if (await handleLibraryApi({ request, route, url, db, repo, send, readJson, response })) return true;
  if (await handleProductLibraryApi({ request, route, url, env, fetchImpl, db, repo, send, readJson, response })) return true;
  // Blank official photos: one artwork-free Yoycol design per product, created only on an explicit, confirmed request.
  const yoycolBlankWriter = () => createYoycolTemplateWriter({ ...yoycolCredentials(env), fetchImpl }, { approved: true });
  if (await handleMockupsApi({ request, route, url, env, db, repo, send, readJson, response, fetchImpl, yoycolBlankWriter })) return true;
  if (await handleProductionChecks({ request, route, method, env, fetchImpl, db, repo, send, readJson, response })) return true;
  if (await handlePersonalizationStudio({ request, route, url, env, fetchImpl, db, repo, send, readJson, readBody, response })) return true;
  // Orders: Shopify orders, Yoycol submission (approval-gated), tracking and fulfillment.
  if (await handleOrdersApi({ request, route, url, env, fetchImpl, db, repo, send, readJson, response })) return true;

  // ---------- designs ----------
  if (route === "/designs") {
    if (method === "GET") {
      const limit = Math.min(500, Number(url.searchParams.get("limit")) || 200);
      const designs = await repo.listDesigns({
        status: url.searchParams.get("status") || undefined, kind: url.searchParams.get("kind") || undefined,
        search: (url.searchParams.get("q") || "").slice(0, 80) || undefined, collectionId: url.searchParams.get("collection") || undefined,
        tag: url.searchParams.get("tag") || undefined, source: url.searchParams.get("source") || undefined,
        licenseId: url.searchParams.get("license") || undefined, unlicensed: url.searchParams.get("unlicensed") === "1",
        attribute: (url.searchParams.get("attribute") || "").slice(0, 40) || undefined,
        limit, offset: Number(url.searchParams.get("offset")) || 0
      });
      await send(response, 200, { designs: designs.map(presentDesign), hasMore: designs.length === limit, total: await repo.countDesigns() });
      return true;
    }
    if (method === "POST") {
      const body = await readJson(request);
      if (!String(body.name || "").trim()) throw new ApiError(400, "Name the design.");
      // The library is permanent: the same file is stored once and reused, unless explicitly allowed.
      if (body.contentHash && body.allowDuplicate !== true) {
        const { exact } = await repo.findDuplicateDesigns({ contentHashes: [String(body.contentHash).toLowerCase()] });
        if (exact.length) throw Object.assign(new ApiError(409, `This file is already in your library as ${exact[0].code} (${exact[0].name}).`), { existing: exact[0] });
      }
      const design = await repo.createDesign({
        name: String(body.name).trim(), kind: body.kind, assetId: body.assetId || null, svgAssetId: body.svgAssetId || null,
        spec: typeof body.spec === "object" && body.spec ? body.spec : {}, tags: Array.isArray(body.tags) ? body.tags : [],
        status: body.status === "needs_review" ? "needs_review" : "draft", contentHash: body.contentHash, visualHash: body.visualHash,
        source: body.source, licenseId: body.licenseId && (await repo.getLicense(String(body.licenseId))) ? String(body.licenseId) : null,
        attributes: designLibrary.cleanAttributes(body.attributes || {})
      });
      if (body.collectionId) await repo.addDesignToCollection(body.collectionId, design.id);
      await send(response, 201, { design: presentDesign(await repo.getDesign(design.id)) });
      return true;
    }
  }
  // Pre-upload duplicate check for bulk uploads (hashes are computed in the browser).
  if (route === "/designs/duplicates" && method === "POST") {
    const body = await readJson(request);
    const list = (key, length) => (Array.isArray(body[key]) ? body[key] : []).map((h) => String(h).toLowerCase()).filter((h) => new RegExp(`^[0-9a-f]{${length}}$`).test(h)).slice(0, 1000);
    await send(response, 200, await repo.findDuplicateDesigns({ contentHashes: list("contentHashes", 64), visualHashes: list("visualHashes", 16), maxDistance: Math.min(10, Number(body.maxDistance) || 6) }));
    return true;
  }
  const designMatch = route.match(new RegExp(`^/designs/(${UUID})(/duplicate|/status)?$`));
  if (designMatch) {
    const [, id, action] = designMatch;
    if (!(await repo.getDesign(id))) throw new ApiError(404, "Design not found.");
    if (!action && method === "GET") {
      const design = await repo.getDesign(id);
      await send(response, 200, { design: presentDesign(design), suggestions: designLibrary.suggest(design, await repo.collectionsWithTags()) });
      return true;
    }
    if (!action && method === "PUT") {
      const body = await readJson(request);
      if (body.licenseId && !(await repo.getLicense(String(body.licenseId)))) throw new ApiError(404, "License not found.");
      const patch = {
        name: body.name, tags: body.tags, spec: body.spec, assetId: body.assetId, svgAssetId: body.svgAssetId, source: body.source,
        licenseId: body.licenseId === undefined ? undefined : body.licenseId ? String(body.licenseId) : null,
        attributes: body.attributes ? designLibrary.cleanAttributes(body.attributes) : undefined
      };
      await send(response, 200, { design: presentDesign(await repo.updateDesign(id, patch)) });
      return true;
    }
    if (action === "/duplicate" && method === "POST") {
      const body = await readJson(request);
      await send(response, 201, { design: await repo.duplicateDesign(id, { name: body.name }) });
      return true;
    }
    if (action === "/status" && method === "POST") {
      const body = await readJson(request);
      const design = await repo.getDesign(id);
      const updated = body.status === "approved" ? await approveDesign(repo, design, body.note) : await repo.setDesignStatus(id, body.status, body.note);
      await send(response, 200, { design: presentDesign(updated) });
      return true;
    }
  }

  // ---------- collections ----------
  if (route === "/collections") {
    if (method === "POST") {
      const body = await readJson(request);
      if (!String(body.name || "").trim()) throw new ApiError(400, "Name the collection.");
      await repo.createCollection({ name: String(body.name).trim(), description: body.description });
    } else if (method !== "GET") throw new ApiError(405, "Method not allowed.");
    await send(response, method === "POST" ? 201 : 200, { collections: await repo.listCollections() });
    return true;
  }
  const collectionMatch = route.match(new RegExp(`^/collections/(${UUID})(?:/designs(?:/(${UUID}))?)?$`));
  if (collectionMatch) {
    const [, id, designId] = collectionMatch;
    const collection = await repo.getCollection(id);
    if (!collection) throw new ApiError(404, "Collection not found.");
    const isDesigns = route.includes("/designs");
    if (!isDesigns && method === "GET") {
      await send(response, 200, { collection, designs: await repo.listDesigns({ collectionId: id }), products: await repo.listCustomized({ collectionId: id }) });
      return true;
    }
    if (!isDesigns && method === "PUT") {
      const body = await readJson(request);
      const identity = body.identity ? sanitizeIdentity(body.identity) : null;
      const newName = body.name !== undefined ? String(body.name || "").trim() : null;
      if (newName !== null && !newName) throw new ApiError(400, "Name the collection.");
      let shopifyRename = null;
      if (newName && newName !== collection.name && body.renameInShopify === true) {
        const shopifyAdmin = require("./shopify-admin");
        try {
          const match = await shopifyAdmin.findCollectionByTitle(env, fetchImpl, collection.name);
          shopifyRename = match ? { renamed: true, collection: await shopifyAdmin.renameCollection(env, fetchImpl, match.id, newName) } : { renamed: false, reason: "No Shopify collection has the old name." };
        } catch (error) { shopifyRename = { renamed: false, reason: error.message }; }
      }
      await send(response, 200, { collection: await repo.updateCollection(id, { name: newName || undefined, description: body.description, identity }), shopifyRename });
      return true;
    }
    if (!isDesigns && method === "DELETE") { await repo.deleteCollection(id); await send(response, 200, { deleted: true }); return true; }
    if (isDesigns && !designId && method === "POST") {
      const body = await readJson(request);
      if (!(await repo.getDesign(body.designId))) throw new ApiError(404, "Design not found.");
      await repo.addDesignToCollection(id, body.designId);
      await send(response, 200, { designs: await repo.listDesigns({ collectionId: id }) });
      return true;
    }
    if (isDesigns && designId && method === "DELETE") {
      await repo.removeDesignFromCollection(id, designId);
      await send(response, 200, { designs: await repo.listDesigns({ collectionId: id }) });
      return true;
    }
  }

  // ---------- customized products ----------
  if (route === "/customized") {
    if (method === "GET") {
      await send(response, 200, { products: await repo.listCustomized({ collectionId: url.searchParams.get("collection") || undefined, status: url.searchParams.get("status") === "archived" ? "archived" : undefined, limit: 500 }) });
      return true;
    }
    if (method === "POST") {
      const body = await readJson(request);
      const product = await repo.getSupplierProduct(Number(body.supplierProductId));
      if (!product) throw new ApiError(404, "Choose a product from your selections first.");
      const placements = sanitizePlacements(body.placements || []);
      const supplier = (await db.query("SELECT * FROM suppliers WHERE id = $1", [product.supplier_id]))[0];
      let decoration = productLibrary.DECORATION_METHODS[body.decoration] ? body.decoration : null;
      // Library products: default to the first decoration method that covers every placed area.
      if (!decoration && product.supplier_id !== "yoycol") {
        const used = placements.filter((p) => p.mode !== "none").map((p) => p.placement);
        const method = (product.details?.decorations || []).find((d) => (used.length ? d.method !== "none" && used.every((a) => d.areas.includes(a)) : d.method === "none"));
        decoration = method?.method || null;
      }
      const customized = await repo.createCustomized({
        name: String(body.name || `${product.name}`).trim(), supplierProductId: product.id, designId: body.designId || null,
        collectionId: body.collectionId || null, placements, quality: body.quality || {},
        fulfillment: body.fulfillment || productLibrary.fulfillmentFor(supplier, product.details),
        notes: body.notes || null, decoration, variantFilter: productLibrary.cleanVariantFilter(body.variantFilter)
      });
      const ready = placements.some((item) => item.mode !== "none") && placements.filter((item) => item.mode !== "none").every((item) => item.printFile);
      await send(response, 201, { product: ready ? await repo.updateCustomized(customized.id, { status: "print_files_ready" }) : customized });
      return true;
    }
  }
  const customMatch = route.match(new RegExp(`^/customized/(${UUID})(/approval|/archive|/restore|/yoycol-template|/yoycol-template/refresh)?$`));
  if (customMatch) {
    const [, id, action] = customMatch;
    const current = await repo.getCustomized(id);
    if (!current) throw new ApiError(404, "Customized product not found.");
    if (!action && method === "GET") { await send(response, 200, { product: current }); return true; }
    if ((action === "/archive" || action === "/restore") && method === "POST") {
      const body = await readJson(request);
      if (body.confirm !== true) throw new ApiError(400, "Confirm this product removal or restoration.");
      if (action === "/restore") {
        if (current.status !== "archived") throw new ApiError(409, "This product is not archived.");
        await send(response, 200, { product: await repo.restoreCustomized(id), shopifyRestored: false });
        return true;
      }
      const gids = [...new Set((await repo.getShopifyMappings(id)).map(m => m.shopify_product_gid).filter(Boolean))];
      if (gids.length > 1) throw new ApiError(409, "Multiple Shopify product links found. Review the mapping before removing this item.");
      let shopify = null;
      if (gids.length) {
        const other = await db.query("SELECT 1 FROM shopify_mappings WHERE shopify_product_gid = $1 AND customized_product_id <> $2 LIMIT 1", [gids[0], id]);
        if (other.length) throw new ApiError(409, "This Shopify listing is shared with another Studio product. Review the mapping before removing it.");
        shopify = await shopifyAdmin.archiveProduct(env, fetchImpl, gids[0]);
      }
      await send(response, 200, { product: await repo.archiveCustomized(id), shopify });
      return true;
    }
    if (current.status === "archived") throw new ApiError(409, "Restore this product before editing or approving it.");
    if (!action && method === "PUT") {
      const body = await readJson(request);
      const placements = body.placements ? sanitizePlacements(body.placements) : null;
      let status = body.status === "archived" ? "archived" : null;
      if (placements) {
        const active = placements.filter((item) => item.mode !== "none");
        status = status || (active.length && active.every((item) => item.printFile) ? "print_files_ready" : "draft");
      }
      const extra = {};
      if ("decoration" in body) extra.decoration = productLibrary.DECORATION_METHODS[body.decoration] ? body.decoration : null;
      if ("variantFilter" in body) extra.variantFilter = productLibrary.cleanVariantFilter(body.variantFilter);
      await send(response, 200, { product: await repo.updateCustomized(id, { name: body.name, designId: body.designId, collectionId: body.collectionId, quality: body.quality, fulfillment: body.fulfillment, notes: body.notes, ...extra, placements, status }) });
      return true;
    }
    if (action === "/approval" && method === "POST") {
      const body = await readJson(request);
      if (!["approved", "rejected", "pending"].includes(body.status)) throw new ApiError(400, "Invalid approval status.");
      // A failed quality review blocks approval unless the owner explicitly overrides it.
      if (body.status === "approved" && current.quality_review?.status === "fail" && body.override !== true) {
        const failed = (current.quality_review.checks || []).filter((c) => c.status === "fail").map((c) => `${c.label}: ${c.detail}`);
        throw new ApiError(400, `Quality review failed: ${failed.join(" ")} Fix it, or approve with an override.`);
      }
      await send(response, 200, { product: await repo.setCustomizedApproval(id, body.status, body.note) });
      return true;
    }
    if (action === "/yoycol-template" && method === "POST") {
      const body = await readJson(request);
      if (body.confirm !== true) throw new ApiError(400, "Confirm that you want to create this design in your Yoycol account.");
      // Duplicate prevention: one Yoycol design per print-file set unless explicitly forced.
      if (["mockup_requested", "mockup_ready"].includes(current.status) && body.force !== true) {
        throw new ApiError(409, current.status === "mockup_requested" ? "A Yoycol design is already being created for this product. Check its status instead." : "This product already has Yoycol mockups. Re-render its print files first to make a new design.");
      }
      const allowed = (await repo.getSetting("yoycol_templates_allowed", false)) === true;
      const writer = createYoycolTemplateWriter({ ...yoycolCredentials(env), fetchImpl }, { approved: allowed });
      if (current.supplier_id !== "yoycol") throw new ApiError(400, "This product isn't from Yoycol.");
      const active = (current.placements || []).filter((item) => item.mode !== "none");
      if (!active.length || !active.every((item) => item.printFile?.assetId)) throw new ApiError(400, "Render the print files first.");
      const layers = [];
      for (const item of active) {
        const asset = await repo.getAsset(item.printFile.assetId);
        if (!asset || !/^https:\/\//.test(asset.url)) throw new ApiError(400, "Print files must be stored in Vercel Blob (https links) before Yoycol can use them.");
        // Private store: Yoycol downloads the file asynchronously from a 24-hour signed link.
        const fileUrl = await storage.signedReadUrl(env, asset.url, { ttlMs: 24 * 60 * 60 * 1000 });
        layers.push({ placement: item.placement, layers: [{ url: fileUrl, scale: 1, left: item.printFile.left, top: item.printFile.top }] });
      }
      const { taskId, request: sent } = await writer.createTemplate({ spuCode: current.product_code, placements: layers });
      const template = await repo.recordTemplateTask({ customizedId: id, supplierId: "yoycol", taskId });
      await repo.updateCustomized(id, { status: "mockup_requested" });
      await repo.logApproval("customized_product", id, "create_supplier_template", "approved", null, { taskId, placements: sent.placements.length });
      await repo.logUsage("yoycol", "create_template", { meta: { customizedId: id, taskId } });
      await send(response, 202, { template, product: await repo.getCustomized(id) });
      return true;
    }
    if (action === "/yoycol-template/refresh" && method === "POST") {
      const template = current.supplier_template;
      if (!template?.task_id) throw new ApiError(400, "No Yoycol design has been requested for this product.");
      const allowed = (await repo.getSetting("yoycol_templates_allowed", false)) === true;
      const writer = createYoycolTemplateWriter({ ...yoycolCredentials(env), fetchImpl }, { approved: allowed });
      const [task] = await writer.queryTasks([template.task_id]);
      if (!task || task.status === "PROCESSING") { await send(response, 200, { pending: true, product: current }); return true; }
      if (task.status !== "SUCCESS") {
        await repo.updateTemplate(template.id, { status: "failed", failure: task.failureReasons || [{ failureReason: task.status }] });
        await send(response, 200, { pending: false, product: await repo.updateCustomized(id, { status: "mockup_failed" }) });
        return true;
      }
      const found = await writer.listTemplates({ keyword: task.designCode, spuCode: current.product_code });
      const match = (found?.records || []).find((record) => record.designCode === task.designCode);
      let mockups = [];
      if (match) {
        const detail = await writer.getTemplate(match.id);
        mockups = (detail?.variants || []).flatMap((variant) => (variant.mockupImage || []).map((image) => ({
          sku: variant.skuCode, view: image.directionName || String(image.direction ?? ""), url: image.url
        }))).filter((mockup) => /^https:\/\//.test(mockup.url || ""));
      }
      await repo.updateTemplate(template.id, { status: "success", designCode: task.designCode, templateId: match?.id, dpi: task.dpiResults || [] });
      await repo.replaceSupplierMockups(id, mockups);
      const quality = { ...(current.quality || {}), yoycolDpi: task.dpiResults || [] };
      await send(response, 200, { pending: false, product: await repo.updateCustomized(id, { status: "mockup_ready", quality }) });
      return true;
    }
  }

  // ---------- AI generation (Ideogram) ----------
  // ---------- AI image providers (optional; nothing here is required for other features) ----------
  if (route === "/ai/providers") {
    if (method === "PUT") {
      const body = await readJson(request);
      const current = await imageProviders.providerSettings(repo);
      const enabled = { ...current.enabled };
      for (const [id, on] of Object.entries(body.enabled || {})) if (imageProviders.PROVIDERS[id]) enabled[id] = on === true;
      const defaultProvider = imageProviders.PROVIDERS[body.defaultProvider] ? body.defaultProvider : current.defaultProvider;
      await repo.setSetting("image_providers", { enabled, defaultProvider });
      await repo.logApproval("setting", "image_providers", "change", "approved", null, { enabled, defaultProvider });
    } else if (method !== "GET") throw new ApiError(405, "Method not allowed.");
    await send(response, 200, { providers: await imageProviders.listProviders(env, repo) });
    return true;
  }
  if (method === "POST" && (route === "/ai/quote" || route === "/ai/generate")) {
    const body = await readJson(request);
    const provider = await imageProviders.resolveProvider(env, repo, body.provider);
    if (!provider) throw new ApiError(503, "No AI image provider is connected. Add a provider key in Vercel and switch it on in Settings, or use uploads, patterns and typography (free).");
    const fresh = await provider.quote(env, body, fetchImpl);
    if (route === "/ai/quote") {
      await send(response, 200, { quote: { ...fresh, provider: provider.id, providerLabel: provider.label } });
      return true;
    }
    const confirmed = Number(body.confirmedUsd);
    if (!Number.isFinite(confirmed) || confirmed <= 0) throw new ApiError(400, "Get a price quote and confirm it before generating.");
    if (fresh.usd > confirmed + 0.0001) throw new ApiError(409, `The price changed to $${fresh.usd.toFixed(2)}. Review the new quote.`);
    const result = await provider.generate(env, body, fetchImpl);
    await repo.logUsage(provider.id, fresh.transparent ? "generate_transparent" : "generate", { units: result.images.length || fresh.count, cost: fresh.usd, meta: result.meta || {} });
    const designs = [];
    for (const [index, image] of result.images.entries()) {
      const file = await storage.fetchToStorage(env, { kind: "ai", url: image.url, fetchImpl });
      const asset = await repo.createAsset({ kind: "ai", ...file, width: image.width, height: image.height, hasAlpha: image.hasAlpha, meta: { provider: provider.id, prompt: String(body.prompt || "").slice(0, 1500), ...(result.meta || {}) } });
      designs.push(await repo.createDesign({
        name: String(body.name || body.prompt).slice(0, 80) + (result.images.length > 1 ? ` #${index + 1}` : ""),
        kind: "ai", assetId: asset.id, status: "needs_review", tags: ["ai", provider.id],
        spec: { provider: provider.id, prompt: String(body.prompt || "").slice(0, 1500), aspectRatio: body.aspectRatio || "1x1", transparent: Boolean(image.hasAlpha) }
      }));
    }
    await send(response, 201, { designs, skipped: result.skipped || 0, costUsd: fresh.usd, provider: provider.id });
    return true;
  }

  // ---------- research (Perplexity) ----------
  if (route === "/research") {
    if (method === "GET") { await send(response, 200, { reports: await repo.listResearch() }); return true; }
    if (method === "POST") {
      const result = await perplexity.research(env, await readJson(request), fetchImpl);
      const report = await repo.saveResearch(result);
      await repo.logUsage("perplexity", `research_${result.preset}`, { cost: Number(result.usage?.cost?.total_cost) || null, meta: { topic: result.topic } });
      await send(response, 201, { report });
      return true;
    }
  }

  // ---------- research-to-merchandise workflows ----------
  if (await handleAutomationApi({ request, route, url, env, fetchImpl, db, repo, send, readJson, response })) return true;
  if (await handleWorkflowApi({ request, route, env, fetchImpl, db, repo, send, readJson, response })) return true;

  // ---------- pricing, listings, Shopify drafts ----------
  if (await handleCommerceApi({ request, route, url, env, fetchImpl, repo, send, readJson, response })) return true;

  return false;
}

module.exports = { handleDataApi, sanitizePlacements, ApiError };
