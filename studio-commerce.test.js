"use strict";

// Pricing math, listing generation and Shopify draft workflow tests (fake Yoycol + fake Shopify).

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const pricing = require("./studio/pricing");
const { buildListing, sanitizeSizeGuide, flagMockup } = require("./studio/listing");
const { createServer } = require("./server");
const auth = require("./studio/auth");
const yoycol = require("./studio/yoycol");
const { getDatabase, closeAll } = require("./studio/db");
const { createRepo } = require("./studio/repo");

test.after(() => closeAll());

test("suggested price hits the target margin exactly before rounding, for free and customer-paid shipping", () => {
  const item = { cost: 12.68, shippingFirst: 17.2, shippingAdditional: 13.94 };
  for (const shippingMode of ["free", "customer_paid"]) {
    const settings = pricing.resolveSettings({ shippingMode, targetMargin: 0.35, priceEnding: 0 });
    const result = pricing.suggestPrice(item, settings);
    const exact = pricing.evaluate(result.exactPrice, item, settings);
    assert.ok(Math.abs(exact.margin - 0.35) < 0.002, `${shippingMode} margin ${exact.margin}`);
    assert.ok(result.price >= result.exactPrice);
    assert.ok(result.breakdown.margin >= 0.35 - 1e-9);
  }
  const free = pricing.suggestPrice(item, pricing.resolveSettings({ shippingMode: "free" }));
  const paid = pricing.suggestPrice(item, pricing.resolveSettings({ shippingMode: "customer_paid" }));
  assert.equal(free.price, 51.95);
  assert.equal(paid.price, 33.95);
  assert.equal(paid.breakdown.shippingCharged, 17.2);
  assert.equal(pricing.roundUpToEnding(23.12, 0.95), 23.95);
  assert.equal(pricing.roundUpToEnding(23.96, 0.95), 24.95);
  assert.equal(pricing.suggestPrice(item, pricing.resolveSettings({ targetMargin: 0.95 })).ok, false);
  assert.equal(pricing.evaluate(20, item, pricing.resolveSettings({})).belowMinimum, true);
});

test("listing uses supplier facts only, strips size-guide styling and flags staged mockups", () => {
  const table = sanitizeSizeGuide('<p><img src="x.jpg"></p><table style="width:20%" border="1"><tbody><tr><td class="a" style="x"><span style="font">Inch</span></td><td><strong>U</strong></td></tr></tbody></table>');
  assert.equal(table, "<table><tbody><tr><td>Inch</td><td><strong>U</strong></td></tr></tbody></table>");
  assert.equal(sanitizeSizeGuide("<p>No table</p>"), null);
  assert.equal(flagMockup({ view_name: "Upper" }).length, 1);
  assert.equal(flagMockup({ view_name: "Front" }).length, 0);

  const listing = buildListing({
    customized: { code: "ICP-000001", name: "Women's Tote Bag | Diving Cloth" },
    product: { name: "Women's Tote Bag | Diving Cloth", all_over_print: true, subcategory: "Bags & totes", category_group: "Accessories" },
    variants: [{ id: 9, sku: "ADS-TOTE-U", color: "White", size: "U", available: true }],
    design: { name: "Navy & Cream Pinstripe", tags: ["pattern", "pinstripe"] },
    collectionName: "Coastal Pinstripe",
    sizeGuideHtml: '<table><tr><td>Length</td><td>15.4</td></tr></table>',
    prices: [{ sku: "ADS-TOTE-U", price: 51.95 }],
    selectedMockups: [{ id: 1, url: "https://m/front.jpg", view_name: "Front" }]
  });
  assert.equal(listing.title, "Navy & Cream Pinstripe Women's Tote Bag");
  assert.equal(listing.productType, "Handbags");
  assert.match(listing.descriptionHtml, /Material: Diving Cloth/);
  assert.match(listing.descriptionHtml, /15\.4/);
  assert.doesNotMatch(listing.descriptionHtml, /cotton|polyester|waterproof|machine wash/i);
  assert.ok(listing.missing.some((item) => /Care instructions/.test(item)));
  assert.deepEqual(listing.options, [{ name: "Title", values: ["Default Title"] }]);
  assert.equal(listing.variants[0].sku, "ICP000001-WHITE-U");
  assert.equal(listing.variants[0].price, 51.95);
  assert.ok(listing.seoTitle.length <= 70);
  assert.ok(listing.seoDescription.length <= 155);
  assert.equal(listing.images[0].alt, "Navy & Cream Pinstripe Women's Tote Bag, front view");
  assert.ok(listing.tags.includes("coastal pinstripe"));
});

test("pricing → cost verification → listing → approval-gated Shopify DRAFT, updated (not duplicated) on rerun", async (context) => {
  const log = [];
  const shopifyState = new Map();
  const shopifyProducts = [];
  const bulkCostUpdates = [];
  const env = {
    STUDIO_PASSWORD_HASH: auth.hashPassword("pw-123456789012"), STUDIO_SESSION_SECRET: crypto.randomBytes(32).toString("base64url"),
    YOYCOL_ACCESS_KEY: "test-access", YOYCOL_SECRET_KEY: "test-secret",
    STUDIO_DB_MEMORY: "1", STUDIO_DB_INSTANCE: crypto.randomUUID(), STUDIO_FILES_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "studio-c-")),
    SHOPIFY_STORE_DOMAIN: "iconic-test.myshopify.com", SHOPIFY_ADMIN_CLIENT_ID: "cid", SHOPIFY_ADMIN_CLIENT_SECRET: "csecret"
  };
  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(url);
    log.push({ host: parsed.host, path: parsed.pathname, body: init.body });
    if (parsed.host === "www.yoycol.com") {
      const route = parsed.pathname.replace(yoycol.API_PREFIX, "");
      const ok = (data) => Response.json({ code: "100000", data });
      if (route === "/catalog/products/3091") return ok({ product: { id: 3091, spuCode: "2ABSST03", name: "Women's Tote Bag | Diving Cloth", spuDisplayImg: "https://img/t.jpg", onlineStatus: true,
        placements: [{ placement: "Front", canvasWidth: 8000, canvasHeight: 8000, printAreaWidth: 3272, printAreaHeight: 2664, printAreaLeft: 2460, printAreaTop: 2764 }] },
      variants: [{ id: 31, skuCode: "ADS-2ABSST03-00000-FFFFFF-U", color: "White", size: "U", salesPrice: 12.68, currency: "USD", onlineStatus: true }] });
      if (route === "/shipping/sku_quotes") return ok([{ regionCode: "US", regionName: "US", primaryRegion: true, levels: [
        { levelName: "Express Shipping", firstPrice: 47.59, additionalPrice: 18.16 }, { levelName: "Fast Shipping", firstPrice: null },
        { levelName: "Standard Shipping", firstPrice: 17.2, additionalPrice: 13.94 }] }]);
      if (route === "/catalog/products/3091/size_guide") return ok({ sizeGuide: '<table style="x"><tr><td>Length</td><td>15.4</td></tr></table>' });
      return Response.json({ code: "320001", msg: "not found" });
    }
    if (parsed.host === "iconic-test.myshopify.com") {
      if (parsed.pathname === "/admin/oauth/access_token") {
        assert.match(init.body, /grant_type=client_credentials/);
        return Response.json({ access_token: "shpat_test", scope: "write_products", expires_in: 86399 });
      }
      assert.equal(init.headers["X-Shopify-Access-Token"], "shpat_test");
      const { query, variables } = JSON.parse(init.body);
      if (/collections\(first/.test(query)) return Response.json({ data: { collections: { nodes: [] } } });
      if (/collectionCreate/.test(query)) return Response.json({ data: { collectionCreate: { collection: { id: "gid://shopify/Collection/5", title: variables.collection.title }, userErrors: [] } } });
      if (/productVariantsBulkUpdate/.test(query)) {
        bulkCostUpdates.push(variables);
        return Response.json({ data: { productVariantsBulkUpdate: { productVariants: variables.variants.map((v) => ({ id: v.id, sku: "ICP000001-WHITE-U", inventoryItem: { unitCost: { amount: v.inventoryItem.cost, currencyCode: "USD" } } })), userErrors: [] } } });
      }
      if (/productSet/.test(query)) {
        const input = variables.input;
        assert.equal(input.status, "DRAFT");
        const id = variables.identifier?.id || `gid://shopify/Product/${100 + shopifyProducts.length}`;
        if (!variables.identifier) shopifyProducts.push(id);
        shopifyState.set(id, { id, status: "DRAFT", title: input.title, descriptionHtml: input.descriptionHtml, productType: input.productType, tags: input.tags,
          seo: input.seo, variants: { nodes: input.variants.map((v) => ({ sku: v.sku, price: v.price })) } });
        return Response.json({ data: { productSet: { product: { id, handle: "tote", status: "DRAFT", title: input.title,
          variants: { nodes: input.variants.map((v, i) => ({ id: `gid://shopify/ProductVariant/${i + 1}`, sku: v.sku, price: v.price, selectedOptions: [] })) } }, userErrors: [] } } });
      }
      if (/product\(id: \$id\)/.test(query)) return Response.json({ data: { product: shopifyState.get(variables.id) || null } });
      if (/shop \{/.test(query)) return Response.json({ data: { shop: { name: "Iconic", myshopifyDomain: "iconic-test.myshopify.com", currencyCode: "USD", plan: { displayName: "Basic" } },
        currentAppInstallation: { app: { title: "Iconic Studio" }, accessScopes: [{ handle: "write_products" }, { handle: "write_files" }] } } });
    }
    throw new Error(`Unexpected fetch ${url}`);
  };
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

  // Connection check: token issued, scopes verified as granted (write_products implies read_products).
  const status = await call("/shopify/status");
  assert.equal(status.connected, true);
  assert.equal(status.app, "Iconic Studio");
  assert.deepEqual(status.missingScopes, []);
  assert.deepEqual(status.present, { SHOPIFY_STORE_DOMAIN: true, SHOPIFY_ADMIN_CLIENT_ID: true, SHOPIFY_ADMIN_CLIENT_SECRET: true });

  // Product, design, collection, customized product with supplier mockups (as after a Yoycol template).
  const supplierProductId = (await call("/selections", "POST", { productId: "3091" })).selections[0].id;
  const repo = createRepo(await getDatabase(env));
  const design = await repo.createDesign({ name: "Navy & Cream Pinstripe", kind: "pattern", spec: {}, tags: ["pinstripe"], status: "approved" });
  const collection = await repo.createCollection({ name: "Coastal Pinstripe" });
  const customized = (await call("/customized", "POST", { supplierProductId, designId: design.id, collectionId: collection.id, name: "Women's Tote Bag | Diving Cloth", placements: [{ placement: "Front", mode: "pattern", designId: design.id }] })).product;
  await repo.replaceSupplierMockups(customized.id, [{ sku: "ADS-2ABSST03-00000-FFFFFF-U", view: "Front", url: "https://mock/front.jpg" }, { sku: "ADS-2ABSST03-00000-FFFFFF-U", view: "Upper", url: "https://mock/upper.jpg" }]);

  // Pricing: suggestion from unverified salesPrice + live shipping quote (Standard), category margin applies.
  await call("/pricing/settings", "PUT", { categoryMargins: { "Accessories › Bags & totes": 0.4 } });
  const priced = await call(`/customized/${customized.id}/pricing`);
  assert.equal(priced.rows[0].cost, 12.68);
  assert.equal(priced.rows[0].costVerified, false);
  assert.equal(priced.rows[0].shipping.first, 17.2);
  assert.equal(priced.settings.targetMargin, 0.4);
  assert.equal(priced.source.category.key, "Accessories › Bags & totes");
  const suggested = priced.rows[0].suggested;
  assert.ok(suggested > 50);
  const saved = await call(`/customized/${customized.id}/pricing`, "PUT", { prices: { "ADS-2ABSST03-00000-FFFFFF-U": suggested } });
  assert.equal(saved.rows[0].price, suggested);

  // Listing: staged "Upper" mockup is flagged and not selected by default.
  const listing = await call(`/customized/${customized.id}/listing`);
  assert.equal(listing.mockups.find((m) => m.view_name === "Upper").flags.length, 1);
  assert.equal(listing.listing.images.length, 1);
  assert.equal(listing.listing.variants[0].verifiedCost, null);

  // Draft requires approval.
  const notApproved = await call(`/customized/${customized.id}/shopify-draft`, "POST", { confirm: true });
  assert.equal(notApproved.status, 400);
  assert.match(notApproved.error, /Approve/);
  await call(`/customized/${customized.id}/approval`, "POST", { status: "approved" });

  // Verify the cost → unit cost is sent to Shopify; then create the draft.
  const verified = await call(`/products/${supplierProductId}/costs/verify`, "POST", { confirm: true, note: "Matches Yoycol checkout" });
  assert.equal(verified.verified, 1);
  const created = await call(`/customized/${customized.id}/shopify-draft`, "POST", { confirm: true });
  assert.equal(created.status, 201);
  assert.equal(created.product.status, "DRAFT");
  assert.equal(created.adminUrl, "https://iconic-test.myshopify.com/admin/products/100");
  const sent = JSON.parse(log.filter((e) => e.host === "iconic-test.myshopify.com" && /productSet/.test(e.body || "")).pop().body).variables.input;
  assert.deepEqual(sent.metafields, [{ namespace: "iconic_studio", key: "fulfillment_route", type: "single_line_text_field", value: "yoycol" }]);
  assert.equal(sent.variants[0].inventoryItem.cost, "12.68");
  assert.equal(sent.variants[0].inventoryItem.tracked, false);
  assert.deepEqual(sent.collections, ["gid://shopify/Collection/5"]);
  assert.equal(sent.files.length, 1);
  assert.equal(sent.productType, "Handbags");

  // Cost-only sync: touches variant cost only, never productSet or media.
  const productSetCallsBefore = log.filter((e) => /productSet/.test(e.body || "")).length;
  const costSync = await call(`/customized/${customized.id}/shopify-cost`, "POST", { confirm: true });
  assert.equal(costSync.status, 200);
  assert.equal(costSync.updated[0].inventoryItem.unitCost.amount, "12.68");
  assert.equal(bulkCostUpdates.length, 1);
  assert.equal(log.filter((e) => /productSet/.test(e.body || "")).length, productSetCallsBefore);

  // Rerun updates the same Shopify product instead of creating a duplicate.
  const again = await call(`/customized/${customized.id}/shopify-draft`, "POST", { confirm: true });
  assert.equal(again.status, 200);
  assert.equal(again.updated, true);
  assert.equal(shopifyProducts.length, 1);

  // Edits made in Shopify since the last sync are found and shown, never silently replaced.
  const gid = "gid://shopify/Product/100";
  shopifyState.get(gid).title = "Owner's own title";
  shopifyState.get(gid).variants.nodes[0].price = "99.00";
  const setsBefore = log.filter((e) => /productSet/.test(e.body || "")).length;
  const conflict = await call(`/customized/${customized.id}/shopify-draft`, "POST", { confirm: true });
  assert.equal(conflict.status, 409);
  assert.match(conflict.error, /edited in Shopify/);
  assert.deepEqual(conflict.conflict.changes.map((c) => c.field), ["title", "prices"]);
  assert.match(conflict.conflict.changes[1].shopify, /\$99\.00/);
  assert.equal(log.filter((e) => /productSet/.test(e.body || "")).length, setsBefore);
  // Replacing them takes an explicit overwrite.
  const overwritten = await call(`/customized/${customized.id}/shopify-draft`, "POST", { confirm: true, overwrite: true });
  assert.equal(overwritten.status, 200);
  assert.notEqual(shopifyState.get(gid).title, "Owner's own title");

  // A live (or archived) product is never changed, even with overwrite.
  shopifyState.get(gid).status = "ACTIVE";
  const live = await call(`/customized/${customized.id}/shopify-draft`, "POST", { confirm: true, overwrite: true });
  assert.equal(live.status, 409);
  assert.match(live.error, /live in Shopify/);
  assert.equal(shopifyState.get(gid).status, "ACTIVE");

  // Launch readiness counts this approved, priced, collected and synced product toward the launch catalog.
  const counts = await require("./studio/launch").catalogCounts(await getDatabase(env));
  assert.equal(counts.built, 1);
  assert.equal(counts.approved, 1);
  assert.equal(counts.with_mockups, 1);
  assert.equal(counts.unpriced, 0);
  assert.equal(counts.no_collection, 0);
  assert.equal(counts.synced, 1);
  assert.equal(counts.collections, 1);
  assert.ok(log.every((e) => !/publishablePublish|"ACTIVE"/.test(e.body || "")));
});

test("extra supplier charges and cost buffer are included in price and profit", () => {
  const item = { cost: 10, shippingFirst: 5, shippingAdditional: 3 };
  const plain = pricing.evaluate(40, item, pricing.resolveSettings({}));
  const guarded = pricing.evaluate(40, item, pricing.resolveSettings({ supplierExtraPerUnit: 1.5, costBufferPct: 0.05 }));
  assert.equal(guarded.costs.product, 10);
  assert.equal(guarded.costs.supplierExtras, 2);
  assert.equal(Math.round((plain.profit - guarded.profit) * 100) / 100, 2);
  assert.ok(pricing.suggestPrice(item, pricing.resolveSettings({ supplierExtraPerUnit: 1.5 })).price > pricing.suggestPrice(item, pricing.resolveSettings({})).price);
});

test("trusted salesPrice is verified until the supplier price changes; a change needs re-confirmation", async () => {
  const env = { STUDIO_DB_MEMORY: "1", STUDIO_DB_INSTANCE: crypto.randomUUID() };
  const repo = createRepo(await getDatabase(env));
  const { pricingContext } = require("./studio/commerce");
  const product = await repo.upsertSupplierProduct("yoycol", { id: 1, spuCode: "S1", name: "Tote", group: "Accessories", subcategory: "Bags & totes", placements: [] });
  const variant = { id: 11, skuCode: "SKU-1", color: "White", size: "U", currency: "USD" };
  await repo.upsertVariants(product.id, [{ ...variant, price: 12.68 }]);
  const customized = await repo.createCustomized({ name: "Tote", supplierProductId: product.id });
  const [row] = await repo.listVariantsWithCosts(product.id);
  await repo.recordShippingCosts(row.id, { region: "US", level: "Standard Shipping", first: 17.2, additional: 13.94 });
  const ctx = async () => (await pricingContext({}, async () => { throw new Error("no network"); }, repo, await repo.getCustomized(customized.id))).rows[0];

  assert.equal((await ctx()).costVerified, false);
  await repo.setSetting("salesprice_verified", true);
  assert.equal((await ctx()).costVerified, true);
  assert.equal((await ctx()).costHow, "trusted salesPrice (no price change)");

  await repo.upsertVariants(product.id, [{ ...variant, price: 13.5 }]);
  const changed = await ctx();
  assert.equal(changed.costVerified, false);
  assert.deepEqual([changed.priceChange.from, changed.priceChange.to], [12.68, 13.5]);

  await repo.verifySupplierCosts(product.id, "Re-confirmed new price");
  const reconfirmed = await ctx();
  assert.equal(reconfirmed.costVerified, true);
  assert.equal(reconfirmed.priceChange, null);
});

test("listing copy names a collection once, without 'the The … collection collection'", () => {
  const { collectionPhrase, buildListing } = require("./studio/listing");
  assert.equal(collectionPhrase("The Iconic Collection"), "The Iconic Collection");
  assert.equal(collectionPhrase("Coastal Club"), "our Coastal Club collection");
  assert.equal(collectionPhrase(null), null);
  const listing = buildListing({
    customized: { code: "ICP-000007", name: "Bon Voyage Tote Bag" }, product: { name: "Women's Tote Bag | Diving Cloth", supplier_id: "yoycol", subcategory: "Bags & Totes" },
    variants: [{ sku: "A", color: "White", size: "U" }], design: { name: "Bon Voyage" }, collectionName: "The Iconic Collection", prices: [{ sku: "A", price: 51.95 }], selectedMockups: []
  });
  assert.match(listing.descriptionHtml, /Bon Voyage, from The Iconic Collection, on a women&#39;s tote bag\./);
  assert.match(listing.seoDescription, /Part of The Iconic Collection\.$/);
  assert.doesNotMatch(`${listing.descriptionHtml} ${listing.seoDescription}`, /the The|Collection collection|Batch/);
});
