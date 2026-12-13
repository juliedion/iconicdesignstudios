"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createServer } = require("./server");
const auth = require("./studio/auth");
const { getDatabase } = require("./studio/db");
const { createRepo } = require("./studio/repo");
const M = require("./studio/mockups");
const { buildListing } = require("./studio/listing");

test("mockup helpers: layers, settings, rights, render keys, estimates and export", () => {
  const layer = M.cleanLayer({ warp: "cylinder", quad: [{ x: 0.2, y: 0.2 }, { x: 9, y: 0.2 }, { x: 0.8, y: 0.8 }, { x: 0.2, y: 0.8 }], scale: 5, blend: "evil", opacity: "x" });
  assert.equal(layer.warp, "cylinder");
  assert.equal(layer.quad[1].x, 1.5, "corners are clamped");
  assert.equal(layer.scale, 2);
  assert.equal(layer.blend, "source-over", "unknown blends fall back to normal (multiply would hide art on dark products)");
  assert.equal(layer.curvature, 0.35, "cylinders get a default curve");
  assert.equal(M.cleanLayer({ warp: "warp-drive" }).warp, "perspective");

  const s = M.cleanSettings({ layers: Array(9).fill({}), background: { mode: "remove", tolerance: 999 }, productColor: { enabled: true }, colors: [{ name: "Navy", hex: "#1f2a44" }, { name: "", hex: "#fff" }, { name: "Bad", hex: "blue" }] });
  assert.equal(s.layers.length, 6);
  assert.equal(s.background.tolerance, 120);
  assert.deepEqual(s.colors, [{ name: "Navy", hex: "#1F2A44" }]);

  assert.equal(M.assetRights({ name: "Mine", license: { source: "own" } }).ok, true);
  assert.equal(M.assetRights({ name: "Bought", license: M.cleanAssetLicense({ source: "licensed" }) }).ok, false, "a licensed mockup needs commercial use confirmed");
  assert.equal(M.assetRights({ name: "Bought", license: M.cleanAssetLicense({ source: "licensed", commercialUse: true }) }).ok, true);
  assert.equal(M.assetRights({ name: "Supplier", license: M.cleanAssetLicense({ source: "supplier" }) }).ok, false);
  assert.equal(M.cleanAssetLicense({ source: "own", commercialUse: false }).commercialUse, true);

  const k1 = M.renderKey({ templateId: "t", version: 1, designId: "d", color: "Navy", decoration: "dtf", exportKey: "e" });
  assert.equal(k1, M.renderKey({ templateId: "t", version: 1, designId: "d", color: "navy", decoration: "dtf", exportKey: "e" }), "color case doesn't matter");
  assert.notEqual(k1, M.renderKey({ templateId: "t", version: 2, designId: "d", color: "Navy", decoration: "dtf", exportKey: "e" }), "a new template version makes new images");

  const e = M.estimate({ count: 1500, existing: 100, format: "jpeg", width: 2048, height: 2048 });
  assert.equal(e.toRender, 1400);
  assert.ok(e.bytes > 1400 * 900000 && e.bytes < 1400 * 1100000, "about 1 MB per 2048px JPEG");
  assert.match(e.note, /Vercel/);
  assert.deepEqual(M.cleanExport({ preset: "instagram_portrait", format: "webp" }), { preset: "instagram_portrait", format: "webp", width: 1080, height: 1350, background: "#FFFFFF", fit: "contain" });
  assert.equal(M.cleanExport({ preset: "original" }).width, null);
  assert.equal(M.cleanExport({ preset: "square", width: 99999 }).width, 6000);
  assert.equal(M.DECORATION_EFFECTS.embroidery.mode, "simulated");
  assert.equal(M.DECORATION_EFFECTS.laser_engraving.effect, "engraving");
  assert.equal(M.DEFAULT_PRODUCT_TYPES.length, 22);
});

test("listing images follow the chosen order and color variants get their own image", () => {
  const listing = buildListing({
    customized: { code: "ICP-000001", name: "Sailboat crewneck", placements: [] },
    product: { name: "Crewneck", supplier_id: "s", details: { description: "Soft." } },
    variants: [{ id: 1, sku: "A", color: "Navy", size: "S" }, { id: 2, sku: "B", color: "White", size: "S" }, { id: 3, sku: "C", color: "Black", size: "S" }],
    design: { name: "Sailboat" }, prices: [],
    selectedMockups: [{ url: "https://x/white.jpg", view_name: "Studio · Front · White", color: "White" }, { url: "https://x/navy.jpg", view_name: "Studio · Front · Navy", color: "Navy" }]
  });
  assert.deepEqual(listing.images.map((i) => i.url), ["https://x/white.jpg", "https://x/navy.jpg"]);
  assert.match(listing.images[1].alt, /in Navy, front view/);
  assert.equal(listing.variants.find((v) => v.supplierSku === "A").imageUrl, "https://x/navy.jpg");
  assert.equal(listing.variants.find((v) => v.supplierSku === "C").imageUrl, undefined, "no image of that color → no variant image");
});

test("Mockup Generator API: library, templates, resumable jobs, review, listings, Yoycol protection and cleanup", async (context) => {
  const fetched = [];
  const fetchImpl = async (url) => { fetched.push(String(url)); throw new Error(`Unexpected fetch ${url}`); };
  const env = {
    STUDIO_PASSWORD_HASH: auth.hashPassword("pw-123456789012"), STUDIO_SESSION_SECRET: crypto.randomBytes(32).toString("base64url"),
    STUDIO_DB_MEMORY: "1", STUDIO_DB_INSTANCE: crypto.randomUUID(), STUDIO_FILES_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "studio-mock-"))
  };
  const db = await getDatabase(env);
  const repo = createRepo(db);
  const server = createServer({ env, fetchImpl });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${origin}/api/studio/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: "pw-123456789012" }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async (p, method = "GET", body) => {
    const r = await fetch(`${origin}/api/studio${p}`, { method, headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let payload = {};
    try { payload = JSON.parse(text); } catch { payload = { text }; }
    return { status: r.status, ...payload };
  };
  const file = async (kind, w = 2000, h = 2000) => {
    const key = `studio/${kind}/2026-12/${crypto.randomUUID()}.png`;
    fs.mkdirSync(path.join(env.STUDIO_FILES_DIR, path.dirname(key)), { recursive: true });
    fs.writeFileSync(path.join(env.STUDIO_FILES_DIR, key), "x");
    return repo.createAsset({ kind, storage: "local", key, url: `/api/studio/files/${key}`, width: w, height: h, hasAlpha: false, bytes: 1000 });
  };
  const hash = () => crypto.randomBytes(32).toString("hex");

  assert.equal((await fetch(`${origin}/api/studio/mockups/options`)).status, 401, "sign-in required");
  const opts = await call("/mockups/options");
  assert.equal(opts.productTypes.length, 22);
  assert.equal(opts.ai.lifestyle, false, "AI lifestyle images are off");
  const types = await call("/mockups/product-types", "PUT", { types: [...opts.productTypes, "Dog bandanas", "Dog bandanas", ""] });
  assert.equal(types.productTypes.length, 23, "you can add product types");

  // ---- library ----
  const sweatBase = await file("mockup_base", 2400, 2400);
  const sweatHash = hash();
  const a1 = await call("/mockups/assets", "POST", { assetId: sweatBase.id, kind: "photo", name: "White crewneck front", productType: "Sweatshirts", view: "front", color: "White", colorHex: "#ffffff", contentHash: sweatHash, tags: ["Blank", "crew"] });
  assert.equal(a1.status, 201);
  assert.equal(a1.asset.orientation, "square");
  assert.deepEqual(a1.asset.tags, ["blank", "crew"]);
  const dup = await call("/mockups/assets", "POST", { assetId: (await file("mockup_base")).id, kind: "photo", name: "Same again", contentHash: sweatHash });
  assert.equal(dup.duplicate, true, "the same file isn't stored twice");
  assert.equal(dup.asset.id, a1.asset.id);
  assert.equal((await call(`/mockups/assets?hash=${sweatHash}`)).assets.length, 1);
  const tumblerBase = (await call("/mockups/assets", "POST", { assetId: (await file("mockup_base", 1600, 2400)).id, kind: "transparent_png", name: "Black tumbler", productType: "Tumblers", view: "front", color: "Black", colorHex: "#111111", contentHash: hash() })).asset;
  assert.equal(tumblerBase.orientation, "portrait");
  const boughtBase = (await call("/mockups/assets", "POST", { assetId: (await file("mockup_base")).id, kind: "licensed", name: "Market tote", productType: "Bags & totes", view: "lifestyle", contentHash: hash() })).asset;
  assert.equal(boughtBase.license.source, "licensed");
  assert.equal((await call("/mockups/assets?kind=licensed")).assets[0].rights.ok, false, "commercial use not yet confirmed");
  assert.equal((await call("/mockups/assets?type=Tumblers")).assets.length, 1);
  const mask = (await call("/mockups/assets", "POST", { assetId: (await file("mockup_base")).id, kind: "mask", name: "Crew body mask" })).asset;

  // ---- library product (blank sweatshirt) + designs ----
  const sweat = (await call("/library/products", "POST", { supplierId: "in-house", name: "Crewneck sweatshirt", sourceType: "blank", colors: "White, Navy, Black", sizes: "M",
    details: { areas: [{ label: "Front", widthIn: 12, heightIn: 14 }], decorations: [{ method: "dtf", areas: ["front"] }] } })).product;
  const designs = [];
  for (const name of ["Sailboat", "Lighthouse", "Anchor"]) {
    const art = await file("upload", 3600, 4200);
    designs.push((await call("/designs", "POST", { name, kind: "artwork", assetId: art.id, contentHash: hash() })).design);
  }
  for (const d of designs.slice(0, 2)) await call(`/designs/${d.id}/status`, "POST", { status: "approved" });

  // ---- templates ----
  assert.equal((await call("/mockups/templates", "POST", { baseId: mask.id })).status, 400, "a mask can't be a template base");
  const sweatTpl = (await call("/mockups/templates", "POST", { baseId: a1.asset.id, name: "Crewneck front", supplierProductId: sweat.id, status: "ready",
    settings: { layers: [{ label: "Front", placement: "front", warp: "perspective" }], productColor: { enabled: true, maskId: mask.id }, colors: [{ name: "White", hex: "#FFFFFF" }, { name: "Navy", hex: "#1F2A44" }, { name: "Black", hex: "#111111" }] } })).template;
  assert.equal(sweatTpl.version, 1);
  assert.equal(sweatTpl.product_type, "Sweatshirts", "inherits the photo's product type");
  assert.equal(sweatTpl.refs[mask.id], mask.url ?? sweatTpl.refs[mask.id], "referenced helper images come with the template");
  assert.ok(sweatTpl.refs[mask.id]);
  const renamed = (await call(`/mockups/templates/${sweatTpl.id}`, "PUT", { name: "Crewneck — front" })).template;
  assert.equal(renamed.version, 1, "renaming isn't a new version");
  const backTpl = (await call(`/mockups/templates/${sweatTpl.id}/duplicate`, "POST", {})).template;
  assert.equal(backTpl.status, "draft");
  await call(`/mockups/templates/${backTpl.id}`, "PUT", { name: "Crewneck back", view: "back", status: "ready" });
  const tumblerTpl = (await call("/mockups/templates", "POST", { baseId: tumblerBase.id, name: "Tumbler wrap", status: "ready", settings: { layers: [{ warp: "cylinder", wrapAngle: 200 }] } })).template;
  assert.equal(tumblerTpl.settings.layers[0].warp, "cylinder");
  const toteTpl = (await call("/mockups/templates", "POST", { baseId: boughtBase.id, name: "Market tote", status: "ready" })).template;

  // ---- jobs: estimate (dry run), skips, confirm ----
  const plan = { templateIds: [sweatTpl.id, backTpl.id, tumblerTpl.id, toteTpl.id], designIds: designs.map((d) => d.id), export: { preset: "shopify_square", format: "jpeg" } };
  const dry = await call("/mockups/jobs", "POST", plan);
  assert.equal(dry.dryRun, true);
  // 2 approved designs × (front 3 colors + back 3 colors + tumbler 1) = 14; the tote's license isn't confirmed.
  assert.equal(dry.estimate.renders, 14);
  assert.ok(dry.skipped.some((s) => s.design === designs[2].code && /approved/i.test(s.reason)), "unapproved designs are skipped");
  assert.ok(dry.skipped.some((s) => s.template === "Market tote" && /commercial/.test(s.reason)), "unlicensed mockups are skipped");
  assert.match(dry.estimate.note, /Vercel Blob/);
  assert.equal((await call("/mockups/jobs")).jobs.length, 0, "an estimate saves nothing");
  assert.equal((await call("/mockups/jobs", "POST", { ...plan, dryRun: false })).status, 400, "a job needs confirmation");
  const onlyNavy = await call("/mockups/jobs", "POST", { ...plan, colors: ["navy"] });
  assert.equal(onlyNavy.estimate.renders, 4, "color filter: front + back in navy, for 2 designs (the tumbler has no navy)");
  const job = (await call("/mockups/jobs", "POST", { ...plan, name: "Fall batch", dryRun: false, confirm: true })).job;

  // ---- run: claim with leases, report, fail & retry, pause, resume ----
  assert.equal((await call(`/mockups/jobs/${job.id}/claim`, "POST", { limit: 5 })).renders.length, 0, "nothing is claimed until the job runs");
  await call(`/mockups/jobs/${job.id}`, "PUT", { action: "run" });
  const first = await call(`/mockups/jobs/${job.id}/claim`, "POST", { limit: 5 });
  assert.equal(first.renders.length, 5);
  const p0 = first.renders[0];
  assert.ok(p0.template.base_url && p0.template.settings.layers.length && p0.design.image_url, "everything the browser needs to draw");
  assert.equal(p0.effect.mode, "enhanced");
  assert.equal(p0.export.width, 2048);
  const second = await call(`/mockups/jobs/${job.id}/claim`, "POST", { limit: 5 });
  assert.ok(!second.renders.some((r) => first.renders.some((f) => f.id === r.id)), "leased renders aren't handed out twice");
  const report = async (payload, quality = { checks: [{ id: "contrast", label: "Contrast", status: "pass", detail: "ok" }] }) => {
    const out = await file("mockup_render", 2048, 2048);
    const thumb = await file("thumbnail", 400, 400);
    return call(`/mockups/renders/${payload.id}`, "PUT", { assetId: out.id, thumbAssetId: thumb.id, renderMode: payload.effect.mode, quality });
  };
  for (const r of first.renders.slice(1)) assert.equal((await report(r)).render.status, "rendered");
  const failed = await call(`/mockups/renders/${p0.id}`, "PUT", { status: "failed", error: "Canvas too large" });
  assert.equal(failed.render.status, "queued", "a failure is retried");
  assert.equal((await call(`/mockups/renders/${p0.id}`, "PUT", { status: "failed" })).status, 409, "only a render being drawn can be reported");
  await call(`/mockups/jobs/${job.id}`, "PUT", { action: "pause" });
  assert.equal((await call(`/mockups/jobs/${job.id}/claim`, "POST", {})).status, "paused");
  const released = await call(`/mockups/renders/${second.renders[4].id}`, "PUT", { status: "released" });
  assert.equal(released.released, true, "a paused tab hands back images it didn't start");
  assert.equal((await call(`/mockups/jobs/${job.id}?status=queued`)).renders.some((r) => r.id === second.renders[4].id && r.attempts === 0), true);
  for (const r of second.renders.slice(0, 4)) await report(r);
  await call(`/mockups/jobs/${job.id}`, "PUT", { action: "run" });
  let batch;
  while ((batch = await call(`/mockups/jobs/${job.id}/claim`, "POST", { limit: 10 })).renders.length) {
    for (const r of batch.renders) {
      const bad = r.design.id === designs[1].id && r.template.id === tumblerTpl.id;
      await report(r, bad ? { checks: [{ id: "boundary", label: "Outside the photo", status: "fail", detail: "cut off" }] } : undefined);
    }
  }
  assert.equal(batch.status, "completed");
  const finished = await call(`/mockups/jobs/${job.id}?limit=50`);
  assert.equal(finished.job.status, "completed");
  assert.deepEqual(finished.counts, { rendered: 14 });
  assert.ok(finished.renders.every((r) => r.quality.checks.some((c) => c.id === "license" && c.status === "pass")), "the server adds the rights checks");

  // Duplicate-safe: the same job again finds everything already made.
  const again = await call("/mockups/jobs", "POST", plan);
  assert.equal(again.estimate.alreadyMade, 14);
  assert.equal(again.estimate.toRender, 0);

  // ---- review ----
  const sweatFront = finished.renders.filter((r) => r.template_id === sweatTpl.id && r.design_id === designs[0].id);
  const navyFront = sweatFront.find((r) => r.color === "Navy");
  const whiteFront = sweatFront.find((r) => r.color === "White");
  const badOne = finished.renders.find((r) => r.template_id === tumblerTpl.id && r.design_id === designs[1].id);
  const refused = await call("/mockups/renders/review", "POST", { ids: [badOne.id], status: "approved" });
  assert.equal(refused.updated, 0);
  assert.match(refused.refused[0].reason, /Outside the photo/);
  assert.equal((await call("/mockups/renders/review", "POST", { ids: [badOne.id], status: "approved", override: true })).updated, 1, "you can override an image check");
  await call("/mockups/renders/review", "POST", { ids: [badOne.id], status: "rejected" });
  assert.equal((await call("/mockups/renders/review", "POST", { ids: [navyFront.id, whiteFront.id], status: "approved" })).updated, 2);

  // ---- attach to listings ----
  const noListing = await call("/mockups/renders/attach", "POST", { ids: [navyFront.id] });
  assert.match(noListing.skipped[0].reason, /No listing yet/);
  const listing = (await call("/customized", "POST", { name: "Sailboat crewneck", supplierProductId: sweat.id, designId: designs[0].id, placements: [{ placement: "front", label: "Front", mode: "artwork", designId: designs[0].id, transform: { x: 1800, y: 2100, scale: 1, rotation: 0 } }] })).product;
  const attached = await call("/mockups/renders/attach", "POST", { ids: [navyFront.id, whiteFront.id], primary: true });
  assert.equal(attached.attached.length, 2);
  const withImages = await repo.getCustomized(listing.id);
  assert.equal(withImages.mockups.length, 2);
  assert.ok(withImages.mockups.every((m) => m.source === "local" && m.render_id));
  assert.deepEqual(withImages.mockups.map((m) => m.color).sort(), ["Navy", "White"]);
  const navyMockup = withImages.mockups.find((m) => m.color === "Navy");
  assert.equal(String(withImages.listing.selectedMockupIds[0]), String(navyMockup.id), "the first chosen image becomes the main image");
  assert.equal(withImages.status, "mockup_ready");
  const listed = await call(`/customized/${listing.id}/listing`);
  assert.equal(listed.listing.images[0].url, navyMockup.url, "the Shopify draft gallery follows that order");
  assert.equal((await call("/mockups/renders/attach", "POST", { ids: [navyFront.id] })).skipped[0].reason, "Already on its listing.");
  assert.equal((await call(`/mockups/renders/${navyFront.id}/regenerate`, "POST", {})).status, 400, "an image on a listing isn't redrawn underneath it");
  assert.equal((await call("/mockups/renders/review", "POST", { ids: [navyFront.id], status: "rejected" })).refused.length, 1);

  // Regenerate a single image without touching the rest.
  const otherRender = finished.renders.find((r) => r.template_id === backTpl.id && r.design_id === designs[1].id);
  const regen = await call(`/mockups/renders/${otherRender.id}/regenerate`, "POST", {});
  assert.equal(regen.render.id, otherRender.id);
  const regenReport = await report(regen.render);
  assert.equal(regenReport.render.status, "rendered");
  assert.equal(await repo.getAsset(otherRender.asset_id), null, "the replaced image is deleted (it wasn't used anywhere)");

  // ---- Yoycol products keep their real Yoycol mockups unless you choose otherwise ----
  const yProduct = (await db.query("INSERT INTO supplier_products (supplier_id, external_id, name, category_group, subcategory) VALUES ('yoycol', '777', 'Yoycol hoodie', 'Apparel', 'Hoodies') RETURNING id"))[0];
  const yListing = await repo.createCustomized({ name: "Sailboat hoodie", supplierProductId: yProduct.id, designId: designs[0].id, placements: [] });
  await db.query("INSERT INTO mockups (customized_product_id, source, view_name, url) VALUES ($1, 'supplier', 'Front', 'https://img.yoycol.example/front.jpg')", [yListing.id]);
  const yTpl = (await call("/mockups/templates", "POST", { baseId: a1.asset.id, name: "Hoodie (Studio)", supplierProductId: yProduct.id, status: "ready" })).template;
  const yRender = (await call("/mockups/renders", "POST", { templateId: yTpl.id, designId: designs[0].id })).render;
  assert.equal(yRender.decoration, "dtg", "Yoycol products default to their own print method");
  await report(yRender);
  await call("/mockups/renders/review", "POST", { ids: [yRender.id], status: "approved" });
  const ySkip = await call("/mockups/renders/attach", "POST", { ids: [yRender.id] });
  assert.match(ySkip.skipped[0].reason, /Yoycol mockups are kept/);
  assert.equal((await repo.getCustomized(yListing.id)).mockups.length, 1);
  assert.equal((await call("/mockups/renders/attach", "POST", { ids: [yRender.id], includeOnYoycol: true })).attached.length, 1);
  const yAfter = await repo.getCustomized(yListing.id);
  assert.equal(yAfter.mockups.length, 2);
  assert.ok(yAfter.mockups.some((m) => m.source === "supplier"), "the real Yoycol mockup is still there");

  // ---- a product that doesn't need artwork ----
  const candle = (await call("/library/products", "POST", { supplierId: "in-house", name: "Soy candle", sourceType: "handmade", details: { decorations: [{ method: "none" }] } })).product;
  const candleBase = (await call("/mockups/assets", "POST", { assetId: (await file("mockup_base")).id, kind: "photo", name: "Candle", productType: "Handmade products", supplierProductId: candle.id, contentHash: hash() })).asset;
  const candleTpl = (await call("/mockups/templates", "POST", { baseId: candleBase.id, status: "ready", settings: { background: { mode: "color", color: "#FBF8F3" } } })).template;
  assert.equal(candleTpl.supplier_product_id, candle.id);
  assert.equal((await call("/mockups/jobs", "POST", { templateIds: [candleTpl.id] })).status, 400, "choose designs or product-only images");
  const candleDry = await call("/mockups/jobs", "POST", { templateIds: [candleTpl.id], noArtwork: true });
  assert.equal(candleDry.estimate.renders, 1);
  assert.equal(candleDry.sample[0].designId, null);
  assert.equal(candleDry.sample[0].decoration, "none");
  const candleJob = (await call("/mockups/jobs", "POST", { templateIds: [candleTpl.id], noArtwork: true, dryRun: false, confirm: true })).job;
  await call(`/mockups/jobs/${candleJob.id}`, "PUT", { action: "run" });
  const candlePayload = (await call(`/mockups/jobs/${candleJob.id}/claim`, "POST", {})).renders[0];
  assert.equal(candlePayload.design, null);
  assert.equal(candlePayload.effect.mode, "overlay");
  await report(candlePayload);
  await call("/mockups/renders/review", "POST", { ids: [candlePayload.id], status: "approved" });
  const sold = await call(`/library/products/${candle.id}/sell`, "POST", { name: "Soy candle" });
  assert.equal(sold.status, 201, "a product with only a Mockup Generator template can be sold as is");
  const candleAttach = await call("/mockups/renders/attach", "POST", { ids: [candlePayload.id] });
  assert.equal(candleAttach.attached.length, 1, "product-only images go to the as-is listing");
  const candleListing = await repo.getCustomized(sold.product.id);
  assert.equal(candleListing.status, "mockup_ready");
  assert.equal(candleListing.mockups.length, 1);

  // ---- cancel ----
  const cancelJob = (await call("/mockups/jobs", "POST", { templateIds: [sweatTpl.id], designIds: [designs[0].id], export: { preset: "instagram", format: "png" }, dryRun: false, confirm: true })).job;
  await call(`/mockups/jobs/${cancelJob.id}`, "PUT", { action: "cancel" });
  assert.equal((await call(`/mockups/jobs/${cancelJob.id}`, "PUT", { action: "run" })).status, 400);
  assert.deepEqual((await call(`/mockups/jobs/${cancelJob.id}`)).counts, { failed: 3 });

  // ---- storage & cleanup: only unused generated images ----
  const storage = await call("/mockups/storage");
  assert.ok(storage.byKind.some((k) => k.kind === "mockup_render"));
  assert.equal(storage.unused.count, 4, "the rejected tumbler image + 3 cancelled (no files)");
  const cleanDry = await call("/mockups/cleanup", "POST", {});
  assert.equal(cleanDry.dryRun, true);
  const badAsset = badOne.asset_id;
  const baseCount = (await db.query("SELECT count(*)::int n FROM assets WHERE kind = 'mockup_base'"))[0].n;
  const cleaned = await call("/mockups/cleanup", "POST", { confirm: true });
  assert.equal(cleaned.deleted, 4);
  assert.equal(await repo.getAsset(badAsset), null);
  assert.equal((await db.query("SELECT count(*)::int n FROM assets WHERE kind = 'mockup_base'"))[0].n, baseCount, "originals are never deleted");
  assert.ok(await repo.getAsset(navyMockup.asset_id), "images on listings are kept");
  assert.equal((await call("/mockups/cleanup", "POST", { include: ["rendered"] })).count, 11, "unreviewed images only when you ask");

  // Archiving a mockup keeps its file; uploading it again brings it back.
  await call(`/mockups/assets/${a1.asset.id}`, "DELETE");
  assert.ok(await repo.getAsset(sweatBase.id));
  const back = await call("/mockups/assets", "POST", { assetId: (await file("mockup_base")).id, contentHash: sweatHash });
  assert.equal(back.duplicate, true);
  assert.equal((await call(`/mockups/assets?hash=${sweatHash}`)).assets.length, 1);

  // Nothing was fetched, ordered or published.
  assert.deepEqual(fetched, []);
});

test("Shopify drafts send color images to variants, and fall back to gallery-only if Shopify refuses them", async () => {
  const shopify = require("./studio/shopify-admin");
  const env = { SHOPIFY_STORE_DOMAIN: "iconic-mock.myshopify.com", SHOPIFY_ADMIN_CLIENT_ID: "cid", SHOPIFY_ADMIN_CLIENT_SECRET: "csecret" };
  const sent = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith("/admin/oauth/access_token")) return Response.json({ access_token: "shpat_x", scope: "write_products", expires_in: 86399 });
    const { variables } = JSON.parse(init.body);
    sent.push(variables.input);
    if (sent.length === 1) return Response.json({ errors: [{ message: "Variable $input of type ProductSetInput! was provided invalid value for variants.0.file" }] });
    return Response.json({ data: { productSet: { product: { id: "gid://shopify/Product/1", status: "DRAFT", variants: { nodes: [] } }, userErrors: [] } } });
  };
  const listing = {
    title: "Sailboat crewneck", descriptionHtml: "<p>x</p>", productType: "Sweatshirts", vendor: "Iconic Design Studios", tags: [], seoTitle: "t", seoDescription: "d",
    options: [{ name: "Color", values: ["Navy", "White"] }],
    variants: [{ optionValues: [{ optionName: "Color", name: "Navy" }], price: 40, sku: "A", imageUrl: "https://x/navy.jpg" }, { optionValues: [{ optionName: "Color", name: "White" }], price: 40, sku: "B" }],
    images: [{ url: "https://x/navy.jpg", alt: "Navy" }]
  };
  const product = await shopify.upsertDraftProduct(env, fetchImpl, listing);
  assert.equal(product.status, "DRAFT");
  assert.equal(sent.length, 2);
  assert.equal(sent[0].variants[0].file.originalSource, "https://x/navy.jpg");
  assert.equal(sent[0].status, "DRAFT");
  assert.equal(sent[1].variants[0].file, undefined, "retried without variant images");
  assert.equal(sent[1].files.length, 1, "gallery images are still sent");
});
