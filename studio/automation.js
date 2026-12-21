"use strict";

// API routes for the automation tools: placement library, quality review, market pricing,
// collection identity and shipping & fulfillment. Paid calls (Perplexity) require confirm:true;
// Shopify shipping changes require confirm:true and the shipping scopes. Nothing publishes or orders.

const { handlePlacementApi } = require("./placements");
const { reviewCustomized } = require("./quality");
const market = require("./market");
const fulfillment = require("./fulfillment");
const locations = require("./fulfillment-locations");
const localDeliveryRules = require("./local-delivery");
const storePolicies = require("./policies");
const launch = require("./launch");
const shopifyAdmin = require("./shopify-admin");
const { pricingContext } = require("./commerce");
const { identityConcepts, sanitizeIdentity } = require("./identity");
const { resolveSettings } = require("./pricing");

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const fail = (status, message) => Object.assign(new Error(message), { status });

// Studio products that have Shopify drafts, with their variant mappings.
async function studioShopifyProducts(db) {
  return db.query(
    `SELECT cp.id, cp.code, cp.name, cp.fulfillment, p.supplier_id, (SELECT kind FROM suppliers s WHERE s.id = p.supplier_id) AS supplier_kind,
            (SELECT shopify_product_gid FROM shopify_mappings sm WHERE sm.customized_product_id = cp.id AND sm.shopify_product_gid IS NOT NULL LIMIT 1) AS "productGid",
            COALESCE((SELECT array_agg(sm.shopify_variant_gid) FROM shopify_mappings sm WHERE sm.customized_product_id = cp.id AND sm.shopify_variant_gid IS NOT NULL), '{}') AS "variantGids"
     FROM customized_products cp JOIN supplier_products p ON p.id = cp.supplier_product_id
     WHERE cp.status <> 'archived' AND EXISTS (SELECT 1 FROM shopify_mappings sm WHERE sm.customized_product_id = cp.id)
     ORDER BY cp.code`, []);
}

async function marketRecommendation(env, fetchImpl, repo, db, customized, strategy) {
  const context = await pricingContext(env, fetchImpl, repo, customized);
  const stored = await market.createMarketRepo(db).latest(customized.supplier_product_id);
  // Re-apply the current filters to stored research (free; no new Perplexity call).
  const comps = stored ? { ...stored, ...market.summarize(stored.comps || []) } : null;
  const rows = context.rows.map((row) => {
    if (!row.cost || !row.shipping) return { sku: row.sku, size: row.size, color: row.color, ok: false, reason: row.suggestionError || "Missing cost or shipping quote." };
    const rec = market.recommend({ cost: row.cost, shippingFirst: row.shipping.first, shippingAdditional: row.shipping.additional }, context.settings, comps?.summary, strategy);
    return { sku: row.sku, size: row.size, color: row.color, currentPrice: row.price, ...rec };
  });
  return { strategy, comps, settings: context.settings, rows };
}

async function handleAutomationApi({ request, route, url, env, fetchImpl, db, repo, send, readJson, response }) {
  const method = request.method;

  if (await handlePlacementApi({ request, route, db, repo, send, readJson, response })) return true;

  // ---------- quality review ----------
  const qualityMatch = route.match(new RegExp(`^/customized/(${UUID})/quality-review$`));
  if (qualityMatch && method === "POST") {
    const customized = await repo.getCustomized(qualityMatch[1]);
    if (!customized) throw fail(404, "Customized product not found.");
    const allowWords = (await repo.getSetting("spelling_allow_words", [])) || [];
    await send(response, 200, { review: await reviewCustomized({ db, repo }, customized, { allowWords }) });
    return true;
  }
  if (route === "/quality" && method === "GET") {
    const status = url.searchParams.get("status");
    const rows = await db.query(
      `SELECT cp.id, cp.code, cp.name, cp.approval_status, cp.status, cp.quality_review, p.name AS product_name
       FROM customized_products cp JOIN supplier_products p ON p.id = cp.supplier_product_id
       WHERE cp.status <> 'archived' AND ($1::text IS NULL OR cp.quality_review->>'status' = $1)
       ORDER BY cp.updated_at DESC LIMIT 300`, [["pass", "warn", "fail"].includes(status) ? status : null]);
    await send(response, 200, { products: rows });
    return true;
  }
  // Words the owner has confirmed are intended (brand names, invented words) so spelling stops flagging them.
  if (route === "/quality/allow-words" && method === "POST") {
    const body = await readJson(request);
    const current = (await repo.getSetting("spelling_allow_words", [])) || [];
    const add = (Array.isArray(body.words) ? body.words : []).map((w) => String(w).toLowerCase().replace(/[^a-z']/g, "")).filter((w) => w.length >= 2);
    const words = [...new Set([...current, ...add])].slice(0, 2000);
    await repo.setSetting("spelling_allow_words", words);
    await send(response, 200, { words });
    return true;
  }

  // ---------- market pricing ----------
  const marketMatch = route.match(/^\/market\/(\d+)$/);
  if (marketMatch) {
    const product = await repo.getSupplierProduct(Number(marketMatch[1]));
    if (!product) throw fail(404, "Product not found.");
    const mr = market.createMarketRepo(db);
    if (method === "GET") { await send(response, 200, { comps: await mr.latest(product.id), prompt: market.marketPrompt(product) }); return true; }
    if (method === "POST") {
      const body = await readJson(request);
      if (body.confirm !== true) throw fail(400, "Confirm the market research cost (about 1¢) first.");
      const result = await market.researchComps(env, product, fetchImpl);
      const saved = await mr.save(product.id, result);
      await repo.logUsage("perplexity", "market_research", { cost: result.cost, meta: { supplierProductId: product.id, comps: result.summary.count } });
      await send(response, 200, { comps: saved, verifiedAgainstSources: result.verifiedAgainstSources });
      return true;
    }
  }
  const marketPriceMatch = route.match(new RegExp(`^/customized/(${UUID})/market-price$`));
  if (marketPriceMatch) {
    const customized = await repo.getCustomized(marketPriceMatch[1]);
    if (!customized) throw fail(404, "Customized product not found.");
    const stored = await repo.getSetting("pricing_strategy", "balanced");
    if (method === "GET") {
      const strategy = market.STRATEGIES.includes(url.searchParams.get("strategy")) ? url.searchParams.get("strategy") : stored;
      await send(response, 200, await marketRecommendation(env, fetchImpl, repo, db, customized, strategy));
      return true;
    }
    if (method === "POST") {
      const body = await readJson(request);
      const strategy = market.STRATEGIES.includes(body.strategy) ? body.strategy : stored;
      const rec = await marketRecommendation(env, fetchImpl, repo, db, customized, strategy);
      const prices = Object.fromEntries(rec.rows.filter((r) => r.ok).map((r) => [r.sku, r.price]));
      if (!Object.keys(prices).length) throw fail(400, rec.rows[0]?.reason || "No price could be recommended.");
      await repo.savePricing(customized.id, { overrides: customized.pricing?.overrides || {}, prices, strategy });
      const fresh = await pricingContext(env, fetchImpl, repo, await repo.getCustomized(customized.id));
      await repo.saveRetailPrices(customized.id, fresh.rows.filter((r) => r.price !== null).map((r) => ({ supplierVariantId: r.supplierVariantId, price: r.price, targetMargin: fresh.settings.targetMargin })));
      await send(response, 200, { ...rec, pricing: fresh });
      return true;
    }
  }
  if (route === "/pricing/strategy") {
    if (method === "PUT") {
      const body = await readJson(request);
      if (!market.STRATEGIES.includes(body.strategy)) throw fail(400, "Choose balanced, market or margin.");
      await repo.setSetting("pricing_strategy", body.strategy);
    }
    await send(response, 200, { strategy: await repo.getSetting("pricing_strategy", "balanced"), strategies: market.STRATEGIES, defaults: resolveSettings() });
    return true;
  }

  // ---------- collection identity ----------
  const identityMatch = route.match(new RegExp(`^/collections/(${UUID})/identity-concepts$`));
  if (identityMatch && method === "POST") {
    const collection = await repo.getCollection(identityMatch[1]);
    if (!collection) throw fail(404, "Collection not found.");
    const body = await readJson(request);
    const identity = body.identity ? sanitizeIdentity(body.identity) : sanitizeIdentity(collection.identity || {});
    await send(response, 200, { identity, concepts: identityConcepts(identity, { maxTypography: Math.min(24, Number(body.maxTypography) || 8) }) });
    return true;
  }

  // ---------- shipping & fulfillment ----------
  if (route === "/fulfillment/routes" && method === "GET") {
    const products = await studioShopifyProducts(db);
    await send(response, 200, {
      routes: fulfillment.ROUTES,
      products: products.map((p) => ({ ...p, route: fulfillment.routeFor(p) })),
      localDelivery: { ...localDeliveryRules.normalize(await repo.getSetting(localDeliveryRules.SETTING, null)), stored: Boolean(await repo.getSetting(localDeliveryRules.SETTING, null)) }
    });
    return true;
  }
  const routeMatch = route.match(new RegExp(`^/customized/(${UUID})/fulfillment$`));
  if (routeMatch && method === "PUT") {
    const body = await readJson(request);
    if (!["print_on_demand", "in_house", "local_delivery", "wholesale"].includes(body.fulfillment)) throw fail(400, "Choose a fulfillment method.");
    const updated = await repo.updateCustomized(routeMatch[1], { fulfillment: body.fulfillment });
    await db.query("UPDATE shopify_mappings SET fulfillment = $2 WHERE customized_product_id = $1", [routeMatch[1], body.fulfillment]);
    await send(response, 200, { product: updated, route: fulfillment.routeFor(updated), note: "Update the Shopify draft to refresh its fulfillment route." });
    return true;
  }
  if (route === "/fulfillment/local-delivery" && method === "PUT") {
    // The Studio's mirror of Shopify's local delivery settings (Shopify itself is never changed).
    const value = localDeliveryRules.sanitize(await readJson(request));
    await repo.setSetting(localDeliveryRules.SETTING, value);
    await send(response, 200, { localDelivery: value });
    return true;
  }
  if (route === "/fulfillment/simulate" && method === "POST") {
    const body = await readJson(request);
    const lines = (Array.isArray(body.lines) ? body.lines : []).slice(0, 50).map((l) => ({
      sku: String(l.sku || "").slice(0, 80), variantId: l.variantId ? String(l.variantId) : null, quantity: Math.max(1, Math.min(99, Number(l.quantity) || 1)),
      fulfillmentService: l.fulfillmentService ? String(l.fulfillmentService).slice(0, 80) : null
    }));
    if (!lines.length) throw fail(400, "Add at least one order line.");
    const config = localDeliveryRules.normalize(await repo.getSetting(localDeliveryRules.SETTING, null));
    const shippingMethod = String(body.shippingMethod || "");
    const routed = fulfillment.routeOrder(lines, await studioShopifyProducts(db), { shippingMethod });
    const wantsLocal = /local/i.test(shippingMethod);
    const localDelivery = localDeliveryRules.evaluate(config, {
      lines: routed, zip: String(body.zip || "").trim(), state: String(body.state || "").slice(0, 2),
      distanceMiles: body.distanceMiles === undefined || body.distanceMiles === "" ? null : Number(body.distanceMiles),
      subtotal: body.subtotal === undefined || body.subtotal === "" ? null : Number(body.subtotal)
    });
    const localOk = !wantsLocal || localDelivery.eligible;
    await send(response, 200, { lines: routed, localDelivery, localDeliveryAllowed: localOk, warnings: localOk ? [] : localDelivery.reasons });
    return true;
  }
  if (route === "/fulfillment/tag-drafts" && method === "POST") {
    const body = await readJson(request);
    if (body.confirm !== true) throw fail(400, "Confirm tagging your Shopify drafts with their fulfillment route.");
    const tagged = await fulfillment.tagDrafts(env, fetchImpl, await studioShopifyProducts(db));
    await repo.logApproval("shopify_metafields", "fulfillment_route", "tag_drafts", "approved", null, { count: tagged.length });
    await send(response, 200, { tagged });
    return true;
  }
  if (route === "/fulfillment/audit" && method === "GET") {
    await send(response, 200, await fulfillment.audit(env, fetchImpl, (await studioShopifyProducts(db)).map((p) => ({ ...p }))));
    return true;
  }
  if (route === "/fulfillment/shipping-plan") {
    const products = await studioShopifyProducts(db);
    // Ships from the configured Yoycol location unless another is chosen.
    const yoycolLocation = (await locations.getConfig(repo)).routes.yoycol?.locationId || null;
    if (method === "GET") {
      await send(response, 200, { plan: fulfillment.shippingPlan(products, { locationId: url.searchParams.get("locationId") || yoycolLocation }) });
      return true;
    }
    if (method === "POST") {
      const body = await readJson(request);
      if (body.confirm !== true) throw fail(400, "Confirm creating the Shopify shipping profile.");
      const plan = fulfillment.shippingPlan(products, { locationId: body.locationId ? String(body.locationId) : yoycolLocation });
      const profile = await fulfillment.applyShippingPlan(env, fetchImpl, plan);
      // New Yoycol products are put in this profile automatically from now on.
      await locations.setRouteProfile(repo, "yoycol", profile);
      await repo.logApproval("shopify_shipping", profile.id, "create_delivery_profile", "approved", null, { variants: plan.variants });
      await send(response, 201, { profile, plan });
      return true;
    }
  }

  // ---- Store policies: each one draft → approved → sent. Nothing is sent without approval and confirm. ----
  if (route === "/policies" && method === "GET") {
    await send(response, 200, await storePolicies.overview(env, fetchImpl, repo));
    return true;
  }
  if (route === "/policies/details" && method === "PUT") {
    await send(response, 200, { details: await storePolicies.saveDetails(repo, await readJson(request)) });
    return true;
  }
  const policyDraft = route.match(/^\/policies\/drafts\/([A-Z_]+)$/);
  if (policyDraft && method === "PUT") {
    const body = await readJson(request);
    await send(response, 200, { draft: await storePolicies.saveDraft(repo, policyDraft[1], body.body) });
    return true;
  }
  if (policyDraft && method === "DELETE") {
    await storePolicies.resetDraft(repo, policyDraft[1]);
    await send(response, 200, { reset: true });
    return true;
  }
  if (route === "/policies/approve" && method === "POST") {
    const body = await readJson(request);
    await send(response, 200, { policy: await storePolicies.setApproval(repo, String(body.type || ""), body.approved === true) });
    return true;
  }
  if (route === "/policies/apply" && method === "POST") {
    const body = await readJson(request);
    await send(response, 200, { policy: await storePolicies.applyPolicy(env, fetchImpl, repo, { type: String(body.type || ""), confirm: body.confirm }) });
    return true;
  }

  // ---- Launch readiness: completed / pending / deferred / blocked, with links to Shopify settings ----
  if (route === "/launch" && method === "GET") {
    const products = await studioShopifyProducts(db).catch(() => []);
    const catalog = await launch.catalogCounts(db).catch((error) => { console.warn(`Launch catalog counts unavailable: ${error.message}`); return null; });
    await send(response, 200, await launch.readiness(env, fetchImpl, repo, { studioProducts: products, catalog }));
    return true;
  }
  // ---- Storefront public purchasing switch (private preview until you open it) ----
  if (route === "/storefront" && method === "GET") {
    await send(response, 200, { storefront: await require("./storefront-access").settings(repo), admin: launch.adminBase(env.SHOPIFY_STORE_DOMAIN) });
    return true;
  }
  if (route === "/storefront" && method === "PUT") {
    const body = await readJson(request);
    await send(response, 200, { storefront: await require("./storefront-access").setPublic(repo, body.public, body.confirm, body.catalogPublic) });
    return true;
  }
  const launchTask = route.match(/^\/launch\/tasks\/([a-z0-9_-]+)$/);
  if (launchTask && method === "PUT") {
    const body = await readJson(request);
    await send(response, 200, { manual: await launch.setManual(repo, launchTask[1], body.status ?? null) });
    return true;
  }

  // ---- Shopify collections: list and rename (title only; the handle and storefront URL stay the same) ----
  if (route === "/shopify/collections" && method === "GET") {
    await send(response, 200, { collections: await shopifyAdmin.listCollections(env, fetchImpl) });
    return true;
  }
  const shopifyCollection = route.match(/^\/shopify\/collections\/(\d+)$/);
  if (shopifyCollection && method === "PUT") {
    const body = await readJson(request);
    const collection = await shopifyAdmin.renameCollection(env, fetchImpl, `gid://shopify/Collection/${shopifyCollection[1]}`, body.title);
    await repo.logApproval("shopify_collection", collection.id, "rename_collection", "approved", null, { title: collection.title });
    await send(response, 200, { collection });
    return true;
  }

  // ---- Fulfillment locations: which Shopify location / shipping profile each provider uses ----
  if (route === "/fulfillment/locations") {
    if (method === "GET") {
      const options = await locations.shopifyOptions(env, fetchImpl).catch((error) => ({ error: error.message, locations: [], profiles: [] }));
      await send(response, 200, { config: await locations.getConfig(repo), labels: locations.ROUTE_LABELS, ...options });
      return true;
    }
    if (method === "PUT") {
      const config = await locations.saveConfig(env, fetchImpl, repo, await readJson(request));
      await repo.logApproval("fulfillment_locations", "config", "save_locations", "approved", null, config);
      await send(response, 200, { config });
      return true;
    }
  }

  // ---- Inventory location assignment: preview (GET) and approve all at once (POST) ----
  if (route === "/fulfillment/inventory-plan") {
    const products = await studioShopifyProducts(db);
    const check = await shopifyAdmin.connectionCheck(env, fetchImpl);
    const missingPermissions = ["write_inventory", "read_locations", "write_shipping"].filter((scope) => !shopifyAdmin.hasScope(check.grantedScopes, scope));
    if (method === "GET") {
      await send(response, 200, { ...(await locations.inventoryPlan(env, fetchImpl, repo, products)), missingPermissions });
      return true;
    }
    if (method === "POST") {
      const body = await readJson(request);
      if (body.confirm !== true) throw fail(400, "Confirm the inventory location changes.");
      if (missingPermissions.length) throw fail(403, `The Shopify app needs ${missingPermissions.join(", ")} before the Studio can move inventory.`);
      const { results, plan } = await locations.applyInventoryPlan(env, fetchImpl, repo, products, String(body.hash || ""));
      await repo.logApproval("shopify_inventory", "bulk", "reassign_inventory_locations", "approved", null, { hash: plan.hash, products: results.length, changes: plan.changes });
      await send(response, 200, { results });
      return true;
    }
  }

  return false;
}

module.exports = { handleAutomationApi, studioShopifyProducts };
