"use strict";

// Mockup Generator API (/api/studio/mockups/*). Renders are drawn in the browser; the server keeps the library,
// templates and resumable jobs (claim → render → report), reviews, and attaches approved images to listings.
// Free: no paid service is called. Nothing is published; Shopify drafts are still created only from approved products.

const M = require("./mockups");
const { licenseCheck } = require("./design-library");
const storage = require("./storage");
const { DECORATION_METHODS } = require("./product-library");

const { MockupError } = M;
const json = (v) => JSON.stringify(v ?? null);
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ids = (list, max = 5000) => [...new Set((Array.isArray(list) ? list : []).map(String).filter((id) => new RegExp(`^${UUID}$`).test(id)))].slice(0, max);

const ASSET_SELECT = `SELECT m.*, a.url, a.bytes, a.content_type, t.url AS thumb_url, p.name AS product_name, s.name AS supplier_name,
    (SELECT count(*)::int FROM mockup_templates mt WHERE mt.base_id = m.id AND mt.status <> 'archived') AS template_count
  FROM mockup_assets m JOIN assets a ON a.id = m.asset_id LEFT JOIN assets t ON t.id = m.thumb_asset_id
  LEFT JOIN supplier_products p ON p.id = m.supplier_product_id LEFT JOIN suppliers s ON s.id = m.supplier_id`;
const TEMPLATE_SELECT = `SELECT t.*, b.name AS base_name, b.kind AS base_kind, b.width AS base_width, b.height AS base_height, b.color AS base_color, b.color_hex AS base_color_hex,
    b.license AS base_license, b.has_alpha AS base_has_alpha, b.tags AS base_tags, ba.url AS base_url, bt.url AS base_thumb_url, p.name AS product_name, p.supplier_id,
    (SELECT count(*)::int FROM mockup_renders r WHERE r.template_id = t.id) AS render_count
  FROM mockup_templates t JOIN mockup_assets b ON b.id = t.base_id JOIN assets ba ON ba.id = b.asset_id LEFT JOIN assets bt ON bt.id = b.thumb_asset_id
  LEFT JOIN supplier_products p ON p.id = t.supplier_product_id`;
const RENDER_SELECT = `SELECT r.*, a.url, a.bytes, th.url AS thumb_url, t.name AS template_name, t.view, t.product_type, d.code AS design_code, d.name AS design_name,
    p.name AS product_name, p.supplier_id, cp.code AS customized_code
  FROM mockup_renders r JOIN mockup_templates t ON t.id = r.template_id LEFT JOIN assets a ON a.id = r.asset_id LEFT JOIN assets th ON th.id = r.thumb_asset_id
  LEFT JOIN designs d ON d.id = r.design_id LEFT JOIN supplier_products p ON p.id = r.supplier_product_id LEFT JOIN customized_products cp ON cp.id = r.customized_id`;

function orientation(w, h) {
  if (!w || !h) return null;
  const r = w / h;
  return r > 1.08 ? "landscape" : r < 0.92 ? "portrait" : "square";
}

// Every asset a template refers to (masks, textures, displacement maps, background images) with its URL.
async function templateRefs(db, settings) {
  const wanted = new Set([settings.background?.imageId, settings.productColor?.maskId, ...settings.layers.flatMap((l) => [l.maskId, l.textureId, l.displacementMapId])].filter(Boolean));
  if (!wanted.size) return {};
  const rows = await db.query(`SELECT m.id, a.url FROM mockup_assets m JOIN assets a ON a.id = m.asset_id WHERE m.id = ANY($1::uuid[])`, [[...wanted]]);
  return Object.fromEntries(rows.map((r) => [r.id, r.url]));
}

// The decoration to show: the job's choice, else the listing's, else the product's first method.
function decorationFor(job, product, customized) {
  if (job?.decoration && DECORATION_METHODS[job.decoration]) return job.decoration;
  if (customized?.decoration) return customized.decoration;
  const first = (product?.details?.decorations || []).find((d) => d.method !== "none");
  return first?.method || (product?.supplier_id === "yoycol" ? "dtg" : "dtf");
}

async function handleMockupsApi({ request, route, url, env, db, repo, send, readJson, response, fetchImpl = fetch, yoycolBlankWriter = null }) {
  if (!route.startsWith("/mockups")) return false;
  const method = request.method;
  const q = (text, params) => db.query(text, params);
  const one = async (p) => (await p)[0] || null;
  try {
    // ---------- options & product types ----------
    if (route === "/mockups/options" && method === "GET") {
      await send(response, 200, {
        views: M.VIEWS, assetKinds: M.ASSET_KINDS, baseKinds: M.BASE_KINDS, warps: M.WARPS, blends: M.BLENDS, decorations: M.DECORATION_EFFECTS,
        decorationLabels: DECORATION_METHODS, exportPresets: M.EXPORT_PRESETS, formats: Object.keys(M.FORMATS),
        productTypes: await repo.getSetting("mockup_product_types", M.DEFAULT_PRODUCT_TYPES),
        ai: { lifestyle: false, onModel: false, note: "AI lifestyle and on-model images are prepared but switched off: they use paid services and need your approval first." }
      });
      return true;
    }
    if (route === "/mockups/product-types" && method === "PUT") {
      const body = await readJson(request);
      const types = [...new Set((Array.isArray(body.types) ? body.types : []).map((t) => M.str(t, 60)).filter(Boolean))].slice(0, 200);
      if (!types.length) throw new MockupError(400, "Keep at least one product type.");
      await repo.setSetting("mockup_product_types", types);
      await send(response, 200, { productTypes: types });
      return true;
    }

    // ---------- library ----------
    if (route === "/mockups/assets") {
      if (method === "GET") {
        const p = url.searchParams;
        const where = ["m.archived_at IS NULL"];
        const params = [];
        const add = (sql, v) => { params.push(v); where.push(sql.replace(/\?/g, `$${params.length}`)); };
        if (p.get("kind")) add("m.kind = ?", p.get("kind"));
        if (p.get("hash")) add("m.content_hash = ?", p.get("hash"));
        if (p.get("base") === "1") add("m.kind = ANY(?::text[])", M.BASE_KINDS);
        if (p.get("type")) add("m.product_type = ?", p.get("type"));
        if (p.get("product")) add("m.supplier_product_id = ?", Number(p.get("product")));
        if (p.get("supplier")) add("m.supplier_id = ?", p.get("supplier"));
        if (p.get("color")) add("lower(m.color) = lower(?)", p.get("color"));
        if (p.get("view")) add("m.view = ?", p.get("view"));
        if (p.get("orientation")) add("m.orientation = ?", p.get("orientation"));
        if (p.get("q")) add("(m.name ILIKE ? OR m.product_type ILIKE ? OR array_to_string(m.tags, ' ') ILIKE ?)", `%${p.get("q")}%`);
        const assets = await q(`${ASSET_SELECT} WHERE ${where.join(" AND ")} ORDER BY m.created_at DESC LIMIT 500`, params);
        await send(response, 200, { assets: assets.map((a) => ({ ...a, rights: M.assetRights(a) })) });
        return true;
      }
      if (method === "POST") {
        const body = await readJson(request);
        const asset = M.uuidOrNull(body.assetId) ? await repo.getAsset(body.assetId) : null;
        if (!asset) throw new MockupError(400, "Upload the image first.");
        const kind = M.ASSET_KINDS[body.kind] ? body.kind : "photo";
        const hash = /^[0-9a-f]{64}$/.test(String(body.contentHash || "")) ? body.contentHash : null;
        if (hash) {
          const existing = await one(q(`${ASSET_SELECT} WHERE m.content_hash = $1`, [hash]));
          if (existing) {
            if (existing.archived_at) await q("UPDATE mockup_assets SET archived_at = NULL, updated_at = now() WHERE id = $1", [existing.id]);
            await send(response, 200, { asset: { ...existing, archived_at: null }, duplicate: true });
            return true;
          }
        }
        const width = Number(body.width) || asset.width || null;
        const height = Number(body.height) || asset.height || null;
        const row = await one(q(
          `INSERT INTO mockup_assets (kind, name, asset_id, thumb_asset_id, content_hash, width, height, has_alpha, product_type, supplier_product_id, supplier_id, color, color_hex, view, orientation, tags, license)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::jsonb) RETURNING id`,
          [kind, M.str(body.name, 120) || "Mockup", asset.id, M.uuidOrNull(body.thumbAssetId), hash, width, height, typeof body.hasAlpha === "boolean" ? body.hasAlpha : asset.has_alpha,
            M.str(body.productType, 60) || null, Number(body.supplierProductId) || null, M.str(body.supplierId, 80) || null, M.str(body.color, 40) || null, M.hex(body.colorHex),
            M.VIEWS[body.view] ? body.view : null, orientation(width, height), (Array.isArray(body.tags) ? body.tags : []).map((t) => M.str(t, 40).toLowerCase()).filter(Boolean).slice(0, 20),
            json(M.cleanAssetLicense(body.license || (kind === "supplier_photo" ? { source: "supplier" } : kind === "licensed" ? { source: "licensed" } : {})))]));
        await send(response, 201, { asset: await one(q(`${ASSET_SELECT} WHERE m.id = $1`, [row.id])) });
        return true;
      }
    }
    // Copies one of a product's own photos into the Mockup Library (once) so it can be a live-preview base.
    // Browsers can't read pixels of photos on other sites, and nothing is re-downloaded on each preview.
    // Supplier listing photos are tagged "promotional": they often show sample artwork, so the live preview never
    // picks one by default (mark it "blank" in the Customizer or the Mockup Library if it is actually clean).
    if (route === "/mockups/assets/import-product-photo" && method === "POST") {
      const b = await readJson(request);
      const product = await repo.getSupplierProduct(Number(b.supplierProductId));
      if (!product) throw new MockupError(404, "Product not found.");
      const source = String(b.url || "");
      if (!M.productPhotoUrls(product).includes(source)) throw new MockupError(400, "Choose one of this product's own photos.");
      let body, contentType;
      if (source.startsWith("/api/studio/files/")) {
        ({ body, contentType } = storage.readLocalFile(source.replace("/api/studio/files/", ""), env));
      } else {
        const res = await fetchImpl(source, { signal: AbortSignal.timeout(30000) });
        if (!res.ok) throw new MockupError(502, `The product photo couldn't be downloaded (HTTP ${res.status}).`);
        contentType = String(res.headers.get("content-type") || "").split(";")[0].trim();
        body = Buffer.from(await res.arrayBuffer());
      }
      if (!/^image\/(png|jpeg|webp)$/.test(contentType)) throw new MockupError(400, "The product photo isn't a PNG, JPEG or WebP image.");
      if (body.length > 25 * 1024 * 1024) throw new MockupError(413, "The product photo is larger than 25 MB.");
      const hash = require("node:crypto").createHash("sha256").update(body).digest("hex");
      const existing = await one(q(`${ASSET_SELECT} WHERE m.content_hash = $1`, [hash]));
      if (existing) {
        if (existing.archived_at) await q("UPDATE mockup_assets SET archived_at = NULL, updated_at = now() WHERE id = $1", [existing.id]);
        await send(response, 200, { asset: { ...existing, archived_at: null }, duplicate: true });
        return true;
      }
      const file = await storage.putFile(env, { kind: "mockup_base", body, contentType });
      const asset = await repo.createAsset({ kind: "mockup_base", ...file, width: Number(b.width) || null, height: Number(b.height) || null, hasAlpha: contentType === "image/png" ? null : false, meta: { source: "product_photo", supplierProductId: product.id } });
      const supplier = product.supplier_id ? await one(q("SELECT kind FROM suppliers WHERE id = $1", [product.supplier_id])) : null;
      const own = ["in_house", "handmade"].includes(supplier?.kind);
      const row = await one(q(
        `INSERT INTO mockup_assets (kind, name, asset_id, content_hash, width, height, has_alpha, product_type, supplier_product_id, supplier_id, color, color_hex, view, orientation, tags, license)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb) RETURNING id`,
        [own ? "photo" : "supplier_photo", M.str(`${product.name} · ${M.VIEWS[b.view] || "Front"}`, 120), asset.id, hash, Number(b.width) || null, Number(b.height) || null, asset.has_alpha,
          M.str(product.subcategory || product.category_group, 60) || null, product.id, product.supplier_id || null, M.str(b.color, 40) || null, M.hex(b.colorHex),
          M.VIEWS[b.view] ? b.view : "front", orientation(Number(b.width), Number(b.height)), own ? ["live-preview"] : ["live-preview", "promotional"],
          json(M.cleanAssetLicense(own ? { source: "own" } : { source: "supplier" }))]));
      await send(response, 201, { asset: await one(q(`${ASSET_SELECT} WHERE m.id = $1`, [row.id])) });
      return true;
    }
    // ---------- clean official photos from Yoycol ----------
    // One artwork-free Yoycol design per product (Yoycol: "a template without images"); its mockups are Yoycol's own
    // photos of the blank product per color and view, imported here as clean preview photos. Creating it is free and
    // places no order; it needs an explicit confirmation each time, and is never repeated for the same product.
    // State lives in the yoycol_blank_designs setting so product records are untouched.
    if (route === "/mockups/blank-photos" && method === "GET") {
      const all = (await repo.getSetting("yoycol_blank_designs", {})) || {};
      const id = Number(url.searchParams.get("product"));
      await send(response, 200, { blank: id ? all[id] || null : all });
      return true;
    }
    if ((route === "/mockups/blank-photos" || route === "/mockups/blank-photos/refresh") && method === "POST") {
      const b = await readJson(request);
      const product = await repo.getSupplierProduct(Number(b.supplierProductId));
      if (!product) throw new MockupError(404, "Product not found.");
      if (product.supplier_id !== "yoycol") throw new MockupError(400, "Official blank photos come from Yoycol; this product isn't a Yoycol product. Upload a clean photo instead.");
      if (!yoycolBlankWriter) throw new MockupError(503, "Yoycol isn't connected.");
      const all = (await repo.getSetting("yoycol_blank_designs", {})) || {};
      const state = all[product.id] || null;
      const save = async (next) => { const fresh = (await repo.getSetting("yoycol_blank_designs", {})) || {}; fresh[product.id] = next; await repo.setSetting("yoycol_blank_designs", fresh); return next; };
      if (route === "/mockups/blank-photos") {
        if (b.confirm !== true) throw new MockupError(400, "Confirm that you want to create one artwork-free design in your Yoycol account (free, no order).");
        if (state && state.status !== "failed") { await send(response, 200, { blank: state, existing: true }); return true; }
        const writer = yoycolBlankWriter();
        const { taskId } = await writer.createBlankTemplate({ spuCode: product.product_code });
        const next = await save({ taskId: String(taskId), status: "processing", spuCode: product.product_code, requestedAt: new Date().toISOString(), imported: 0 });
        await repo.logApproval("supplier_product", String(product.id), "create_blank_supplier_template", "approved", null, { taskId: String(taskId) });
        await repo.logUsage("yoycol", "create_blank_template", { meta: { supplierProductId: product.id, taskId: String(taskId) } });
        await send(response, 202, { blank: next });
        return true;
      }
      if (!state?.taskId) throw new MockupError(400, "No blank design has been requested for this product.");
      const writer = yoycolBlankWriter();
      if (state.status !== "success") {
        const [task] = await writer.queryTasks([state.taskId]);
        if (!task || task.status === "PROCESSING") { await send(response, 200, { blank: state, pending: true }); return true; }
        if (task.status !== "SUCCESS") {
          await send(response, 200, { blank: await save({ ...state, status: "failed", failure: (task.failureReasons || []).map((f) => M.str(f.failureReason || f.reason || JSON.stringify(f), 200)).slice(0, 5) }) });
          return true;
        }
        const found = await writer.listTemplates({ keyword: task.designCode, spuCode: product.product_code });
        const match = (found?.records || []).find((r) => r.designCode === task.designCode);
        Object.assign(state, { status: "success", designCode: task.designCode, templateId: match?.id ? String(match.id) : null });
      }
      if (!state.templateId) {
        const found = await writer.listTemplates({ keyword: state.designCode, spuCode: product.product_code });
        const match = (found?.records || []).find((r) => r.designCode === state.designCode);
        state.templateId = match?.id ? String(match.id) : null;
      }
      if (!state.templateId) { await send(response, 200, { blank: await save(state), pending: true, note: "Yoycol finished the design but hasn't listed it yet. Check again in a minute." }); return true; }
      const detail = await writer.getTemplate(state.templateId);
      const images = M.blankMockupImages(detail);
      if (!images.length) { await send(response, 200, { blank: await save({ ...state, checkedAt: new Date().toISOString() }), pending: true, note: "Yoycol hasn't produced the product photos yet. Check again in a minute." }); return true; }
      let imported = 0;
      const assets = [];
      for (const img of images) {
        const res = await fetchImpl(img.url, { signal: AbortSignal.timeout(30000) });
        if (!res.ok) continue;
        const contentType = String(res.headers.get("content-type") || "").split(";")[0].trim();
        const body = Buffer.from(await res.arrayBuffer());
        if (!/^image\/(png|jpeg|webp)$/.test(contentType) || body.length > 25 * 1024 * 1024) continue;
        const hash = require("node:crypto").createHash("sha256").update(body).digest("hex");
        const existing = await one(q(`${ASSET_SELECT} WHERE m.content_hash = $1`, [hash]));
        if (existing) { assets.push(existing.id); continue; }
        const file = await storage.putFile(env, { kind: "mockup_base", body, contentType });
        const asset = await repo.createAsset({ kind: "mockup_base", ...file, hasAlpha: contentType === "image/png" ? null : false, meta: { source: "yoycol_blank_template", supplierProductId: product.id } });
        const row = await one(q(
          `INSERT INTO mockup_assets (kind, name, asset_id, content_hash, product_type, supplier_product_id, supplier_id, color, color_hex, view, tags, license)
           VALUES ('supplier_photo', $1, $2, $3, $4, $5, 'yoycol', $6, $7, $8, $9, $10::jsonb) RETURNING id`,
          [M.str(`${product.name} · ${M.VIEWS[img.view] || img.view}${img.color ? ` · ${img.color}` : ""} · Yoycol blank`, 120), asset.id, hash,
            M.str(product.subcategory || product.category_group, 60) || null, product.id, M.str(img.color, 40) || null, M.hex(img.colorHex), img.view,
            ["live-preview", "blank", "yoycol-official"], json(M.cleanAssetLicense({ source: "supplier" }))]));
        assets.push(row.id);
        imported += 1;
      }
      const next = await save({ ...state, imported: (state.imported || 0) + imported, photos: assets.length, importedAt: new Date().toISOString() });
      await send(response, 200, { blank: next, imported });
      return true;
    }

    const assetMatch = route.match(new RegExp(`^/mockups/assets/(${UUID})$`));
    if (assetMatch) {
      const current = await one(q(`${ASSET_SELECT} WHERE m.id = $1`, [assetMatch[1]]));
      if (!current) throw new MockupError(404, "Mockup not found.");
      if (method === "PUT") {
        const b = await readJson(request);
        await q(`UPDATE mockup_assets SET name = COALESCE($2, name), product_type = $3, supplier_product_id = $4, supplier_id = $5, color = $6, color_hex = $7, view = $8,
                   tags = $9, license = $10::jsonb, kind = $11, updated_at = now() WHERE id = $1`,
        [current.id, M.str(b.name, 120) || null, M.str(b.productType ?? current.product_type, 60) || null, Number(b.supplierProductId ?? current.supplier_product_id) || null,
          M.str(b.supplierId ?? current.supplier_id, 80) || null, M.str(b.color ?? current.color, 40) || null, b.colorHex === undefined ? current.color_hex : M.hex(b.colorHex),
          M.VIEWS[b.view ?? current.view] ? (b.view ?? current.view) : null, Array.isArray(b.tags) ? b.tags.map((t) => M.str(t, 40).toLowerCase()).filter(Boolean).slice(0, 20) : current.tags,
          json(b.license ? M.cleanAssetLicense(b.license) : current.license), M.ASSET_KINDS[b.kind] ? b.kind : current.kind]);
        await send(response, 200, { asset: await one(q(`${ASSET_SELECT} WHERE m.id = $1`, [current.id])) });
        return true;
      }
      if (method === "DELETE") {
        // Originals are never deleted: the mockup leaves the library and its file stays.
        await q("UPDATE mockup_assets SET archived_at = now() WHERE id = $1", [current.id]);
        await send(response, 200, { archived: true });
        return true;
      }
    }

    // ---------- templates ----------
    if (route === "/mockups/templates") {
      if (method === "GET") {
        const p = url.searchParams;
        const where = ["t.status <> 'archived'"];
        const params = [];
        if (p.get("type")) { params.push(p.get("type")); where.push(`t.product_type = $${params.length}`); }
        if (p.get("product")) { params.push(Number(p.get("product"))); where.push(`t.supplier_product_id = $${params.length}`); }
        if (p.get("ready") === "1") where.push("t.status = 'ready'");
        await send(response, 200, { templates: await q(`${TEMPLATE_SELECT} WHERE ${where.join(" AND ")} ORDER BY t.product_type NULLS LAST, t.name LIMIT 500`, params) });
        return true;
      }
      if (method === "POST") {
        const b = await readJson(request);
        const base = M.uuidOrNull(b.baseId) ? await one(q("SELECT * FROM mockup_assets WHERE id = $1", [b.baseId])) : null;
        if (!base || !M.BASE_KINDS.includes(base.kind)) throw new MockupError(400, "Choose a product photo or mockup from the library as the base.");
        const settings = M.cleanSettings(b.settings || {});
        const row = await one(q(`INSERT INTO mockup_templates (name, base_id, product_type, supplier_product_id, view, settings, status) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7) RETURNING id`,
          [M.str(b.name, 120) || base.name, base.id, M.str(b.productType ?? base.product_type, 60) || null, Number(b.supplierProductId ?? base.supplier_product_id) || null,
            M.VIEWS[b.view ?? base.view] ? (b.view ?? base.view) : "front", json(settings), b.status === "ready" ? "ready" : "draft"]));
        const template = await one(q(`${TEMPLATE_SELECT} WHERE t.id = $1`, [row.id]));
        await send(response, 201, { template: { ...template, refs: await templateRefs(db, template.settings) } });
        return true;
      }
    }
    const tplMatch = route.match(new RegExp(`^/mockups/templates/(${UUID})(/duplicate)?$`));
    if (tplMatch) {
      const current = await one(q(`${TEMPLATE_SELECT} WHERE t.id = $1`, [tplMatch[1]]));
      if (!current) throw new MockupError(404, "Template not found.");
      if (!tplMatch[2] && method === "GET") { await send(response, 200, { template: { ...current, refs: await templateRefs(db, current.settings) } }); return true; }
      if (!tplMatch[2] && method === "PUT") {
        const b = await readJson(request);
        const settings = b.settings ? M.cleanSettings(b.settings) : null;
        // A settings change is a new version: renders keyed to the old version stay as they are.
        await q(`UPDATE mockup_templates SET name = COALESCE($2, name), product_type = COALESCE($3, product_type), supplier_product_id = CASE WHEN $4 THEN $5 ELSE supplier_product_id END,
                   view = COALESCE($6, view), settings = COALESCE($7::jsonb, settings), version = version + CASE WHEN $7::jsonb IS NULL OR $7::jsonb = settings THEN 0 ELSE 1 END,
                   status = COALESCE($8, status), updated_at = now() WHERE id = $1`,
        [current.id, M.str(b.name, 120) || null, M.str(b.productType, 60) || null, "supplierProductId" in b, Number(b.supplierProductId) || null,
          M.VIEWS[b.view] ? b.view : null, settings ? json(settings) : null, ["draft", "ready", "archived"].includes(b.status) ? b.status : null]);
        const template = await one(q(`${TEMPLATE_SELECT} WHERE t.id = $1`, [current.id]));
        await send(response, 200, { template: { ...template, refs: await templateRefs(db, template.settings) } });
        return true;
      }
      if (!tplMatch[2] && method === "DELETE") { await q("UPDATE mockup_templates SET status = 'archived', updated_at = now() WHERE id = $1", [current.id]); await send(response, 200, { archived: true }); return true; }
      if (tplMatch[2] && method === "POST") {
        const row = await one(q(`INSERT INTO mockup_templates (name, base_id, product_type, supplier_product_id, view, settings, status) SELECT name || ' (copy)', base_id, product_type, supplier_product_id, view, settings, 'draft' FROM mockup_templates WHERE id = $1 RETURNING id`, [current.id]));
        await send(response, 201, { template: await one(q(`${TEMPLATE_SELECT} WHERE t.id = $1`, [row.id])) });
        return true;
      }
    }

    // ---------- jobs ----------
    if (route === "/mockups/jobs") {
      if (method === "GET") {
        await send(response, 200, { jobs: await q(`SELECT j.*, (SELECT json_object_agg(status, n) FROM (SELECT status, count(*)::int n FROM mockup_renders r WHERE r.job_id = j.id GROUP BY status) s) AS counts
                                                  FROM mockup_jobs j ORDER BY j.created_at DESC LIMIT 100`, []) });
        return true;
      }
      if (method === "POST") {
        const b = await readJson(request);
        const templates = await q(`${TEMPLATE_SELECT} WHERE t.id = ANY($1::uuid[]) AND t.status <> 'archived'`, [ids(b.templateIds, 200)]);
        if (!templates.length) throw new MockupError(400, "Choose at least one template.");
        let designIds = ids(b.designIds, 2000);
        if (M.uuidOrNull(b.collectionId)) designIds = [...new Set([...designIds, ...(await q("SELECT design_id FROM collection_designs WHERE collection_id = $1", [b.collectionId])).map((r) => r.design_id)])];
        const noArtwork = b.noArtwork === true;
        if (!designIds.length && !noArtwork) throw new MockupError(400, "Choose designs (or a collection), or make product-only images.");
        const designs = [];
        const skipped = [];
        for (const id of designIds) {
          const d = await repo.getDesign(id);
          if (!d) continue;
          if (d.status !== "approved") { skipped.push({ design: d.code, reason: "Not approved yet." }); continue; }
          designs.push(d);
        }
        const exp = M.cleanExport(b.export || {});
        const exportKey = `${exp.preset}:${exp.format}:${exp.width}x${exp.height}:${exp.fit}:${exp.background}`;
        const wantColors = (Array.isArray(b.colors) ? b.colors : []).map((c) => String(c).toLowerCase());
        const plan = [];
        for (const t of templates) {
          const rights = M.assetRights({ name: t.base_name, license: t.base_license });
          if (!rights.ok) { skipped.push({ template: t.name, reason: rights.reason }); continue; }
          const product = t.supplier_product_id ? await repo.getSupplierProduct(t.supplier_product_id) : null;
          const pool = t.settings.productColor?.enabled && t.settings.colors?.length ? t.settings.colors : [{ name: t.base_color || null, hex: t.base_color_hex || null }];
          const colors = wantColors.length ? pool.filter((c) => c.name && wantColors.includes(c.name.toLowerCase())) : pool;
          if (!colors.length) { skipped.push({ template: t.name, reason: "None of the chosen colors are set up on this template." }); continue; }
          for (const design of noArtwork && !designs.length ? [null] : designs) {
            if (design) {
              const pod = product?.supplier_id === "yoycol";
              const check = licenseCheck(design, { pod });
              if (check.status === "block") { skipped.push({ design: design.code, template: t.name, reason: check.reasons[0] }); continue; }
            }
            const customized = design && t.supplier_product_id
              ? await one(q("SELECT * FROM customized_products WHERE design_id = $1 AND supplier_product_id = $2 AND status <> 'archived' ORDER BY created_at DESC LIMIT 1", [design.id, t.supplier_product_id]))
              : !design && t.supplier_product_id ? await one(q("SELECT * FROM customized_products WHERE design_id IS NULL AND supplier_product_id = $1 AND status <> 'archived' ORDER BY created_at DESC LIMIT 1", [t.supplier_product_id])) : null;
            const decoration = design ? decorationFor(b, product, customized) : "none";
            for (const color of colors) {
              plan.push({ templateId: t.id, designId: design?.id || null, productId: t.supplier_product_id, customizedId: customized?.id || null, color: color.name, colorHex: color.hex, decoration,
                key: M.renderKey({ templateId: t.id, version: t.version, designId: design?.id, color: color.name, decoration, exportKey }) });
            }
          }
        }
        if (plan.length > M.MAX_JOB_RENDERS) throw new MockupError(400, `That's ${plan.length} images; one job can make up to ${M.MAX_JOB_RENDERS}. Split it into smaller jobs.`);
        const existing = plan.length ? (await q("SELECT render_key FROM mockup_renders WHERE render_key = ANY($1::text[]) AND status <> 'failed'", [plan.map((p) => p.key)])).length : 0;
        const est = M.estimate({ count: plan.length, format: exp.format, width: exp.width || 2048, height: exp.height || 2048, existing });
        if (b.dryRun !== false) { await send(response, 200, { dryRun: true, estimate: est, skipped, sample: plan.slice(0, 6) }); return true; }
        if (!plan.length) throw new MockupError(400, "Nothing to make with these choices.");
        if (b.confirm !== true) throw new MockupError(400, "Confirm the job (it stores images in your Vercel Blob store).");
        const job = await one(q("INSERT INTO mockup_jobs (name, status, options, estimate) VALUES ($1, 'ready', $2::jsonb, $3::jsonb) RETURNING *",
          [M.str(b.name, 120) || `Mockups ${new Date().toISOString().slice(0, 10)}`, json({ templateIds: templates.map((t) => t.id), designIds: designs.map((d) => d.id), colors: wantColors, decoration: b.decoration || null, export: exp, noArtwork }), json(est)]));
        // Duplicate prevention: a render that already exists (same template version, design, color, decoration, export) is reused.
        for (const p of plan) {
          await q(`INSERT INTO mockup_renders (job_id, template_id, design_id, supplier_product_id, customized_id, color, color_hex, decoration, render_key)
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                   ON CONFLICT (render_key) DO UPDATE SET job_id = CASE WHEN mockup_renders.status = 'failed' THEN EXCLUDED.job_id ELSE mockup_renders.job_id END,
                     status = CASE WHEN mockup_renders.status = 'failed' THEN 'queued' ELSE mockup_renders.status END`,
          [job.id, p.templateId, p.designId, p.productId, p.customizedId, p.color, p.colorHex, p.decoration, p.key]);
        }
        await repo.logApproval("mockup_job", job.id, "create", "approved", null, { renders: plan.length, estimate: est });
        await send(response, 201, { job, estimate: est, skipped });
        return true;
      }
    }
    const jobMatch = route.match(new RegExp(`^/mockups/jobs/(${UUID})(/claim)?$`));
    if (jobMatch) {
      const job = await one(q("SELECT * FROM mockup_jobs WHERE id = $1", [jobMatch[1]]));
      if (!job) throw new MockupError(404, "Job not found.");
      if (!jobMatch[2] && method === "GET") {
        const p = url.searchParams;
        const params = [job.id];
        let filter = "";
        if (p.get("status")) { params.push(p.get("status")); filter = ` AND r.status = $${params.length}`; }
        params.push(Math.min(200, Number(p.get("limit")) || 60), Math.max(0, Number(p.get("offset")) || 0));
        const renders = await q(`${RENDER_SELECT} WHERE r.job_id = $1${filter} ORDER BY r.created_at, r.id LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
        const counts = Object.fromEntries((await q("SELECT status, count(*)::int n FROM mockup_renders WHERE job_id = $1 GROUP BY status", [job.id])).map((r) => [r.status, r.n]));
        await send(response, 200, { job, counts, renders });
        return true;
      }
      if (!jobMatch[2] && method === "PUT") {
        const b = await readJson(request);
        const next = { run: "running", pause: "paused", cancel: "cancelled" }[b.action];
        if (!next) throw new MockupError(400, "Choose run, pause or cancel.");
        if (job.status === "cancelled" && next !== "cancelled") throw new MockupError(400, "This job was cancelled. Start a new one (finished images are reused).");
        await q("UPDATE mockup_jobs SET status = $2, updated_at = now() WHERE id = $1", [job.id, next]);
        if (next === "cancelled") await q("UPDATE mockup_renders SET status = 'failed', error = 'Cancelled', lease_until = NULL WHERE job_id = $1 AND status IN ('queued', 'rendering')", [job.id]);
        await send(response, 200, { job: await one(q("SELECT * FROM mockup_jobs WHERE id = $1", [job.id])) });
        return true;
      }
      // The browser claims a few renders at a time (leased for 5 minutes, so a closed tab doesn't strand them).
      if (jobMatch[2] && method === "POST") {
        const b = await readJson(request);
        if (job.status !== "running") { await send(response, 200, { status: job.status, renders: [] }); return true; }
        const limit = Math.min(10, Math.max(1, Number(b.limit) || 4));
        const claimed = await q(`UPDATE mockup_renders SET status = 'rendering', lease_until = now() + interval '5 minutes', attempts = attempts + 1, updated_at = now()
                                 WHERE id IN (SELECT id FROM mockup_renders WHERE job_id = $1 AND (status = 'queued' OR (status = 'rendering' AND lease_until < now())) AND attempts < 3
                                              ORDER BY created_at, id LIMIT $2) RETURNING id`, [job.id, limit]);
        if (!claimed.length) {
          const open = (await q("SELECT count(*)::int n FROM mockup_renders WHERE job_id = $1 AND status IN ('queued', 'rendering')", [job.id]))[0].n;
          if (!open) await q("UPDATE mockup_jobs SET status = 'completed', updated_at = now() WHERE id = $1", [job.id]);
          await send(response, 200, { status: open ? "running" : "completed", renders: [] });
          return true;
        }
        await send(response, 200, { status: "running", renders: await renderPayloads(claimed.map((r) => r.id), job.options.export) });
        return true;
      }
    }

    // Everything the browser needs to draw one render.
    async function renderPayloads(renderIds, exp) {
      const out = [];
      const cache = new Map();
      for (const id of renderIds) {
        const r = await one(q("SELECT * FROM mockup_renders WHERE id = $1", [id]));
        if (!cache.has(r.template_id)) {
          const t = await one(q(`${TEMPLATE_SELECT} WHERE t.id = $1`, [r.template_id]));
          cache.set(r.template_id, { ...t, refs: await templateRefs(db, t.settings) });
        }
        const design = r.design_id ? await repo.getDesign(r.design_id) : null;
        out.push({
          id: r.id, color: r.color, colorHex: r.color_hex, decoration: r.decoration, effect: M.DECORATION_EFFECTS[r.decoration] || M.DECORATION_EFFECTS.dtf, export: M.cleanExport(exp || {}),
          template: cache.get(r.template_id),
          design: design ? { id: design.id, code: design.code, name: design.name, kind: design.kind, spec: design.spec, image_url: design.image_url, image_width: design.image_width, image_height: design.image_height, image_has_alpha: design.image_has_alpha, license: design.license, source: design.source, status: design.status } : null
        });
      }
      return out;
    }

    // ---------- renders ----------
    // A one-off render (template editor sample saved, or a single regenerate outside a job).
    if (route === "/mockups/renders" && method === "POST") {
      const b = await readJson(request);
      const t = M.uuidOrNull(b.templateId) ? await one(q(`${TEMPLATE_SELECT} WHERE t.id = $1`, [b.templateId])) : null;
      if (!t) throw new MockupError(404, "Template not found.");
      const design = M.uuidOrNull(b.designId) ? await repo.getDesign(b.designId) : null;
      if (design && design.status !== "approved") throw new MockupError(400, "Approve the design first.");
      const exp = M.cleanExport(b.export || {});
      const color = M.str(b.color, 40) || t.base_color || null;
      const given = M.uuidOrNull(b.customizedId) ? await one(q("SELECT id FROM customized_products WHERE id = $1 AND supplier_product_id = $2", [b.customizedId, t.supplier_product_id])) : null;
      const customized = (given ? await one(q("SELECT * FROM customized_products WHERE id = $1", [given.id])) : null) || (design && t.supplier_product_id ? await one(q("SELECT * FROM customized_products WHERE design_id = $1 AND supplier_product_id = $2 AND status <> 'archived' ORDER BY created_at DESC LIMIT 1", [design.id, t.supplier_product_id])) : null);
      const decoration = design ? decorationFor(b, t.supplier_product_id ? await repo.getSupplierProduct(t.supplier_product_id) : null, customized) : "none";
      const key = M.renderKey({ templateId: t.id, version: t.version, designId: design?.id, color, decoration, exportKey: `${exp.preset}:${exp.format}:${exp.width}x${exp.height}:${exp.fit}:${exp.background}` });
      const row = await one(q(`INSERT INTO mockup_renders (template_id, design_id, supplier_product_id, customized_id, color, color_hex, decoration, render_key, status, lease_until, attempts)
                               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'rendering', now() + interval '5 minutes', 1)
                               ON CONFLICT (render_key) DO UPDATE SET status = CASE WHEN mockup_renders.status IN ('failed', 'queued') THEN 'rendering' ELSE mockup_renders.status END,
                                 lease_until = now() + interval '5 minutes' RETURNING id, status`,
      [t.id, design?.id || null, t.supplier_product_id, customized?.id || null, color, M.hex(b.colorHex) || (t.settings.colors || []).find((c) => c.name === color)?.hex || t.base_color_hex || null, decoration, key]));
      await send(response, 200, row.status === "rendering" ? { render: (await renderPayloads([row.id], exp))[0] } : { existing: await one(q(`${RENDER_SELECT} WHERE r.id = $1`, [row.id])) });
      return true;
    }

    if (route === "/mockups/renders" && method === "GET") {
      const p = url.searchParams;
      const where = ["true"];
      const params = [];
      if (p.get("status")) { params.push(p.get("status")); where.push(`r.status = $${params.length}`); }
      if (p.get("design")) { params.push(p.get("design")); where.push(`r.design_id = $${params.length}`); }
      if (p.get("product")) { params.push(Number(p.get("product"))); where.push(`r.supplier_product_id = $${params.length}`); }
      if (p.get("customized")) { params.push(p.get("customized")); where.push(`r.customized_id = $${params.length}`); }
      await send(response, 200, { renders: await q(`${RENDER_SELECT} WHERE ${where.join(" AND ")} ORDER BY r.updated_at DESC LIMIT 300`, params) });
      return true;
    }

    const renderMatch = route.match(new RegExp(`^/mockups/renders/(${UUID})(/regenerate|/claim)?$`));
    if (renderMatch) {
      const r = await one(q("SELECT * FROM mockup_renders WHERE id = $1", [renderMatch[1]]));
      if (!r) throw new MockupError(404, "Image not found.");
      // The browser reports a finished (or failed) render.
      if (!renderMatch[2] && method === "PUT") {
        const b = await readJson(request);
        if (b.status === "released") {
          // A paused or closed tab hands back images it claimed but didn't start: they're queued again straight away.
          if (r.status === "rendering") await q("UPDATE mockup_renders SET status = 'queued', lease_until = NULL, attempts = GREATEST(attempts - 1, 0), updated_at = now() WHERE id = $1", [r.id]);
          await send(response, 200, { released: r.status === "rendering" });
          return true;
        }
        if (r.status !== "rendering") throw new MockupError(409, "This image isn't being rendered (it may have been cancelled).");
        if (b.status === "failed") {
          await q("UPDATE mockup_renders SET status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'queued' END, error = $2, lease_until = NULL, updated_at = now() WHERE id = $1", [r.id, M.str(b.error, 500) || "Render failed."]);
        } else {
          const asset = M.uuidOrNull(b.assetId) ? await repo.getAsset(b.assetId) : null;
          if (!asset || asset.kind !== "mockup_render") throw new MockupError(400, "Upload the rendered image first.");
          // Server-side rights checks are added to the browser's image checks.
          const checks = Array.isArray(b.quality?.checks) ? b.quality.checks.slice(0, 30).map((c) => ({ id: M.str(c.id, 40), label: M.str(c.label, 80), status: ["pass", "warn", "fail"].includes(c.status) ? c.status : "warn", detail: M.str(c.detail, 300) })) : [];
          const t = await one(q(`${TEMPLATE_SELECT} WHERE t.id = $1`, [r.template_id]));
          const rights = M.assetRights({ name: t.base_name, license: t.base_license });
          checks.push({ id: "license", label: "Mockup license", status: rights.ok ? "pass" : "fail", detail: rights.reason || "The mockup photo may be used commercially." });
          if (r.design_id) {
            const design = await repo.getDesign(r.design_id);
            const lc = design ? licenseCheck(design, { pod: t.supplier_id === "yoycol" }) : { status: "block", reasons: ["Design missing."] };
            checks.push({ id: "design_license", label: "Design rights", status: lc.status === "block" ? "fail" : lc.status === "warn" ? "warn" : "pass", detail: (lc.reasons || []).join(" ") || "Design rights are in order." });
          }
          const status = checks.some((c) => c.status === "fail") ? "fail" : checks.some((c) => c.status === "warn") ? "warn" : "pass";
          const old = r.asset_id && r.asset_id !== asset.id ? r : null;
          await q(`UPDATE mockup_renders SET status = 'rendered', asset_id = $2, thumb_asset_id = $3, render_mode = $4, quality = $5::jsonb, error = NULL, lease_until = NULL, updated_at = now() WHERE id = $1`,
            [r.id, asset.id, M.uuidOrNull(b.thumbAssetId), ["overlay", "enhanced", "simulated"].includes(b.renderMode) ? b.renderMode : "overlay", json({ status, checks })]);
          if (old) await deleteGenerated(old.asset_id, old.thumb_asset_id);
        }
        await send(response, 200, { render: await one(q(`${RENDER_SELECT} WHERE r.id = $1`, [r.id])) });
        return true;
      }
      // Regenerate one image without rebuilding anything else.
      if (renderMatch[2] === "/regenerate" && method === "POST") {
        if (r.mockup_id) throw new MockupError(400, "This image is on a listing. Remove it from the listing first, or make a new template version.");
        await q("UPDATE mockup_renders SET status = 'rendering', lease_until = now() + interval '5 minutes', attempts = 1, error = NULL, updated_at = now() WHERE id = $1", [r.id]);
        const job = r.job_id ? await one(q("SELECT options FROM mockup_jobs WHERE id = $1", [r.job_id])) : null;
        await send(response, 200, { render: (await renderPayloads([r.id], job?.options?.export))[0] });
        return true;
      }
    }

    // Approve or reject images (one or a whole batch). A failed rights check can't be approved.
    if (route === "/mockups/renders/review" && method === "POST") {
      const b = await readJson(request);
      if (!["approved", "rejected"].includes(b.status)) throw new MockupError(400, "Choose approve or reject.");
      const list = ids(b.ids);
      const done = [];
      const refused = [];
      for (const id of list) {
        const r = await one(q("SELECT * FROM mockup_renders WHERE id = $1", [id]));
        if (!r || !["rendered", "approved", "rejected"].includes(r.status)) { refused.push({ id, reason: "Not rendered yet." }); continue; }
        const failed = (r.quality?.checks || []).filter((c) => c.status === "fail");
        if (b.status === "approved" && failed.some((c) => /license/.test(c.id))) { refused.push({ id, reason: failed.find((c) => /license/.test(c.id)).detail }); continue; }
        if (b.status === "approved" && failed.length && b.override !== true) { refused.push({ id, reason: `${failed[0].label}: ${failed[0].detail}` }); continue; }
        if (b.status === "rejected" && r.mockup_id) { refused.push({ id, reason: "It's on a listing: remove it there first." }); continue; }
        await q("UPDATE mockup_renders SET status = $2, updated_at = now() WHERE id = $1", [id, b.status]);
        done.push(id);
      }
      await send(response, 200, { updated: done.length, refused });
      return true;
    }

    // Put approved images on their listings (the Shopify draft uses them the next time it's created or updated).
    if (route === "/mockups/renders/attach" && method === "POST") {
      const b = await readJson(request);
      const attached = [];
      const skipped = [];
      for (const id of ids(b.ids)) {
        const r = await one(q(`${RENDER_SELECT} WHERE r.id = $1`, [id]));
        if (!r || r.status !== "approved") { skipped.push({ id, reason: "Approve the image first." }); continue; }
        if (r.mockup_id) { skipped.push({ id, reason: "Already on its listing." }); continue; }
        let customizedId = r.customized_id;
        if (!customizedId && r.supplier_product_id) {
          customizedId = (await one(q(`SELECT id FROM customized_products WHERE supplier_product_id = $1 AND ${r.design_id ? "design_id = $2" : "design_id IS NULL"} AND status <> 'archived' ORDER BY created_at DESC LIMIT 1`,
            r.design_id ? [r.supplier_product_id, r.design_id] : [r.supplier_product_id])))?.id || null;
        }
        if (!customizedId) { skipped.push({ id, reason: `No listing yet for ${r.design_code || "this product"} on ${r.product_name || "this template's product"}. Build it in a workflow or the Customizer first.` }); continue; }
        const customized = await repo.getCustomized(customizedId);
        // Yoycol's real mockups are kept unless you choose to add Studio images to a Yoycol product.
        if (customized.supplier_id === "yoycol" && b.includeOnYoycol !== true) { skipped.push({ id, reason: "Yoycol product: its real Yoycol mockups are kept. Tick “also add to Yoycol products” to add Studio images." }); continue; }
        const view = M.VIEWS[r.view] || "Studio";
        const mockup = await one(q("INSERT INTO mockups (customized_product_id, source, view_name, url, asset_id, color, render_id) VALUES ($1, 'local', $2, $3, $4, $5, $6) RETURNING id",
          [customizedId, `Studio · ${view}${r.color ? ` · ${r.color}` : ""}`, r.url, r.asset_id, r.color, r.id]));
        await q("UPDATE mockup_renders SET mockup_id = $2, customized_id = $3 WHERE id = $1", [r.id, mockup.id, customizedId]);
        const listing = { ...(customized.listing || {}) };
        const order = Array.isArray(listing.selectedMockupIds) ? listing.selectedMockupIds.map(String) : (customized.mockups || []).map((m) => String(m.id));
        listing.selectedMockupIds = b.primary === true && !attached.some((a) => a.customizedId === customizedId) ? [String(mockup.id), ...order] : [...order, String(mockup.id)];
        await repo.saveListing(customizedId, listing);
        if (customized.supplier_id !== "yoycol" && ["draft", "print_files_ready", "mockup_failed"].includes(customized.status)) await q("UPDATE customized_products SET status = 'mockup_ready', updated_at = now() WHERE id = $1", [customizedId]);
        await q("UPDATE workflow_items SET stage = 'mockups', error = NULL, updated_at = now() WHERE customized_id = $1 AND stage IN ('print_files', 'mockup_requested')", [customizedId]);
        attached.push({ id, customizedId, code: customized.code });
      }
      await send(response, 200, { attached, skipped });
      return true;
    }

    // ---------- storage ----------
    async function unusedRenders(include) {
      const statuses = include.length ? include : ["rejected", "failed"];
      return q(`SELECT r.id, r.asset_id, r.thumb_asset_id, COALESCE(a.bytes, 0) + COALESCE(t.bytes, 0) AS bytes FROM mockup_renders r
                LEFT JOIN assets a ON a.id = r.asset_id LEFT JOIN assets t ON t.id = r.thumb_asset_id
                WHERE r.status = ANY($1::text[]) AND r.mockup_id IS NULL
                  AND NOT EXISTS (SELECT 1 FROM mockups m WHERE (m.asset_id = r.asset_id OR m.url = a.url))`, [statuses]);
    }
    async function deleteGenerated(assetId, thumbId) {
      for (const id of [assetId, thumbId].filter(Boolean)) {
        const asset = await repo.getAsset(id);
        // Only generated images: never originals, artwork, print files or anything a listing uses.
        if (!asset || !["mockup_render", "thumbnail"].includes(asset.kind)) continue;
        const used = (await q("SELECT count(*)::int n FROM mockups WHERE asset_id = $1 OR url = $2", [asset.id, asset.url]))[0].n
          + (await q("SELECT count(*)::int n FROM mockup_renders WHERE (asset_id = $1 OR thumb_asset_id = $1) AND status = 'approved'", [asset.id]))[0].n
          + (await q("SELECT count(*)::int n FROM mockup_assets WHERE asset_id = $1 OR thumb_asset_id = $1", [asset.id]))[0].n;
        if (used) continue;
        await storage.deleteFile(env, { ...asset, storage_key: asset.storage_key }).catch(() => {});
        await q("UPDATE mockup_renders SET asset_id = CASE WHEN asset_id = $1 THEN NULL ELSE asset_id END, thumb_asset_id = CASE WHEN thumb_asset_id = $1 THEN NULL ELSE thumb_asset_id END WHERE asset_id = $1 OR thumb_asset_id = $1", [asset.id]);
        await q("DELETE FROM assets WHERE id = $1", [asset.id]);
      }
    }
    if (route === "/mockups/storage" && method === "GET") {
      const byKind = await q("SELECT kind, count(*)::int AS files, COALESCE(sum(bytes), 0)::bigint AS bytes FROM assets GROUP BY kind ORDER BY bytes DESC", []);
      const renders = Object.fromEntries((await q("SELECT status, count(*)::int n FROM mockup_renders GROUP BY status", [])).map((r) => [r.status, r.n]));
      const unused = await unusedRenders(["rejected", "failed"]);
      await send(response, 200, {
        byKind: byKind.map((r) => ({ ...r, bytes: Number(r.bytes) })), totalBytes: byKind.reduce((n, r) => n + Number(r.bytes), 0), renders,
        unused: { count: unused.length, bytes: unused.reduce((n, r) => n + Number(r.bytes), 0) },
        storageMode: storage.storageMode(env),
        note: "Counts files the Studio saved. Your Vercel dashboard (Storage → Blob) shows the billed total."
      });
      return true;
    }
    if (route === "/mockups/cleanup" && method === "POST") {
      const b = await readJson(request);
      const include = (Array.isArray(b.include) ? b.include : ["rejected", "failed"]).filter((s) => ["rejected", "failed", "rendered"].includes(s));
      const list = await unusedRenders(include);
      const bytes = list.reduce((n, r) => n + Number(r.bytes), 0);
      if (b.confirm !== true) { await send(response, 200, { dryRun: true, count: list.length, bytes }); return true; }
      for (const r of list) {
        await q("DELETE FROM mockup_renders WHERE id = $1", [r.id]);
        await deleteGenerated(r.asset_id, r.thumb_asset_id);
      }
      await repo.logApproval("mockups", "cleanup", "delete_unused", "approved", null, { count: list.length, bytes, include });
      await send(response, 200, { deleted: list.length, bytes });
      return true;
    }

    return false;
  } catch (error) {
    if (error instanceof MockupError) { await send(response, error.status, { error: error.message }); return true; }
    throw error;
  }
}

module.exports = { handleMockupsApi, decorationFor, orientation, templateRefs, TEMPLATE_SELECT };
