"use strict";

// Phase 4 pre-deployment safety: print-ready PDFs, encryption key rotation, no separate stock on price levels,
// and the personalization production checks (simulated vs live).

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { getDatabase } = require("./studio/db");
const { createRepo } = require("./studio/repo");
const P = require("./studio/personalization");
const CF = require("./studio/customer-files");
const S = require("./studio/personalization-service");
const shopify = require("./studio/shopify-admin");
const checks = require("./studio/personalization-checks");

const vectorPdf = (w = 288, h = 288) => Buffer.from(`%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /MediaBox [0 0 ${w} ${h}] /Contents 4 0 R >> endobj\n4 0 obj << /Length 18 >> stream\n0 0 m 100 100 l S\nendstream endobj\n%%EOF`);
const fontPdf = () => Buffer.from(vectorPdf().toString("latin1").replace("/Contents 4 0 R", "/Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >>").replace("%%EOF", "5 0 obj << /Type /Font /Subtype /TrueType /BaseFont /Arial >> endobj\n%%EOF"));

test("customer PDFs: print-readiness is verified before production use", () => {
  const area = { widthIn: 4, heightIn: 4 };
  assert.equal(CF.pdfProduction(vectorPdf(), { area }).suitable, true);
  const fonts = CF.pdfProduction(fontPdf(), { area });
  assert.equal(fonts.suitable, false);
  assert.match(fonts.errors[0], /fonts that aren't embedded/);
  const embedded = CF.pdfProduction(Buffer.from(fontPdf().toString("latin1").replace("%%EOF", "6 0 obj << /FontFile2 7 0 R >> endobj\n%%EOF")), { area });
  assert.equal(embedded.suitable, true, "embedded fonts are fine");
  const twoPages = CF.pdfProduction(Buffer.from(vectorPdf().toString("latin1").replace("/Count 1", "/Count 2").replace("%%EOF", "8 0 obj << /Type /Page /MediaBox [0 0 288 288] >> endobj\n%%EOF")), { area });
  assert.match(twoPages.errors.join(), /2 pages/);
  const low = CF.pdfProduction(Buffer.from(vectorPdf().toString("latin1").replace("%%EOF", "6 0 obj << /Type /XObject /Subtype /Image /Width 300 /Height 300 >> endobj\n%%EOF")), { area, minDpi: 150 });
  assert.match(low.errors.join(), /about 75 DPI/);
  const sharp = CF.pdfProduction(Buffer.from(vectorPdf().toString("latin1").replace("%%EOF", "6 0 obj << /Type /XObject /Subtype /Image /Width 1200 /Height 1200 >> endobj\n%%EOF")), { area, minDpi: 150 });
  assert.equal(sharp.suitable, true);
  // Fonts hidden inside a compressed object stream are still found.
  const hidden = zlib.deflateSync(Buffer.from("5 0 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"));
  const objstm = Buffer.concat([Buffer.from(vectorPdf().toString("latin1").replace("%%EOF", `9 0 obj << /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${hidden.length} >> stream\n`)), hidden, Buffer.from("\nendstream endobj\n%%EOF")]);
  assert.equal(CF.pdfProduction(objstm, { area }).suitable, false, "compressed object streams are expanded and checked");
  assert.match(CF.pdfProduction(vectorPdf(720, 288), { area }).warnings.join(), /check that the artwork is cropped/, "a page that doesn't match the area is called out");
  // The upload check tells the customer early when a PDF isn't print-ready.
  assert.match(CF.inspect(fontPdf(), { area }).checks.warnings.join(), /isn't print-ready/);
});

test("encryption keys: previous key still opens files; re-wrap moves them to the new key", async () => {
  const oldKey = crypto.randomBytes(32).toString("base64");
  const newKey = crypto.randomBytes(32).toString("base64");
  const fileKey = crypto.randomBytes(32);
  const wrapped = CF.wrapKey({ CUSTOMER_FILES_KEY: oldKey }, fileKey, "f1");
  assert.throws(() => CF.unwrapKey({ CUSTOMER_FILES_KEY: newKey }, wrapped, "f1"), /CUSTOMER_FILES_KEY_PREVIOUS/, "the error says how to recover");
  const rotating = { CUSTOMER_FILES_KEY: newKey, CUSTOMER_FILES_KEY_PREVIOUS: oldKey };
  assert.deepEqual(CF.unwrapKey(rotating, wrapped, "f1"), fileKey);

  const env = { STUDIO_DB_MEMORY: "1", STUDIO_DB_INSTANCE: crypto.randomUUID(), CUSTOMER_FILES_KEY: oldKey };
  const db = await getDatabase(env);
  for (const id of [crypto.randomUUID(), crypto.randomUUID()]) {
    await db.query("INSERT INTO customer_files (id, role, storage, storage_key, content_type, bytes, sha256, iv, wrapped_key, uploader) VALUES ($1, 'original', 'local', 'x', 'image/png', 1, 'x', 'x', $2, 'customer')", [id, CF.wrapKey(env, crypto.randomBytes(32), id)]);
  }
  Object.assign(env, rotating);
  assert.deepEqual((await S.keyReport(env, db)).files, { current: 0, previous: 2, unknown: 0 });
  const r = await S.rewrapFiles({ env, db });
  assert.equal(r.moved, 2);
  assert.deepEqual(r.remaining, { current: 2, previous: 0, unknown: 0 });
  delete env.CUSTOMER_FILES_KEY_PREVIOUS;
  const row = (await db.query("SELECT id, wrapped_key FROM customer_files LIMIT 1"))[0];
  assert.equal(CF.unwrapKey(env, row.wrapped_key, row.id).length, 32, "after re-wrapping, the old key is no longer needed");
});

test("price levels can never get their own stock counts", async () => {
  const listing = { title: "T", options: [{ name: "Personalization", values: ["Standard", "Personalized +$8.00"] }], personalizationLevels: [{ code: "P0" }, { code: "P1" }], variants: [{ inventoryTracked: true, optionValues: [] }] };
  let called = false;
  await assert.rejects(shopify.upsertDraftProduct({}, async () => { called = true; throw new Error("no network"); }, listing), /stock-tracked variants/);
  assert.equal(called, false, "refused before anything is sent to Shopify");
  const applied = S.applyLevels({ options: [{ name: "Size", values: ["S"] }], variants: [{ sku: "A", price: 10, optionValues: [{ optionName: "Size", name: "S" }] }] }, [{ index: 0, amount: 0, label: "Standard", code: "P0" }, { index: 1, amount: 5, label: P.levelLabel(5), code: "P1" }]);
  assert.ok(applied.variants.every((v) => v.inventoryTracked === false));
});

test("customer PDF approved as the production file only when print-ready; holds block it", async () => {
  const env = { STUDIO_DB_MEMORY: "1", STUDIO_DB_INSTANCE: crypto.randomUUID(), STUDIO_FILES_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "pz-safe-")), CUSTOMER_FILES_KEY: crypto.randomBytes(32).toString("base64") };
  const db = await getDatabase(env);
  const t = P.cleanTemplate({ ...P.STARTERS.business, name: "Logo" });
  const tpl = (await db.query("INSERT INTO personalization_templates (name, fields, areas, pricing, settings, status) VALUES ('Logo', $1::jsonb, $2::jsonb, $3::jsonb, '{}'::jsonb, 'ready') RETURNING id", [JSON.stringify(t.fields), JSON.stringify(t.areas), JSON.stringify(t.pricing)]))[0];
  const upload = async (bytes) => {
    const key = crypto.randomBytes(32); const iv = crypto.randomBytes(12);
    const { key: localKey } = S.saveLocalCiphertext(env, "incoming", CF.encryptWith(key, iv, bytes));
    return S.finalizeFile({ env, db, fetchImpl: null, body: { source: { localKey }, key: key.toString("base64"), iv: iv.toString("base64"), fileName: "logo.pdf" }, prefix: "incoming", role: "original", uploader: "customer", rules: { allowed: ["pdf"], area: t.areas[0] } });
  };
  const make = async (file, status) => (await db.query(`INSERT INTO personalizations (ref, template_id, template_version, "values", status) VALUES ($1, $2, 1, $3::jsonb, $4) RETURNING *`, [P.newRef("P"), tpl.id, JSON.stringify({ logo: file.id }), status]))[0];
  const good = await upload(vectorPdf());
  const bad = await upload(fontPdf());
  const pGood = await make(good, "received");
  const pBad = await make(bad, "received");
  await db.query("UPDATE customer_files SET personalization_id = $2 WHERE id = $1", [good.id, pGood.id]);
  await db.query("UPDATE customer_files SET personalization_id = $2 WHERE id = $1", [bad.id, pBad.id]);

  await assert.rejects(S.approvePdfForProduction({ env, db, p: pBad, fileId: bad.id }), /isn't print-ready: .*fonts/);
  const ready = await S.setStatus(db, pBad, "ready");
  await assert.rejects(S.setStatus(db, ready, "in_production"), /Generate the production files/, "an unsuitable PDF can't be used for production");

  const held = { ...pGood, status: "held", hold_reason: "wrong price" };
  await assert.rejects(S.approvePdfForProduction({ env, db, p: held, fileId: good.id }), /This order is held/);
  assert.equal((await S.approvePdfForProduction({ env, db, p: pGood, fileId: good.id })).approved, true);
  const r2 = await S.setStatus(db, pGood, "ready");
  assert.equal((await S.setStatus(db, r2, "in_production")).status, "in_production", "the approved PDF counts as the production file");
});

test("personalization production checks: simulated steps pass and are labeled; live steps say what they touch", async () => {
  const orders = await checks.ordersCheck({ env: {}, fetchImpl: null });
  assert.equal(orders.steps[0].ok, true, orders.steps[0].detail);
  assert.match(orders.steps[0].name, /^\[Simulated\]/);
  assert.match(orders.steps[1].name, /^\[Live, read-only\]/);
  assert.equal(orders.steps[1].ok, false, "without Shopify access the live step fails honestly");

  const draft = await checks.draftOrderCheck({ env: {}, fetchImpl: null, live: false });
  assert.equal(draft.ok, true);
  assert.match(draft.steps[1].detail, /Not run/);

  // Live draft order check against a mocked Shopify: create, delete, confirm gone — and nothing else.
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    if (String(url).includes("/oauth/access_token")) return Response.json({ access_token: "t", scope: "write_draft_orders", expires_in: 3600 });
    const b = JSON.parse(init.body); calls.push(b.query);
    if (/draftOrderCreate/.test(b.query)) { assert.ok(!JSON.stringify(b.variables).includes("email")); return Response.json({ data: { draftOrderCreate: { draftOrder: { id: "gid://shopify/DraftOrder/1", name: "#D1", status: "OPEN" }, userErrors: [] } } }); }
    if (/draftOrderDelete/.test(b.query)) return Response.json({ data: { draftOrderDelete: { deletedId: "gid://shopify/DraftOrder/1", userErrors: [] } } });
    if (/draftOrder\(id/.test(b.query)) return Response.json({ data: { draftOrder: null } });
    throw new Error("unexpected");
  };
  const shopEnv = { SHOPIFY_STORE_DOMAIN: "x-test.myshopify.com", SHOPIFY_ADMIN_CLIENT_ID: "a", SHOPIFY_ADMIN_CLIENT_SECRET: "b" };
  const live = await checks.draftOrderCheck({ env: shopEnv, fetchImpl, live: true });
  assert.equal(live.ok, true, JSON.stringify(live.steps));
  assert.equal(calls.length, 3);
  assert.ok(!calls.some((q) => /Invoice|[^t]orderCreate\b|\bpublish/.test(q)), "no invoices, real orders or publishing");

  const files = await checks.fileStorageCheck({ env: { STUDIO_FILES_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "pz-chk-")), CUSTOMER_FILES_KEY: crypto.randomBytes(32).toString("base64") }, fetchImpl: null });
  assert.equal(files.ok, true, JSON.stringify(files.steps));
  const missing = await checks.fileStorageCheck({ env: { VERCEL: "1" }, fetchImpl: null });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /Not set/);

  const pdf = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /MediaBox [0 0 108.00 72.00] >> endobj\n4 0 obj << /Type /XObject /Subtype /Image /Width 450 /Height 300 >> endobj\n%%EOF");
  const prod = await checks.productionFilesCheck({ body: { widthIn: 1.5, heightIn: 1, dpi: 300, png: "", pdf: pdf.toString("base64") } });
  assert.equal(prod.steps.find((s) => /PDF at real size/.test(s.name)).ok, true, JSON.stringify(prod.steps));
  assert.equal(prod.steps.find((s) => /PNG/.test(s.name)).ok, false, "a missing PNG fails");

  const db = await getDatabase({ STUDIO_DB_MEMORY: "1", STUDIO_DB_INSTANCE: crypto.randomUUID() });
  const pricing = await checks.pricingCheck({ env: {}, fetchImpl: null, db, repo: createRepo(db) });
  assert.equal(pricing.ok, true, JSON.stringify(pricing.steps));
  assert.match(pricing.steps[1].detail, /No products have personalization enabled/);
});
