"use strict";

// Product Placement Library: where artwork belongs on each Yoycol print area, in print-area pixels.
// A zone is { x, y, maxWidth, maxHeight } (centre + the box artwork must fit inside).
// Zones are "verified" only after the owner has checked a real Yoycol mockup; everything else is
// flagged for manual review. Defaults (centred, 80%) are used until a zone is saved.

const DEFAULT_FILL = 0.8;

// Zones measured from real Yoycol mockups (used until a saved profile exists).
const MEASURED = {
  // PU Cosmetic Bag (Yoycol 3097): the Surface area wraps front → bottom → back; front panel ≈ y 220–1200.
  "2ABDPU01": { Surface: { x: 1057, y: 710, maxWidth: 760, maxHeight: 760, notes: "Front panel measured from Yoycol mockups (Dec 2026)." } }
};

const WRAP = /surface|wrap/i;

function defaultZone(area) {
  return {
    x: Math.round(area.printAreaWidth / 2), y: Math.round(area.printAreaHeight / 2),
    maxWidth: Math.round(area.printAreaWidth * DEFAULT_FILL), maxHeight: Math.round(area.printAreaHeight * DEFAULT_FILL)
  };
}

function cleanZone(zone, area) {
  const n = (value, max) => Math.max(0, Math.min(max, Math.round(Number(value))));
  if (!zone || ![zone.x, zone.y, zone.maxWidth, zone.maxHeight].every((v) => Number.isFinite(Number(v)))) return null;
  const out = { x: n(zone.x, area.printAreaWidth), y: n(zone.y, area.printAreaHeight), maxWidth: n(zone.maxWidth, area.printAreaWidth), maxHeight: n(zone.maxHeight, area.printAreaHeight) };
  if (out.maxWidth < 20 || out.maxHeight < 20) return null;
  return out;
}

// Merges saved rows, measured zones and defaults into one profile per print area.
function resolveProfiles(product, rows = []) {
  const saved = new Map(rows.map((row) => [row.placement, row]));
  return (product.print_areas || []).map((area) => {
    const row = saved.get(area.placement);
    const measured = MEASURED[product.product_code]?.[area.placement];
    const wrap = WRAP.test(area.placement);
    if (row) {
      return { placement: area.placement, label: area.label || area.placement, wrap, zone: row.zone, status: row.status, source: row.source, notes: row.notes, verifiedAt: row.verified_at, verifiedCustomizedId: row.verified_customized_id };
    }
    if (measured) {
      const { notes, ...zone } = measured;
      return { placement: area.placement, label: area.label || area.placement, wrap, zone, status: "verified", source: "measured", notes, verifiedAt: null };
    }
    return { placement: area.placement, label: area.label || area.placement, wrap, zone: defaultZone(area), status: "unverified", source: "default", notes: wrap ? "Wrap-around area: the centre may not be the front panel." : null, verifiedAt: null };
  });
}

function createPlacementRepo(db) {
  const q = (text, params) => db.query(text, params);
  return {
    rowsFor: (productId) => q("SELECT * FROM placement_profiles WHERE supplier_product_id = $1", [productId]),
    rowsForMany: (productIds) => q("SELECT * FROM placement_profiles WHERE supplier_product_id = ANY ($1::bigint[])", [productIds]),
    save: (productId, placement, { zone, status, source, notes, verifiedCustomizedId }) => q(
      `INSERT INTO placement_profiles (supplier_product_id, placement, zone, status, source, notes, verified_customized_id, verified_at, updated_at)
       VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, CASE WHEN $4 = 'verified' THEN now() ELSE NULL END, now())
       ON CONFLICT (supplier_product_id, placement) DO UPDATE SET zone = EXCLUDED.zone, status = EXCLUDED.status, source = EXCLUDED.source,
         notes = EXCLUDED.notes, verified_customized_id = EXCLUDED.verified_customized_id, verified_at = EXCLUDED.verified_at, updated_at = now()
       RETURNING *`, [productId, placement, JSON.stringify(zone), status, source, notes, verifiedCustomizedId || null]),
    // Products that have print areas (synced from Yoycol), with selection and usage counts.
    products: () => q(
      `SELECT p.id, p.external_id, p.product_code, p.name, p.image_url, p.category_group, p.subcategory, p.print_areas, p.all_over_print,
              EXISTS (SELECT 1 FROM selected_products s WHERE s.supplier_product_id = p.id) AS selected,
              (SELECT count(*)::int FROM customized_products cp WHERE cp.supplier_product_id = p.id AND cp.status <> 'archived') AS customized_count
       FROM supplier_products p WHERE jsonb_array_length(COALESCE(p.print_areas, '[]'::jsonb)) > 0 ORDER BY p.name`, []),
    // Recent real Yoycol mockups on this product, for visual verification.
    recentMockups: (productId) => q(
      `SELECT cp.id AS customized_id, cp.code, cp.name, cp.placements, cp.approval_status,
              COALESCE((SELECT json_agg(json_build_object('view', m.view_name, 'url', m.url) ORDER BY m.id) FROM mockups m WHERE m.customized_product_id = cp.id), '[]'::json) AS mockups
       FROM customized_products cp WHERE cp.supplier_product_id = $1 AND cp.status = 'mockup_ready' ORDER BY cp.updated_at DESC LIMIT 6`, [productId])
  };
}

async function profilesForProduct(db, product) {
  return resolveProfiles(product, await createPlacementRepo(db).rowsFor(product.id));
}

async function handlePlacementApi({ request, route, db, repo, send, readJson, response }) {
  const method = request.method;
  if (!route.startsWith("/placements")) return false;
  const pr = createPlacementRepo(db);

  if (route === "/placements" && method === "GET") {
    const products = await pr.products();
    const rows = products.length ? await pr.rowsForMany(products.map((p) => p.id)) : [];
    const byProduct = new Map();
    for (const row of rows) { if (!byProduct.has(String(row.supplier_product_id))) byProduct.set(String(row.supplier_product_id), []); byProduct.get(String(row.supplier_product_id)).push(row); }
    const list = products.map((product) => {
      const profiles = resolveProfiles(product, byProduct.get(String(product.id)) || []);
      const unverified = profiles.filter((p) => p.status !== "verified").length;
      return { ...product, print_areas: undefined, areaCount: profiles.length, unverified, wrap: profiles.some((p) => p.wrap), profiles };
    });
    await send(response, 200, { products: list, summary: { products: list.length, needsReview: list.filter((p) => p.unverified).length } });
    return true;
  }

  const match = route.match(/^\/placements\/(\d+)(?:\/([^/]+))?$/);
  if (!match) return false;
  const product = await repo.getSupplierProduct(Number(match[1]));
  if (!product) throw Object.assign(new Error("Product not found."), { status: 404 });

  if (!match[2] && method === "GET") {
    await send(response, 200, { product, profiles: await profilesForProduct(db, product), mockups: await pr.recentMockups(product.id) });
    return true;
  }
  if (match[2] && method === "PUT") {
    const placement = decodeURIComponent(match[2]);
    const area = (product.print_areas || []).find((a) => a.placement === placement);
    if (!area) throw Object.assign(new Error("This product has no such print area."), { status: 404 });
    const body = await readJson(request);
    const zone = cleanZone(body.zone, area);
    if (!zone) throw Object.assign(new Error("Enter a valid zone (centre and size, in print-area pixels)."), { status: 400 });
    const status = body.status === "verified" ? "verified" : "unverified";
    // Verification is a human decision made against a real mockup.
    if (status === "verified" && body.checkedMockup !== true) throw Object.assign(new Error("Confirm you checked a real Yoycol mockup before marking this placement verified."), { status: 400 });
    const source = ["manual", "measured", "approved_mockup"].includes(body.source) ? body.source : "manual";
    const notes = body.notes ? String(body.notes).slice(0, 300) : null;
    await pr.save(product.id, placement, { zone, status, source, notes, verifiedCustomizedId: body.verifiedCustomizedId });
    await repo.logApproval("placement_profile", `${product.id}:${placement}`, "placement", status === "verified" ? "approved" : "pending", notes, { zone });
    await send(response, 200, { profiles: await profilesForProduct(db, product) });
    return true;
  }
  throw Object.assign(new Error("Method not allowed."), { status: 405 });
}

module.exports = { handlePlacementApi, profilesForProduct, resolveProfiles, defaultZone, cleanZone, createPlacementRepo, MEASURED };
