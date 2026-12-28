"use strict";

// Customer Personalization Engine: data and integration logic shared by the storefront API and the Studio.
// Nothing here publishes products, places supplier orders, sends email or charges anything.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const P = require("./personalization");
const CF = require("./customer-files");
const storage = require("./storage");
const shopify = require("./shopify-admin");
const { routeFor } = require("./fulfillment");
const { decorationFor, templateRefs, TEMPLATE_SELECT } = require("./mockups-api");
const { storefrontType } = require("./listing");

const { PersonalizationError } = P;
const json = (v) => JSON.stringify(v ?? null);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha = (v) => crypto.createHash("sha256").update(String(v)).digest("hex");
const DEFAULT_SETTINGS = { enabled: false, quotes: false, retention: { unorderedDays: 30, completedDays: 365 }, verifiedSuppliers: [], setupFee: null };
const REF_ATTR = "_Personalization ID";
const BULK_ATTR = "_Bulk ID";
const FEE_ATTR = "_Personalization fee for";

async function settings(repo) {
  const saved = await repo.getSetting("personalization", null);
  return { ...DEFAULT_SETTINGS, ...(saved || {}), retention: { ...DEFAULT_SETTINGS.retention, ...(saved?.retention || {}) } };
}

// ---------- templates ----------
function rowTemplate(row) {
  if (!row) return null;
  return { id: row.id, name: row.name, category: row.category, description: row.description, fields: row.fields, areas: row.areas, pricing: row.pricing, settings: row.settings, version: row.version, status: row.status, updated_at: row.updated_at };
}

// Which template applies to a customized product: its own setting → product assignment → its collection → its
// category → the Product Library's "can be personalized" fields. Only "ready" templates are used for customers.
async function resolveTemplate(db, customized, { includeDrafts = false } = {}) {
  const ok = (row) => row && (includeDrafts ? row.status !== "archived" : row.status === "ready");
  const pp = (await db.query("SELECT * FROM personalization_products WHERE customized_product_id = $1", [customized.id]))[0] || null;
  if (pp?.template_id) {
    const row = (await db.query("SELECT * FROM personalization_templates WHERE id = $1", [pp.template_id]))[0];
    if (ok(row)) return { template: rowTemplate(row), source: "product setting", settings: pp };
  }
  const product = (await db.query("SELECT id, name, subcategory, category_group, details FROM supplier_products WHERE id = $1", [customized.supplier_product_id]))[0] || {};
  const categories = [product.subcategory, product.category_group, storefrontType(product.subcategory, product.category_group)].filter(Boolean).map((c) => String(c).toLowerCase());
  const candidates = [
    ["product", String(customized.id)],
    ["collection", customized.collection_id ? String(customized.collection_id) : null],
    ...categories.map((c) => ["category", c])
  ].filter(([, target]) => target);
  for (const [scope, target] of candidates) {
    const row = (await db.query(`SELECT t.* FROM personalization_assignments a JOIN personalization_templates t ON t.id = a.template_id WHERE a.scope = $1 AND lower(a.target) = lower($2)`, [scope, target]))[0];
    if (ok(row)) return { template: rowTemplate(row), source: `${scope} assignment`, settings: pp };
  }
  const fromLibrary = P.templateFromLibrary(product.details?.personalization, product);
  if (fromLibrary) return { template: { id: null, version: 1, status: "ready", ...fromLibrary }, source: "Product Library fields", settings: pp };
  return { template: null, source: null, settings: pp };
}

// ---------- Shopify variant map ----------
// shopify_mappings rows → { baseGid → { supplierVariantId, levels: { P0: gid, P1: gid, … } } }.
async function variantMap(db, customizedId) {
  const rows = await db.query(`SELECT sm.shopify_product_gid, sm.shopify_variant_gid, sm.supplier_variant_id, sm.personalization_level, sv.color, sv.size
    FROM shopify_mappings sm LEFT JOIN supplier_variants sv ON sv.id = sm.supplier_variant_id
    WHERE sm.customized_product_id = $1 AND sm.shopify_variant_gid IS NOT NULL`, [customizedId]);
  const bySupplier = new Map();
  let productGid = null;
  for (const r of rows) {
    productGid = productGid || r.shopify_product_gid;
    const key = String(r.supplier_variant_id ?? r.shopify_variant_gid);
    const entry = bySupplier.get(key) || { supplierVariantId: r.supplier_variant_id, color: r.color, size: r.size, levels: {} };
    entry.levels[r.personalization_level || "P0"] = r.shopify_variant_gid;
    bySupplier.set(key, entry);
  }
  const byGid = new Map();
  for (const entry of bySupplier.values()) for (const gid of Object.values(entry.levels)) byGid.set(gid, entry);
  return { productGid, entries: [...bySupplier.values()], byGid };
}

async function customizedForShopifyProduct(db, productGid) {
  const row = (await db.query("SELECT customized_product_id FROM shopify_mappings WHERE shopify_product_gid = $1 LIMIT 1", [productGid]))[0];
  return row ? row.customized_product_id : null;
}

// ---------- the product's personalization plan (Studio and listing) ----------
async function productPlan(db, repo, customized) {
  const { template, source, settings: pp } = await resolveTemplate(db, customized, { includeDrafts: true });
  const product = await repo.getSupplierProduct(customized.supplier_product_id);
  const method = decorationFor(null, product, customized);
  const route = routeFor(customized);
  const s = await settings(repo);
  const capability = P.routeCapability(route, { verifiedSuppliers: s.verifiedSuppliers });
  if (!template) return { template: null, source, enabled: false, method, route, capability, plan: null };
  const variants = (await repo.listVariantsWithCosts(product.id)).filter((v) => v.available !== false);
  const colors = new Set(variants.map((v) => v.color).filter(Boolean));
  const sizes = new Set(variants.map((v) => v.size).filter(Boolean));
  const baseOptions = [colors.size > 1 ? { name: "Color" } : null, sizes.size > 1 ? { name: "Size" } : null].filter(Boolean);
  const overrides = pp?.plan?.overrides || {};
  const plan = P.planLevels(template, { baseOptions, baseVariantCount: Math.max(1, variants.length), methods: [method], overrides });
  const perOrder = (template.pricing?.rules || []).some((r) => r.basis === "per_order" && r.amount > 0);
  if (perOrder && !s.setupFee?.variants?.length) plan.problems.push("This template has one-time (per order) charges. Create the setup-fee product in Personalization → Settings first, or make those charges per item.");
  plan.ok = plan.problems.length === 0;
  return { template, source, enabled: Boolean(pp?.enabled), method, route, capability, plan, overrides, templateStatus: template.status };
}

// Adds the "Personalization" option to a listing (called when the Shopify draft is built).
// Level variants are listed after ALL Standard variants, so the storefront's first page of variants is the plain set.
// They are made to order: inventory isn't tracked on them, so personalization never multiplies stock.
function applyLevels(listing, levels) {
  if (!levels?.length) return listing;
  const realOptions = listing.options.filter((o) => o.name !== "Title");
  const base = listing.variants.map((v) => ({ ...v, optionValues: v.optionValues.filter((o) => o.optionName !== "Title") }));
  const variants = [];
  for (const level of levels) {
    for (const v of base) {
      variants.push({
        ...v,
        optionValues: [...v.optionValues, { optionName: "Personalization", name: level.label }],
        sku: level.index === 0 ? v.sku : `${v.sku}-${level.code}`,
        price: v.price === null ? null : Math.round((Number(v.price) + level.amount) * 100) / 100,
        personalizationLevel: level.code,
        inventoryTracked: false
      });
    }
  }
  return { ...listing, options: [...realOptions, { name: "Personalization", values: levels.map((l) => l.label) }], variants, personalizationLevels: levels };
}

// ---------- storefront configuration ----------
async function signed(env, url) {
  return url ? storage.signedReadUrl(env, url, { ttlMs: 60 * 60 * 1000 }) : null;
}

async function storefrontConfig({ env, db, repo, productGid }) {
  const customizedId = await customizedForShopifyProduct(db, productGid);
  if (!customizedId) return null;
  const customized = await repo.getCustomized(customizedId);
  const { template, plan, method, capability, enabled } = await productPlan(db, repo, customized);
  if (!template || !enabled || template.status !== "ready" || !plan.ok) return null;
  if (capability.status === "unverified") return null;
  const map = await variantMap(db, customizedId);
  const levels = (await db.query("SELECT levels FROM personalization_products WHERE customized_product_id = $1", [customizedId]))[0]?.levels || [];
  // Mockup Generator templates (ready) for this product give realistic previews; otherwise the area boxes are used.
  const rows = await db.query(`${TEMPLATE_SELECT} WHERE t.supplier_product_id = $1 AND t.status = 'ready' ORDER BY t.view, t.updated_at DESC`, [customized.supplier_product_id]);
  const views = [];
  for (const t of rows) {
    const refs = await templateRefs(db, t.settings || { layers: [] });
    const signedRefs = {};
    for (const [k, v] of Object.entries(refs)) signedRefs[k] = await signed(env, v);
    views.push({ id: t.id, view: t.view, color: t.base_color, colorHex: t.base_color_hex, template: { base_url: await signed(env, t.base_url), settings: t.settings, refs: signedRefs, base_color: t.base_color, base_color_hex: t.base_color_hex } });
  }
  // Only return the exact, current mockup tied to the saved photo perspective.
  // A multi-color product may use it only for its matching color; never show another color as the selected variant.
  const photoIds = new Set(template.areas.filter(a=>a.photoQuad && a.photoMockupId).map(a=>String(a.photoMockupId)));
  const perspectivePhotos = [];
  if (photoIds.size && customized.status === "mockup_ready") {
    const colors = new Set(map.entries.map(e=>e.color).filter(Boolean));
    const variants = await repo.listVariantsWithCosts(customized.supplier_product_id);
    for (const m of customized.mockups || []) {
      if (!photoIds.has(String(m.id))) continue;
      const color = m.color || variants.find(v=>v.sku === m.variant_sku)?.color || (colors.size === 1 ? [...colors][0] : null);
      if (colors.size > 1 && !color) continue;
      const url = await signed(env,m.url);
      if (url) perspectivePhotos.push({id:String(m.id),url,color});
    }
  }
  const s = await settings(repo);
  return {
    productGid,
    template: { id: template.id, version: template.version, name: template.name, fields: template.fields, areas: template.areas, settings: template.settings, proof: template.pricing.proof },
    pricing: { rules: template.pricing.rules.map((r) => ({ kind: r.kind, label: r.label, basis: r.basis })), tiers: template.pricing.tiers },
    levels: levels.map((l) => ({ code: l.code, amount: l.amount, label: l.label })),
    variants: map.entries.map((e) => ({ color: e.color, size: e.size, base: e.levels.P0, levels: e.levels })),
    method, methodLabel: P.DECORATION_LABELS[method] || method,
    views, perspectivePhotos,
    fonts: P.FONTS,
    maxUploadMB: Math.round(CF.MAX_UPLOAD_BYTES / 1024 / 1024),
    setupFee: Boolean(s.setupFee?.variants?.length),
    storage: storage.storageMode(env) === "blob" ? "blob" : "local"
  };
}

// ---------- customer files ----------
const LOCAL_KEY_RE = /^customer\/(incoming|studio)\/\d{4}-\d{2}\/[0-9a-f-]{36}\.bin$/;
function localPath(env, key) {
  if (!LOCAL_KEY_RE.test(key)) throw new PersonalizationError(400, "Invalid file reference.");
  return path.join(storage.localRoot(env), key);
}
function newLocalKey(prefix) {
  return `customer/${prefix}/${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}.bin`;
}
function saveLocalCiphertext(env, prefix, body) {
  if (storage.storageMode(env) !== "local") throw new PersonalizationError(400, "Direct uploads are used in production.");
  if (body.length > CF.MAX_UPLOAD_BYTES + 16) throw new PersonalizationError(413, "That file is too large.");
  const key = newLocalKey(prefix);
  const file = localPath(env, key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return { key };
}

// Presigned direct upload (Blob): path-scoped to customer/<prefix>/, ciphertext only, size-limited, 10 minutes.
async function presignCustomerUpload({ request, body, env, prefix }) {
  if (storage.storageMode(env) !== "blob") throw new PersonalizationError(503, "File storage isn't connected.");
  if (body?.type !== "blob.generate-presigned-url") throw new PersonalizationError(400, "Unsupported upload request.");
  const { handleUploadPresigned } = require("@vercel/blob/client");
  const { issueSignedToken } = storage.blobSdk();
  const allowedContentTypes = ["application/octet-stream"];
  const maximumSizeInBytes = CF.MAX_UPLOAD_BYTES + 16;
  return handleUploadPresigned({
    body, request,
    getSignedToken: async (pathname) => {
      if (!new RegExp(`^customer/${prefix}/[a-z0-9-]+\\.bin$`).test(pathname)) throw new PersonalizationError(400, "Invalid upload path.");
      const token = await issueSignedToken({ pathname, operations: ["put"], allowedContentTypes, maximumSizeInBytes, validUntil: Date.now() + 10 * 60 * 1000, ...storage.blobOptions(env) });
      return { token, urlOptions: { addRandomSuffix: true, allowedContentTypes, maximumSizeInBytes } };
    }
  });
}

async function readCiphertext(env, fetchImpl, source, prefix) {
  if (source?.localKey) {
    if (!source.localKey.startsWith(`customer/${prefix}/`)) throw new PersonalizationError(400, "Invalid file reference.");
    const file = localPath(env, source.localKey);
    if (!fs.existsSync(file)) throw new PersonalizationError(404, "Upload not found. Please upload it again.");
    return { storage: "local", key: source.localKey, url: null, body: fs.readFileSync(file) };
  }
  let parsed;
  try { parsed = new URL(String(source?.url || "")); } catch { throw new PersonalizationError(400, "Invalid upload reference."); }
  if (parsed.protocol !== "https:" || !parsed.hostname.endsWith(".private.blob.vercel-storage.com") || !parsed.pathname.startsWith(`/customer/${prefix}/`)) {
    throw new PersonalizationError(400, "Customer files must be in private storage.");
  }
  const url = `${parsed.origin}${parsed.pathname}`;
  // head() runs with this project's store credentials: it only succeeds for files in our own store.
  const info = await storage.blobSdk().head(url, storage.blobOptions(env)).catch(() => { throw new PersonalizationError(400, "Upload not found in this store."); });
  if (info.size > CF.MAX_UPLOAD_BYTES + 16) throw new PersonalizationError(413, "That file is too large.");
  const res = await fetchImpl(await storage.signedReadUrl(env, url, { ttlMs: 5 * 60 * 1000 }), { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new PersonalizationError(502, "The upload couldn't be read back.");
  return { storage: "blob", key: info.pathname, url, body: Buffer.from(await res.arrayBuffer()) };
}

async function removeCiphertext(env, file) {
  if (file.storage === "local") fs.rmSync(localPath(env, file.storage_key || file.key), { force: true });
  else if (file.storage === "blob" && file.url) await storage.blobSdk().del(file.url, storage.blobOptions(env));
}

// Decrypts once to validate, wraps the key, records the file. The plain file key is never stored.
async function finalizeFile({ env, db, fetchImpl, body, prefix, role, uploader, sessionHash = null, personalizationId = null, rules = {}, retainDays = 30 }) {
  const source = await readCiphertext(env, fetchImpl, body.source, prefix);
  const key = Buffer.from(String(body.key || ""), "base64");
  const iv = Buffer.from(String(body.iv || ""), "base64");
  let info;
  try {
    const plain = CF.decryptWith(key, iv, source.body);
    info = CF.inspect(plain, rules);
  } catch (error) {
    await removeCiphertext(env, source).catch(() => {});
    throw error;
  }
  const id = crypto.randomUUID();
  const wrapped = CF.wrapKey(env, key, id);
  key.fill(0);
  const retainUntil = new Date(Date.now() + retainDays * 86400000).toISOString();
  await db.query(`INSERT INTO customer_files (id, role, personalization_id, storage, storage_key, url, content_type, file_name, bytes, width, height, has_alpha, sha256, iv, wrapped_key, checks, meta, uploader, session_hash, retain_until)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17::jsonb, $18, $19, $20)`,
  [id, role, personalizationId, source.storage, source.key, source.url, info.contentType, String(body.fileName || "").replace(/[^\w .()-]/g, "").slice(0, 120) || null,
    info.bytes, info.width ?? null, info.height ?? null, info.hasAlpha ?? null, info.sha256, iv.toString("base64"), wrapped,
    json(info.checks), json({ format: info.format, effectiveDpi: info.effectiveDpi ?? null, vector: Boolean(info.vector), pageInches: info.pageInches || null, dpi: info.dpi || null }),
    uploader, sessionHash, retainUntil]);
  return { id, format: info.format, width: info.width ?? null, height: info.height ?? null, effectiveDpi: info.effectiveDpi ?? null, vector: Boolean(info.vector), checks: info.checks };
}

// Decrypts a stored file (server side). Used for small files only (proof previews); large files are decrypted in
// the owner's browser with the key from fileKeyFor().
async function decryptStored(env, fetchImpl, file) {
  const source = file.storage === "local"
    ? { body: fs.readFileSync(localPath(env, file.storage_key)) }
    : await (async () => { const res = await fetchImpl(await storage.signedReadUrl(env, file.url, { ttlMs: 120000 }), { signal: AbortSignal.timeout(60000) }); if (!res.ok) throw new PersonalizationError(502, "File couldn't be read."); return { body: Buffer.from(await res.arrayBuffer()) }; })();
  const key = CF.unwrapKey(env, file.wrapped_key, file.id);
  return CF.decryptWith(key, Buffer.from(file.iv, "base64"), source.body);
}

async function fileKeyFor(env, file, studioRawPath) {
  const key = CF.unwrapKey(env, file.wrapped_key, file.id);
  return {
    id: file.id, role: file.role, contentType: file.content_type, fileName: file.file_name, bytes: file.bytes,
    url: file.storage === "blob" ? await storage.signedReadUrl(env, file.url, { ttlMs: 10 * 60 * 1000 }) : studioRawPath,
    key: key.toString("base64"), iv: file.iv
  };
}

function fileFormat(row) {
  return row.meta?.format || { "image/png": "png", "image/jpeg": "jpg", "image/svg+xml": "svg", "application/pdf": "pdf" }[row.content_type];
}

// ---------- creating a personalization (server-priced) ----------
async function priceAndValidate({ db, repo, env, productGid, baseVariantGid, values, quantity, wantsProof, rightsConfirmed, sessionHash }) {
  const customizedId = await customizedForShopifyProduct(db, productGid);
  if (!customizedId) throw new PersonalizationError(404, "This product can't be personalized.");
  const customized = await repo.getCustomized(customizedId);
  const ctx = await productPlan(db, repo, customized);
  if (!ctx.template || !ctx.enabled || ctx.template.status !== "ready" || !ctx.plan?.ok || ctx.capability.status === "unverified") throw new PersonalizationError(404, "This product can't be personalized right now.");
  const map = await variantMap(db, customizedId);
  const entry = map.byGid.get(baseVariantGid);
  if (!entry || entry.levels.P0 !== baseVariantGid) throw new PersonalizationError(400, "Choose an available color and size.");
  const qty = Math.round(Number(quantity));
  if (!Number.isInteger(qty) || qty < 1 || qty > (ctx.template.settings?.maxQuantity || 50)) throw new PersonalizationError(400, `Quantity must be between 1 and ${ctx.template.settings?.maxQuantity || 50}.`);
  // Upload fields must reference this shopper's own, unexpired uploads.
  const fileIds = ctx.template.fields.filter((f) => P.FIELD_TYPES[f.type].kind === "upload" && values?.[f.id]).map((f) => String(values[f.id]));
  const files = {};
  if (fileIds.length) {
    const rows = await db.query("SELECT * FROM customer_files WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL AND role = 'original'", [fileIds.filter((id) => UUID_RE.test(id))]);
    for (const f of ctx.template.fields) {
      const row = rows.find((r) => r.id === String(values?.[f.id] || ""));
      if (!row) continue;
      if (sessionHash !== null && row.session_hash !== sessionHash) continue;
      files[f.id] = { id: row.id, format: fileFormat(row), checks: row.checks };
    }
  }
  const check = P.validateSubmission(ctx.template, values || {}, { files, method: ctx.method, rightsConfirmed: rightsConfirmed === true });
  const charges = P.computeCharges(ctx.template, check.values, { method: ctx.method, quantity: qty, wantsProof: wantsProof === true || ctx.template.pricing.proof === "required", overrides: ctx.overrides });
  const levels = (await db.query("SELECT levels FROM personalization_products WHERE customized_product_id = $1", [customizedId]))[0]?.levels || [];
  const level = levels.length ? P.levelFor(levels, charges.perItem) : (charges.perItem === 0 ? { code: "P0", amount: 0, label: "Standard" } : undefined);
  const expected = level ? entry.levels[level.code] : null;
  if (check.ok && (!level || !expected)) throw new PersonalizationError(409, "This personalization price isn't set up on the product yet. Please contact us.");
  const s = await settings(repo);
  let fee = null;
  if (charges.perOrder > 0) {
    const feeVariant = s.setupFee?.variants?.find((v) => Math.abs(v.amount - charges.perOrder) < 0.005);
    if (!feeVariant) throw new PersonalizationError(409, "This personalization needs a setup fee that isn't available yet. Please contact us.");
    fee = feeVariant;
  }
  return { customized, ctx, entry, qty, check, charges, level, expected, fee, files };
}

async function createPersonalization({ db, repo, env, body, sessionHash, actor = "customer", bulkId = null }) {
  const r = await priceAndValidate({ db, repo, env, productGid: body.productId, baseVariantGid: body.variantId, values: body.values, quantity: body.quantity, wantsProof: body.wantsProof, rightsConfirmed: body.rightsConfirmed, sessionHash });
  if (!r.check.ok) throw new PersonalizationError(400, r.check.errors[0].message, { errors: r.check.errors, warnings: r.check.warnings });
  const ref = P.newRef("P");
  const summary = P.summarize(r.ctx.template, r.check.values);
  const proofRequired = r.ctx.template.pricing.proof === "required" || (r.ctx.template.pricing.proof === "optional" && body.wantsProof === true);
  const layout = sanitizeLayout(body.layout, r.ctx.template);
  const row = (await db.query(`INSERT INTO personalizations (ref, template_id, template_version, customized_product_id, shopify_product_gid, base_variant_gid, expected_variant_gid, level, "values", summary, layout, color, size, decoration, quantity, pricing, bulk_id, proof_required, rights_confirmed, fulfillment, session_hash)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11::jsonb, $12, $13, $14, $15, $16::jsonb, $17, $18, $19, $20::jsonb, $21) RETURNING *`,
  [ref, r.ctx.template.id, r.ctx.template.version, r.customized.id, body.productId, body.variantId, r.expected, json(r.level), json(r.check.values), summary, json(layout),
    r.entry.color, r.entry.size, r.ctx.method, r.qty, json({ ...r.charges, fee: r.fee }), bulkId, proofRequired, body.rightsConfirmed === true,
    json({ route: r.ctx.route, capability: r.ctx.capability.status, warnings: r.check.warnings }), sessionHash]))[0];
  const fileIds = Object.values(r.files).map((f) => f.id);
  if (fileIds.length) await db.query("UPDATE customer_files SET personalization_id = $1, rights_confirmed = $2 WHERE id = ANY($3::uuid[])", [row.id, body.rightsConfirmed === true, fileIds]);
  if (body.previewFileId && UUID_RE.test(body.previewFileId)) {
    await db.query("UPDATE customer_files SET personalization_id = $1 WHERE id = $2 AND role = 'preview' AND personalization_id IS NULL AND ($3::text IS NULL OR session_hash = $3)", [row.id, body.previewFileId, sessionHash]);
  }
  await event(db, row.id, "pending", `Created by ${actor}`, actor);
  return { personalization: row, cartLines: cartLinesFor(row), warnings: r.check.warnings, charges: r.charges };
}

function sanitizeLayout(layout, template) {
  const out = {};
  for (const area of template.areas) {
    if (!area.allowTransform) continue;
    const l = layout?.[area.id];
    if (!l) continue;
    const n = (v, min, max, d) => { const x = Number(v); return Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : d; };
    out[area.id] = { x: n(l.x, -0.5, 0.5, 0), y: n(l.y, -0.5, 0.5, 0), scale: n(l.scale, 0.2, 2, 1), rotation: n(l.rotation, -180, 180, 0) };
  }
  return out;
}

function cartLinesFor(p) {
  const attrs = [{ key: REF_ATTR, value: p.ref }, { key: "Personalization", value: String(p.summary || "Personalized").slice(0, 250) }];
  if (p.bulk_id) attrs.push({ key: BULK_ATTR, value: p.bulk_id });
  const lines = [{ merchandiseId: p.expected_variant_gid, quantity: p.quantity, attributes: attrs, personalization: p.ref }];
  if (p.pricing?.fee?.gid) lines.push({ merchandiseId: p.pricing.fee.gid, quantity: 1, attributes: [{ key: FEE_ATTR, value: p.ref }], personalization: p.ref, fee: true });
  return lines;
}

async function event(db, id, status, note, actor = "studio") {
  await db.query("INSERT INTO personalization_events (personalization_id, status, note, actor) VALUES ($1, $2, $3, $4)", [id, status, note ? String(note).slice(0, 500) : null, actor]);
}

// Cart: a line that names a personalization must use exactly the server-chosen variant, quantity and attributes.
// Lines without one pass through untouched (non-personalized shopping is unchanged).
async function cartLinesForRequest(db, lines, sessionHash) {
  const out = [];
  for (const line of lines) {
    if (!line.personalization) { out.push({ merchandiseId: line.merchandiseId, quantity: line.quantity }); continue; }
    if (!P.isRef(line.personalization)) throw new PersonalizationError(400, "Invalid personalization reference.");
    const p = (await db.query("SELECT * FROM personalizations WHERE ref = $1", [line.personalization]))[0];
    if (!p || p.status !== "pending" || (sessionHash !== null && p.session_hash !== sessionHash)) throw new PersonalizationError(400, "That personalization has expired. Please personalize the item again.");
    const expected = cartLinesFor(p).find((l) => l.merchandiseId === line.merchandiseId && Boolean(l.fee) === Boolean(line.fee));
    if (!expected) throw new PersonalizationError(400, "That item doesn't match its personalization. Please personalize it again.");
    out.push({ merchandiseId: expected.merchandiseId, quantity: expected.quantity, attributes: expected.attributes });
  }
  return out;
}

// ---------- bulk (spreadsheet) orders ----------
async function bulkOrder({ db, repo, env, body, sessionHash, confirm }) {
  const customizedId = await customizedForShopifyProduct(db, body.productId);
  if (!customizedId) throw new PersonalizationError(404, "This product can't be personalized.");
  const customized = await repo.getCustomized(customizedId);
  const ctx = await productPlan(db, repo, customized);
  if (!ctx.template || !ctx.enabled || ctx.template.status !== "ready" || !ctx.plan?.ok) throw new PersonalizationError(404, "This product can't be personalized right now.");
  const { rows, unmatched, columns } = P.bulkRows(ctx.template, body.csv, { maxRows: 500 });
  const map = await variantMap(db, customizedId);
  const total = rows.reduce((n, r) => n + (r.quantity || 0), 0);
  const results = [];
  for (const r of rows) {
    const issues = [];
    if (!r.quantity) issues.push("Quantity must be a whole number of at least 1.");
    const wantColor = (r.color || body.color || "").toLowerCase();
    const wantSize = (r.size || body.size || "").toLowerCase();
    const candidates = map.entries.filter((e) => (!wantColor || String(e.color || "").toLowerCase() === wantColor) && (!wantSize || String(e.size || "").toLowerCase() === wantSize));
    if (candidates.length !== 1) issues.push(candidates.length ? "Add a Size (and Color) column so each row matches one item." : `No ${[r.color || body.color, r.size].filter(Boolean).join(" / ") || "matching"} option.`);
    const check = P.validateSubmission(ctx.template, r.values, { method: ctx.method, rightsConfirmed: true });
    issues.push(...check.errors.map((e) => e.message));
    const charges = P.computeCharges(ctx.template, check.values, { method: ctx.method, quantity: total, overrides: ctx.overrides });
    results.push({ row: r.row, values: check.values, quantity: r.quantity, color: candidates[0]?.color || null, size: candidates[0]?.size || null, variantId: candidates.length === 1 ? candidates[0].levels.P0 : null, perItem: charges.perItem, issues });
  }
  const invalid = results.filter((r) => r.issues.length);
  const tier = P.computeCharges(ctx.template, {}, { quantity: total }).tier;
  const summary = { rows: results.length, quantity: total, invalid: invalid.length, tier, unmatched, columns, personalizationTotal: Math.round(results.reduce((n, r) => n + r.perItem * (r.quantity || 0), 0) * 100) / 100 };
  if (!confirm || invalid.length) return { preview: true, summary, rows: results };
  const bulk = (await db.query("INSERT INTO personalization_bulk (ref, customized_product_id, template_id, row_count, quantity, pricing, session_hash) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7) RETURNING *",
    [P.newRef("B"), customizedId, ctx.template.id, results.length, total, json(summary), sessionHash]))[0];
  const lines = [];
  for (const r of results) {
    const created = await createPersonalization({ db, repo, env, sessionHash, bulkId: bulk.id, actor: "customer (spreadsheet)",
      body: { productId: body.productId, variantId: r.variantId, values: r.values, quantity: r.quantity, rightsConfirmed: true, wantsProof: body.wantsProof } });
    // Tier pricing applies to the whole order: re-price each row at the bulk quantity.
    const charges = P.computeCharges(ctx.template, r.values, { method: ctx.method, quantity: total, overrides: ctx.overrides });
    const levels = (await db.query("SELECT levels FROM personalization_products WHERE customized_product_id = $1", [customizedId]))[0]?.levels || [];
    const level = levels.length ? P.levelFor(levels, charges.perItem) : { code: "P0", amount: 0, label: "Standard" };
    const entry = map.byGid.get(r.variantId);
    if (!level || !entry.levels[level.code]) throw new PersonalizationError(409, "This bulk price level isn't set up on the product yet. Please contact us.");
    const updated = (await db.query(`UPDATE personalizations SET level = $2::jsonb, expected_variant_gid = $3, pricing = pricing || $4::jsonb, updated_at = now() WHERE id = $1 RETURNING *`,
      [created.personalization.id, json(level), entry.levels[level.code], json({ perItem: charges.perItem, lines: charges.lines, tier: charges.tier, bulkQuantity: total })]))[0];
    lines.push(...cartLinesFor(updated));
  }
  return { preview: false, bulk: { id: bulk.id, ref: bulk.ref }, summary, cartLines: lines };
}

// ---------- orders (read_orders): validate references and prices, hold anything that doesn't match ----------
const ORDERS_QUERY = `query($q: String, $after: String) {
  orders(first: 50, after: $after, query: $q, sortKey: UPDATED_AT, reverse: true) {
    nodes { id name createdAt cancelledAt
      lineItems(first: 100) { nodes { id quantity customAttributes { key value } variant { id } product { id } } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

async function syncOrders({ env, fetchImpl, db, repo, sinceDays = 30, pages = 5 }) {
  const since = new Date(Date.now() - sinceDays * 86400000).toISOString().slice(0, 10);
  const orders = [];
  let after = null;
  for (let i = 0; i < pages; i += 1) {
    const data = await shopify.graphql(env, fetchImpl, ORDERS_QUERY, { q: `updated_at:>=${since}`, after });
    orders.push(...data.orders.nodes);
    if (!data.orders.pageInfo.hasNextPage) break;
    after = data.orders.pageInfo.endCursor;
  }
  return checkOrders({ db, repo, orders });
}

// Checks orders against their personalizations. Every problem becomes a HELD record in the Studio's order queue,
// which blocks proofs, production files and production until you resolve it (a note is required to release a hold).
// Problems with no valid personalization to hold (missing, unknown or reused references, or a product that requires
// personalization ordered without one) get their own held record for that order line.
// dryRun: nothing is written; the planned results are returned (used by the production checks).
async function checkOrders({ db, repo, orders, dryRun = false }) {
  const report = { orders: orders.length, matched: 0, held: 0, issues: [], ...(dryRun ? { planned: [] } : {}) };
  const mappings = await db.query("SELECT shopify_variant_gid, customized_product_id, personalization_level FROM shopify_mappings WHERE shopify_variant_gid IS NOT NULL");
  const byVariant = new Map(mappings.map((r) => [r.shopify_variant_gid, r]));
  const s = await settings(repo);
  const feeGids = new Set((s.setupFee?.variants || []).map((v) => v.gid));
  const requiresPersonalization = new Map();
  const mustPersonalize = async (customizedId) => {
    if (!requiresPersonalization.has(customizedId)) {
      const pp = (await db.query("SELECT enabled FROM personalization_products WHERE customized_product_id = $1", [customizedId]))[0];
      let required = false;
      if (pp?.enabled) {
        const customized = await repo.getCustomized(customizedId);
        const { template } = customized ? await resolveTemplate(db, customized) : {};
        required = Boolean(template?.fields?.some((f) => f.required));
      }
      requiresPersonalization.set(customizedId, required);
    }
    return requiresPersonalization.get(customizedId);
  };
  const issue = (order, message, ref = null) => report.issues.push({ order: order.name, orderId: order.id, ref, message, at: new Date().toISOString() });
  const holdLine = async (order, line, message, ref = null) => {
    if (dryRun) { report.held += 1; issue(order, message, ref); report.planned.push({ action: "hold", order: order.name, ref, message }); return; }
    const existing = (await db.query("SELECT id FROM personalizations WHERE order_gid = $1 AND order_line->>'id' = $2", [order.id, line.id]))[0];
    if (existing) return; // already held on an earlier check
    report.held += 1;
    issue(order, message, ref);
    const map = byVariant.get(line.variant?.id);
    const row = (await db.query(`INSERT INTO personalizations (ref, customized_product_id, shopify_product_gid, expected_variant_gid, quantity, summary, status, hold_reason, order_gid, order_name, order_line, fulfillment)
      VALUES ($1, $2, $3, $4, $5, $6, 'held', $7, $8, $9, $10::jsonb, $11::jsonb) RETURNING id`,
    [P.newRef("H"), map?.customized_product_id || null, line.product?.id || null, line.variant?.id || null, line.quantity || 1, "Order line needs review (no valid personalization)", message,
      order.id, order.name, json({ id: line.id, quantity: line.quantity, variant: line.variant?.id }), json({ placeholder: true, reference: ref })]))[0];
    await event(db, row.id, "held", `Held: ${message}`, "order check");
  };
  for (const order of orders) {
    if (order.cancelledAt) continue;
    const lines = order.lineItems.nodes;
    const attr = (line, key) => line.customAttributes?.find((a) => a.key === key)?.value || null;
    const bulkQty = new Map();
    for (const line of lines) { const b = attr(line, BULK_ATTR); if (b) bulkQty.set(b, (bulkQty.get(b) || 0) + line.quantity); }
    for (const line of lines) {
      const ref = attr(line, REF_ATTR);
      const feeFor = attr(line, FEE_ATTR);
      if (feeFor || feeGids.has(line.variant?.id)) continue;
      const map = byVariant.get(line.variant?.id);
      if (!ref) {
        if (map?.personalization_level && map.personalization_level !== "P0") await holdLine(order, line, "A personalization price was paid but the line has no personalization. Contact the customer before production.");
        else if (map && await mustPersonalize(map.customized_product_id)) await holdLine(order, line, "This product requires personalization, but the order line has none. Contact the customer before production.");
        continue;
      }
      const p = (await db.query("SELECT * FROM personalizations WHERE ref = $1", [ref]))[0];
      if (!p) { await holdLine(order, line, `Unknown personalization reference ${ref}.`, ref); continue; }
      if (p.order_gid && p.order_gid !== order.id) { await holdLine(order, line, `Reference ${ref} was already used on order ${p.order_name}.`, ref); continue; }
      if (p.order_gid === order.id && p.status !== "pending") { report.matched += 1; continue; }
      const problems = [];
      if (line.variant?.id !== p.expected_variant_gid) problems.push("the price paid doesn't match the personalization (different variant)");
      if (p.bulk_id) {
        const minQty = p.pricing?.tier?.minQty || 0;
        if ((bulkQty.get(p.bulk_id) || 0) < minQty) problems.push(`the bulk discount needs ${minQty}+ items but the order has ${bulkQty.get(p.bulk_id) || 0}`);
      } else if (line.quantity !== p.quantity && p.pricing?.tier) problems.push(`quantity changed from ${p.quantity} to ${line.quantity}, which changes the price`);
      if (p.pricing?.fee?.gid && !lines.some((l) => l.variant?.id === p.pricing.fee.gid && attr(l, FEE_ATTR) === ref)) problems.push("the setup fee isn't in the order");
      const status = problems.length ? "held" : "received";
      if (problems.length) { report.held += 1; issue(order, `Held ${ref}: ${problems.join("; ")}.`, ref); } else report.matched += 1;
      if (dryRun) { report.planned.push({ action: status === "held" ? "hold" : "receive", order: order.name, ref, message: problems.join("; ") || null }); continue; }
      await db.query(`UPDATE personalizations SET status = $2, hold_reason = $3, order_gid = $4, order_name = $5, order_line = $6::jsonb, updated_at = now() WHERE id = $1`,
        [p.id, status, problems.length ? problems.join("; ") : null, order.id, order.name, json({ id: line.id, quantity: line.quantity, variant: line.variant?.id })]);
      await event(db, p.id, status, problems.length ? `Held: ${problems.join("; ")}` : `Order ${order.name}`, "order check");
      await db.query("UPDATE customer_files SET retain_until = NULL WHERE personalization_id = $1", [p.id]);
    }
  }
  if (dryRun) return report;
  const previous = (await repo.getSetting("personalization_order_issues", [])) || [];
  await repo.setSetting("personalization_order_issues", [...report.issues, ...previous].slice(0, 200));
  await repo.setSetting("personalization_last_order_check", { at: new Date().toISOString(), ...report, issues: report.issues.length });
  return report;
}

// ---------- status changes & proofs ----------
async function setStatus(db, p, status, note) {
  if (!P.STATUSES[status]) throw new PersonalizationError(400, "Unknown status.");
  if (!(P.TRANSITIONS[p.status] || []).includes(status)) throw new PersonalizationError(400, `Can't move from “${P.STATUSES[p.status]}” to “${P.STATUSES[status]}”.`);
  if (p.fulfillment?.placeholder && status !== "cancelled") throw new PersonalizationError(400, "This order line has no valid personalization, so it can't be produced. Resolve it with the customer (a corrected personalization, or a refund in Shopify), then close this hold.");
  if (p.status === "held" && status !== "cancelled" && !String(note || "").trim()) throw new PersonalizationError(400, "Write how the problem was resolved before releasing this hold.");
  if (status === "ready" && p.proof_required && !["proof_approved", "held"].includes(p.status)) {
    const approved = (await db.query("SELECT 1 FROM personalization_proofs WHERE personalization_id = $1 AND status = 'approved' LIMIT 1", [p.id]))[0];
    if (!approved) throw new PersonalizationError(400, "This order needs the customer's proof approval first.");
  }
  if (status === "in_production") {
    const prod = (await db.query("SELECT 1 FROM customer_files WHERE personalization_id = $1 AND deleted_at IS NULL AND (role = 'production' OR (role = 'original' AND meta->>'productionApproved' = 'true')) LIMIT 1", [p.id]))[0];
    if (!prod) throw new PersonalizationError(400, "Generate the production files (or approve the customer's print-ready PDF) first.");
  }
  const row = (await db.query("UPDATE personalizations SET status = $2, hold_reason = CASE WHEN $2 = 'held' THEN $3 ELSE NULL END, updated_at = now() WHERE id = $1 RETURNING *", [p.id, status, note || null]))[0];
  await event(db, p.id, status, note);
  return row;
}

// Creates a proof link (a 32-byte token; only its hash is stored). The message is written to the outbox and NOT sent.
async function createProof({ db, p, fileId, note, origin }) {
  assertProducible(p);
  const file = (await db.query("SELECT * FROM customer_files WHERE id = $1 AND personalization_id = $2 AND role IN ('preview', 'proof') AND deleted_at IS NULL", [fileId, p.id]))[0];
  if (!file) throw new PersonalizationError(400, "Choose a preview or proof image for this order.");
  if (!["proof_preparing", "changes_requested", "received", "artwork_review"].includes(p.status)) throw new PersonalizationError(400, `A proof can't be sent while the order is “${P.STATUSES[p.status]}”.`);
  await db.query("UPDATE personalization_proofs SET status = 'superseded' WHERE personalization_id = $1 AND status = 'sent'", [p.id]);
  const version = Number((await db.query("SELECT count(*)::int AS n FROM personalization_proofs WHERE personalization_id = $1", [p.id]))[0].n) + 1;
  const token = crypto.randomBytes(32).toString("base64url");
  await db.query("INSERT INTO personalization_proofs (personalization_id, version, file_id, token_hash, note, expires_at) VALUES ($1, $2, $3, $4, $5, now() + interval '30 days')", [p.id, version, file.id, sha(token), note ? String(note).slice(0, 500) : null]);
  const link = `${origin}/proof/${token}`;
  await db.query(`INSERT INTO outbox (kind, reference, recipient, subject, body, status, reason) VALUES ('proof', $1, $2, $3, $4, 'not_sent', 'Development: emails are never sent')`,
    [p.ref, p.order_name ? `customer of ${p.order_name}` : "customer", `Your proof is ready (${p.ref})`, `Please review your personalization proof: ${link}\n\n${note || ""}`.trim()]);
  const row = (await db.query("UPDATE personalizations SET status = 'proof_sent', updated_at = now() WHERE id = $1 RETURNING *", [p.id]))[0];
  await event(db, p.id, "proof_sent", `Proof v${version} prepared (link recorded in the outbox; nothing was emailed)`);
  return { personalization: row, link, version };
}

async function proofByToken(db, token) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(String(token || ""))) return null;
  const proof = (await db.query("SELECT * FROM personalization_proofs WHERE token_hash = $1", [sha(token)]))[0];
  if (!proof) return null;
  const p = (await db.query(`SELECT p.*, cp.name AS product_name FROM personalizations p LEFT JOIN customized_products cp ON cp.id = p.customized_product_id WHERE p.id = $1`, [proof.personalization_id]))[0];
  return { proof, p };
}

async function respondToProof(db, token, { decision, comment }) {
  const found = await proofByToken(db, token);
  if (!found) throw new PersonalizationError(404, "This proof link isn't valid.");
  const { proof, p } = found;
  if (proof.status !== "sent") throw new PersonalizationError(409, proof.status === "superseded" ? "A newer proof replaced this one. Please use the latest link." : "You've already responded to this proof. Thank you!");
  if (new Date(proof.expires_at) < new Date()) throw new PersonalizationError(410, "This proof link has expired. Please contact us.");
  if (!["approve", "changes"].includes(decision)) throw new PersonalizationError(400, "Choose approve or request changes.");
  const text = String(comment || "").replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, 1000);
  if (decision === "changes" && !text) throw new PersonalizationError(400, "Tell us what you'd like changed.");
  const status = decision === "approve" ? "approved" : "changes_requested";
  await db.query("UPDATE personalization_proofs SET status = $2, response = $3, responded_at = now() WHERE id = $1", [proof.id, status, text || null]);
  const pStatus = decision === "approve" ? "proof_approved" : "changes_requested";
  await db.query("UPDATE personalizations SET status = $2, updated_at = now() WHERE id = $1", [p.id, pStatus]);
  await event(db, p.id, pStatus, text || null, "customer (proof link)");
  return { status: pStatus };
}

// Production work is only allowed on real, unheld orders.
const PRODUCTION_STATUSES = new Set(["received", "artwork_review", "proof_preparing", "proof_sent", "changes_requested", "proof_approved", "ready", "in_production"]);
function assertProducible(p) {
  if (p.fulfillment?.placeholder) throw new PersonalizationError(400, "This order line has no valid personalization, so nothing can be produced for it.");
  if (p.status === "held") throw new PersonalizationError(400, `This order is held: ${p.hold_reason || "resolve the problem first"}. Release the hold (with a note) before production work.`);
  if (!PRODUCTION_STATUSES.has(p.status)) throw new PersonalizationError(400, `Production files can't be added while the order is “${P.STATUSES[p.status]}”.`);
}

// A customer's PDF can be the production file only after it passes the print-readiness check at its area's size.
async function approvePdfForProduction({ env, fetchImpl, db, p, fileId }) {
  assertProducible(p);
  const file = (await db.query("SELECT * FROM customer_files WHERE id = $1 AND personalization_id = $2 AND role = 'original' AND deleted_at IS NULL", [fileId, p.id]))[0];
  if (!file) throw new PersonalizationError(404, "File not found on this order.");
  if (file.content_type !== "application/pdf") throw new PersonalizationError(400, "Only PDF uploads are used as-is; images are placed into generated production files.");
  const template = p.template_id ? (await db.query("SELECT * FROM personalization_templates WHERE id = $1", [p.template_id]))[0] : null;
  const field = template?.fields?.find((f) => String(p.values?.[f.id] || "") === file.id);
  const area = template?.areas?.find((a) => a.id === field?.area) || null;
  const body = await decryptStored(env, fetchImpl, file);
  const result = CF.pdfProduction(body, { area, minDpi: field?.minDpi || 150 });
  await db.query("UPDATE customer_files SET meta = meta || $2::jsonb WHERE id = $1", [file.id, json({ production: { ...result, checkedAt: new Date().toISOString(), area: area?.id || null } })]);
  if (!result.suitable) throw new PersonalizationError(400, `This PDF isn't print-ready: ${result.errors.join(" ")}`, { production: result });
  await db.query("UPDATE customer_files SET meta = meta || $2::jsonb WHERE id = $1", [file.id, json({ productionApproved: true, area: area?.id || null })]);
  await event(db, p.id, p.status, `Customer PDF approved as the production file${area ? ` (${area.label})` : ""}`);
  return { approved: true, production: result };
}

// ---------- encryption keys: status and rotation ----------
async function keyReport(env, db) {
  const rows = await db.query("SELECT split_part(wrapped_key, '.', 2) AS fp, count(*)::int AS n FROM customer_files WHERE deleted_at IS NULL GROUP BY 1");
  let current = null; let previous = null;
  try { current = CF.currentFingerprint(env); } catch { current = null; }
  previous = CF.previousFingerprint(env);
  const out = { status: CF.keyStatus(env), previousConfigured: Boolean(previous), files: { current: 0, previous: 0, unknown: 0 } };
  for (const r of rows) out.files[r.fp === current ? "current" : r.fp === previous ? "previous" : "unknown"] += r.n;
  return out;
}
async function rewrapFiles({ env, db, limit = 500 }) {
  const current = CF.currentFingerprint(env);
  const rows = await db.query("SELECT id, wrapped_key FROM customer_files WHERE deleted_at IS NULL AND split_part(wrapped_key, '.', 2) <> $1 ORDER BY created_at LIMIT $2", [current, limit]);
  let moved = 0; const failed = [];
  for (const r of rows) {
    try {
      const key = CF.unwrapKey(env, r.wrapped_key, r.id);
      await db.query("UPDATE customer_files SET wrapped_key = $2 WHERE id = $1", [r.id, CF.wrapKey(env, key, r.id)]);
      key.fill(0);
      moved += 1;
    } catch { failed.push(r.id); }
  }
  return { moved, failed: failed.length, remaining: (await keyReport(env, db)).files };
}

// ---------- quotes & draft orders (write_draft_orders) ----------
function cleanQuoteLines(lines) {
  return (Array.isArray(lines) ? lines : []).map((l) => ({
    title: String(l?.title || "").trim().slice(0, 255),
    quantity: Math.round(Number(l?.quantity)),
    unitPrice: Math.round(Number(l?.unitPrice) * 100) / 100,
    variantId: /^gid:\/\/shopify\/ProductVariant\/\d+$/.test(String(l?.variantId || "")) ? l.variantId : null,
    note: String(l?.note || "").slice(0, 250)
  })).filter((l) => l.title && Number.isInteger(l.quantity) && l.quantity >= 1 && l.quantity <= 100000 && Number.isFinite(l.unitPrice) && l.unitPrice >= 0 && l.unitPrice <= 100000).slice(0, 100);
}

// Creates (once) or updates the quote's Shopify draft order. Never sends an invoice and never adds the customer's
// email: you send it from Shopify when you're ready. A per-quote lock and a tag search prevent duplicates.
async function quoteDraftOrder({ env, fetchImpl, db, quote }) {
  const input = draftOrderInput(quote);
  let gid = quote.draft_order_gid && !String(quote.draft_order_gid).startsWith("pending:") ? quote.draft_order_gid : null;
  return createOrUpdateDraft({ env, fetchImpl, db, quote, input, gid });
}

// The Shopify draft order for a quote: your prices, tagged with the quote reference; no customer, no email, no invoice.
function draftOrderInput(quote) {
  const lines = cleanQuoteLines(quote.quote?.lines);
  if (!lines.length) throw new PersonalizationError(400, "Add at least one priced line to the quote first.");
  return {
    note: `Quote ${quote.ref} (${P.QUOTE_KINDS[quote.kind]}). ${String(quote.quote?.note || "").slice(0, 800)}`.trim(),
    tags: ["quote", quote.ref],
    lineItems: lines.map((l) => l.variantId
      ? { variantId: l.variantId, quantity: l.quantity, priceOverride: { amount: l.unitPrice.toFixed(2), currencyCode: "USD" }, customAttributes: [{ key: "_Quote", value: quote.ref }, ...(l.note ? [{ key: "Notes", value: l.note }] : [])] }
      : { title: l.title, quantity: l.quantity, originalUnitPriceWithCurrency: { amount: l.unitPrice.toFixed(2), currencyCode: "USD" }, requiresShipping: true, taxable: true, customAttributes: [{ key: "_Quote", value: quote.ref }, ...(l.note ? [{ key: "Notes", value: l.note }] : [])] })
  };
}

async function createOrUpdateDraft({ env, fetchImpl, db, quote, input, gid }) {
  if (!gid) {
    const lock = `pending:${crypto.randomUUID()}`;
    const won = (await db.query("UPDATE quote_requests SET draft_order_gid = $2, updated_at = now() WHERE id = $1 AND draft_order_gid IS NULL RETURNING id", [quote.id, lock]))[0];
    if (!won) throw new PersonalizationError(409, "A draft order for this quote is already being created. Refresh in a moment.");
    try {
      const found = await shopify.graphql(env, fetchImpl, `query($q: String!) { draftOrders(first: 5, query: $q) { nodes { id name tags } } }`, { q: `tag:${quote.ref}` });
      gid = found.draftOrders.nodes.find((d) => d.tags.includes(quote.ref))?.id || null;
      let draft;
      if (gid) draft = await updateDraft(env, fetchImpl, gid, input);
      else {
        const data = await shopify.graphql(env, fetchImpl, `mutation($input: DraftOrderInput!) { draftOrderCreate(input: $input) { draftOrder { id name status } userErrors { field message } } }`, { input });
        if (data.draftOrderCreate.userErrors?.length) throw new PersonalizationError(400, `Shopify: ${data.draftOrderCreate.userErrors[0].message}`);
        draft = data.draftOrderCreate.draftOrder;
      }
      await db.query("UPDATE quote_requests SET draft_order_gid = $2, draft_order_name = $3, status = 'draft_order_created', updated_at = now() WHERE id = $1", [quote.id, draft.id, draft.name]);
      return { draftOrder: draft, created: !gid, adminUrl: draftAdminUrl(env, draft.id) };
    } catch (error) {
      await db.query("UPDATE quote_requests SET draft_order_gid = NULL WHERE id = $1 AND draft_order_gid = $2", [quote.id, lock]);
      throw error;
    }
  }
  const draft = await updateDraft(env, fetchImpl, gid, input);
  await db.query("UPDATE quote_requests SET draft_order_name = $2, updated_at = now() WHERE id = $1", [quote.id, draft.name]);
  return { draftOrder: draft, created: false, adminUrl: draftAdminUrl(env, draft.id) };
}

async function updateDraft(env, fetchImpl, id, input) {
  const data = await shopify.graphql(env, fetchImpl, `mutation($id: ID!, $input: DraftOrderInput!) { draftOrderUpdate(id: $id, input: $input) { draftOrder { id name status } userErrors { field message } } }`, { id, input });
  if (data.draftOrderUpdate.userErrors?.length) throw new PersonalizationError(400, `Shopify: ${data.draftOrderUpdate.userErrors[0].message}`);
  if (data.draftOrderUpdate.draftOrder.status === "COMPLETED") throw new PersonalizationError(409, "That draft order has already been paid.");
  return data.draftOrderUpdate.draftOrder;
}

function draftAdminUrl(env, gid) {
  return `https://${shopify.adminConfig(env).domain}/admin/draft_orders/${String(gid).split("/").pop()}`;
}

// ---------- retention ----------
// Unordered personalizations (and their files) are removed after `unorderedDays`; files of completed or cancelled
// orders after `completedDays`. Files of open orders are never touched.
async function retentionCandidates(db, repo) {
  const s = await settings(repo);
  const files = await db.query(`SELECT f.id, f.role, f.bytes, f.storage, f.storage_key, f.url, f.created_at, p.ref, p.status
    FROM customer_files f LEFT JOIN personalizations p ON p.id = f.personalization_id
    WHERE f.deleted_at IS NULL AND (
      (p.id IS NULL AND f.created_at < now() - ($1::int * interval '1 day')) OR
      (p.status IN ('pending', 'expired') AND p.created_at < now() - ($1::int * interval '1 day')) OR
      (p.status IN ('completed', 'cancelled') AND p.updated_at < now() - ($2::int * interval '1 day'))
    ) ORDER BY f.created_at LIMIT 2000`, [s.retention.unorderedDays, s.retention.completedDays]);
  const expire = await db.query(`SELECT id, ref FROM personalizations WHERE status = 'pending' AND created_at < now() - ($1::int * interval '1 day')`, [s.retention.unorderedDays]);
  return { settings: s.retention, files, expire, bytes: files.reduce((n, f) => n + Number(f.bytes || 0), 0) };
}

async function applyRetention({ env, db, repo }) {
  const c = await retentionCandidates(db, repo);
  let deleted = 0;
  const failed = [];
  for (const f of c.files) {
    try {
      await removeCiphertext(env, f);
      await db.query("UPDATE customer_files SET deleted_at = now(), wrapped_key = 'deleted', url = NULL WHERE id = $1", [f.id]);
      deleted += 1;
    } catch (error) { failed.push({ id: f.id, error: error.message }); }
  }
  for (const p of c.expire) {
    await db.query("UPDATE personalizations SET status = 'expired', \"values\" = '{}'::jsonb, summary = 'Removed after the retention period', session_hash = NULL, updated_at = now() WHERE id = $1", [p.id]);
    await event(db, p.id, "expired", "Removed after the retention period (never ordered)", "retention");
  }
  await repo.logApproval("personalization", "retention", "delete_files", "approved", null, { files: deleted, failed: failed.length, expired: c.expire.length });
  return { deleted, failed, expired: c.expire.length, bytes: c.bytes };
}

module.exports = {
  REF_ATTR, BULK_ATTR, FEE_ATTR, DEFAULT_SETTINGS, settings, rowTemplate, resolveTemplate, variantMap, customizedForShopifyProduct, productPlan, applyLevels,
  storefrontConfig, saveLocalCiphertext, presignCustomerUpload, finalizeFile, decryptStored, fileKeyFor, removeCiphertext, localPath, fileFormat,
  priceAndValidate, createPersonalization, cartLinesFor, cartLinesForRequest, bulkOrder, syncOrders, checkOrders, setStatus, createProof, proofByToken,
  respondToProof, cleanQuoteLines, quoteDraftOrder, draftOrderInput, assertProducible, approvePdfForProduction, keyReport, rewrapFiles, ORDERS_QUERY, retentionCandidates, applyRetention, event, sha
};
