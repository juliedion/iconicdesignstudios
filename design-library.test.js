"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createServer } = require("./server");
const auth = require("./studio/auth");
const { getDatabase, closeAll } = require("./studio/db");
const { createRepo } = require("./studio/repo");
const lib = require("./studio/design-library");

test.after(() => closeAll());

const license = (over = {}) => ({ name: "Bundle", commercial_use: true, pod_allowed: true, max_units: null, units_sold: 0, expires_at: null, proof_asset_id: "x", attribution: null, ...over });

test("license check: originals pass, licensed designs need a license that allows the use", () => {
  assert.equal(lib.licenseCheck({ source: "original" }).status, "ok");
  assert.equal(lib.licenseCheck({ source: "licensed" }).status, "block");
  assert.equal(lib.licenseCheck({ source: "licensed", license: license() }, { pod: true }).status, "ok");
  assert.match(lib.licenseCheck({ source: "licensed", license: license({ commercial_use: false }) }).reasons[0], /commercial use/);
  assert.equal(lib.licenseCheck({ source: "licensed", license: license({ pod_allowed: false }) }).status, "ok", "fine for in-house products");
  assert.match(lib.licenseCheck({ source: "licensed", license: license({ pod_allowed: false }) }, { pod: true }).reasons[0], /print-on-demand/);
  assert.match(lib.licenseCheck({ source: "licensed", license: license({ expires_at: "2026-01-01" }) }, { on: "2026-12-13" }).reasons[0], /expired/);
  assert.equal(lib.licenseCheck({ source: "licensed", license: license({ expires_at: "2026-12-20" }) }, { on: "2026-12-13" }).status, "warn");
  assert.match(lib.licenseCheck({ source: "licensed", license: license({ max_units: 500, units_sold: 500 }) }).reasons[0], /limit reached/);
  assert.equal(lib.licenseCheck({ source: "licensed", license: license({ max_units: 500, units_sold: 460 }) }).status, "warn");
  assert.match(lib.licenseCheck({ source: "licensed", license: license({ proof_asset_id: null }) }).reasons.join(" "), /proof of purchase/);
  assert.equal(lib.licenseCheck({ source: "public_domain" }).status, "warn");
  assert.equal(lib.licenseCheck({ source: "ai_generated" }).status, "warn");
});

test("analysis detects size, orientation, transparency and print size", () => {
  const a = lib.analyze({ kind: "artwork", image_width: 4500, image_height: 5400, image_has_alpha: true });
  assert.equal(a.orientation, "portrait");
  assert.equal(a.tier, "large");
  assert.deepEqual(a.printInches, { width: 15, height: 18 });
  const solid = lib.analyze({ kind: "artwork", image_width: 1200, image_height: 600, image_has_alpha: false });
  assert.equal(solid.orientation, "landscape");
  assert.equal(solid.tier, "low");
  assert.match(solid.notes.join(" "), /Solid background/);
  assert.equal(lib.analyze({ kind: "typography", image_width: 4800, image_height: 4800 }).tier, "vector");
});

test("suggestions come from names, tags and wording", () => {
  const s = lib.suggest({ name: "Beach Mama Christmas", tags: ["coffee", "anchor"], spec: { title: "Merry & Bright" }, attributes: {} },
    [{ id: "c1", name: "Coastal Christmas", tags: ["beach"] }, { id: "c2", name: "Teachers", tags: [] }]);
  assert.ok(s.recipients.includes("Mom"));
  assert.ok(s.occasions.includes("Christmas"));
  assert.ok(s.interests.includes("Coffee") && s.interests.includes("Beach") && s.interests.includes("Boating"));
  assert.ok(s.themes.includes("Coastal"));
  assert.equal(s.collections[0].id, "c1");
  assert.equal(lib.suggest({ name: "x", tags: [], attributes: { occasions: ["Christmas"] }, spec: { title: "christmas" } }).occasions.length, 0, "already set");
});

test("fit checks rights, print area, resolution, shape and background", () => {
  const product = { supplier_id: "yoycol", name: "Tee", category_group: "Apparel", print_areas: [{ placement: "Front", label: "Front", printAreaWidth: 3600, printAreaHeight: 4800 }] };
  const ok = { status: "approved", source: "original", kind: "artwork", image_width: 4000, image_height: 4000, image_has_alpha: true };
  assert.equal(lib.fit(ok, product).status, "ok");
  assert.equal(lib.fit({ ...ok, status: "draft" }, product).status, "block");
  assert.equal(lib.fit({ ...ok, image_width: 900, image_height: 900 }, product).status, "block");
  assert.equal(lib.fit({ ...ok, image_width: 2000, image_height: 2000 }, product).status, "warn");
  assert.match(lib.fit({ ...ok, image_has_alpha: false }, product).reasons.join(" "), /rectangle/);
  assert.match(lib.fit({ ...ok, image_width: 6000, image_height: 1000 }, product).reasons.join(" "), /Shape/);
  assert.match(lib.fit({ ...ok, source: "licensed", license: license({ pod_allowed: false }) }, product).reasons[0], /print-on-demand/);
  assert.equal(lib.fit({ ...ok, kind: "typography", image_width: 100, image_height: 100 }, product).status, "ok", "vector");
  assert.equal(lib.fit({ ...ok, kind: "pattern" }, { ...product, all_over_print: false, print_areas: [] }).status, "block");
});

test("Design Library API: licenses, gated approval, bulk edits, spreadsheet updates, compatibility and building from the library", async (context) => {
  const fetchImpl = async (url) => { throw new Error(`Unexpected fetch ${url}`); };
  const env = {
    STUDIO_PASSWORD_HASH: auth.hashPassword("pw-123456789012"), STUDIO_SESSION_SECRET: crypto.randomBytes(32).toString("base64url"),
    STUDIO_DB_MEMORY: "1", STUDIO_DB_INSTANCE: crypto.randomUUID(), STUDIO_FILES_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "studio-lib-"))
  };
  const repo = createRepo(await getDatabase(env));
  const tee = await repo.upsertSupplierProduct("yoycol", { id: 901, spuCode: "TEE1", name: "Classic Tee", group: "Apparel", subcategory: "T-shirts", placements: [{ placement: "Front", label: "Front", printAreaWidth: 3600, printAreaHeight: 4800, printAreaLeft: 0, printAreaTop: 0 }] });
  const mug = await repo.upsertSupplierProduct("yoycol", { id: 902, spuCode: "MUG1", name: "Mug", group: "Drinkware", subcategory: "Mugs", placements: [{ placement: "Wrap", label: "Wrap", printAreaWidth: 2700, printAreaHeight: 1100, printAreaLeft: 0, printAreaTop: 0 }] });
  const server = createServer({ env, fetchImpl });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${origin}/api/studio/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: "pw-123456789012" }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async (p, method = "GET", body) => {
    const r = await fetch(`${origin}/api/studio${p}`, { method, headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, ...(await r.json()) };
  };
  const asset = async (w, h, alpha = true) => repo.createAsset({ kind: "upload", storage: "local", key: `studio/${crypto.randomUUID()}.png`, url: "/x.png", width: w, height: h, hasAlpha: alpha });

  // Licenses
  assert.equal((await call("/licenses", "POST", { name: "" })).status, 400);
  const noPod = (await call("/licenses", "POST", { name: "Etsy bundle (no POD)", commercialUse: true, podAllowed: false, maxUnits: 500, unitsSold: 10 })).license;
  const full = (await call("/licenses", "POST", { name: "Coastal Bundle 2026", vendor: "Creative Market", commercialUse: true, podAllowed: true, expiresAt: "2030-01-01" })).license;
  assert.equal(full.design_count, 0);

  // Designs: original, licensed without license, licensed with license, low-res
  const make = async (name, a, extra = {}) => (await call("/designs", "POST", { name, kind: "artwork", assetId: a.id, contentHash: crypto.randomBytes(32).toString("hex"), ...extra })).design;
  const original = await make("Beach Mama Anchor", await asset(4500, 5400));
  assert.equal(original.source, "original");
  assert.equal(original.analysis.orientation, "portrait");
  const unlicensed = await make("Licensed Shell", await asset(4500, 4500), { source: "licensed" });
  const licensed = await make("Licensed Wave", await asset(4500, 4500), { source: "licensed", licenseId: noPod.id, attributes: { themes: ["Coastal", "<b>x</b>"] } });
  assert.deepEqual(licensed.attributes.themes, ["Coastal", "bx/b"], "markup characters are stripped");
  const tiny = await make("Tiny Teacher Apple", await asset(800, 800));
  assert.equal(unlicensed.licenseCheck.status, "block");

  // Approval is gated on rights
  const blocked = await call(`/designs/${unlicensed.id}/status`, "POST", { status: "approved" });
  assert.equal(blocked.status, 400);
  assert.match(blocked.error, /No license recorded/);
  const bulk = await call("/designs/bulk", "POST", { ids: [original.id, unlicensed.id, licensed.id, tiny.id], action: "set_status", status: "approved" });
  assert.equal(bulk.updated, 3);
  assert.equal(bulk.failed[0].id, unlicensed.id);

  // Bulk edits
  await call("/designs/bulk", "POST", { ids: [original.id, tiny.id], action: "add_tags", tags: "summer, Gift" });
  assert.deepEqual((await call(`/designs/${tiny.id}`)).design.tags.slice(-2), ["summer", "gift"]);
  await call("/designs/bulk", "POST", { ids: [tiny.id], action: "remove_tags", tags: ["gift"] });
  assert.ok(!(await call(`/designs/${tiny.id}`)).design.tags.includes("gift"));
  await call("/designs/bulk", "POST", { ids: [unlicensed.id], action: "set_license", licenseId: full.id });
  assert.equal((await call(`/designs/${unlicensed.id}`)).design.licenseCheck.status, "warn", "no proof saved yet");
  assert.equal((await call(`/designs/${unlicensed.id}/status`, "POST", { status: "approved" })).design.status, "approved");
  await call("/designs/bulk", "POST", { ids: [original.id, tiny.id], action: "apply_suggestions" });
  const suggested = (await call(`/designs/${original.id}`)).design.attributes;
  assert.ok(suggested.recipients.includes("Mom") && suggested.interests.includes("Beach"));
  assert.ok((await call(`/designs/${tiny.id}`)).design.attributes.recipients.includes("Teacher"));
  await call("/designs/bulk", "POST", { ids: [tiny.id], action: "set_attributes", attributes: { occasions: ["Back to school"] } });
  assert.equal((await call("/designs?attribute=Back%20to%20school")).designs.length, 1);
  assert.equal((await call("/designs?unlicensed=1")).designs.length, 0);
  assert.equal((await call(`/designs?license=${full.id}`)).designs.length, 1);
  const coll = (await call("/collections", "POST", { name: "Coastal Club" })).collections[0];
  await call("/designs/bulk", "POST", { ids: [original.id], action: "add_to_collection", collectionId: coll.id });
  assert.equal((await call(`/designs?collection=${coll.id}`)).designs.length, 1);
  assert.equal((await call("/designs/bulk", "POST", { ids: [], action: "add_tags", tags: "x" })).status, 400);

  // Spreadsheet: update existing designs by code (dry run first)
  const rows = [{ Code: original.code, Name: "Beach Mama Anchor Tee", Tags: "beach; mama", Occasions: "Mother's Day", License: "Coastal Bundle 2026", Collection: "Coastal Club" }, { Code: "IDS-999999" }, { Code: tiny.code, License: "Nope" }];
  const dry = await call("/designs/import-rows", "POST", { rows });
  assert.equal(dry.ok, 1);
  assert.equal(dry.failed, 2);
  assert.equal((await call(`/designs/${original.id}`)).design.name, "Beach Mama Anchor", "dry run changes nothing");
  await call("/designs/import-rows", "POST", { rows, dryRun: false });
  const updated = (await call(`/designs/${original.id}`)).design;
  assert.equal(updated.name, "Beach Mama Anchor Tee");
  assert.equal(updated.license_id, full.id);
  assert.equal(updated.source, "licensed");
  assert.deepEqual(updated.attributes.occasions, ["Mother's Day"]);
  assert.ok(updated.attributes.recipients.includes("Mom"), "other attributes kept");

  // License can't be deleted while designs use it
  assert.equal((await call(`/licenses/${full.id}`, "DELETE")).status, 409);

  // Compatibility: rights (no-POD license on Yoycol), resolution, approval
  const compat = await call("/designs/compatibility", "POST", { designIds: [original.id, licensed.id, tiny.id], productIds: [tee.id, mug.id] });
  const pair = (d, p) => compat.pairs.find((x) => x.designId === d.id && x.productId === p.id);
  assert.equal(pair(original, tee).status, "warn");
  assert.match(pair(original, tee).reasons.join(" "), /proof of purchase/, "now licensed, with no receipt saved yet");
  assert.equal(pair(licensed, tee).status, "block");
  assert.match(pair(licensed, tee).reasons[0], /print-on-demand/);
  assert.equal(pair(tiny, tee).status, "block");
  assert.notEqual(pair(tiny, mug).status, "block", "small artwork can still suit a small print area");

  // Build exactly the chosen pairs from the library (free; nothing published)
  const keep = compat.pairs.filter((p) => p.status !== "block");
  const { run } = await call("/workflows", "POST", { topic: "Library batch", supplierProductIds: [tee.id, mug.id], assignment: "pairs", pairs: keep.map((p) => ({ designId: p.designId, productId: p.productId })) });
  const imported = await call(`/workflows/${run.id}/concepts/import`, "POST", { designIds: [original.id, licensed.id, tiny.id] });
  assert.equal(imported.skipped.length, 1, "the no-POD licensed design is skipped");
  const planned = await call(`/workflows/${run.id}/plan`, "POST", {});
  assert.equal(planned.created, keep.length);
  assert.deepEqual(planned.items.map((i) => `${i.concept_key}:${i.supplier_product_id}`).sort(), keep.map((p) => `lib-${p.designCode}:${p.productId}`).sort());
});
