"use strict";

// Universal Product Library & Supplier Management API (/api/studio/suppliers, /api/studio/library/*).
// Nothing here orders from suppliers, buys inventory, publishes, or calls a paid API. Costs are only what you enter
// or import, and each is marked confirmed or estimated.

const crypto = require("node:crypto");
const L = require("./product-library");
const pricing = require("./pricing");

const { LibraryError } = L;
const json = (v) => JSON.stringify(v ?? null);

function createProductRepo(db, repo) {
  const q = (text, params) => db.query(text, params);
  const one = async (p) => (await p)[0] || null;

  const SUPPLIER_SELECT = `SELECT s.*,
      (SELECT count(*)::int FROM supplier_products p WHERE p.supplier_id = s.id AND p.archived_at IS NULL
         AND (p.in_library OR p.id IN (SELECT supplier_product_id FROM selected_products))) AS product_count,
      (SELECT count(*)::int FROM product_offers o WHERE o.supplier_id = s.id) AS offer_count
    FROM suppliers s`;

  const LIB_WHERE = "(p.in_library OR p.id IN (SELECT supplier_product_id FROM selected_products))";
  const LIB_SELECT = `SELECT p.*, s.name AS supplier_name, s.kind AS supplier_kind, s.integration AS supplier_integration,
      (SELECT count(*)::int FROM supplier_variants v WHERE v.supplier_product_id = p.id AND v.available) AS variant_count,
      (SELECT json_build_object('min', min(c.amount), 'max', max(c.amount), 'unverified', bool_or(NOT c.verified), 'missing', count(*) FILTER (WHERE c.amount IS NULL))
         FROM supplier_variants v LEFT JOIN LATERAL (SELECT amount, verified FROM product_costs pc WHERE pc.supplier_variant_id = v.id AND pc.cost_type = 'base'
           ORDER BY pc.verified DESC, pc.recorded_at DESC LIMIT 1) c ON true
         WHERE v.supplier_product_id = p.id AND v.available) AS cost_range,
      (SELECT sum(v.on_hand)::int FROM supplier_variants v WHERE v.supplier_product_id = p.id AND v.available) AS on_hand,
      (SELECT count(*)::int FROM customized_products cp WHERE cp.supplier_product_id = p.id AND cp.status <> 'archived') AS listing_count
    FROM supplier_products p JOIN suppliers s ON s.id = p.supplier_id`;

  async function listSuppliers() { return q(`${SUPPLIER_SELECT} ORDER BY s.active DESC, s.name`, []); }
  async function getSupplier(id) { return one(q(`${SUPPLIER_SELECT} WHERE s.id = $1`, [id])); }
  async function createSupplier(fields) {
    const taken = new Set((await q("SELECT id FROM suppliers", [])).map((r) => r.id));
    const id = L.supplierId(fields.name, taken);
    await q(`INSERT INTO suppliers (id, name, kind, integration, website, contact, account_ref, terms, notes)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb, $9)`,
    [id, fields.name, fields.kind, fields.integration, fields.website, json(fields.contact), fields.account_ref, json(fields.terms), fields.notes]);
    return getSupplier(id);
  }
  async function updateSupplier(id, fields) {
    const cols = ["name", "kind", "integration", "website", "contact", "account_ref", "terms", "notes", "active"];
    const sets = [];
    const params = [id];
    for (const c of cols) {
      if (!(c in fields)) continue;
      params.push(["contact", "terms"].includes(c) ? json(fields[c]) : fields[c]);
      sets.push(`${c} = $${params.length}${["contact", "terms"].includes(c) ? "::jsonb" : ""}`);
    }
    if (sets.length) await q(`UPDATE suppliers SET ${sets.join(", ")}, updated_at = now() WHERE id = $1`, params);
    return getSupplier(id);
  }

  async function listProducts({ search, source, supplier, category, archived = false, personalizable, inventoryMode, ids, limit = 100, offset = 0 } = {}) {
    const where = [LIB_WHERE, archived ? "p.archived_at IS NOT NULL" : "p.archived_at IS NULL"];
    const params = [];
    const add = (sql, v) => { params.push(v); where.push(sql.replace("?", `$${params.length}`)); };
    if (search) add("(p.name ILIKE ? OR p.details->>'internalSku' ILIKE $X OR p.details->>'supplierSku' ILIKE $X OR p.subcategory ILIKE $X OR p.category_group ILIKE $X)".replace(/\$X/g, `$${params.length + 1}`), `%${search}%`);
    if (source) add("COALESCE(p.source_type, '') = ?", source);
    if (supplier) add("p.supplier_id = ?", supplier);
    if (category) add("(p.category_group = ? OR p.subcategory = $X)".replace("$X", `$${params.length + 1}`), category);
    if (personalizable) where.push("(p.details->'personalization'->>'eligible')::boolean IS TRUE");
    if (inventoryMode) add("p.details->>'inventoryMode' = ?", inventoryMode);
    if (ids?.length) add("p.id = ANY(?::bigint[])", ids);
    params.push(Math.min(500, Math.max(1, limit)), Math.max(0, offset));
    const rows = await q(`${LIB_SELECT} WHERE ${where.join(" AND ")} ORDER BY p.updated_at DESC, p.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    const total = (await one(q(`SELECT count(*)::int n FROM supplier_products p WHERE ${where.join(" AND ")}`, params.slice(0, -2)))).n;
    return { rows, total };
  }
  async function getProduct(id) { return one(q(`${LIB_SELECT} WHERE p.id = $1`, [id])); }

  async function createProduct({ supplierId, name, category, subcategory, sourceType, details }) {
    const externalId = `lib-${crypto.randomUUID()}`;
    const row = await one(q(
      `INSERT INTO supplier_products (supplier_id, external_id, product_code, name, category_group, subcategory, image_url, all_over_print, print_areas, data, in_library, source_type, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, '{}'::jsonb, true, $10, $11::jsonb) RETURNING id`,
      [supplierId, externalId, details.internalSku || null, name, category || null, subcategory || null, details.photos?.[0]?.url || null,
        (details.decorations || []).some((d) => d.method === "full_wrap"), json(L.printAreasFrom(details.areas)), sourceType, json(details)]));
    return row.id;
  }
  async function updateProduct(id, { name, category, subcategory, sourceType, supplierId, details }) {
    await q(
      `UPDATE supplier_products SET name = COALESCE($2, name), category_group = CASE WHEN $3 THEN $4 ELSE category_group END,
         subcategory = CASE WHEN $5 THEN $6 ELSE subcategory END, source_type = COALESCE($7, source_type), supplier_id = COALESCE($8, supplier_id),
         details = COALESCE($9::jsonb, details),
         image_url = CASE WHEN $9::jsonb IS NULL THEN image_url ELSE COALESCE($9::jsonb->'photos'->0->>'url', CASE WHEN external_id LIKE 'lib-%' THEN NULL ELSE image_url END) END,
         product_code = CASE WHEN $9::jsonb IS NULL THEN product_code ELSE COALESCE($9::jsonb->>'internalSku', product_code) END,
         print_areas = CASE WHEN $10::jsonb IS NULL THEN print_areas ELSE $10::jsonb END,
         all_over_print = CASE WHEN $9::jsonb IS NULL THEN all_over_print ELSE all_over_print OR COALESCE($9::jsonb->'decorations' @> '[{"method":"full_wrap"}]', false) END,
         in_library = true, updated_at = now()
       WHERE id = $1`,
      [id, name || null, category !== undefined, category || null, subcategory !== undefined, subcategory || null, sourceType || null, supplierId || null,
        details ? json(details) : null, details && details.areas ? json(L.printAreasFrom(details.areas)) : null]);
  }
  async function setArchived(ids, archived) {
    const rows = await q(`UPDATE supplier_products SET archived_at = ${archived ? "now()" : "NULL"}, updated_at = now() WHERE id = ANY($1::bigint[]) RETURNING id`, [ids]);
    return rows.length;
  }

  // Upserts variants by SKU. Variants that are no longer listed are marked unavailable (they may be linked to listings).
  async function saveVariants(productId, variants, { replace = false, costSource = "manual" } = {}) {
    const keep = [];
    for (const v of variants) {
      const row = await one(q(
        `INSERT INTO supplier_variants (supplier_product_id, external_id, sku, color, color_hex, size, available, data, on_hand, supplier_stock, synced_at)
         VALUES ($1, NULL, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, now())
         ON CONFLICT (supplier_product_id, sku) DO UPDATE SET color = EXCLUDED.color, color_hex = COALESCE(EXCLUDED.color_hex, supplier_variants.color_hex),
           size = EXCLUDED.size, available = EXCLUDED.available, data = supplier_variants.data || EXCLUDED.data,
           on_hand = EXCLUDED.on_hand, supplier_stock = COALESCE(EXCLUDED.supplier_stock, supplier_variants.supplier_stock), synced_at = now()
         RETURNING id`,
        [productId, v.sku, v.color, v.colorHex, v.size, v.available, json(v.weight ? { weightOz: v.weight } : {}), v.onHand, v.supplierStock]));
      keep.push(row.id);
      if (v.cost) {
        const latest = await one(q(`SELECT amount, verified FROM product_costs WHERE supplier_variant_id = $1 AND cost_type = 'base' ORDER BY recorded_at DESC, id DESC LIMIT 1`, [row.id]));
        const verified = v.cost.status === "confirmed";
        if (!latest || Number(latest.amount) !== v.cost.amount || Boolean(latest.verified) !== verified) {
          await q(`INSERT INTO product_costs (supplier_variant_id, cost_type, amount, currency, source, source_field, verified, verified_note)
                   VALUES ($1, 'base', $2, 'USD', $3, $4, $5, $6)`,
          [row.id, v.cost.amount, costSource, costSource === "catalog_import" ? "catalog file" : "entered in Studio", verified, verified ? "Confirmed by owner" : null]);
        }
      }
    }
    if (replace) await q(`UPDATE supplier_variants SET available = false WHERE supplier_product_id = $1 AND NOT (id = ANY($2::bigint[]))`, [productId, keep]);
    return keep.length;
  }

  async function listOffers(productId) {
    return q(`SELECT o.*, s.name AS supplier_name, s.kind AS supplier_kind FROM product_offers o JOIN suppliers s ON s.id = o.supplier_id
              WHERE o.supplier_product_id = $1 ORDER BY o.id`, [productId]);
  }
  async function saveOffer(productId, o, offerId = null) {
    const params = [productId, o.supplierId, o.supplierSku, o.url, o.unitCost, o.costVerified, json(o.priceBreaks), o.minOrder, json(o.productionDays), o.shippingCost, o.notes];
    if (offerId) {
      await q(`UPDATE product_offers SET supplier_id = $2, supplier_sku = $3, url = $4, unit_cost = $5, cost_verified = $6, price_breaks = $7::jsonb,
                 min_order = $8, production_days = $9::jsonb, shipping_cost = $10, notes = $11, updated_at = now()
               WHERE supplier_product_id = $1 AND id = $12`, [...params, offerId]);
      return offerId;
    }
    const row = await one(q(`INSERT INTO product_offers (supplier_product_id, supplier_id, supplier_sku, url, unit_cost, cost_verified, price_breaks, min_order, production_days, shipping_cost, notes)
                       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10, $11)
                       ON CONFLICT (supplier_product_id, supplier_id) DO UPDATE SET supplier_sku = EXCLUDED.supplier_sku, url = EXCLUDED.url, unit_cost = EXCLUDED.unit_cost,
                         cost_verified = EXCLUDED.cost_verified, price_breaks = EXCLUDED.price_breaks, min_order = EXCLUDED.min_order,
                         production_days = EXCLUDED.production_days, shipping_cost = EXCLUDED.shipping_cost, notes = EXCLUDED.notes, updated_at = now()
                       RETURNING id`, params));
    return row.id;
  }
  async function deleteOffer(productId, offerId) { await q("DELETE FROM product_offers WHERE supplier_product_id = $1 AND id = $2", [productId, offerId]); }

  async function existingKeys(supplierId) {
    const rows = await q(`SELECT id, lower(name) AS name, lower(details->>'supplierSku') AS sku FROM supplier_products WHERE supplier_id = $1 AND archived_at IS NULL`, [supplierId]);
    const map = new Map();
    for (const r of rows) { if (r.sku) map.set(`sku:${r.sku}`, r.id); map.set(`name:${r.name}`, r.id); }
    return map;
  }

  return { listSuppliers, getSupplier, createSupplier, updateSupplier, listProducts, getProduct, createProduct, updateProduct, setArchived, saveVariants, listOffers, saveOffer, deleteOffer, existingKeys, variants: (id) => repo.listVariantsWithCosts(id) };
}

function cleanOffer(body, suppliers) {
  if (!suppliers.has(body.supplierId)) throw new LibraryError(400, "Choose a supplier from your supplier list.");
  return {
    supplierId: body.supplierId, supplierSku: L.str(body.supplierSku, 80) || null, url: L.url(body.url), unitCost: L.money(body.unitCost),
    costVerified: body.costVerified === true, priceBreaks: L.cleanBreaks(body.priceBreaks, "unitCost"), minOrder: L.int(body.minOrder, 1e6),
    productionDays: L.cleanDays(body.productionDays), shippingCost: L.money(body.shippingCost), notes: L.str(body.notes, 500) || null
  };
}

// The pricing settings for a base product, before any customized product exists.
async function settingsFor(repo, product, overrides = null) {
  const global = await repo.getSetting("pricing_defaults", {});
  const categories = await repo.getSetting("pricing_category_margins", {});
  const key = [`${product.category_group} › ${product.subcategory}`, product.category_group].find((k) => Number.isFinite(Number(categories?.[k])));
  return pricing.resolveSettings(global, key ? { targetMargin: Number(categories[key]) } : null, overrides);
}

// Estimated profit for a base product with a decoration method, per variant, at a price (or the suggested price).
function profitTable(product, variants, settings, { decoration = null, price = null } = {}) {
  const d = product.details || {};
  const addOns = L.costAddOns(d, decoration);
  const ship = d.costs?.customerShipping || null;
  const shipping = d.inventoryMode === "digital" ? 0 : ship ? ship.amount : null;
  const rows = variants.filter((v) => v.available !== false).map((v) => {
    const base = v.base_cost === null || v.base_cost === undefined ? null : Number(v.base_cost);
    const ready = base !== null && shipping !== null && !addOns.missing.length;
    const item = { cost: (base || 0) + addOns.total, shippingFirst: shipping || 0, shippingAdditional: shipping || 0 };
    const suggestion = ready ? pricing.suggestPrice(item, settings) : null;
    const p = price ?? d.retailPrice ?? (suggestion?.ok ? suggestion.price : null);
    return {
      sku: v.sku, color: v.color, size: v.size, baseCost: base, costConfirmed: Boolean(v.cost_verified), addOns: addOns.total,
      suggested: suggestion?.ok ? suggestion.price : null, price: p,
      evaluation: ready && p ? pricing.evaluate(p, item, settings) : null,
      blocked: ready ? null : [base === null ? "product cost" : null, shipping === null ? "customer shipping estimate" : null, ...addOns.missing].filter(Boolean)
    };
  });
  return { decoration, addOns, shipping: { amount: shipping, status: d.inventoryMode === "digital" ? "confirmed" : ship?.status || "missing" }, settings: { targetMargin: settings.targetMargin, minMargin: settings.minMargin, paymentPct: settings.paymentPct, paymentFixed: settings.paymentFixed, returnPct: settings.returnPct }, rows };
}

async function present(pr, product, { full = false } = {}) {
  const supplier = await pr.getSupplier(product.supplier_id);
  const variants = full ? await pr.variants(product.id) : [];
  const out = {
    ...product, details: product.details || {}, photo: product.details?.photos?.[0]?.url || product.image_url || null,
    supplier: supplier ? { id: supplier.id, name: supplier.name, kind: supplier.kind, integration: supplier.integration } : null
  };
  if (full) {
    out.variants = variants;
    out.offers = await pr.listOffers(product.id);
    out.missing = L.missingInfo(product, variants.filter((v) => v.available !== false), supplier);
  }
  return out;
}

const PRODUCT_ID = /^\/library\/products\/(\d+)(?:\/(variants|offers|duplicate|profit|sell|compare|copy-photos)(?:\/(\d+)(?:\/(use))?)?)?$/;

// Supplier photo links are copied into Studio storage so the browser can draw on them (mockups) and so a
// supplier changing its site doesn't break listings. Only public https image links are fetched.
function safePhotoUrl(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || /^[\d.]+$/.test(host) || host.includes(":")) return null;
    return u.href;
  } catch { return null; }
}

async function handleProductLibraryApi({ request, route, url, env, fetchImpl, db, repo, send, readJson, response }) {
  if (!route.startsWith("/suppliers") && !route.startsWith("/library/")) return false;
  const method = request.method;
  const pr = createProductRepo(db, repo);
  try {
    // ---------- options ----------
    if (route === "/library/options" && method === "GET") {
      await send(response, 200, {
        supplierKinds: L.SUPPLIER_KINDS, integrations: L.INTEGRATIONS, sourceTypes: L.SOURCE_TYPES, kindToSource: L.KIND_TO_SOURCE, decorationMethods: L.DECORATION_METHODS,
        inventoryModes: L.INVENTORY_MODES, fulfillmentMethods: L.FULFILLMENT_METHODS, costParts: L.COST_PARTS, importFields: Object.keys(L.IMPORT_FIELDS), templateColumns: L.TEMPLATE_COLUMNS
      });
      return true;
    }

    // ---------- suppliers ----------
    if (route === "/suppliers") {
      if (method === "GET") { await send(response, 200, { suppliers: await pr.listSuppliers() }); return true; }
      if (method === "POST") {
        const supplier = await pr.createSupplier(L.cleanSupplier(await readJson(request)));
        await send(response, 201, { supplier });
        return true;
      }
    }
    const supplierMatch = route.match(/^\/suppliers\/([a-z0-9-]{1,80})$/);
    if (supplierMatch) {
      const current = await pr.getSupplier(supplierMatch[1]);
      if (!current) throw new LibraryError(404, "Supplier not found.");
      if (method === "GET") {
        const { rows } = await pr.listProducts({ supplier: current.id, limit: 200 });
        await send(response, 200, { supplier: current, products: await Promise.all(rows.map((p) => present(pr, p))) });
        return true;
      }
      if (method === "PUT") {
        const body = await readJson(request);
        const fields = L.cleanSupplier(body, { partial: true });
        // Yoycol's API connection is built in: its kind and integration stay as they are.
        if (current.id === "yoycol") { delete fields.kind; delete fields.integration; }
        await send(response, 200, { supplier: await pr.updateSupplier(current.id, fields) });
        return true;
      }
    }

    // ---------- import ----------
    if (route === "/library/import/template" && method === "GET") {
      response.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": "attachment; filename=\"product-import-template.csv\"" });
      response.end(L.templateCsv());
      return true;
    }
    // Large catalogs arrive in chunks (the browser keeps each product's rows in the same chunk).
    if (route === "/library/import" && method === "POST") {
      const body = await readJson(request, 3 * 1024 * 1024);
      const supplier = await pr.getSupplier(String(body.supplierId || ""));
      if (!supplier) throw new LibraryError(400, "Choose the supplier this catalog comes from.");
      const rows = Array.isArray(body.rows) ? body.rows.slice(0, 20000) : [];
      if (!rows.length) throw new LibraryError(400, "The file has no rows.");
      const headers = [...new Set(rows.slice(0, 50).flatMap((r) => Object.keys(r || {})))].filter((k) => k !== "__line");
      const mapping = body.mapping && typeof body.mapping === "object" ? Object.fromEntries(Object.entries(body.mapping).filter(([k, v]) => L.IMPORT_FIELDS[k] && headers.includes(v))) : L.guessMapping(headers);
      if (!mapping.name && !mapping.supplierSku) throw new LibraryError(400, "Map a column to Product name or Supplier SKU.");
      if (body.mappingOnly === true) { await send(response, 200, { mapping, headers }); return true; }
      const plan = L.groupImport(rows, mapping, { existing: await pr.existingKeys(supplier.id), supplierName: supplier.name, lineOffset: Math.max(0, Number(body.lineOffset) || 0) });
      const defaults = {
        category: L.str(body.defaults?.category, 80) || null, subcategory: L.str(body.defaults?.subcategory, 80) || null,
        sourceType: L.SOURCE_TYPES[body.defaults?.sourceType] ? body.defaults.sourceType : L.KIND_TO_SOURCE[supplier.kind],
        inventoryMode: L.INVENTORY_MODES[body.defaults?.inventoryMode] ? body.defaults.inventoryMode : null,
        costStatus: body.defaults?.costStatus === "confirmed" ? "confirmed" : "estimate"
      };
      if (body.commit !== true) {
        await send(response, 200, { dryRun: true, mapping, headers, ...plan, products: plan.products.map(({ lines, ...p }) => ({ ...p, variantCount: p.variants.length, variants: p.variants.slice(0, 12) })) });
        return true;
      }
      const chosen = Array.isArray(body.selected) ? new Set(body.selected.map(String)) : null;
      const updateExisting = body.updateExisting !== false;
      const result = { created: [], updated: [], skipped: [] };
      for (const g of plan.products) {
        if (chosen && !chosen.has(g.key)) continue;
        if (g.existingId && !updateExisting) { result.skipped.push({ key: g.key, reason: "Already in the library." }); continue; }
        const variants = L.cleanVariants(g.variants.map((v) => ({ ...v, cost: v.cost ? { amount: v.cost.amount, status: defaults.costStatus } : null })), { baseSku: g.supplierSku || "ITEM" });
        if (g.existingId) {
          const current = await pr.getProduct(g.existingId);
          const details = L.cleanDetails({
            ...(g.description ? { description: g.description } : {}), ...(g.materials ? { materials: g.materials } : {}), ...(g.care ? { care: g.care } : {}),
            ...(g.productUrl ? { supplierUrl: g.productUrl } : {}), ...(g.minOrder ? { minOrder: g.minOrder } : {}),
            ...(g.photos.length && !(current.details?.photos || []).length ? { photos: g.photos } : {})
          }, current.details || {});
          await pr.updateProduct(g.existingId, { details });
          await pr.saveVariants(g.existingId, variants, { costSource: "catalog_import" });
          result.updated.push({ key: g.key, id: g.existingId, variants: variants.length });
        } else {
          const details = L.cleanDetails({
            description: g.description, materials: g.materials, care: g.care, supplierSku: g.supplierSku, supplierUrl: g.productUrl, photos: g.photos,
            retailPrice: g.retailPrice, minOrder: g.minOrder, inventoryMode: defaults.inventoryMode, tags: g.brand ? [g.brand] : []
          });
          const id = await pr.createProduct({ supplierId: supplier.id, name: L.str(g.name, 160), category: g.category || defaults.category, subcategory: g.subcategory || defaults.subcategory, sourceType: defaults.sourceType, details });
          await pr.saveVariants(id, variants, { costSource: "catalog_import" });
          result.created.push({ key: g.key, id, variants: variants.length });
        }
      }
      await repo.logApproval("supplier", supplier.id, "catalog_import", "approved", null, { created: result.created.length, updated: result.updated.length });
      await send(response, 200, { dryRun: false, ...result, errors: plan.errors });
      return true;
    }

    // ---------- products ----------
    if (route === "/library/products") {
      if (method === "GET") {
        const p = url.searchParams;
        const { rows, total } = await pr.listProducts({
          search: p.get("q") || null, source: p.get("source") || null, supplier: p.get("supplier") || null, category: p.get("category") || null,
          archived: p.get("archived") === "1", personalizable: p.get("personalizable") === "1", inventoryMode: p.get("inventory") || null,
          limit: Number(p.get("limit")) || 100, offset: Number(p.get("offset")) || 0
        });
        const products = [];
        for (const row of rows) products.push(await present(pr, row));
        await send(response, 200, { products, total });
        return true;
      }
      if (method === "POST") {
        const body = await readJson(request);
        const supplier = await pr.getSupplier(String(body.supplierId || ""));
        if (!supplier) throw new LibraryError(400, "Choose a supplier (or In-house production for things you make).");
        if (supplier.id === "yoycol") throw new LibraryError(400, "Add Yoycol products from the Yoycol Catalog, so their print areas and costs come from Yoycol.");
        const name = L.str(body.name, 160);
        if (!name) throw new LibraryError(400, "Give the product a name.");
        const details = L.cleanDetails(body.details || {});
        const id = await pr.createProduct({ supplierId: supplier.id, name, category: L.str(body.category, 80), subcategory: L.str(body.subcategory, 80), sourceType: L.SOURCE_TYPES[body.sourceType] ? body.sourceType : L.KIND_TO_SOURCE[supplier.kind], details });
        const variants = body.variants ? L.cleanVariants(body.variants, { baseSku: details.internalSku || details.supplierSku || "ITEM" })
          : L.variantMatrix(body.colors, body.sizes, details.internalSku || details.supplierSku || `LIB${id}`);
        await pr.saveVariants(id, variants);
        if (supplier.id !== "in-house" || details.supplierSku) await pr.saveOffer(id, { supplierId: supplier.id, supplierSku: details.supplierSku || null, url: details.supplierUrl || null, unitCost: null, costVerified: false, priceBreaks: details.costBreaks || [], minOrder: details.minOrder || null, productionDays: details.productionDays || {}, shippingCost: null, notes: null });
        await send(response, 201, { product: await present(pr, await pr.getProduct(id), { full: true }) });
        return true;
      }
    }

    if (route === "/library/products/bulk" && method === "POST") {
      const body = await readJson(request);
      const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 500);
      if (!ids.length) throw new LibraryError(400, "Select at least one product.");
      const { rows } = await pr.listProducts({ ids, limit: 500, archived: body.action === "unarchive" });
      let changed = 0;
      if (body.action === "archive" || body.action === "unarchive") changed = await pr.setArchived(rows.map((r) => r.id), body.action === "archive");
      else if (body.action === "set") {
        const f = body.fields || {};
        const detailKeys = ["inventoryMode", "fulfillmentMethods", "productionDays", "minOrder", "fulfillmentLocation", "materials", "care", "retailPrice", "wholesalePrice"];
        for (const row of rows) {
          const patch = Object.fromEntries(detailKeys.filter((k) => k in f).map((k) => [k, f[k]]));
          if (f.costs) patch.costs = { ...(row.details?.costs || {}), ...Object.fromEntries(Object.entries(f.costs).filter(([, v]) => v !== undefined)) };
          if (f.personalizable !== undefined) patch.personalization = { ...(row.details?.personalization || {}), eligible: f.personalizable === true };
          if (f.addTags) patch.tags = [...(row.details?.tags || []), ...[].concat(f.addTags)];
          const details = L.cleanDetails(patch, row.details || {});
          await pr.updateProduct(row.id, {
            details, category: "category" in f ? L.str(f.category, 80) : undefined, subcategory: "subcategory" in f ? L.str(f.subcategory, 80) : undefined,
            sourceType: L.SOURCE_TYPES[f.sourceType] ? f.sourceType : null
          });
          changed++;
        }
      } else if (body.action === "set_cost") {
        // Same unit cost on every variant of each selected product (marked confirmed or estimated).
        const cost = L.cleanCost(body.cost);
        if (!cost) throw new LibraryError(400, "Enter a cost.");
        for (const row of rows) {
          const variants = (await pr.variants(row.id)).filter((v) => v.available !== false);
          await pr.saveVariants(row.id, variants.map((v) => ({ sku: v.sku, color: v.color, size: v.size, colorHex: v.color_hex, available: true, onHand: v.on_hand, supplierStock: v.supplier_stock, cost })));
          changed++;
        }
      } else throw new LibraryError(400, "Unknown bulk action.");
      await send(response, 200, { changed });
      return true;
    }

    // Mockups made in the Studio (a print file over the product photo) or photos you upload, for non-Yoycol products.
    const mockMatch = route.match(/^\/library\/customized\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/mockups$/);
    if (mockMatch && method === "POST") {
      const customized = await repo.getCustomized(mockMatch[1]);
      if (!customized) throw new LibraryError(404, "Customized product not found.");
      if (customized.supplier_id === "yoycol") throw new LibraryError(400, "Yoycol products get their mockups from Yoycol.");
      const body = await readJson(request);
      const items = [];
      for (const item of (Array.isArray(body.mockups) ? body.mockups : []).slice(0, 12)) {
        const asset = /^[0-9a-f-]{36}$/.test(item?.assetId || "") ? await repo.getAsset(item.assetId) : null;
        if (!asset) throw new LibraryError(400, "Upload the mockup image first.");
        items.push({ url: asset.url, assetId: asset.id, view: L.str(item.viewName, 40) || "Studio preview" });
      }
      if (!items.length) throw new LibraryError(400, "No mockups to save.");
      await db.query("DELETE FROM mockups WHERE customized_product_id = $1 AND source = 'local' AND ($2 OR view_name = ANY($3::text[]))", [customized.id, body.replace === true, items.map((i) => i.view)]);
      for (const item of items) await db.query("INSERT INTO mockups (customized_product_id, source, view_name, url, asset_id) VALUES ($1, 'local', $2, $3, $4)", [customized.id, item.view, item.url, item.assetId]);
      await db.query("UPDATE customized_products SET status = 'mockup_ready', updated_at = now() WHERE id = $1", [customized.id]);
      await send(response, 200, { product: await repo.getCustomized(customized.id) });
      return true;
    }

    const m = route.match(PRODUCT_ID);
    if (!m) return false;
    const [, rawId, section, subId, subAction] = m;
    const id = Number(rawId);
    const product = await pr.getProduct(id);
    if (!product) throw new LibraryError(404, "Product not found.");
    const supplier = await pr.getSupplier(product.supplier_id);
    const isYoycol = product.supplier_id === "yoycol";

    if (!section) {
      if (method === "GET") { await send(response, 200, { product: await present(pr, product, { full: true }) }); return true; }
      if (method === "PUT") {
        const body = await readJson(request);
        const details = body.details ? L.cleanDetails(body.details, product.details || {}) : null;
        // Yoycol print areas come from Yoycol; library areas only apply to other suppliers.
        if (details && isYoycol) { delete details.areas; }
        let supplierId = null;
        if (body.supplierId && body.supplierId !== product.supplier_id) {
          if (isYoycol || body.supplierId === "yoycol") throw new LibraryError(400, "Yoycol products keep Yoycol as their supplier.");
          if (!(await pr.getSupplier(body.supplierId))) throw new LibraryError(400, "Supplier not found.");
          supplierId = body.supplierId;
        }
        await pr.updateProduct(id, {
          name: body.name ? L.str(body.name, 160) : null, category: "category" in body ? L.str(body.category, 80) : undefined,
          subcategory: "subcategory" in body ? L.str(body.subcategory, 80) : undefined, sourceType: L.SOURCE_TYPES[body.sourceType] ? body.sourceType : null,
          supplierId, details: details ? (isYoycol ? { ...details, areas: product.details?.areas } : details) : null
        });
        if (details && isYoycol) await db.query("UPDATE supplier_products SET print_areas = $2::jsonb WHERE id = $1", [id, json(product.print_areas || [])]);
        if (body.archived === true || body.archived === false) await pr.setArchived([id], body.archived);
        await send(response, 200, { product: await present(pr, await pr.getProduct(id), { full: true }) });
        return true;
      }
    }

    if (section === "variants" && method === "PUT") {
      if (isYoycol) throw new LibraryError(400, "Yoycol variants and costs come from Yoycol.");
      const body = await readJson(request);
      const baseSku = product.details?.internalSku || product.details?.supplierSku || `LIB${id}`;
      const variants = body.variants ? L.cleanVariants(body.variants, { baseSku }) : L.variantMatrix(body.colors, body.sizes, baseSku);
      if (!variants.length) throw new LibraryError(400, "Add at least one variant.");
      await pr.saveVariants(id, variants, { replace: body.replace !== false });
      await send(response, 200, { product: await present(pr, await pr.getProduct(id), { full: true }) });
      return true;
    }

    if (section === "duplicate" && method === "POST") {
      if (isYoycol) throw new LibraryError(400, "Yoycol products can't be duplicated; select the product in the Yoycol Catalog instead.");
      const details = { ...(product.details || {}), internalSku: null };
      const copy = await pr.createProduct({ supplierId: product.supplier_id, name: `${product.name} (copy)`.slice(0, 160), category: product.category_group, subcategory: product.subcategory, sourceType: product.source_type, details });
      const variants = (await pr.variants(id)).filter((v) => v.available !== false);
      await pr.saveVariants(copy, variants.map((v) => ({ sku: `${v.sku}-C`.slice(0, 80), color: v.color, size: v.size, colorHex: v.color_hex, available: true, onHand: null, supplierStock: null, cost: v.base_cost === null ? null : { amount: Number(v.base_cost), status: v.cost_verified ? "confirmed" : "estimate" } })));
      for (const o of await pr.listOffers(id)) await pr.saveOffer(copy, { supplierId: o.supplier_id, supplierSku: o.supplier_sku, url: o.url, unitCost: o.unit_cost === null ? null : Number(o.unit_cost), costVerified: o.cost_verified, priceBreaks: o.price_breaks, minOrder: o.min_order, productionDays: o.production_days, shippingCost: o.shipping_cost === null ? null : Number(o.shipping_cost), notes: o.notes });
      await send(response, 201, { product: await present(pr, await pr.getProduct(copy), { full: true }) });
      return true;
    }

    if (section === "offers") {
      const suppliers = new Set((await pr.listSuppliers()).map((s) => s.id));
      if (!subId && method === "POST") { await pr.saveOffer(id, cleanOffer(await readJson(request), suppliers)); }
      else if (subId && !subAction && method === "PUT") { await pr.saveOffer(id, cleanOffer(await readJson(request), suppliers), Number(subId)); }
      else if (subId && !subAction && method === "DELETE") { await pr.deleteOffer(id, Number(subId)); }
      else if (subId && subAction === "use" && method === "POST") {
        // Makes this supplier the product's source; its unit cost (if any) becomes every variant's cost.
        const body = await readJson(request);
        if (body.confirm !== true) throw new LibraryError(400, "Confirm switching suppliers.");
        if (isYoycol) throw new LibraryError(400, "Yoycol products keep Yoycol as their supplier.");
        const offer = (await pr.listOffers(id)).find((o) => String(o.id) === subId);
        if (!offer) throw new LibraryError(404, "Offer not found.");
        if (offer.supplier_id === "yoycol") throw new LibraryError(400, "Yoycol products are added from the Yoycol Catalog.");
        await pr.updateProduct(id, { supplierId: offer.supplier_id, details: L.cleanDetails({ supplierSku: offer.supplier_sku, supplierUrl: offer.url, minOrder: offer.min_order, productionDays: offer.production_days }, product.details || {}) });
        if (offer.unit_cost !== null) {
          const variants = (await pr.variants(id)).filter((v) => v.available !== false);
          await pr.saveVariants(id, variants.map((v) => ({ sku: v.sku, color: v.color, size: v.size, colorHex: v.color_hex, available: true, onHand: v.on_hand, supplierStock: null, cost: { amount: Number(offer.unit_cost), status: offer.cost_verified ? "confirmed" : "estimate" } })));
        }
        await repo.logApproval("supplier_product", String(id), "switch_supplier", "approved", null, { from: product.supplier_id, to: offer.supplier_id });
      } else if (!(method === "GET" && !subId)) throw new LibraryError(405, "Method not allowed.");
      await send(response, 200, { offers: await pr.listOffers(id) });
      return true;
    }

    if (section === "copy-photos" && method === "POST") {
      const storage = require("./storage");
      const photos = product.details?.photos || [];
      const copied = [];
      const failed = [];
      for (const photo of photos) {
        if (photo.assetId || /^\/api\/studio\/files\//.test(photo.url) || /\.blob\.vercel-storage\.com\//.test(photo.url)) { copied.push(photo); continue; }
        const source = safePhotoUrl(photo.url);
        if (!source) { failed.push({ url: photo.url, reason: "Only public https image links can be copied." }); copied.push(photo); continue; }
        try {
          const file = await storage.fetchToStorage(env, { kind: "upload", url: source, maxBytes: 20 * 1024 * 1024, fetchImpl });
          if (!/^image\//.test(file.contentType)) throw new Error("That link isn't an image.");
          const asset = await repo.createAsset({ kind: "upload", ...file, meta: { productPhoto: true, supplierProductId: id, sourceUrl: source } });
          copied.push({ url: asset.url, assetId: asset.id });
        } catch (error) { failed.push({ url: photo.url, reason: error.message }); copied.push(photo); }
      }
      const details = L.cleanDetails({ photos: copied, ...(product.details?.mockup ? { mockup: { ...product.details.mockup, photo: copied[photos.findIndex((p) => p.url === product.details.mockup.photo)]?.url || product.details.mockup.photo } } : {}) }, product.details || {});
      await pr.updateProduct(id, { details });
      await send(response, 200, { product: await present(pr, await pr.getProduct(id), { full: true }), failed });
      return true;
    }

    if (section === "compare" && method === "GET") {
      const qty = Math.max(1, Math.min(100000, Number(url.searchParams.get("qty")) || 1));
      await send(response, 200, L.compareOffers(await pr.listOffers(id), qty));
      return true;
    }

    if (section === "profit" && method === "POST") {
      const body = await readJson(request);
      const decoration = L.DECORATION_METHODS[body.decoration] ? body.decoration : null;
      const settings = await settingsFor(repo, product, body.overrides || null);
      const variants = L.filterVariants(await pr.variants(id), L.cleanVariantFilter(body.variantFilter));
      const price = L.money(body.price);
      await send(response, 200, isYoycol
        ? { note: "Yoycol shipping is quoted live: see profit on the product's Pricing step.", ...profitTable({ ...product, details: { ...(product.details || {}), costs: { ...(product.details?.costs || {}) } } }, variants, settings, { decoration, price }) }
        : profitTable(product, variants, settings, { decoration, price }));
      return true;
    }

    // Sell a product as it is (no artwork): a customized product with no placements, using the product photos.
    if (section === "sell" && method === "POST") {
      const body = await readJson(request);
      const photos = (product.details?.photos || []).map((p) => p.url).filter(Boolean);
      // Images can also come from the Mockup Generator (a template made for this product).
      const templated = !photos.length && !product.image_url
        ? (await db.query("SELECT count(*)::int AS n FROM mockup_templates WHERE supplier_product_id = $1 AND status <> 'archived'", [id]))[0].n > 0 : false;
      if (!photos.length && !product.image_url && !templated) throw new LibraryError(400, "Add a product photo first (or make a Mockup Generator template for it): it becomes the listing image.");
      if (isYoycol) throw new LibraryError(400, "Yoycol products need a design; use the Customizer or a workflow.");
      const { fulfillmentFor } = L;
      const customized = await repo.createCustomized({
        name: L.str(body.name, 160) || product.name, supplierProductId: id, designId: null, collectionId: body.collectionId || null, placements: [],
        fulfillment: fulfillmentFor(supplier, product.details, { local: body.localDelivery === true }), decoration: "none",
        variantFilter: L.cleanVariantFilter(body.variantFilter), notes: "Sold as is (no artwork)"
      });
      for (const [index, photo] of (photos.length ? photos : [product.image_url].filter(Boolean)).slice(0, 10).entries()) {
        await db.query("INSERT INTO mockups (customized_product_id, source, view_name, url) VALUES ($1, 'local', $2, $3)", [customized.id, index ? `Photo ${index + 1}` : "Product photo", photo]);
      }
      if (!templated) await db.query("UPDATE customized_products SET status = 'mockup_ready' WHERE id = $1", [customized.id]);
      await send(response, 201, { product: await repo.getCustomized(customized.id) });
      return true;
    }

    throw new LibraryError(405, "Method not allowed.");
  } catch (error) {
    if (error instanceof LibraryError) { await send(response, error.status, { error: error.message }); return true; }
    throw error;
  }
}

module.exports = { handleProductLibraryApi, createProductRepo, profitTable, settingsFor };
