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
const L = require("./studio/product-library");
const { routeFor } = require("./studio/fulfillment");
const { buildListing } = require("./studio/listing");

test("product library helpers: suppliers, details, variants, costs and missing information", () => {
  assert.throws(() => L.cleanSupplier({ name: "", kind: "wholesale" }), /name/);
  assert.throws(() => L.cleanSupplier({ name: "X", kind: "nope" }), /kind/);
  assert.throws(() => L.cleanSupplier({ name: "X", kind: "wholesale", accountRef: "api_key=abc123" }), /never a password or API key/);
  const s = L.cleanSupplier({ name: " S&S Activewear ", kind: "blank_apparel", integration: "catalog_file", website: "ssactivewear.com", terms: { minOrder: "12", productionDays: { min: 2, max: 5 } } });
  assert.equal(s.name, "S&S Activewear");
  assert.equal(s.website, "https://ssactivewear.com/");
  assert.deepEqual(s.terms.productionDays, { min: 2, max: 5 });
  assert.equal(L.supplierId("S&S Activewear", new Set(["s-s-activewear"])), "s-s-activewear-2");

  const d = L.cleanDetails({
    areas: [{ label: "Front", widthIn: 12, heightIn: 14 }, { label: "Bad", widthIn: 0, heightIn: 3 }],
    decorations: [{ method: "dtf", cost: { amount: "4.25" }, areas: ["front", "nowhere"] }, { method: "dtf" }, { method: "bogus" }, { method: "none" }],
    costs: { packaging: { amount: 0.5, status: "confirmed" }, labor: 2, customerShipping: { amount: "6.50" }, junk: 3 },
    mockup: { photo: "https://x.test/a.jpg", zones: { front: { x: 0.3, y: 0.2, w: 0.4, h: 0.5 }, back: { x: 2, y: 0, w: 1, h: 1 } } },
    inventoryMode: "stocked", fulfillmentMethods: ["ship", "teleport", "local_delivery"], sellBreaks: [{ minQty: 48, price: 20 }, { minQty: 12, price: 22 }, { minQty: "x", price: 1 }]
  });
  assert.deepEqual(d.areas.map((a) => a.key), ["front"]);
  assert.deepEqual(d.decorations.map((x) => x.method), ["dtf", "none"], "duplicates and unknown methods are dropped");
  assert.deepEqual(d.decorations[0].areas, ["front"]);
  assert.deepEqual(d.decorations[0].cost, { amount: 4.25, status: "estimate" });
  assert.deepEqual(Object.keys(d.costs).sort(), ["customerShipping", "labor", "packaging"]);
  assert.equal(d.costs.packaging.status, "confirmed");
  assert.deepEqual(Object.keys(d.mockup.zones), ["front"]);
  assert.deepEqual(d.fulfillmentMethods, ["ship", "local_delivery"]);
  assert.deepEqual(d.sellBreaks.map((b) => b.minQty), [12, 48]);
  assert.equal(L.printAreasFrom(d.areas)[0].printAreaWidth, 3600, "inches → pixels at 300 DPI");

  const variants = L.variantMatrix("Black, White", "S,M", "SW1");
  assert.deepEqual(variants.map((v) => v.sku), ["SW1-BLACK-S", "SW1-BLACK-M", "SW1-WHITE-S", "SW1-WHITE-M"]);
  assert.equal(L.variantMatrix("", "", "MUG").length, 1, "no options → one default variant");
  assert.deepEqual(L.filterVariants([{ color: "Black", size: "S" }, { color: "White", size: "S" }, { color: "Black", size: "XL" }], { colors: ["black"], sizes: ["S"] }), [{ color: "Black", size: "S" }]);

  assert.equal(L.unitCostAt([{ minQty: 12, unitCost: 9 }, { minQty: 72, unitCost: 8 }], 1, 10), 10);
  assert.equal(L.unitCostAt([{ minQty: 12, unitCost: 9 }, { minQty: 72, unitCost: 8 }], 100, 10), 8);
  const cmp = L.compareOffers([
    { id: 1, supplier_id: "a", supplier_name: "A", unit_cost: "10", price_breaks: [], shipping_cost: "12", min_order: null, cost_verified: true },
    { id: 2, supplier_id: "b", supplier_name: "B", unit_cost: "9", price_breaks: [], shipping_cost: null, min_order: 24, cost_verified: false },
    { id: 3, supplier_id: "c", supplier_name: "C", unit_cost: null, price_breaks: [], shipping_cost: null }
  ], 12);
  assert.equal(cmp.rows[0].supplierId, "b");
  assert.equal(cmp.rows[0].belowMinimum, true);
  assert.equal(cmp.rows.find((r) => r.cheapest).supplierId, "a", "an offer below its minimum order isn't called cheapest");
  assert.equal(cmp.rows.find((r) => r.supplierId === "a").landed, 11);
  assert.equal(cmp.rows.at(-1).landed, null, "missing costs stay missing");

  const addOns = L.costAddOns(d, "dtf");
  assert.equal(addOns.total, 6.75);
  assert.deepEqual(addOns.estimated, ["Decoration (DTF)", "Labor"]);
  assert.deepEqual(L.costAddOns(d, "embroidery").missing, ["Decoration (Embroidery)"]);
  assert.equal(L.costAddOns(d, "none").total, 2.5, "no decoration still counts labor and packaging");

  const info = L.missingInfo({ details: { ...d, description: null } }, [{ base_cost: null, on_hand: null }, { base_cost: "3", cost_verified: false, on_hand: 4 }], { integration: "manual" });
  assert.ok(info.needs.includes("Description"));
  assert.ok(info.needs.some((n) => /Product cost for 1 variant/.test(n)));
  assert.ok(info.needs.some((n) => /On-hand quantity/.test(n)), "stocked products need your own counts");
  assert.ok(info.estimates.some((e) => /Product cost \(1 variant not confirmed\)/.test(e)));
  assert.deepEqual(L.missingInfo({ details: {} }, [{ base_cost: 5, cost_verified: true }], { integration: "api" }).needs, [], "API products get their facts from the supplier");

  assert.equal(L.fulfillmentFor({ kind: "wholesale" }, {}), "wholesale");
  assert.equal(L.fulfillmentFor({ kind: "handmade" }, {}), "in_house");
  assert.equal(L.fulfillmentFor({ kind: "in_house" }, { fulfillmentMethods: ["local_delivery"] }, { local: true }), "local_delivery");
  assert.equal(L.fulfillmentFor({ kind: "print_on_demand" }, { fulfillmentMethods: ["local_delivery"] }, { local: true }), "print_on_demand", "print on demand is never locally delivered");
  assert.equal(routeFor({ supplier_id: "s-s", supplier_kind: "blank_apparel", fulfillment: "print_on_demand" }), "wholesale");
  assert.equal(routeFor({ supplier_id: "printful", supplier_kind: "print_on_demand", fulfillment: "print_on_demand" }), "wholesale", "other POD companies are ordered manually");
  assert.equal(routeFor({ supplier_id: "yoycol", supplier_kind: "print_on_demand", fulfillment: "print_on_demand" }), "yoycol");
  assert.equal(routeFor({ supplier_id: "in-house", supplier_kind: "in_house", fulfillment: "in_house" }), "in_house");
});

test("catalog import: column guessing, variant grouping, validation and duplicate detection", () => {
  const mapping = L.guessMapping(["style", "product_name", "color_name", "size", "piece_price", "image_url", "brand", "qty"]);
  assert.deepEqual(mapping, { name: "product_name", supplierSku: "style", color: "color_name", size: "size", unitCost: "piece_price", brand: "brand", imageUrl: "image_url", supplierStock: "qty" });
  const rows = [
    { style: "1000", product_name: "Crewneck", color_name: "Black", size: "M", piece_price: "$12.50", image_url: "https://img.test/1000.jpg", qty: "4,000" },
    { style: "1000", product_name: "Crewneck", color_name: "Black", size: "L", piece_price: "12.50" },
    { style: "1000", product_name: "Crewneck", color_name: "Black", size: "L", piece_price: "12.50" },
    { style: "2000", product_name: "Tote", color_name: "Natural", size: "", piece_price: "abc" },
    { style: "", product_name: "", color_name: "Red" },
    { style: "", product_name: "", color_name: "" }
  ];
  const plan = L.groupImport(rows, mapping, { existing: new Map([["sku:2000", 77]]) });
  assert.equal(plan.totals.products, 2);
  const crew = plan.products.find((p) => p.supplierSku === "1000");
  assert.equal(crew.variants.length, 2, "duplicate variant rows are skipped");
  assert.ok(crew.warnings.some((w) => /duplicate variant/.test(w)));
  assert.deepEqual(crew.variants[0].cost, { amount: 12.5, status: "estimate" });
  assert.equal(crew.variants[0].supplierStock, 4000, "supplier stock is recorded as theirs");
  assert.equal(crew.action, "create");
  const tote = plan.products.find((p) => p.supplierSku === "2000");
  assert.equal(tote.action, "update");
  assert.equal(tote.existingId, 77);
  assert.ok(tote.warnings.some((w) => /No cost/.test(w)));
  assert.deepEqual(plan.errors.map((e) => e.line), [5, 6], "bad cost on row 5, no name or SKU on row 6; blank rows ignored");
  assert.match(L.templateCsv(), /^Product name,Supplier SKU,Variant SKU,Color,Size,Unit cost/);
});

test("listings for library products use your facts and never claim made-to-order for stocked goods", () => {
  const base = { code: "ICP-000001", name: "Mug" };
  const listing = buildListing({
    customized: base, product: { name: "Stoneware mug", supplier_id: "in-house", subcategory: "Mugs", details: { description: "Hand-thrown.", materials: "Stoneware", care: "Dishwasher safe", inventoryMode: "stocked", dimensions: { length: 4, width: 3, height: 4, unit: "in" } } },
    variants: [{ id: 1, sku: "M1", available: true }], design: null, prices: [{ sku: "M1", price: 28 }], selectedMockups: [{ url: "https://x.test/m.jpg", view_name: "Product photo" }]
  });
  assert.match(listing.descriptionHtml, /Hand-thrown/);
  assert.match(listing.descriptionHtml, /Material: Stoneware/);
  assert.match(listing.descriptionHtml, /Care: Dishwasher safe/);
  assert.doesNotMatch(listing.descriptionHtml, /made to order/i);
  assert.ok(!listing.tags.includes("made to order"));
  assert.ok(listing.missing.some((m) => /on-hand count/.test(m)));
  const digital = buildListing({ customized: base, product: { name: "Printable planner", supplier_id: "in-house", details: { inventoryMode: "digital", description: "PDF" } }, variants: [{ id: 1, sku: "P1" }], design: null, prices: [], selectedMockups: [] });
  assert.equal(digital.requiresShipping, false);
});

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64");

test("Product Library API: suppliers, products, variants, costs, offers, imports, profit, selling as is and designs on blanks", async (context) => {
  const fetched = [];
  const fetchImpl = async (url) => {
    fetched.push(String(url));
    if (String(url).startsWith("https://images.example.com/")) return new Response(PNG, { status: 200, headers: { "content-type": "image/png" } });
    throw new Error(`Unexpected fetch ${url}`);
  };
  const env = {
    STUDIO_PASSWORD_HASH: auth.hashPassword("pw-123456789012"), STUDIO_SESSION_SECRET: crypto.randomBytes(32).toString("base64url"),
    STUDIO_DB_MEMORY: "1", STUDIO_DB_INSTANCE: crypto.randomUUID(), STUDIO_FILES_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "studio-plib-"))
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

  // ---- Suppliers ----
  const { suppliers } = await call("/suppliers");
  assert.deepEqual(suppliers.map((s) => s.id).sort(), ["glass-america", "in-house", "yoycol"]);
  assert.equal((await call("/suppliers", "POST", { name: "Bad", kind: "wholesale", accountRef: "password: hunter2" })).status, 400);
  const ss = (await call("/suppliers", "POST", { name: "S&S Activewear", kind: "blank_apparel", integration: "catalog_file", website: "https://www.ssactivewear.com", contact: { email: "rep@example.com" }, accountRef: "Cust #12345", terms: { minOrder: 1, shippingNotes: "Ships from regional warehouses" } })).supplier;
  assert.equal(ss.id, "s-s-activewear");
  const sanmar = (await call("/suppliers", "POST", { name: "SanMar", kind: "blank_apparel" })).supplier;
  assert.equal((await call("/suppliers/yoycol", "PUT", { kind: "wholesale", notes: "API store" })).supplier.kind, "print_on_demand", "Yoycol's kind and connection stay fixed");

  // ---- Products ----
  assert.equal((await call("/library/products", "POST", { supplierId: "yoycol", name: "X" })).status, 400, "Yoycol products come from the Yoycol catalog");
  const created = await call("/library/products", "POST", { supplierId: ss.id, name: "Heavyweight crewneck sweatshirt", category: "Apparel", subcategory: "Sweatshirts", colors: "Black, White", sizes: "S, M, L", details: { supplierSku: "G180", internalSku: "SW180" } });
  assert.equal(created.status, 201);
  const sweat = created.product;
  assert.equal(sweat.source_type, "blank");
  assert.equal(sweat.variants.length, 6);
  assert.ok(sweat.missing.needs.some((n) => /Product cost for every variant/.test(n)));
  assert.ok(sweat.offers.some((o) => o.supplier_id === ss.id && o.supplier_sku === "G180"), "its own supplier is recorded as an offer");

  const updated = (await call(`/library/products/${sweat.id}`, "PUT", { details: {
    description: "Soft, heavyweight fleece.", materials: "50/50 cotton/polyester", care: "Machine wash cold", weight: { value: 18, unit: "oz" },
    inventoryMode: "buy_on_order", fulfillmentMethods: ["ship"], productionDays: { min: 2, max: 4 },
    areas: [{ label: "Front", widthIn: 12, heightIn: 14 }, { label: "Left chest", widthIn: 4, heightIn: 4 }],
    decorations: [{ method: "dtf", cost: { amount: 4, status: "estimate" }, areas: ["front", "left-chest"] }, { method: "embroidery", cost: { amount: 7, status: "confirmed" }, areas: ["left-chest"] }],
    costs: { packaging: { amount: 0.5, status: "confirmed" }, labor: { amount: 2, status: "estimate" }, customerShipping: { amount: 6.5, status: "estimate" } },
    photos: ["https://images.example.com/g180.jpg"], mockup: { photo: "https://images.example.com/g180.jpg", zones: { front: { x: 0.3, y: 0.25, w: 0.4, h: 0.45 } } }
  } })).product;
  assert.equal(updated.print_areas.length, 2, "print areas become Studio print areas");
  assert.equal(updated.print_areas[0].printAreaWidth, 3600);
  assert.equal(updated.image_url, "https://images.example.com/g180.jpg");

  // Bulk: same cost on every variant (estimate)
  assert.equal((await call("/library/products/bulk", "POST", { action: "set_cost", ids: [sweat.id], cost: { amount: 12.5 } })).changed, 1);
  let full = (await call(`/library/products/${sweat.id}`)).product;
  assert.ok(full.variants.every((v) => Number(v.base_cost) === 12.5 && !v.cost_verified));
  assert.deepEqual(full.missing.needs, []);
  assert.ok(full.missing.estimates.includes("Labor"));
  assert.ok(full.missing.estimates.some((e) => /Product cost/.test(e)));

  // Variants: stock on hand and removal
  const vres = await call(`/library/products/${sweat.id}/variants`, "PUT", { variants: full.variants.filter((v) => v.size !== "L").map((v) => ({ sku: v.sku, color: v.color, size: v.size, onHand: 3, cost: { amount: 12.5, status: "confirmed" } })) });
  assert.equal(vres.product.variants.filter((v) => v.available !== false).length, 4);
  assert.ok(vres.product.variants.filter((v) => v.available !== false).every((v) => v.cost_verified && v.on_hand === 3));

  // Profit before approval: product cost + decoration + labor + packaging, shipping estimate, fees, returns
  const profit = await call(`/library/products/${sweat.id}/profit`, "POST", { decoration: "dtf" });
  assert.equal(profit.addOns.total, 6.5);
  assert.equal(profit.shipping.status, "estimate");
  assert.ok(profit.rows.length === 4 && profit.rows.every((r) => r.suggested > 25 && r.evaluation.margin >= 0.34));
  const atPrice = await call(`/library/products/${sweat.id}/profit`, "POST", { decoration: "embroidery", price: 20, variantFilter: { colors: ["Black"] } });
  assert.equal(atPrice.rows.length, 2);
  assert.ok(atPrice.rows[0].evaluation.profit < 0, "an unprofitable price is shown as a loss");

  // Offers and supplier comparison
  await call(`/library/products/${sweat.id}/offers`, "POST", { supplierId: sanmar.id, supplierSku: "F260", unitCost: 11.25, costVerified: true, priceBreaks: [{ minQty: 72, unitCost: 10 }], shippingCost: 15, minOrder: 1 });
  assert.equal((await call(`/library/products/${sweat.id}/offers`, "POST", { supplierId: "nobody" })).status, 400);
  const compare = await call(`/library/products/${sweat.id}/compare?qty=72`);
  const sanRow = compare.rows.find((r) => r.supplierId === sanmar.id);
  assert.equal(sanRow.unitCost, 10, "quantity price break applies");
  assert.equal(sanRow.cheapest, true);
  assert.equal(compare.rows.find((r) => r.supplierId === ss.id).landed, null, "no cost recorded for the current supplier's offer");
  const offerId = (await call(`/library/products/${sweat.id}/offers`)).offers.find((o) => o.supplier_id === sanmar.id).id;
  assert.equal((await call(`/library/products/${sweat.id}/offers/${offerId}/use`, "POST", {})).status, 400, "switching needs confirmation");
  await call(`/library/products/${sweat.id}/offers/${offerId}/use`, "POST", { confirm: true });
  full = (await call(`/library/products/${sweat.id}`)).product;
  assert.equal(full.supplier_id, sanmar.id);
  assert.equal(full.details.supplierSku, "F260");
  assert.ok(full.variants.filter((v) => v.available !== false).every((v) => Number(v.base_cost) === 11.25 && v.cost_verified));

  // Duplicate, list, filters, archive
  const copy = (await call(`/library/products/${sweat.id}/duplicate`, "POST", {})).product;
  assert.equal(copy.name, "Heavyweight crewneck sweatshirt (copy)");
  assert.equal(copy.variants.length, 4);
  assert.equal((await call(`/library/products?supplier=${sanmar.id}`)).total, 2);
  assert.equal((await call("/library/products?q=F260")).total, 2);
  await call("/library/products/bulk", "POST", { action: "archive", ids: [copy.id] });
  assert.equal((await call(`/library/products?supplier=${sanmar.id}`)).total, 1);
  assert.equal((await call("/library/products?archived=1")).total, 1);
  await call("/library/products/bulk", "POST", { action: "set", ids: [sweat.id], fields: { personalizable: true, fulfillmentLocation: "Studio", addTags: ["Gifts"] } });
  full = (await call(`/library/products/${sweat.id}`)).product;
  assert.equal(full.details.personalization.eligible, true);
  assert.deepEqual(full.details.tags, ["gifts"]);
  assert.equal(full.details.description, "Soft, heavyweight fleece.", "bulk edits keep other fields");

  // Library products never trigger a Yoycol sync
  const plain = await call(`/products/${sweat.id}`);
  assert.equal(plain.product.id, sweat.id);
  assert.ok(!fetched.some((u) => /yoycol/i.test(u)));

  // Photo copy: public https images only
  await call(`/library/products/${sweat.id}`, "PUT", { details: { photos: ["https://images.example.com/g180.jpg", "https://localhost/secret.png"] } });
  const copied = await call(`/library/products/${sweat.id}/copy-photos`, "POST", {});
  assert.equal(copied.failed.length, 1);
  assert.ok(copied.product.details.photos[0].assetId);
  assert.match(copied.product.details.mockup.photo, /^\/api\/studio\/files\//, "the mockup photo follows the copy");
  assert.ok(!fetched.some((u) => /localhost/.test(u)));

  // ---- Catalog import ----
  const rows = [
    { product_name: "Pint glass", style: "GA-16", color: "Clear", size: "", unit_cost: "3.10", image_url: "https://images.example.com/pint.jpg" },
    { product_name: "Rocks glass", style: "GA-10", color: "Clear", size: "", unit_cost: "" },
    { product_name: "Rocks glass", style: "GA-10", color: "Smoke", size: "", unit_cost: "oops" }
  ];
  const guessed = await call("/library/import", "POST", { supplierId: "glass-america", rows, mappingOnly: true });
  assert.equal(guessed.mapping.supplierSku, "style");
  const dry = await call("/library/import", "POST", { supplierId: "glass-america", rows, defaults: { category: "Drinkware" } });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.totals.products, 2);
  assert.deepEqual(dry.errors.map((e) => e.line), [4]);
  assert.equal((await call("/library/products?supplier=glass-america")).total, 0, "a preview saves nothing");
  const done = await call("/library/import", "POST", { supplierId: "glass-america", rows, defaults: { category: "Drinkware", inventoryMode: "buy_on_order" }, commit: true, selected: ["ga-16"] });
  assert.equal(done.created.length, 1);
  const again = await call("/library/import", "POST", { supplierId: "glass-america", rows: [{ ...rows[0], unit_cost: "2.95" }], defaults: {}, });
  assert.equal(again.products[0].action, "update", "re-importing matches by supplier SKU");
  await call("/library/import", "POST", { supplierId: "glass-america", rows: [{ ...rows[0], unit_cost: "2.95" }], commit: true });
  const pint = (await call("/library/products?supplier=glass-america")).products;
  assert.equal(pint.length, 1);
  assert.equal(Number(pint[0].cost_range.min), 2.95);
  assert.equal(pint[0].category_group, "Drinkware");
  assert.equal(pint[0].source_type, "wholesale");

  // ---- Sell as is (handmade, no artwork) ----
  const soap = (await call("/library/products", "POST", { supplierId: "in-house", name: "Lavender soap bar", sourceType: "handmade", details: { inventoryMode: "stocked", photos: ["https://images.example.com/soap.jpg"] } })).product;
  assert.equal((await call(`/library/products/${soap.id}/sell`, "POST", {})).status, 201);
  await call(`/library/products/${soap.id}/variants`, "PUT", { variants: [{ sku: "SOAP-1", cost: { amount: 2.2, status: "confirmed" }, onHand: 40 }] });
  await call(`/library/products/${soap.id}`, "PUT", { details: { decorations: [{ method: "none" }], costs: { packaging: { amount: 0.4, status: "confirmed" }, customerShipping: { amount: 5, status: "estimate" } } } });
  const listing = (await call(`/library/products/${soap.id}/sell`, "POST", { name: "Lavender soap" })).product;
  assert.equal(listing.status, "mockup_ready");
  assert.equal(listing.fulfillment, "in_house");
  assert.equal(listing.decoration, "none");
  assert.equal(listing.mockups[0].url, "https://images.example.com/soap.jpg");
  const pricing = await call(`/customized/${listing.id}/pricing`);
  assert.equal(pricing.rows.length, 1);
  assert.equal(pricing.rows[0].cost, 2.6, "product cost + packaging");
  assert.equal(pricing.rows[0].shipping.estimated, true);
  assert.ok(pricing.rows[0].suggested > 0);
  assert.ok(pricing.rows[0].estimated.includes("Customer shipping"));
  const { reviewCustomized } = require("./studio/quality");
  const review = await reviewCustomized({ db, repo }, await repo.getCustomized(listing.id));
  assert.equal(review.checks.find((c) => c.id === "placement").status, "pass", "no artwork needed when sold as is");
  assert.ok(review.checks.some((c) => c.id === "costs" && c.status === "warn"), "estimated costs are flagged");

  // ---- Designs on a blank: compatibility, workflow options, decoration and chosen variants ----
  const art = await repo.createAsset({ kind: "upload", storage: "local", key: `studio/upload/2026-12/${crypto.randomUUID()}.png`, url: "/x.png", width: 3600, height: 4200, hasAlpha: true });
  const design = (await call("/designs", "POST", { name: "Sailboat", kind: "artwork", assetId: art.id, contentHash: crypto.randomBytes(32).toString("hex") })).design;
  assert.equal((await call(`/designs/${design.id}/status`, "POST", { status: "approved" })).status, 200);
  const compat = await call("/designs/compatibility", "POST", { designIds: [design.id], productIds: [sweat.id, soap.id] });
  assert.notEqual(compat.pairs.find((p) => p.productId === sweat.id).status, "block");
  assert.equal(compat.pairs.find((p) => p.productId === soap.id).status, "block", "a product without a decoration method can't take a design");
  const { run } = await call("/workflows", "POST", { topic: "Blanks batch", supplierProductIds: [sweat.id], assignment: "pairs", pairs: [{ designId: design.id, productId: sweat.id }], productOptions: { [sweat.id]: { decoration: "dtf", variantFilter: { colors: ["Black"] } }, 999: { decoration: "dtf" } } });
  assert.deepEqual(run.options.productOptions, { [sweat.id]: { decoration: "dtf", variantFilter: { colors: ["Black"] } } });
  const made = (await call("/customized", "POST", { name: "Sailboat crewneck", supplierProductId: sweat.id, designId: design.id, placements: [{ placement: "front", label: "Front", mode: "artwork", designId: design.id, transform: { x: 1800, y: 2100, scale: 1, rotation: 0 } }], variantFilter: { colors: ["Black"] } })).product;
  assert.equal(made.decoration, "dtf", "the first method covering the placed areas is chosen");
  assert.equal(made.fulfillment, "wholesale");
  assert.equal(made.supplier_kind, "blank_apparel");
  const madePricing = await call(`/customized/${made.id}/pricing`);
  assert.deepEqual(madePricing.rows.map((r) => r.color), ["Black", "Black"], "only the chosen colors");
  assert.equal(madePricing.rows[0].cost, 11.25 + 6.5);
  // Studio preview mockup (uploaded by the browser) → ready for pricing and approval
  const mock = await repo.createAsset({ kind: "mockup", storage: "local", key: `studio/mockup/2026-12/${crypto.randomUUID()}.jpg`, url: "/m.jpg", width: 800, height: 800, hasAlpha: false });
  const withMock = (await call(`/library/customized/${made.id}/mockups`, "POST", { mockups: [{ assetId: mock.id, viewName: "Studio preview" }] })).product;
  assert.equal(withMock.status, "mockup_ready");
  const review2 = await reviewCustomized({ db, repo }, await repo.getCustomized(made.id));
  assert.equal(review2.checks.find((c) => c.id === "decoration").status, "pass");
  assert.equal(review2.checks.find((c) => c.id === "mockup").status, "warn");
  // Embroidery can't print on the front
  await call(`/customized/${made.id}`, "PUT", { decoration: "embroidery" });
  const review3 = await reviewCustomized({ db, repo }, await repo.getCustomized(made.id));
  assert.equal(review3.checks.find((c) => c.id === "decoration").status, "fail");

  // Nothing was ordered, published or sent to Shopify
  assert.ok(fetched.every((u) => u.startsWith("https://images.example.com/")));
});
