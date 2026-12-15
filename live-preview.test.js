"use strict";

// Live product preview (Customizer): preview templates, product-photo import and its safety limits.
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

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("preview layers keep stretch fit and the clip-to-product option", () => {
  const l = M.cleanLayer({ fit: "stretch", clipToProduct: true, placement: "Front" });
  assert.equal(l.fit, "stretch");
  assert.equal(l.clipToProduct, true);
  assert.equal(M.cleanLayer({ fit: "sideways" }).fit, "contain");
  assert.equal(M.cleanLayer({}).clipToProduct, false, "older templates are unchanged");
});

test("only a product's own photos can be imported", () => {
  const urls = M.productPhotoUrls({ image_url: "https://img.example.com/tote.jpg", details: { photos: [{ url: "http://insecure.example.com/a.jpg" }, "https://img.example.com/b.png", { url: "/api/studio/files/studio/upload/2026-12/x.png" }, { url: "javascript:alert(1)" }] } });
  assert.deepEqual(urls, ["https://img.example.com/tote.jpg", "https://img.example.com/b.png", "/api/studio/files/studio/upload/2026-12/x.png"]);
  assert.deepEqual(M.productPhotoUrls(null), []);
});

test("product photo import: copies once, refuses other URLs, makes a reusable preview template", async (context) => {
  const fetched = [];
  const fetchImpl = async (url) => {
    fetched.push(String(url));
    if (String(url) === "https://cdn.supplier.example/tote.png") return new Response(PNG, { headers: { "content-type": "image/png" } });
    if (String(url) === "https://cdn.supplier.example/page.html") return new Response("<html>", { headers: { "content-type": "text/html" } });
    throw new Error(`Unexpected fetch ${url}`);
  };
  const env = {
    STUDIO_PASSWORD_HASH: auth.hashPassword("pw-123456789012"), STUDIO_SESSION_SECRET: crypto.randomBytes(32).toString("base64url"),
    STUDIO_DB_MEMORY: "1", STUDIO_DB_INSTANCE: crypto.randomUUID(), STUDIO_FILES_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "studio-lp-"))
  };
  const repo = createRepo(await getDatabase(env));
  const tote = await repo.upsertSupplierProduct("yoycol", { id: 501, spuCode: "TOTE", name: "Canvas Tote Bag", group: "Bags", subcategory: "Totes", image: "https://cdn.supplier.example/tote.png",
    placements: [{ placement: "Front", label: "Front", printAreaWidth: 3600, printAreaHeight: 3600, printAreaLeft: 0, printAreaTop: 0 }] });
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

  const refused = await call("/mockups/assets/import-product-photo", "POST", { supplierProductId: tote.id, url: "https://evil.example/x.png" });
  assert.equal(refused.status, 400, "arbitrary URLs are refused");
  assert.equal(fetched.length, 0, "nothing was downloaded for a refused URL");

  const first = await call("/mockups/assets/import-product-photo", "POST", { supplierProductId: tote.id, url: "https://cdn.supplier.example/tote.png", view: "front", color: "Natural", colorHex: "#ede3cf", width: 1, height: 1 });
  assert.equal(first.status, 201);
  assert.equal(first.asset.kind, "supplier_photo");
  assert.equal(first.asset.license.source, "supplier", "supplier photography is recorded as such (selling with it needs permission)");
  assert.equal(first.asset.supplier_product_id, tote.id);
  assert.equal(first.asset.color, "Natural");
  const again = await call("/mockups/assets/import-product-photo", "POST", { supplierProductId: tote.id, url: "https://cdn.supplier.example/tote.png" });
  assert.equal(again.duplicate, true, "the same photo is stored once");
  assert.equal(again.asset.id, first.asset.id);

  const layer = { key: "pa-front", label: "Front", placement: "Front", quad: [{ x: 0.3, y: 0.35 }, { x: 0.7, y: 0.35 }, { x: 0.7, y: 0.7 }, { x: 0.3, y: 0.7 }], fit: "stretch", clipToProduct: true };
  const created = await call("/mockups/templates", "POST", { name: "Canvas Tote Bag · Front", baseId: first.asset.id, supplierProductId: tote.id, view: "front", status: "ready", settings: { layers: [layer] } });
  assert.equal(created.status, 201);
  const listed = await call(`/mockups/templates?product=${tote.id}`);
  assert.equal(listed.templates.length, 1, "preview templates are found by supplier product");
  assert.equal(listed.templates[0].settings.layers[0].placement, "Front", "…and matched to the print area");
  assert.equal(listed.templates[0].base_color, "Natural", "…and the variant color in the photo");
  const recal = await call(`/mockups/templates/${created.template.id}`, "PUT", { settings: { ...listed.templates[0].settings, layers: [{ ...layer, quad: layer.quad.map((p) => ({ x: p.x + 0.01, y: p.y })) }] } });
  assert.equal(recal.template.version, 2, "recalibrating makes a new template version");

  // Supplier listing photos are flagged as promotional (they often carry sample artwork and "Add your design" text).
  assert.deepEqual(first.asset.tags, ["live-preview", "promotional"]);
  assert.equal(listed.templates[0].base_kind, "supplier_photo", "the preview knows what kind of photo a template is built on");
  assert.deepEqual(listed.templates[0].base_tags, ["live-preview", "promotional"]);

  // Replace preview photo: a clean upload gets its own template carrying the same calibration; the old one is untouched.
  const clean = await repo.createAsset({ kind: "mockup_base", storage: "local", storageKey: "studio/mockup_base/clean.png", url: "/api/studio/files/studio/mockup_base/clean.png", bytes: 10, contentType: "image/png", width: 1, height: 1 });
  const cleanBase = await call("/mockups/assets", "POST", { assetId: clean.id, kind: "photo", name: "Tote blank", supplierProductId: tote.id, view: "front", color: "Natural", tags: ["live-preview", "blank"], license: { source: "own" } });
  assert.equal(cleanBase.status, 201);
  const before = (await call(`/mockups/templates/${created.template.id}`)).template;
  const replaced = await call("/mockups/templates", "POST", { name: "Canvas Tote Bag · Front · Natural", baseId: cleanBase.asset.id, supplierProductId: tote.id, view: "front", status: "ready", settings: before.settings });
  assert.equal(replaced.status, 201);
  assert.deepEqual(replaced.template.settings.layers[0].quad, before.settings.layers[0].quad, "calibration carries over to the clean photo");
  assert.deepEqual(replaced.template.base_tags, ["live-preview", "blank"]);
  const after = await call(`/mockups/templates?product=${tote.id}`);
  assert.equal(after.templates.length, 2, "the promotional template is kept, not deleted");
  assert.equal(after.templates.find((t) => t.id === created.template.id).version, 2, "…and unchanged");

  // A supplier photo that is actually blank can be marked clean; nothing else about it changes.
  const marked = await call(`/mockups/assets/${first.asset.id}`, "PUT", { tags: ["live-preview", "blank"] });
  assert.deepEqual(marked.asset.tags, ["live-preview", "blank"]);
  assert.equal(marked.asset.kind, "supplier_photo");
  assert.equal(marked.asset.license.source, "supplier");
  assert.equal(marked.asset.color, "Natural");

  const notImage = await repo.upsertSupplierProduct("yoycol", { id: 502, spuCode: "X", name: "X", group: "Bags", subcategory: "Totes", image: "https://cdn.supplier.example/page.html", placements: [] });
  assert.equal((await call("/mockups/assets/import-product-photo", "POST", { supplierProductId: notImage.id, url: "https://cdn.supplier.example/page.html" })).status, 400, "only images are stored");
});
