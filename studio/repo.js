"use strict";

// Data access for the Studio. All SQL lives here; routes stay thin.

const DESIGN_KINDS = ["artwork", "typography", "pattern", "ai"];
const DESIGN_STATUSES = ["draft", "needs_review", "approved", "rejected", "archived"];
const DESIGN_SOURCES = ["original", "licensed", "public_domain", "ai_generated"];
const FULFILLMENT = ["print_on_demand", "in_house", "local_delivery", "wholesale"];

const json = (value) => JSON.stringify(value ?? null);
// Tags are stored lowercase so tag filters and searches are case-insensitive.
const cleanTags = (tags) => [...new Set((Array.isArray(tags) ? tags : []).map((tag) => String(tag).trim().toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 20);
const cleanHash = (value, length) => (new RegExp(`^[0-9a-f]{${length}}$`).test(String(value || "").toLowerCase()) ? String(value).toLowerCase() : null);
function hammingHex(a, b) {
  if (!a || !b || a.length !== b.length) return null;
  let distance = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) { distance += x & 1; x >>= 1; }
  }
  return distance;
}
const one = async (promise) => (await promise)[0] || null;

function createRepo(db) {
  const q = (text, params) => db.query(text, params);

  // ---------- settings ----------
  async function getSetting(key, fallback = null) {
    const row = await one(q("SELECT value FROM settings WHERE key = $1", [key]));
    return row ? row.value : fallback;
  }
  async function setSetting(key, value) {
    await q(`INSERT INTO settings (key, value) VALUES ($1, $2::jsonb)
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [key, json(value)]);
    return value;
  }

  // ---------- supplier catalog ----------
  async function upsertSupplierProduct(supplierId, product) {
    return one(q(
      `INSERT INTO supplier_products (supplier_id, external_id, product_code, name, category_group, subcategory, image_url,
         all_over_print, sellable, print_areas, data, synced_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, now())
       ON CONFLICT (supplier_id, external_id) DO UPDATE SET
         product_code = EXCLUDED.product_code, name = EXCLUDED.name, category_group = EXCLUDED.category_group,
         subcategory = EXCLUDED.subcategory, image_url = EXCLUDED.image_url, all_over_print = EXCLUDED.all_over_print,
         sellable = EXCLUDED.sellable,
         print_areas = CASE WHEN jsonb_array_length(EXCLUDED.print_areas) > 0 THEN EXCLUDED.print_areas ELSE supplier_products.print_areas END,
         data = supplier_products.data || EXCLUDED.data, synced_at = now()
       RETURNING *`,
      [supplierId, String(product.id), product.spuCode || null, product.name, product.group || null, product.subcategory || null,
        product.image || null, Boolean(product.allOverPrint), product.sellable !== false, json(product.placements || []),
        json({ variantCount: product.variantCount ?? null, productOptions: product.productOptions || {} })]
    ));
  }

  // Records supplier variants and their API price as an UNVERIFIED base cost
  // (Yoycol's `salesPrice` has not yet been confirmed to equal the merchant's cost).
  async function upsertVariants(supplierProductId, variants, { costField = "salesPrice" } = {}) {
    const saved = [];
    for (const variant of variants) {
      const row = await one(q(
        `INSERT INTO supplier_variants (supplier_product_id, external_id, sku, color, color_hex, size, available, data, synced_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, now())
         ON CONFLICT (supplier_product_id, sku) DO UPDATE SET external_id = EXCLUDED.external_id, color = EXCLUDED.color,
           color_hex = EXCLUDED.color_hex, size = EXCLUDED.size, available = EXCLUDED.available, data = EXCLUDED.data, synced_at = now()
         RETURNING id, sku`,
        [supplierProductId, variant.id ? String(variant.id) : null, variant.skuCode, variant.color || null, variant.colorRgb || null,
          variant.size || null, variant.sellable !== false, json({ weightKg: variant.weightKg ?? null })]
      ));
      if (variant.price !== null && variant.price !== undefined && Number.isFinite(Number(variant.price))) {
        const latest = await one(q(
          `SELECT amount FROM product_costs WHERE supplier_variant_id = $1 AND cost_type = 'base' AND source = 'supplier_api'
           ORDER BY recorded_at DESC LIMIT 1`, [row.id]));
        if (!latest || Number(latest.amount) !== Number(variant.price)) {
          await q(`INSERT INTO product_costs (supplier_variant_id, cost_type, amount, currency, source, source_field, verified)
                   VALUES ($1, 'base', $2, $3, 'supplier_api', $4, false)`,
          [row.id, Number(variant.price), variant.currency || "USD", costField]);
        }
      }
      saved.push(row);
    }
    return saved;
  }

  async function getSupplierProduct(id) {
    return one(q("SELECT * FROM supplier_products WHERE id = $1", [id]));
  }
  async function findSupplierProduct(supplierId, externalId) {
    return one(q("SELECT * FROM supplier_products WHERE supplier_id = $1 AND external_id = $2", [supplierId, String(externalId)]));
  }
  async function listVariantsWithCosts(supplierProductId) {
    return q(
      `SELECT v.*, c.amount AS base_cost, c.currency AS cost_currency, c.verified AS cost_verified, c.source_field AS cost_source_field
       FROM supplier_variants v
       LEFT JOIN LATERAL (SELECT * FROM product_costs pc WHERE pc.supplier_variant_id = v.id AND pc.cost_type = 'base'
                          ORDER BY pc.verified DESC, pc.recorded_at DESC LIMIT 1) c ON true
       WHERE v.supplier_product_id = $1 ORDER BY v.color NULLS LAST, v.id`, [supplierProductId]);
  }

  // ---------- selections ----------
  async function listSelections() {
    return q(
      `SELECT s.id AS selection_id, s.note, s.created_at AS selected_at, p.*
       FROM selected_products s JOIN supplier_products p ON p.id = s.supplier_product_id
       ORDER BY s.created_at DESC`, []);
  }
  async function addSelection(supplierProductId, note = null) {
    return one(q(
      `INSERT INTO selected_products (supplier_product_id, note) VALUES ($1, $2)
       ON CONFLICT (supplier_product_id) DO UPDATE SET note = COALESCE(EXCLUDED.note, selected_products.note)
       RETURNING *`, [supplierProductId, note]));
  }
  async function removeSelection(supplierProductId) {
    await q("DELETE FROM selected_products WHERE supplier_product_id = $1", [supplierProductId]);
  }

  // ---------- assets ----------
  async function createAsset(asset) {
    return one(q(
      `INSERT INTO assets (kind, storage, storage_key, url, content_type, width, height, bytes, has_alpha, meta)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb) RETURNING *`,
      [asset.kind, asset.storage, asset.key || null, asset.url, asset.contentType || null,
        Number.isFinite(asset.width) ? Math.round(asset.width) : null, Number.isFinite(asset.height) ? Math.round(asset.height) : null,
        asset.bytes ?? null, typeof asset.hasAlpha === "boolean" ? asset.hasAlpha : null, json(asset.meta || {})]
    ));
  }
  async function getAsset(id) {
    return one(q("SELECT * FROM assets WHERE id = $1", [id]));
  }

  // ---------- designs ----------
  const DESIGN_SELECT = `
    SELECT d.*, a.url AS image_url, a.width AS image_width, a.height AS image_height, a.has_alpha AS image_has_alpha,
           a.content_type AS image_type, sa.url AS svg_url,
           (SELECT row_to_json(l) FROM design_licenses l WHERE l.id = d.license_id) AS license,
           COALESCE((SELECT json_agg(json_build_object('id', c.id, 'name', c.name)) FROM collection_designs cd
                     JOIN design_collections c ON c.id = cd.collection_id WHERE cd.design_id = d.id), '[]'::json) AS collections
    FROM designs d
    LEFT JOIN assets a ON a.id = d.asset_id
    LEFT JOIN assets sa ON sa.id = d.svg_asset_id`;

  async function listDesigns({ status, kind, search, collectionId, tag, source, licenseId, unlicensed, attribute, limit = 200, offset = 0 } = {}) {
    const where = [];
    const params = [];
    if (source && DESIGN_SOURCES.includes(source)) { params.push(source); where.push(`d.source = $${params.length}`); }
    if (licenseId) { params.push(licenseId); where.push(`d.license_id = $${params.length}`); }
    if (unlicensed) where.push("d.source = 'licensed' AND d.license_id IS NULL");
    if (attribute) { params.push(`%${String(attribute).slice(0, 40)}%`); where.push(`d.attributes::text ILIKE $${params.length}`); }
    if (status && DESIGN_STATUSES.includes(status)) { params.push(status); where.push(`d.status = $${params.length}`); }
    else where.push("d.status <> 'archived'");
    if (kind && DESIGN_KINDS.includes(kind)) { params.push(kind); where.push(`d.kind = $${params.length}`); }
    if (search) {
      // Every word must match the name, code, tags or design wording (spec), so "navy anchor tote" narrows results.
      for (const word of String(search).split(/\s+/).filter(Boolean).slice(0, 6)) {
        params.push(`%${word}%`);
        where.push(`(d.name ILIKE $${params.length} OR d.code ILIKE $${params.length} OR array_to_string(d.tags, ' ') ILIKE $${params.length} OR d.spec::text ILIKE $${params.length} OR d.attributes::text ILIKE $${params.length})`);
      }
    }
    if (tag) { params.push(String(tag).toLowerCase()); where.push(`$${params.length} = ANY (d.tags)`); }
    if (collectionId) { params.push(collectionId); where.push(`EXISTS (SELECT 1 FROM collection_designs cd WHERE cd.design_id = d.id AND cd.collection_id = $${params.length})`); }
    params.push(Math.min(500, Math.max(1, limit)));
    params.push(Math.max(0, Math.floor(Number(offset) || 0)));
    return q(`${DESIGN_SELECT} WHERE ${where.join(" AND ")} ORDER BY d.updated_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
  }
  async function countDesigns() {
    return (await one(q("SELECT count(*)::int AS n FROM designs WHERE status <> 'archived'", []))).n;
  }
  // Duplicate detection: identical files (SHA-256) and near-identical images (64-bit dHash, Hamming distance).
  async function findDuplicateDesigns({ contentHashes = [], visualHashes = [], maxDistance = 6, excludeId = null } = {}) {
    const exact = contentHashes.length
      ? await q(`SELECT id, code, name, content_hash FROM designs WHERE status <> 'archived' AND content_hash = ANY ($1::text[]) AND ($2::uuid IS NULL OR id <> $2)`, [contentHashes, excludeId])
      : [];
    const similar = [];
    if (visualHashes.length) {
      const rows = await q(`SELECT id, code, name, visual_hash FROM designs WHERE status <> 'archived' AND visual_hash IS NOT NULL AND ($1::uuid IS NULL OR id <> $1)`, [excludeId]);
      for (const hash of visualHashes) {
        for (const row of rows) {
          const distance = hammingHex(hash, row.visual_hash);
          if (distance !== null && distance <= maxDistance) similar.push({ hash, id: row.id, code: row.code, name: row.name, distance });
        }
      }
    }
    return { exact, similar };
  }
  async function getDesign(id) {
    return one(q(`${DESIGN_SELECT} WHERE d.id = $1`, [id]));
  }
  async function getDesignByCode(code) {
    return one(q(`${DESIGN_SELECT} WHERE d.code = $1`, [String(code).toUpperCase()]));
  }
  async function createDesign({ name, kind, assetId = null, svgAssetId = null, spec = {}, tags = [], status = "draft", parentId = null, contentHash = null, visualHash = null, source = null, licenseId = null, attributes = {} }) {
    if (!DESIGN_KINDS.includes(kind)) throw Object.assign(new Error("Invalid design type."), { status: 400 });
    const designSource = DESIGN_SOURCES.includes(source) ? source : kind === "ai" ? "ai_generated" : "original";
    const row = await one(q(
      `INSERT INTO designs (code, name, kind, status, asset_id, svg_asset_id, spec, tags, parent_id, content_hash, visual_hash, source, license_id, attributes)
       VALUES ('IDS-' || lpad(nextval('design_code_seq')::text, 6, '0'), $1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13::jsonb)
       RETURNING id`,
      [String(name).slice(0, 120), kind, status, assetId, svgAssetId, json(spec), cleanTags(tags), parentId, cleanHash(contentHash, 64), cleanHash(visualHash, 16),
        designSource, licenseId || null, json(attributes && typeof attributes === "object" ? attributes : {})]));
    return getDesign(row.id);
  }
  // licenseId: undefined keeps the current license, null removes it.
  async function updateDesign(id, { name, tags, spec, assetId, svgAssetId, source, licenseId, attributes }) {
    await q(
      `UPDATE designs SET name = COALESCE($2, name), tags = COALESCE($3, tags), spec = COALESCE($4::jsonb, spec),
         asset_id = COALESCE($5, asset_id), svg_asset_id = COALESCE($6, svg_asset_id), source = COALESCE($7, source),
         license_id = CASE WHEN $8 THEN $9::uuid ELSE license_id END, attributes = COALESCE($10::jsonb, attributes), updated_at = now() WHERE id = $1`,
      [id, name ? String(name).slice(0, 120) : null, Array.isArray(tags) ? cleanTags(tags) : null,
        spec ? json(spec) : null, assetId || null, svgAssetId || null, DESIGN_SOURCES.includes(source) ? source : null,
        licenseId !== undefined, licenseId || null, attributes && typeof attributes === "object" ? json(attributes) : null]);
    return getDesign(id);
  }

  // ---------- design licenses ----------
  const LICENSE_SELECT = `SELECT l.*, (SELECT count(*)::int FROM designs d WHERE d.license_id = l.id AND d.status <> 'archived') AS design_count,
      p.url AS proof_url, p.content_type AS proof_type FROM design_licenses l LEFT JOIN assets p ON p.id = l.proof_asset_id`;
  async function listLicenses() {
    return q(`${LICENSE_SELECT} ORDER BY l.updated_at DESC`, []);
  }
  async function getLicense(id) {
    return one(q(`${LICENSE_SELECT} WHERE l.id = $1`, [id]));
  }
  const licenseParams = (l) => [l.name, l.source, l.vendor, l.licenseType, l.url, l.orderRef, l.commercialUse, l.podAllowed, l.maxUnits, l.unitsSold, l.purchasedAt, l.expiresAt, l.attribution, l.proofAssetId, l.notes];
  async function createLicense(l) {
    const row = await one(q(`INSERT INTO design_licenses (name, source, vendor, license_type, url, order_ref, commercial_use, pod_allowed, max_units, units_sold, purchased_at, expires_at, attribution, proof_asset_id, notes)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`, licenseParams(l)));
    return getLicense(row.id);
  }
  async function updateLicense(id, l) {
    await q(`UPDATE design_licenses SET name = $2, source = $3, vendor = $4, license_type = $5, url = $6, order_ref = $7, commercial_use = $8, pod_allowed = $9,
      max_units = $10, units_sold = $11, purchased_at = $12, expires_at = $13, attribution = $14, proof_asset_id = COALESCE($15, proof_asset_id), notes = $16, updated_at = now() WHERE id = $1`, [id, ...licenseParams(l)]);
    return getLicense(id);
  }
  async function deleteLicense(id) {
    await q("DELETE FROM design_licenses WHERE id = $1", [id]);
  }
  // Collections with the tags of their designs (for suggestions).
  async function collectionsWithTags() {
    return q(`SELECT c.id, c.name, COALESCE((SELECT array_agg(DISTINCT t) FROM collection_designs cd JOIN designs d ON d.id = cd.design_id, unnest(d.tags) t
               WHERE cd.collection_id = c.id), '{}') AS tags FROM design_collections c`, []);
  }
  async function duplicateDesign(id, { name } = {}) {
    const source = await getDesign(id);
    if (!source) return null;
    return createDesign({
      name: name || `${source.name} (copy)`, kind: source.kind, assetId: source.asset_id, svgAssetId: source.svg_asset_id,
      spec: source.spec, tags: source.tags, status: "draft", parentId: source.id
    });
  }
  async function setDesignStatus(id, status, note = null) {
    if (!DESIGN_STATUSES.includes(status)) throw Object.assign(new Error("Invalid status."), { status: 400 });
    const reviewed = status === "approved" || status === "rejected";
    await q(`UPDATE designs SET status = $2, review_note = CASE WHEN $4 THEN $3 ELSE review_note END,
               reviewed_at = CASE WHEN $4 THEN now() ELSE reviewed_at END, updated_at = now() WHERE id = $1`,
    [id, status, note ? String(note).slice(0, 500) : null, reviewed]);
    if (reviewed) await logApproval("design", id, "review", status, note);
    return getDesign(id);
  }

  // ---------- collections ----------
  async function listCollections() {
    return q(
      `SELECT c.*,
         (SELECT count(*)::int FROM collection_designs cd WHERE cd.collection_id = c.id) AS design_count,
         (SELECT count(*)::int FROM customized_products cp WHERE cp.collection_id = c.id AND cp.status <> 'archived') AS product_count,
         (SELECT a.url FROM collection_designs cd JOIN designs d ON d.id = cd.design_id LEFT JOIN assets a ON a.id = d.asset_id
          WHERE cd.collection_id = c.id ORDER BY cd.position, d.created_at LIMIT 1) AS cover_url
       FROM design_collections c ORDER BY c.updated_at DESC`, []);
  }
  async function getCollection(id) {
    return one(q("SELECT * FROM design_collections WHERE id = $1", [id]));
  }
  async function createCollection({ name, description = null, identity = null }) {
    return one(q("INSERT INTO design_collections (name, description, identity) VALUES ($1, $2, $3::jsonb) RETURNING *",
      [String(name).slice(0, 120), description ? String(description).slice(0, 1000) : null, json(identity || {})]));
  }
  async function updateCollection(id, { name, description, identity }) {
    return one(q(`UPDATE design_collections SET name = COALESCE($2, name), description = COALESCE($3, description),
                    identity = COALESCE($4::jsonb, identity), updated_at = now()
                  WHERE id = $1 RETURNING *`, [id, name ? String(name).slice(0, 120) : null, description ?? null, identity ? json(identity) : null]));
  }
  async function deleteCollection(id) {
    await q("DELETE FROM design_collections WHERE id = $1", [id]);
  }
  async function addDesignToCollection(collectionId, designId) {
    await q(`INSERT INTO collection_designs (collection_id, design_id, position)
             VALUES ($1, $2, (SELECT COALESCE(max(position), 0) + 1 FROM collection_designs WHERE collection_id = $1))
             ON CONFLICT DO NOTHING`, [collectionId, designId]);
    await q("UPDATE design_collections SET updated_at = now() WHERE id = $1", [collectionId]);
  }
  async function removeDesignFromCollection(collectionId, designId) {
    await q("DELETE FROM collection_designs WHERE collection_id = $1 AND design_id = $2", [collectionId, designId]);
  }

  // ---------- customized products ----------
  const CUSTOM_SELECT = `
    SELECT cp.*, p.name AS product_name, p.image_url AS product_image, p.external_id AS product_external_id,
           p.product_code, p.supplier_id, p.all_over_print, p.source_type, sup.kind AS supplier_kind, sup.integration AS supplier_integration,
           sup.name AS supplier_name, d.name AS design_name, d.code AS design_code, d.kind AS design_kind,
           da.url AS design_image_url,
           EXISTS (SELECT 1 FROM shopify_mappings sm WHERE sm.customized_product_id = cp.id AND sm.shopify_product_gid IS NOT NULL) AS shopify_linked,
           COALESCE((SELECT json_agg(m ORDER BY m.id) FROM mockups m WHERE m.customized_product_id = cp.id), '[]'::json) AS mockups,
           (SELECT row_to_json(t) FROM supplier_templates t WHERE t.customized_product_id = cp.id ORDER BY t.id DESC LIMIT 1) AS supplier_template
    FROM customized_products cp
    JOIN supplier_products p ON p.id = cp.supplier_product_id
    LEFT JOIN suppliers sup ON sup.id = p.supplier_id
    LEFT JOIN designs d ON d.id = cp.design_id
    LEFT JOIN assets da ON da.id = d.asset_id`;

  async function listCustomized({ collectionId, status, limit = 200 } = {}) {
    const where = [status === "archived" ? "cp.status = 'archived'" : "cp.status <> 'archived'"];
    const params = [];
    if (collectionId) { params.push(collectionId); where.push(`cp.collection_id = $${params.length}`); }
    if (status) { params.push(status); where.push(`cp.status = $${params.length}`); }
    params.push(Math.min(500, Math.max(1, limit)));
    return q(`${CUSTOM_SELECT} WHERE ${where.join(" AND ")} ORDER BY cp.updated_at DESC LIMIT $${params.length}`, params);
  }
  async function getCustomized(id) {
    return one(q(`${CUSTOM_SELECT} WHERE cp.id = $1`, [id]));
  }
  async function createCustomized({ name, supplierProductId, designId = null, collectionId = null, placements = [], quality = {}, fulfillment = "print_on_demand", notes = null, decoration = null, variantFilter = {} }) {
    const row = await one(q(
      `INSERT INTO customized_products (code, name, supplier_product_id, design_id, collection_id, placements, quality, fulfillment, notes, decoration, variant_filter)
       VALUES ('ICP-' || lpad(nextval('customized_code_seq')::text, 6, '0'), $1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9, $10::jsonb)
       RETURNING id`,
      [String(name).slice(0, 160), supplierProductId, designId, collectionId, json(placements), json(quality),
        FULFILLMENT.includes(fulfillment) ? fulfillment : "print_on_demand", notes, decoration || null, json(variantFilter || {})]));
    return getCustomized(row.id);
  }
  async function updateCustomized(id, { name, designId, collectionId, placements, quality, status, fulfillment, notes, decoration, variantFilter }) {
    if (decoration !== undefined || variantFilter !== undefined) {
      await q(`UPDATE customized_products SET decoration = CASE WHEN $2 THEN $3 ELSE decoration END,
                 variant_filter = COALESCE($4::jsonb, variant_filter), updated_at = now() WHERE id = $1`,
      [id, decoration !== undefined, decoration || null, variantFilter === undefined ? null : json(variantFilter || {})]);
    }
    await q(
      `UPDATE customized_products SET name = COALESCE($2, name), design_id = COALESCE($3, design_id),
         collection_id = COALESCE($4, collection_id), placements = COALESCE($5::jsonb, placements),
         quality = COALESCE($6::jsonb, quality), status = COALESCE($7, status), fulfillment = COALESCE($8, fulfillment),
         notes = COALESCE($9, notes), updated_at = now() WHERE id = $1`,
      [id, name ? String(name).slice(0, 160) : null, designId || null, collectionId || null,
        placements ? json(placements) : null, quality ? json(quality) : null, status || null,
        fulfillment && FULFILLMENT.includes(fulfillment) ? fulfillment : null, notes ?? null]);
    return getCustomized(id);
  }
  // Remove only the customized product, not the reusable design, blank, assets, or order history.
  // Retire its batch items in the same statement so a later batch run does not recreate it.
  async function archiveCustomized(id) {
    await q(`WITH archived AS (
      UPDATE customized_products SET status = 'archived', approval_status = 'rejected', updated_at = now()
      WHERE id = $1 RETURNING id
    ) UPDATE workflow_items SET stage = 'rejected', error = NULL, updated_at = now()
      WHERE customized_id IN (SELECT id FROM archived)`, [id]);
    return getCustomized(id);
  }
  async function restoreCustomized(id) {
    await q("UPDATE customized_products SET status = 'draft', approval_status = 'pending', updated_at = now() WHERE id = $1 AND status = 'archived'", [id]);
    return getCustomized(id);
  }
  async function setCustomizedApproval(id, approvalStatus, note = null) {
    await q("UPDATE customized_products SET approval_status = $2, updated_at = now() WHERE id = $1", [id, approvalStatus]);
    await logApproval("customized_product", id, "review", approvalStatus, note);
    return getCustomized(id);
  }

  // ---------- supplier templates & mockups ----------
  async function recordTemplateTask({ customizedId, supplierId, taskId }) {
    return one(q(`INSERT INTO supplier_templates (customized_product_id, supplier_id, task_id) VALUES ($1, $2, $3) RETURNING *`,
      [customizedId, supplierId, String(taskId)]));
  }
  async function updateTemplate(id, { status, designCode, templateId, dpi, failure }) {
    return one(q(
      `UPDATE supplier_templates SET status = COALESCE($2, status), design_code = COALESCE($3, design_code),
         template_id = COALESCE($4, template_id), dpi = COALESCE($5::jsonb, dpi), failure = COALESCE($6::jsonb, failure), updated_at = now()
       WHERE id = $1 RETURNING *`,
      [id, status || null, designCode || null, templateId ? String(templateId) : null, dpi ? json(dpi) : null, failure ? json(failure) : null]));
  }
  async function replaceSupplierMockups(customizedId, mockups) {
    await q("DELETE FROM mockups WHERE customized_product_id = $1 AND source = 'supplier'", [customizedId]);
    for (const mockup of mockups) {
      await q(`INSERT INTO mockups (customized_product_id, source, variant_sku, view_name, url) VALUES ($1, 'supplier', $2, $3, $4)`,
        [customizedId, mockup.sku || null, mockup.view || null, mockup.url]);
    }
  }

  // ---------- approvals, usage, research ----------
  async function logApproval(entityType, entityId, action, status, note = null, meta = {}) {
    await q(`INSERT INTO approvals (entity_type, entity_id, action, status, note, meta) VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [entityType, String(entityId), action, status, note ? String(note).slice(0, 500) : null, json(meta)]);
  }
  async function logUsage(provider, operation, { units = 1, cost = null, meta = {} } = {}) {
    await q(`INSERT INTO api_usage (provider, operation, units, estimated_cost, meta) VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [provider, operation, units, cost, json(meta)]);
  }
  async function usageSummary() {
    return q(
      `SELECT provider, operation, count(*)::int AS calls, COALESCE(sum(units), 0)::float AS units,
              COALESCE(sum(estimated_cost), 0)::float AS cost
       FROM api_usage WHERE created_at >= date_trunc('month', now())
       GROUP BY provider, operation ORDER BY provider, operation`, []);
  }
  async function saveResearch({ topic, preset, answer, sources }) {
    return one(q(`INSERT INTO research_reports (topic, preset, answer, sources) VALUES ($1, $2, $3, $4::jsonb) RETURNING *`,
      [topic, preset, answer, json(sources)]));
  }
  async function listResearch(limit = 20) {
    return q("SELECT * FROM research_reports ORDER BY created_at DESC LIMIT $1", [limit]);
  }

  // ---------- pricing, costs & Shopify mappings ----------
  async function latestCost(supplierVariantId, costType, region = null) {
    return one(q(
      `SELECT * FROM product_costs WHERE supplier_variant_id = $1 AND cost_type = $2 AND ($3::text IS NULL OR region = $3)
       ORDER BY verified DESC, recorded_at DESC LIMIT 1`, [supplierVariantId, costType, region]));
  }
  async function recordShippingCosts(supplierVariantId, { region, level, first, additional }) {
    for (const [type, amount] of [["shipping_first", first], ["shipping_additional", additional]]) {
      if (!Number.isFinite(Number(amount))) continue;
      await q(`INSERT INTO product_costs (supplier_variant_id, cost_type, amount, currency, region, source, source_field, verified)
               VALUES ($1, $2, $3, 'USD', $4, 'supplier_api', $5, false)`, [supplierVariantId, type, Number(amount), region, `shipping:${level}`]);
    }
  }
  async function shippingCostsFresh(supplierVariantId, region, level, maxAgeDays = 7) {
    return q(
      `SELECT cost_type, amount, recorded_at FROM product_costs
       WHERE supplier_variant_id = $1 AND region = $2 AND source_field = $3 AND recorded_at > now() - ($4 || ' days')::interval
       ORDER BY recorded_at DESC`, [supplierVariantId, region, `shipping:${level}`, String(maxAgeDays)]);
  }
  // Marks the supplier API base costs for a product as verified (after the owner compared them with their account).
  async function verifySupplierCosts(supplierProductId, note) {
    const rows = await q(
      `UPDATE product_costs SET verified = true, verified_note = $2
       WHERE cost_type = 'base' AND source = 'supplier_api' AND verified = false
         AND supplier_variant_id IN (SELECT id FROM supplier_variants WHERE supplier_product_id = $1)
       RETURNING id`, [supplierProductId, String(note || "Confirmed against supplier account").slice(0, 300)]);
    await logApproval("supplier_product", supplierProductId, "verify_costs", "approved", note);
    return rows.length;
  }
  // Supplier-API base cost history (newest first) for change detection.
  async function supplierCostHistory(supplierProductId) {
    return q(
      `SELECT pc.supplier_variant_id, pc.amount, pc.verified, pc.verified_note, pc.recorded_at
       FROM product_costs pc JOIN supplier_variants v ON v.id = pc.supplier_variant_id
       WHERE v.supplier_product_id = $1 AND pc.cost_type = 'base' AND pc.source = 'supplier_api'
       ORDER BY pc.recorded_at DESC, pc.id DESC`, [supplierProductId]);
  }

  async function savePricing(customizedId, pricing) {
    await q("UPDATE customized_products SET pricing = $2::jsonb, updated_at = now() WHERE id = $1", [customizedId, json(pricing)]);
  }
  async function saveRetailPrices(customizedId, prices) {
    for (const price of prices) {
      await q(`INSERT INTO retail_prices (customized_product_id, supplier_variant_id, retail_amount, currency, target_margin)
               VALUES ($1, $2, $3, 'USD', $4)
               ON CONFLICT (customized_product_id, supplier_variant_id) DO UPDATE SET retail_amount = EXCLUDED.retail_amount,
                 target_margin = EXCLUDED.target_margin, updated_at = now()`,
      [customizedId, price.supplierVariantId, price.price, price.targetMargin ?? null]);
    }
  }
  async function saveListing(customizedId, listing) {
    await q("UPDATE customized_products SET listing = $2::jsonb, updated_at = now() WHERE id = $1", [customizedId, json(listing)]);
  }
  async function getShopifyMappings(customizedId) {
    return q("SELECT * FROM shopify_mappings WHERE customized_product_id = $1 ORDER BY id", [customizedId]);
  }
  async function saveShopifyMappings(customizedId, productGid, variants, fulfillment) {
    await q("DELETE FROM shopify_mappings WHERE customized_product_id = $1", [customizedId]);
    await q(`INSERT INTO shopify_mappings (customized_product_id, shopify_product_gid, shopify_variant_gid, fulfillment, sync_status)
             VALUES ($1, $2, NULL, $3, 'draft_created')`, [customizedId, productGid, fulfillment]);
    for (const variant of variants) {
      await q(`INSERT INTO shopify_mappings (customized_product_id, shopify_product_gid, shopify_variant_gid, supplier_variant_id, fulfillment, sync_status, personalization_level)
               VALUES ($1, $2, $3, $4, $5, 'draft_created', $6)`, [customizedId, productGid, variant.gid, variant.supplierVariantId ?? null, fulfillment, variant.level || null]);
    }
  }

  // Paid personalization price levels for a product (empty when personalization is off or free).
  async function personalizationLevels(customizedId) {
    const row = await one(q("SELECT enabled, levels FROM personalization_products WHERE customized_product_id = $1", [customizedId]));
    return row?.enabled && Array.isArray(row.levels) ? row.levels : [];
  }
  async function markPersonalizationSynced(customizedId, labels) {
    await q(`UPDATE personalization_products SET plan = plan || $2::jsonb, updated_at = now() WHERE customized_product_id = $1`, [customizedId, JSON.stringify({ syncedLevels: labels, syncedAt: new Date().toISOString() })]);
  }

  async function markWorkflowDraft(customizedId) {
    await q(`UPDATE workflow_items SET stage = 'draft_created', error = NULL, updated_at = now() WHERE customized_id = $1`, [customizedId]);
  }

  async function stats() {
    return one(q(
      `SELECT (SELECT count(*)::int FROM designs WHERE status <> 'archived') AS designs,
              (SELECT count(*)::int FROM designs WHERE status = 'approved') AS approved_designs,
              (SELECT count(*)::int FROM design_collections) AS collections,
              (SELECT count(*)::int FROM customized_products WHERE status <> 'archived') AS customized,
              (SELECT count(*)::int FROM selected_products) AS selections`, []));
  }

  return {
    getSetting, setSetting,
    upsertSupplierProduct, upsertVariants, getSupplierProduct, findSupplierProduct, listVariantsWithCosts,
    listSelections, addSelection, removeSelection,
    createAsset, getAsset,
    listDesigns, countDesigns, findDuplicateDesigns, getDesign, getDesignByCode, createDesign, updateDesign, duplicateDesign, setDesignStatus,
    listLicenses, getLicense, createLicense, updateLicense, deleteLicense, collectionsWithTags,
    listCollections, getCollection, createCollection, updateCollection, deleteCollection, addDesignToCollection, removeDesignFromCollection,
    listCustomized, getCustomized, createCustomized, updateCustomized, archiveCustomized, restoreCustomized, setCustomizedApproval,
    recordTemplateTask, updateTemplate, replaceSupplierMockups,
    latestCost, recordShippingCosts, shippingCostsFresh, verifySupplierCosts, savePricing, saveRetailPrices, saveListing,
    getShopifyMappings, saveShopifyMappings, personalizationLevels, markPersonalizationSynced, supplierCostHistory, markWorkflowDraft,
    logApproval, logUsage, usageSummary, saveResearch, listResearch, stats
  };
}

module.exports = { createRepo, DESIGN_KINDS, DESIGN_STATUSES, FULFILLMENT, hammingHex, cleanTags };
