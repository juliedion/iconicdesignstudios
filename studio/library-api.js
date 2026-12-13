"use strict";

// Design Library API: licenses, bulk edits and approvals, suggestions, spreadsheet updates and design × product
// compatibility. Free: nothing here calls a paid service, publishes or orders.

const lib = require("./design-library");
const { profilesForProduct } = require("./placements");

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UUID_RE = new RegExp(`^${UUID}$`);
const MAX_BULK = 500;
const fail = (status, message) => Object.assign(new Error(message), { status });
const ids = (list, max = MAX_BULK) => [...new Set((Array.isArray(list) ? list : []).map(String).filter((id) => UUID_RE.test(id)))].slice(0, max);
const tagList = (value) => (Array.isArray(value) ? value : String(value || "").split(/[,;|]/)).map((t) => String(t).trim()).filter(Boolean);

// Adds analysis and the license check to a design row for the browser.
function present(design) {
  if (!design) return design;
  return { ...design, analysis: lib.analyze(design), licenseCheck: lib.licenseCheck(design) };
}

// Approval gate: a licensed design can't be approved unless its license allows selling it.
async function approve(repo, design, note) {
  const check = lib.licenseCheck(design);
  if (check.status === "block") throw fail(400, `Can't approve ${design.code}: ${check.reasons[0]}`);
  return repo.setDesignStatus(design.id, "approved", note);
}

async function applyBulk(repo, design, action, body, ctx) {
  switch (action) {
    case "add_tags": return repo.updateDesign(design.id, { tags: [...(design.tags || []), ...tagList(body.tags)] });
    case "remove_tags": {
      const drop = new Set(tagList(body.tags).map((t) => t.toLowerCase()));
      return repo.updateDesign(design.id, { tags: (design.tags || []).filter((t) => !drop.has(t)) });
    }
    case "set_source": {
      if (!lib.SOURCES[body.source]) throw fail(400, "Unknown source.");
      return repo.updateDesign(design.id, { source: body.source });
    }
    case "set_license": return repo.updateDesign(design.id, { licenseId: ctx.license?.id || null, source: ctx.license && design.source === "original" ? ctx.license.source : undefined });
    case "set_attributes": {
      const incoming = lib.cleanAttributes(body.attributes || {});
      const merged = { ...(design.attributes || {}) };
      for (const [key, values] of Object.entries(incoming)) merged[key] = body.mode === "replace" ? values : [...new Set([...(merged[key] || []), ...values])].slice(0, 12);
      return repo.updateDesign(design.id, { attributes: merged });
    }
    case "apply_suggestions": {
      const s = lib.suggest(design, ctx.collections);
      const merged = { ...(design.attributes || {}) };
      for (const key of lib.ATTRIBUTE_KEYS) if (s[key].length) merged[key] = [...new Set([...(merged[key] || []), ...s[key]])].slice(0, 12);
      if (body.collections === true && s.collections[0]) await repo.addDesignToCollection(s.collections[0].id, design.id);
      return repo.updateDesign(design.id, { attributes: merged });
    }
    case "add_to_collection": { await repo.addDesignToCollection(ctx.collection.id, design.id); return design; }
    case "remove_from_collection": { await repo.removeDesignFromCollection(ctx.collection.id, design.id); return design; }
    case "set_status": {
      if (body.status === "approved") return approve(repo, design, body.note);
      if (!["needs_review", "rejected", "archived", "draft"].includes(body.status)) throw fail(400, "Unknown status.");
      return repo.setDesignStatus(design.id, body.status, body.note);
    }
    default: throw fail(400, "Unknown bulk action.");
  }
}

// Spreadsheet columns accepted for updating existing designs (by code).
function rowPatch(row, licensesByName) {
  const get = (...keys) => { for (const k of keys) if (row[k] !== undefined && String(row[k]).trim() !== "") return String(row[k]).trim(); return undefined; };
  const patch = {};
  const problems = [];
  const name = get("name", "title");
  if (name) patch.name = name;
  const tags = get("tags", "keywords");
  if (tags) patch.tags = tagList(tags);
  const source = get("source");
  if (source) {
    const key = Object.keys(lib.SOURCES).find((k) => k === source.toLowerCase().replace(/[\s-]+/g, "_") || lib.SOURCES[k].toLowerCase() === source.toLowerCase()) || ({ ai: "ai_generated", "public domain": "public_domain", license: "licensed" })[source.toLowerCase()];
    if (key) patch.source = key; else problems.push(`Unknown source "${source}".`);
  }
  const licenseName = get("license", "license_name");
  if (licenseName) {
    const license = licensesByName.get(licenseName.toLowerCase());
    if (license) { patch.licenseId = license.id; if (!patch.source) patch.source = license.source; } else problems.push(`No license named "${licenseName}". Add it under Licenses first.`);
  }
  const attributes = {};
  for (const key of lib.ATTRIBUTE_KEYS) { const value = get(key, key.replace(/s$/, "")); if (value) attributes[key] = tagList(value); }
  if (Object.keys(attributes).length) patch.attributes = lib.cleanAttributes(attributes);
  return { patch, problems, collection: get("collection") };
}

async function handleLibraryApi({ request, route, url, db, repo, send, readJson, response }) {
  const method = request.method;

  // ---------- licenses ----------
  if (route === "/licenses") {
    if (method === "GET") { await send(response, 200, { licenses: await repo.listLicenses(), sources: lib.SOURCES }); return true; }
    if (method === "POST") {
      const license = await repo.createLicense(lib.cleanLicense(await readJson(request)));
      await repo.logApproval("design_license", license.id, "create_license", "approved", null, { name: license.name });
      await send(response, 201, { license });
      return true;
    }
  }
  const licenseMatch = route.match(new RegExp(`^/licenses/(${UUID})$`));
  if (licenseMatch) {
    const current = await repo.getLicense(licenseMatch[1]);
    if (!current) throw fail(404, "License not found.");
    if (method === "GET") {
      await send(response, 200, { license: current, designs: (await repo.listDesigns({ licenseId: current.id, limit: 500 })).map(present) });
      return true;
    }
    if (method === "PUT") { await send(response, 200, { license: await repo.updateLicense(current.id, lib.cleanLicense(await readJson(request))) }); return true; }
    if (method === "DELETE") {
      if (current.design_count) throw fail(409, `${current.design_count} design(s) use this license. Move them to another license first.`);
      await repo.deleteLicense(current.id);
      await send(response, 200, { deleted: true });
      return true;
    }
  }

  // ---------- bulk edit / approve ----------
  if (route === "/designs/bulk" && method === "POST") {
    const body = await readJson(request);
    const list = ids(body.ids);
    if (!list.length) throw fail(400, "Select at least one design.");
    const ctx = {};
    if (body.action === "set_license" && body.licenseId) {
      ctx.license = await repo.getLicense(String(body.licenseId));
      if (!ctx.license) throw fail(404, "License not found.");
    }
    if (["add_to_collection", "remove_from_collection"].includes(body.action)) {
      ctx.collection = await repo.getCollection(String(body.collectionId || ""));
      if (!ctx.collection) throw fail(404, "Collection not found.");
    }
    if (body.action === "apply_suggestions") ctx.collections = await repo.collectionsWithTags();
    const results = [];
    for (const id of list) {
      const design = await repo.getDesign(id);
      if (!design) { results.push({ id, ok: false, error: "Not found." }); continue; }
      try { await applyBulk(repo, design, body.action, body, ctx); results.push({ id, code: design.code, ok: true }); }
      catch (error) { results.push({ id, code: design.code, ok: false, error: error.message }); }
    }
    if (body.action === "set_status") await repo.logApproval("design", null, `bulk_${body.status}`, body.status === "rejected" ? "rejected" : "approved", body.note || null, { count: results.filter((r) => r.ok).length });
    await send(response, 200, { results, updated: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok) });
    return true;
  }

  // ---------- suggestions ----------
  if (route === "/designs/suggestions" && method === "POST") {
    const body = await readJson(request);
    const collections = await repo.collectionsWithTags();
    const out = [];
    for (const id of ids(body.ids, 200)) {
      const design = await repo.getDesign(id);
      if (design) out.push({ id, code: design.code, name: design.name, suggestions: lib.suggest(design, collections) });
    }
    await send(response, 200, { suggestions: out, vocabulary: Object.fromEntries(lib.ATTRIBUTE_KEYS.map((k) => [k, Object.keys(lib.VOCAB[k])])) });
    return true;
  }

  // ---------- spreadsheet: update existing designs by code ----------
  if (route === "/designs/import-rows" && method === "POST") {
    const body = await readJson(request);
    const rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 2000);
    const licensesByName = new Map((await repo.listLicenses()).map((l) => [l.name.toLowerCase(), l]));
    const collectionsByName = new Map((await repo.listCollections()).map((c) => [c.name.toLowerCase(), c]));
    const dryRun = body.dryRun !== false;
    const results = [];
    for (const [index, raw] of rows.entries()) {
      const row = Object.fromEntries(Object.entries(raw || {}).map(([k, v]) => [String(k).trim().toLowerCase().replace(/\s+/g, "_"), v]));
      const code = String(row.code || row.design_code || "").trim().toUpperCase();
      if (!/^IDS-\d{6}$/.test(code)) { results.push({ row: index + 2, ok: false, error: "No design code (IDS-000123)." }); continue; }
      const design = await repo.getDesignByCode(code);
      if (!design) { results.push({ row: index + 2, code, ok: false, error: "No design with this code." }); continue; }
      const { patch, problems, collection } = rowPatch(row, licensesByName);
      const target = collection ? collectionsByName.get(collection.toLowerCase()) : null;
      if (collection && !target) problems.push(`No collection named "${collection}".`);
      if (problems.length) { results.push({ row: index + 2, code, ok: false, error: problems.join(" ") }); continue; }
      if (!dryRun) {
        if (patch.attributes) patch.attributes = { ...(design.attributes || {}), ...patch.attributes };
        await repo.updateDesign(design.id, patch);
        if (target) await repo.addDesignToCollection(target.id, design.id);
      }
      results.push({ row: index + 2, code, ok: true, changes: [...Object.keys(patch), ...(target ? ["collection"] : [])] });
    }
    await send(response, 200, { dryRun, results, ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length });
    return true;
  }

  // ---------- compatibility: which designs fit which products ----------
  if (route === "/designs/compatibility" && method === "POST") {
    const body = await readJson(request);
    const designList = [];
    for (const id of ids(body.designIds, 200)) { const d = await repo.getDesign(id); if (d) designList.push(d); }
    const products = [];
    for (const id of [...new Set((body.productIds || []).map(Number).filter(Number.isFinite))].slice(0, 100)) {
      const product = await repo.getSupplierProduct(id);
      if (!product) continue;
      product.supplier_kind = (await db.query("SELECT kind FROM suppliers WHERE id = $1", [product.supplier_id]))[0]?.kind || null;
      products.push({ product, profiles: await profilesForProduct(db, product) });
    }
    if (!designList.length || !products.length) throw fail(400, "Choose at least one design and one product.");
    const pairs = [];
    for (const design of designList) {
      for (const { product, profiles } of products) {
        const result = lib.fit(design, product, profiles);
        // Library products need a decoration method that can print on the area the design goes on.
        if (product.supplier_id !== "yoycol") {
          const methods = (product.details?.decorations || []).filter((d) => d.method !== "none" && d.areas.length);
          if (!methods.length) { result.status = "block"; result.reasons.unshift("No decoration method is set up for this product (Product Library → Decoration)."); }
        }
        pairs.push({ designId: design.id, designCode: design.code, designName: design.name, productId: product.id, productName: product.name, ...result });
      }
    }
    const count = (status) => pairs.filter((p) => p.status === status).length;
    await send(response, 200, { pairs, summary: { ok: count("ok"), warn: count("warn"), block: count("block"), designs: designList.length, products: products.length } });
    return true;
  }

  return false;
}

module.exports = { handleLibraryApi, present, approve, rowPatch };
