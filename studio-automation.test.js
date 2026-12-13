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
const { createRepo, hammingHex } = require("./studio/repo");
const { contrastRatio, spellingIssues } = require("./studio/quality");
const market = require("./studio/market");
const fulfillment = require("./studio/fulfillment");
const { resolveProfiles } = require("./studio/placements");
const { sanitizeIdentity, identityConcepts } = require("./studio/identity");
const { estimateBatch } = require("./studio/workflow");
const { resolveSettings } = require("./studio/pricing");

test.after(() => closeAll());

test("quality helpers: contrast, spelling and image hashes", () => {
  assert.equal(contrastRatio("#000000", "#FFFFFF"), 21);
  assert.ok(contrastRatio("#1B3F66", "#FFFFFF") > 7);
  assert.ok(contrastRatio("#F4EFE6", "#FFFFFF") < 1.8);
  assert.deepEqual(spellingIssues(["Made to be Remembered", "Shoreline Society", "EST. 2026"]), []);
  assert.deepEqual(spellingIssues(["Coastel Club"]), ["Coastel"]);
  assert.deepEqual(spellingIssues(["Soundside Pinstripe"], ["soundside"]), []);
  assert.deepEqual(spellingIssues(["HHC Harbor House"]), []); // initials are skipped
  assert.equal(hammingHex("ffff0000ffff0000", "ffff0000ffff0001"), 1);
  assert.equal(hammingHex("ab", "abc"), null);
});

test("market pricing: outliers dropped, never below the minimum margin, flags when uncompetitive", () => {
  const { comps, summary } = market.summarize([
    { title: "A", price: 24, url: "https://a.example/1" }, { title: "B", price: 28, url: "https://b.example/1" }, { title: "C", price: 30, url: "https://c.example/1" },
    { title: "D", price: 32, url: "https://d.example/1" }, { title: "D2", price: 29, url: "https://d2.example/1" }, { title: "E", price: 300, url: "https://e.example/1" }, { title: "bad", price: 20, url: "http://insecure.example" },
    { title: "dup", price: 24, url: "https://a.example/1" }
  ]);
  assert.equal(comps.length, 6);
  assert.equal(comps.find((c) => c.price === 300).outlier, true);
  assert.equal(summary.count, 5);
  assert.equal(summary.median, 29);

  const settings = resolveSettings({ targetMargin: 0.35, minMargin: 0.2 });
  const tumbler = { cost: 4.99, shippingFirst: 12.35, shippingAdditional: 6.1 };
  const balanced = market.recommend(tumbler, settings, summary, "balanced");
  assert.ok(balanced.ok);
  assert.ok(balanced.price >= balanced.floorPrice);
  assert.equal(String(balanced.price).endsWith(".95"), true);
  assert.equal(balanced.belowMinimum, false);
  assert.equal(market.recommend(tumbler, settings, summary, "margin").price, balanced.targetPrice);
  assert.equal(market.recommend(tumbler, settings, { count: 1 }, "market").basis.startsWith("Target margin"), true);

  // A market far below cost: the recommendation holds the minimum-margin floor and says why.
  const cheap = market.recommend({ cost: 12.68, shippingFirst: 17.2, shippingAdditional: 13.94 }, settings, { count: 5, low: 18, median: 22, high: 25, min: 15, max: 28 }, "market");
  assert.equal(cheap.price, cheap.floorPrice);
  assert.equal(cheap.belowMinimum, false);
  assert.match(cheap.flags.join(" "), /minimum margin/);
  assert.match(market.parseMarketJson('```json\n{"comps":[{"price":10}],"notes":"x"}\n```').notes, /x/);
});

test("fulfillment routing: Studio products never go to PrintKK; unknown Studio SKUs are held", () => {
  const products = [
    { code: "ICP-000002", supplier_id: "yoycol", fulfillment: "print_on_demand", variantGids: ["gid://shopify/ProductVariant/1"] },
    { code: "ICP-000009", supplier_id: "in-house", fulfillment: "in_house", variantGids: [] },
    { code: "ICP-000010", supplier_id: "yoycol", fulfillment: "local_delivery", variantGids: [] }
  ];
  const routed = fulfillment.routeOrder([
    { variantId: "gid://shopify/ProductVariant/1", sku: "x" },
    { sku: "ICP000009-WHITE-U" },
    { sku: "ICP000010-WHITE-M" },
    { sku: "ICP000099-WHITE-U" },
    { sku: "PKK-123" },
    { sku: "ICP000002-WHITE-U", fulfillmentService: "PrintKK" }
  ], products, { shippingMethod: "Local delivery" });
  assert.deepEqual(routed.map((r) => r.route), ["yoycol", "in_house", "local_delivery", "unmapped", "unmapped", "yoycol"]);
  assert.equal(routed[0].ok, true);
  assert.match(routed[0].detail, /Never sent to PrintKK/);
  assert.match(routed[3].detail, /hold for manual review/);
  assert.equal(routed[5].ok, false);
  assert.match(routed[5].detail, /must not go to PrintKK/);

  const plan = fulfillment.shippingPlan(products, { locationId: "gid://shopify/Location/1" });
  assert.deepEqual(plan.input.variantsToAssociate, ["gid://shopify/ProductVariant/1"]);
  const zone = plan.input.locationGroupsToCreate[0].zonesToCreate[0];
  assert.deepEqual(zone.countries, [{ code: "US", includeAllProvinces: true }]);
  assert.equal(zone.methodDefinitionsToCreate[0].rateDefinition.price.amount, 0);
  assert.deepEqual(plan.input.locationGroupsToCreate[0].locationsToAdd, ["gid://shopify/Location/1"]);
});

test("placement profiles, collection identity and batch estimates", () => {
  const bag = { product_code: "2ABDPU01", print_areas: [{ placement: "Surface", printAreaWidth: 2115, printAreaHeight: 2693 }] };
  const [measured] = resolveProfiles(bag);
  assert.equal(measured.status, "verified");
  assert.equal(measured.source, "measured");
  const [plain] = resolveProfiles({ product_code: "X", print_areas: [{ placement: "Surface", printAreaWidth: 1000, printAreaHeight: 500 }] });
  assert.deepEqual([plain.status, plain.wrap, plain.zone.maxWidth], ["unverified", true, 800]);
  const [saved] = resolveProfiles({ product_code: "X", print_areas: [{ placement: "Front", printAreaWidth: 1000, printAreaHeight: 500 }] },
    [{ placement: "Front", zone: { x: 1, y: 2, maxWidth: 30, maxHeight: 40 }, status: "verified", source: "approved_mockup" }]);
  assert.equal(saved.source, "approved_mockup");

  const identity = sanitizeIdentity({ palette: ["#1b3f66", "#f4efe6", "nope", "#8FB9A8"], fonts: { title: "Cinzel", sub: "Comic Sans" }, layouts: ["badge", "script"],
    patterns: [{ patternType: "gingham", params: { background: "#FFFFFF", color: "#8FB9A8" } }, { patternType: "camo" }], wording: [{ title: "Harbor House", subtitle: "Est. 2026" }], initials: "h.h.c" });
  assert.deepEqual(identity.palette, ["#1B3F66", "#F4EFE6", "#8FB9A8"]);
  assert.deepEqual(identity.fonts, { title: "Cinzel", sub: "Raleway" });
  assert.deepEqual(identity.layouts, ["badge"]);
  assert.equal(identity.patterns.length, 1);
  assert.equal(identity.initials, "HHC");
  const concepts = identityConcepts(identity);
  assert.deepEqual(concepts.map((c) => c.kind), ["typography", "pattern", "monogram"]);
  assert.equal(concepts[0].spec.titleFont, "Cinzel");
  assert.throws(() => sanitizeIdentity({ wording: [{ title: "Disney Days" }] }), /trademark/);

  const big = estimateBatch({ batchSize: 500, audiences: ["Moms", "Teachers"], productCount: 10, mix: { typography: 6, pattern: 4, monogram: 2 }, research: true });
  assert.equal(big.listings, 500);
  assert.equal(big.yoycolMinutes, 25);
  assert.ok(big.conceptCalls >= 2 && big.estimatedCost > 0 && big.estimatedCost < 1);
});

test("automation API: placements, duplicates, quality review, market pricing, bulk batches and fulfillment", async (context) => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(url);
    calls.push(`${init.method || "GET"} ${parsed.host}${parsed.pathname}`);
    if (parsed.host === "api.perplexity.ai") {
      const prompt = JSON.parse(init.body).input[0].content;
      if (/retail prices/.test(prompt)) {
        const comps = [24, 27, 29, 31, 34].map((price, i) => ({ title: `Tumbler ${i}`, retailer: "Shop", price, url: `https://shop${i}.example/item` }));
        return Response.json({ output: [{ type: "search_results", results: comps.map((c, i) => ({ id: i, url: c.url, title: c.title })) },
          { type: "message", content: [{ type: "output_text", text: "```json\n" + JSON.stringify({ comps, notes: "Most sell for $27–31." }) + "\n```" }] }], usage: { cost: { total_cost: 0.006 } } });
      }
      const audience = (prompt.match(/gifts for: ([^.]+)\./) || [])[1] || "x";
      const list = [1, 2, 3].map((n) => ({ name: `${audience} Idea ${n}`, kind: "typography", trademarkRisk: "low", typography: { layout: n === 3 ? "varsity" : "editorial", title: `${audience} Club ${n}`, color: "#1B3F66" } }));
      return Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: "```json\n" + JSON.stringify(list) + "\n```" }] }], usage: { cost: { total_cost: 0.004 } } });
    }
    if (parsed.host === "iconic-test.myshopify.com") {
      if (parsed.pathname === "/admin/oauth/access_token") return Response.json({ access_token: "shpat_test", scope: "write_products", expires_in: 86399 });
      const { query } = JSON.parse(init.body);
      if (/shop \{/.test(query)) return Response.json({ data: { shop: { name: "Iconic", myshopifyDomain: "iconic-test.myshopify.com", currencyCode: "USD", plan: { displayName: "Basic" } },
        currentAppInstallation: { app: { title: "Iconic Studio" }, accessScopes: [{ handle: "write_products" }, { handle: "write_files" }] } } });
      throw new Error(`Unexpected Shopify query ${query.slice(0, 60)}`);
    }
    throw new Error(`Unexpected fetch ${url}`);
  };
  const env = {
    STUDIO_PASSWORD_HASH: auth.hashPassword("pw-123456789012"), STUDIO_SESSION_SECRET: crypto.randomBytes(32).toString("base64url"),
    YOYCOL_ACCESS_KEY: "a", YOYCOL_SECRET_KEY: "b", PERPLEXITY_API_KEY: "pplx-test",
    SHOPIFY_STORE_DOMAIN: "iconic-test.myshopify.com", SHOPIFY_ADMIN_CLIENT_ID: "cid", SHOPIFY_ADMIN_CLIENT_SECRET: "csecret",
    STUDIO_DB_MEMORY: "1", STUDIO_DB_INSTANCE: crypto.randomUUID(), STUDIO_FILES_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "studio-a-"))
  };
  const repo = createRepo(await getDatabase(env));
  const products = [];
  for (const [id, code, name, group, sub, w, h] of [[497, "TCTT", "Tumbler 20oz", "Drinkware", "Tumblers", 3432, 1872], [3097, "2ABDPU01", "PU Cosmetic Bag", "Accessories", "Bags & totes", 2115, 2693], [301, "PLSP", "Couch Pillowcase", "Home & living", "Pillows & cushions", 3642, 3642]]) {
    const placement = code === "2ABDPU01" ? "Surface" : code === "TCTT" ? "Body" : "Front";
    const p = await repo.upsertSupplierProduct("yoycol", { id, spuCode: code, name, group, subcategory: sub, placements: [{ placement, label: placement, printAreaWidth: w, printAreaHeight: h, printAreaLeft: 0, printAreaTop: 0 }] });
    await repo.upsertVariants(p.id, [{ id: id * 10, skuCode: `SKU-${id}`, color: "White", size: "U", price: 5, currency: "USD" }]);
    await repo.recordShippingCosts((await repo.listVariantsWithCosts(p.id))[0].id, { region: "US", level: "Standard Shipping", first: 9, additional: 4 });
    products.push(p);
  }
  await repo.setSetting("salesprice_verified", true);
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
  const [tumbler, bag, pillow] = products;

  // ---- Placement library ----
  const list = await call("/placements");
  assert.equal(list.summary.products, 3);
  assert.equal(list.summary.needsReview, 2); // the cosmetic bag's wrap area is pre-measured
  assert.equal((await call(`/products/${bag.id}`)).product.placementProfiles[0].source, "measured");
  const zone = { x: 1821, y: 1821, maxWidth: 2900, maxHeight: 2900 };
  assert.equal((await call(`/placements/${pillow.id}/Front`, "PUT", { zone, status: "verified" })).status, 400);
  const verified = await call(`/placements/${pillow.id}/Front`, "PUT", { zone, status: "verified", checkedMockup: true, source: "approved_mockup" });
  assert.equal(verified.profiles[0].status, "verified");
  assert.equal((await call(`/placements/${pillow.id}/Nope`, "PUT", { zone })).status, 404);

  // ---- Design library: permanent, de-duplicated, searchable ----
  const hash = "a".repeat(64);
  const asset = await repo.createAsset({ kind: "typography", storage: "local", key: "studio/t.png", url: "/api/studio/files/studio/t.png", width: 4000, height: 4000, hasAlpha: true });
  const first = await call("/designs", "POST", { name: "Harbor House", kind: "typography", assetId: asset.id, contentHash: hash, visualHash: "f0f0f0f0f0f0f0f0", tags: ["Coastal", "coastal", "Gift"],
    spec: { layout: "editorial", title: "Harbor Hous", subtitle: "Est. 2026", color: "#1B3F66", accent: "#8FB9A8" } });
  assert.equal(first.status, 201);
  assert.deepEqual(first.design.tags, ["coastal", "gift"]);
  const again = await call("/designs", "POST", { name: "Copy", kind: "typography", assetId: asset.id, contentHash: hash });
  assert.equal(again.status, 409);
  assert.match(again.error, /already in your library/);
  const dupes = await call("/designs/duplicates", "POST", { contentHashes: [hash, "zz"], visualHashes: ["f0f0f0f0f0f0f0f1"] });
  assert.equal(dupes.exact.length, 1);
  assert.equal(dupes.similar[0].distance, 1);
  assert.equal((await call("/designs?q=harbor%20gift")).designs.length, 1);
  assert.equal((await call("/designs?q=Hous%202026")).designs.length, 1); // searches the wording too
  assert.equal((await call("/designs?tag=gift")).designs.length, 1);
  assert.equal((await call("/designs?q=harbor%20mug")).designs.length, 0);

  // ---- Quality review ----
  const custom = await repo.createCustomized({ name: "Harbor House Pillow", supplierProductId: pillow.id, designId: first.design.id,
    placements: [{ placement: "Front", label: "Front", mode: "artwork", designId: first.design.id, transform: { x: 1821, y: 1821, scale: 0.7, rotation: 0 } }] });
  const review = (await call(`/customized/${custom.id}/quality-review`, "POST", {})).review;
  const byId = (id) => review.checks.filter((c) => c.id === id);
  assert.equal(byId("placement")[0].status, "pass");
  assert.equal(byId("cropping")[0].status, "pass");
  assert.equal(byId("resolution")[0].status, "pass");
  assert.equal(byId("contrast")[0].status, "pass");
  assert.match(byId("spelling")[0].detail, /Hous/);
  assert.equal(byId("ip")[0].status, "pass");
  assert.equal(review.status, "warn");
  // Oversized artwork that runs off the print area fails.
  await repo.updateCustomized(custom.id, { placements: [{ placement: "Front", mode: "artwork", designId: first.design.id, transform: { x: 500, y: 1821, scale: 2.5, rotation: 0 } }] });
  const bad = (await call(`/customized/${custom.id}/quality-review`, "POST", {})).review;
  assert.equal(bad.status, "fail");
  assert.ok(bad.checks.some((c) => c.id === "cropping" && c.status === "fail"));
  assert.ok(bad.checks.some((c) => c.id === "resolution" && c.status === "fail"));
  assert.equal((await call("/quality?status=fail")).products.length, 1);
  await call("/quality/allow-words", "POST", { words: ["Hous"] });
  await repo.updateCustomized(custom.id, { placements: [{ placement: "Front", mode: "artwork", designId: first.design.id, transform: { x: 1821, y: 1821, scale: 0.7, rotation: 0 } }] });
  assert.equal((await call(`/customized/${custom.id}/quality-review`, "POST", {})).review.checks.find((c) => c.id === "spelling").status, "pass");

  // ---- Market pricing (paid research needs confirmation; recommendation keeps the margin floor) ----
  assert.equal((await call(`/market/${tumbler.id}`, "POST", {})).status, 400);
  assert.equal(calls.filter((c) => c.includes("perplexity")).length, 0);
  const researched = await call(`/market/${tumbler.id}`, "POST", { confirm: true });
  assert.equal(researched.comps.summary.count, 5);
  assert.equal(researched.verifiedAgainstSources, true);
  const tumblerCustom = await repo.createCustomized({ name: "Gingham Tumbler", supplierProductId: tumbler.id,
    placements: [{ placement: "Body", mode: "pattern", designId: null }] });
  const rec = await call(`/customized/${tumblerCustom.id}/market-price?strategy=balanced`);
  assert.equal(rec.rows[0].ok, true);
  assert.ok(rec.rows[0].price >= rec.rows[0].floorPrice);
  assert.equal(rec.rows[0].market.median, 29);
  const applied = await call(`/customized/${tumblerCustom.id}/market-price`, "POST", { strategy: "market" });
  assert.equal(applied.pricing.rows[0].price, applied.rows[0].price);
  assert.equal((await call("/pricing/strategy", "PUT", { strategy: "nope" })).status, 400);
  assert.equal((await call("/pricing/strategy", "PUT", { strategy: "market" })).strategy, "market");

  // ---- Bulk Merchandise Builder ----
  const options = await call("/workflow/categories");
  assert.ok(options.audiences.includes("Teachers"));
  assert.deepEqual(options.batchSizes, [5, 10, 25, 50, 100, 500]);
  const estimate = await call("/workflows/estimate", "POST", { batchSize: 10, audiences: ["Teachers", "Nurses & healthcare"], supplierProductIds: products.map((p) => p.id), mix: { typography: 3, pattern: 0, monogram: 0 } });
  assert.equal(estimate.estimate.listings, 10);
  const { run } = await call("/workflows", "POST", { audiences: ["Teachers", "Nurses & healthcare"], families: ["drinkware", "home", "bags"], batchSize: 10,
    styles: { layouts: ["editorial"], patternTypes: [], monogram: false }, supplierProductIds: products.map((p) => p.id), mix: { typography: 3, pattern: 0, monogram: 0 } });
  assert.equal(run.options.assignment, "batch");
  assert.match(run.topic, /Gifts for Teachers/);
  assert.equal((await call(`/workflows/${run.id}/concepts`, "POST", { audience: "Teachers" })).status, 400);
  const t = await call(`/workflows/${run.id}/concepts`, "POST", { confirm: true, audience: "Teachers" });
  assert.equal(t.added, 2); // the varsity concept wasn't a selected style
  assert.match(t.rejected[0].reason, /wasn't selected/);
  const n = await call(`/workflows/${run.id}/concepts`, "POST", { confirm: true, audience: "Nurses & healthcare" });
  assert.equal(n.run.concepts.length, 4);
  assert.ok(n.run.concepts.every((c) => c.audience));
  const imported = await call(`/workflows/${run.id}/concepts/import`, "POST", { designIds: [first.design.id, first.design.id] });
  assert.equal(imported.added, 1);
  assert.equal(imported.run.concepts.find((c) => c.source === "library").designId, first.design.id);
  const plan = await call(`/workflows/${run.id}/plan`, "POST", {});
  assert.equal(plan.items.length, 10);
  assert.equal(plan.target, 10);
  const perConcept = plan.items.reduce((m, i) => m.set(i.concept_key, (m.get(i.concept_key) || 0) + 1), new Map());
  assert.ok(Math.max(...perConcept.values()) - Math.min(...perConcept.values()) <= 1); // spread evenly
  assert.equal(new Set(plan.items.map((i) => `${i.concept_key}|${i.supplier_product_id}`)).size, 10); // no duplicate listings
  assert.equal((await call(`/workflows/${run.id}/plan`, "POST", {})).created, 0);

  // ---- Shipping & fulfillment ----
  await repo.saveShopifyMappings(tumblerCustom.id, "gid://shopify/Product/9", [{ gid: "gid://shopify/ProductVariant/91", supplierVariantId: null }], "print_on_demand");
  const routes = await call("/fulfillment/routes");
  assert.equal(routes.products[0].route, "yoycol");
  await call("/fulfillment/local-delivery", "PUT", { enabled: true, zips: "12345, 1234, 12346", fee: 5 });
  const sim = await call("/fulfillment/simulate", "POST", { lines: [{ variantId: "gid://shopify/ProductVariant/91" }, { sku: "PKK-1" }], shippingMethod: "Local delivery", zip: "99999" });
  assert.equal(sim.lines[0].route, "yoycol");
  assert.equal(sim.localDeliveryAllowed, false);
  const audit = await call("/fulfillment/audit");
  assert.deepEqual(audit.scopes.missing, ["read_shipping", "read_inventory", "read_locations", "read_publications"]);
  const apply = await call("/fulfillment/shipping-plan", "POST", { confirm: true, locationId: "gid://shopify/Location/1" });
  assert.equal(apply.status, 403);
  assert.match(apply.error, /read_shipping and write_shipping/);
  assert.equal((await call("/fulfillment/shipping-plan?locationId=gid://shopify/Location/1")).plan.input.variantsToAssociate[0], "gid://shopify/ProductVariant/91");

  assert.equal(calls.some((c) => /deliveryProfileCreate|orders/.test(c)), false);
  assert.equal(calls.filter((c) => c.includes("perplexity")).length, 3);
});

test("tagging drafts writes only the route metafield", async () => {
  const sent = [];
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith("/admin/oauth/access_token")) return Response.json({ access_token: "shpat_x", expires_in: 86399 });
    sent.push(JSON.parse(init.body));
    const metafields = sent.at(-1).variables.metafields;
    return Response.json({ data: { metafieldsSet: { metafields: metafields.map((m) => ({ owner: { id: m.ownerId }, value: m.value })), userErrors: [] } } });
  };
  const env = { SHOPIFY_STORE_DOMAIN: "tag-test.myshopify.com", SHOPIFY_ADMIN_CLIENT_ID: "c", SHOPIFY_ADMIN_CLIENT_SECRET: "s" };
  const tagged = await fulfillment.tagDrafts(env, fetchImpl, [
    { code: "ICP-000002", supplier_id: "yoycol", fulfillment: "print_on_demand", productGid: "gid://shopify/Product/1" },
    { code: "ICP-000009", supplier_id: "in-house", fulfillment: "in_house", productGid: "gid://shopify/Product/2" },
    { code: "ICP-000010", supplier_id: "yoycol", fulfillment: "print_on_demand", productGid: null }
  ]);
  assert.deepEqual(tagged, [{ code: "ICP-000002", route: "yoycol" }, { code: "ICP-000009", route: "in_house" }]);
  assert.equal(sent.length, 1);
  assert.match(sent[0].query, /metafieldsSet/);
  assert.doesNotMatch(sent[0].query, /productSet|productUpdate|status/);
  assert.deepEqual(sent[0].variables.metafields[0], { ownerId: "gid://shopify/Product/1", namespace: "iconic_studio", key: "fulfillment_route", type: "single_line_text_field", value: "yoycol" });
});

test("market pricing rounds to the nearest ending and ignores digital downloads", () => {
  assert.equal(market.nearestEnding(39.99, 0.95, 14.95), 39.95);
  assert.equal(market.nearestEnding(22.4, 0.95, 14.95), 21.95);
  assert.equal(market.nearestEnding(22.6, 0.95, 14.95), 22.95);
  assert.equal(market.nearestEnding(15.1, 0.95, 15.5), 15.95); // never below the floor
  const { summary, comps } = market.summarize([
    { title: "Custom Makeup Bag PNG", price: 4.9, url: "https://e.example/1", notes: "digital download" },
    { title: "Bag A", price: 29, url: "https://e.example/2" }, { title: "Bag B", price: 31, url: "https://e.example/3" }, { title: "Bag C", price: 33, url: "https://e.example/4" }
  ]);
  assert.equal(comps.length, 3);
  assert.equal(summary.median, 31);
});

test("market comparison uses the delivered price (item + shipping) and reports channels", () => {
  const { summary, comps } = market.summarize([
    { title: "A", channel: "etsy", price: 20, shipping: 6, url: "https://a.example/1" },
    { title: "B", channel: "amazon", price: 24, shipping: 0, url: "https://b.example/1" },
    { title: "C", channel: "Boutique", price: 30, shipping: null, url: "https://c.example/1" },
    { title: "D", channel: "mall", price: 28, shipping: "4.5", url: "https://d.example/1" }
  ]);
  assert.deepEqual(comps.map((c) => c.delivered), [26, 24, 30, 32.5]);
  assert.equal(comps[3].channel, null);
  assert.equal(summary.basis, "delivered price (item + shipping)");
  assert.equal(summary.withShipping, 3);
  assert.equal(summary.median, 28);
  assert.deepEqual(Object.keys(summary.channels).sort(), ["amazon", "boutique", "etsy"]);
});

test("market guard: production platforms excluded; unlike-for-like markets ignored", () => {
  const { comps } = market.summarize([
    { title: "PU Cosmetic Bag", retailer: "Yoycol", price: 8.89, url: "https://www.yoycol.com/x" },
    { title: "Custom bag", retailer: "InterestPrint", price: 11.99, url: "https://www.interestprint.com/x" },
    { title: "Etsy bag", retailer: "Shop", price: 29, url: "https://www.etsy.com/listing/1" }
  ]);
  assert.deepEqual(comps.map((c) => c.price), [29]);
  const settings = resolveSettings({ targetMargin: 0.35, minMargin: 0.2 });
  const tote = { cost: 12.68, shippingFirst: 17.2, shippingAdditional: 13.94 };
  const designer = market.recommend(tote, settings, { count: 5, low: 189, median: 196, high: 197.5, min: 182, max: 199 }, "balanced");
  assert.equal(designer.price, designer.targetPrice);
  assert.match(designer.flags.join(" "), /like-for-like/);
  const thin = market.recommend(tote, settings, { count: 4, low: 20, median: 22, high: 26 }, "market");
  assert.equal(thin.price, thin.targetPrice);
  assert.match(thin.basis, /at least 5/);
});
