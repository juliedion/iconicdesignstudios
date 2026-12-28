"use strict";

// Pricing, cost verification, listing generation and Shopify DRAFT creation.

const pricing = require("./pricing");
const { buildListing, flagMockup } = require("./listing");
const shopify = require("./shopify-admin");
const { diagnostics } = require("./shopify-diagnostics");
// Required lazily: fulfillment-locations depends on fulfillment, which loads alongside this module.
const assignNewDraft = (...args) => require("./fulfillment-locations").assignNewDraft(...args);
const { routeFor } = require("./fulfillment");
const { createYoycolClient, readCredentials } = require("./yoycol");
const productLibrary = require("./product-library");

// Library products (anything not from Yoycol's API) use the shipping estimate saved on the product.
function libraryShipping(product, variants) {
  const d = product.details || {};
  const ship = d.inventoryMode === "digital" ? { amount: 0, status: "confirmed" } : d.costs?.customerShipping || null;
  const entry = ship
    ? { first: ship.amount, additional: ship.amount, level: ship.status === "confirmed" ? "Your shipping cost" : "Estimated shipping", estimated: ship.status !== "confirmed" }
    : { first: null, additional: null, level: null, error: "Add an estimated customer shipping cost to this product in the Product Library." };
  return new Map(variants.map((v) => [v.size || "_", entry]));
}

class CommerceError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const SETTING_KEYS = Object.keys(pricing.DEFAULTS);

function cleanSettings(input) {
  const out = {};
  for (const key of SETTING_KEYS) {
    if (input?.[key] === undefined || input[key] === null || input[key] === "") continue;
    if (typeof pricing.DEFAULTS[key] === "string") out[key] = String(input[key]).slice(0, 60);
    else if (Number.isFinite(Number(input[key]))) out[key] = Number(input[key]);
  }
  for (const key of ["targetMargin", "minMargin", "paymentPct", "returnPct", "promoPct", "costBufferPct"]) {
    if (key in out && (out[key] < 0 || out[key] > 0.95)) throw new CommerceError(400, `${key} must be between 0% and 95%.`);
  }
  return out;
}

function categoryKeys(product) {
  return [`${product.category_group} › ${product.subcategory}`, product.category_group].filter(Boolean);
}

// Cost trust policy:
//  - a cost is verified if the owner explicitly verified that exact supplier price, OR
//  - salesPrice is trusted globally AND the supplier price hasn't changed since it was first seen.
//  A price change (new amount vs. the previous supplier price) is NOT trusted until re-confirmed.
async function costStatusMap(repo, supplierProductId) {
  const trusted = (await repo.getSetting("salesprice_verified", false)) === true;
  const rows = await repo.supplierCostHistory(supplierProductId);
  const byVariant = new Map();
  for (const row of rows) {
    if (!byVariant.has(row.supplier_variant_id)) byVariant.set(row.supplier_variant_id, []);
    byVariant.get(row.supplier_variant_id).push(row);
  }
  const status = new Map();
  for (const [variantId, history] of byVariant) {
    const [latest, previous] = history;
    const changed = previous && Number(previous.amount) !== Number(latest.amount)
      ? { from: Number(previous.amount), to: Number(latest.amount), at: latest.recorded_at }
      : null;
    const verified = Boolean(latest.verified) || (trusted && !changed);
    status.set(String(variantId), {
      verified,
      how: latest.verified ? "confirmed by you" : verified ? "trusted salesPrice (no price change)" : changed ? "supplier price changed: re-confirm" : "not verified",
      priceChange: changed && !latest.verified ? changed : null,
      amount: Number(latest.amount)
    });
  }
  return { trusted, status };
}

async function settingsFor(repo, product, customized) {
  const global = await repo.getSetting("pricing_defaults", {});
  const categories = await repo.getSetting("pricing_category_margins", {});
  const categoryKey = categoryKeys(product).find((key) => Number.isFinite(Number(categories?.[key])));
  const categoryLayer = categoryKey ? { targetMargin: Number(categories[categoryKey]) } : null;
  const productLayer = customized?.pricing?.overrides || null;
  return {
    settings: pricing.resolveSettings(global, categoryLayer, productLayer),
    source: { global, category: categoryKey ? { key: categoryKey, targetMargin: Number(categories[categoryKey]) } : null, product: productLayer }
  };
}

// Shipping quotes per distinct size (weight differs by size, rarely by color), cached 7 days.
async function shippingFor(env, fetchImpl, repo, variants, settings) {
  const bySize = new Map();
  let client = null;
  for (const variant of variants) {
    const sizeKey = variant.size || "_";
    if (bySize.has(sizeKey)) continue;
    const cached = await repo.shippingCostsFresh(variant.id, settings.shippingRegion, settings.shippingLevel);
    const first = cached.find((row) => row.cost_type === "shipping_first");
    const additional = cached.find((row) => row.cost_type === "shipping_additional");
    if (first && additional) {
      bySize.set(sizeKey, { first: Number(first.amount), additional: Number(additional.amount), level: settings.shippingLevel, cached: true });
      continue;
    }
    if (!client) {
      const credentials = readCredentials(env);
      if (!credentials) throw new CommerceError(503, "Yoycol API keys are not configured.");
      client = createYoycolClient({ ...credentials, fetchImpl });
    }
    const quotes = await client.getShippingQuotes(variant.sku);
    const region = (quotes || []).find((r) => r.regionCode === settings.shippingRegion || r.regionName === settings.shippingRegion)
      || (quotes || []).find((r) => r.primaryRegion);
    const priced = (region?.levels || []).filter((level) => Number.isFinite(Number(level.firstPrice)));
    const level = priced.find((l) => l.levelName === settings.shippingLevel) || priced.slice().sort((a, b) => a.firstPrice - b.firstPrice)[0];
    if (!level) { bySize.set(sizeKey, { first: null, additional: null, level: null, error: "No shipping quote for this region." }); continue; }
    await repo.recordShippingCosts(variant.id, { region: settings.shippingRegion, level: level.levelName, first: level.firstPrice, additional: level.additionalPrice });
    bySize.set(sizeKey, { first: Number(level.firstPrice), additional: Number(level.additionalPrice), level: level.levelName, fallback: level.levelName !== settings.shippingLevel });
  }
  return bySize;
}

async function pricingContext(env, fetchImpl, repo, customized) {
  const product = await repo.getSupplierProduct(customized.supplier_product_id);
  const { settings, source } = await settingsFor(repo, product, customized);
  const { trusted: salesPriceVerified, status: costStatus } = await costStatusMap(repo, product.id);
  const variants = productLibrary.filterVariants((await repo.listVariantsWithCosts(product.id)).filter((variant) => variant.available !== false), customized.variant_filter);
  const shipping = product.supplier_id === "yoycol" ? await shippingFor(env, fetchImpl, repo, variants, settings) : libraryShipping(product, variants);
  // Decoration, materials, labor, packaging and supplier shipping saved on the base product.
  const addOns = productLibrary.costAddOns(product.details, customized.decoration);
  const saved = customized.pricing?.prices || {};
  const rows = variants.map((variant) => {
    const ship = shipping.get(variant.size || "_") || {};
    const base = variant.base_cost === null || variant.base_cost === undefined ? NaN : Number(variant.base_cost);
    const item = { cost: addOns.missing.length ? NaN : base + addOns.total, shippingFirst: ship.first ?? NaN, shippingAdditional: ship.additional ?? NaN };
    const ready = Number.isFinite(item.cost) && Number.isFinite(item.shippingFirst);
    const suggestion = ready ? pricing.suggestPrice(item, settings) : null;
    const price = Number.isFinite(Number(saved[variant.sku])) ? Number(saved[variant.sku]) : null;
    return {
      sku: variant.sku, supplierVariantId: variant.id, color: variant.color, size: variant.size,
      cost: Number.isFinite(item.cost) ? item.cost : null,
      productCost: Number.isFinite(base) ? base : null,
      addOns: addOns.parts,
      costVerified: costStatus.get(String(variant.id))?.verified ?? Boolean(variant.cost_verified),
      costHow: costStatus.get(String(variant.id))?.how || null,
      priceChange: costStatus.get(String(variant.id))?.priceChange || null,
      costSource: variant.cost_source_field || null,
      shipping: { ...ship },
      suggested: suggestion?.ok ? suggestion.price : null,
      suggestionError: suggestion && !suggestion.ok ? suggestion.reason : (!ready ? (addOns.missing.length ? `Missing cost: ${addOns.missing.join(", ")}.` : ship.error || "Missing cost or shipping quote.") : null),
      estimated: [...addOns.estimated, ...(ship.estimated ? ["Customer shipping"] : []), ...(Number.isFinite(base) && !(costStatus.get(String(variant.id))?.verified ?? Boolean(variant.cost_verified)) ? ["Product cost"] : [])],
      price,
      evaluation: price !== null && ready ? pricing.evaluate(price, item, settings) : suggestion?.breakdown || null
    };
  });
  return { product, settings, source, salesPriceVerified, rows, decoration: customized.decoration || null, addOns };
}

async function listingContext(env, fetchImpl, repo, customized, prices) {
  const product = await repo.getSupplierProduct(customized.supplier_product_id);
  const variants = productLibrary.filterVariants(await repo.listVariantsWithCosts(product.id), customized.variant_filter);
  const design = customized.design_id ? await repo.getDesign(customized.design_id) : null;
  const collection = customized.collection_id ? await repo.getCollection(customized.collection_id) : null;
  let sizeGuideHtml = null;
  const credentials = readCredentials(env);
  if (credentials && product.supplier_id === "yoycol") {
    try {
      sizeGuideHtml = (await createYoycolClient({ ...credentials, fetchImpl }).getSizeGuide(product.external_id))?.sizeGuide || null;
    } catch { sizeGuideHtml = null; }
  }
  const mockups = (customized.mockups || []).map((mockup) => ({ ...mockup, flags: flagMockup(mockup) }));
  const saved = customized.listing || {};
  const selectedIds = Array.isArray(saved.selectedMockupIds) ? saved.selectedMockupIds.map(String) : mockups.filter((m) => !m.flags.length).map((m) => String(m.id));
  // Gallery order follows the order you chose: the first image is the product's main image.
  const selected = mockups.filter((m) => selectedIds.includes(String(m.id))).sort((a, b) => selectedIds.indexOf(String(a.id)) - selectedIds.indexOf(String(b.id)));
  const { status: costStatus } = await costStatusMap(repo, product.id);
  const generated = buildListing({
    customized, product,
    variants: variants.map((v) => ({ id: v.id, sku: v.sku, color: v.color, size: v.size, available: v.available })),
    design, collectionName: collection?.name || null, sizeGuideHtml, prices, selectedMockups: selected
  });
  // Only verified, unchanged supplier prices are ever sent to Shopify as unit cost.
  const costBySku = new Map(variants.map((v) => [v.sku, (costStatus.get(String(v.id))?.verified ?? Boolean(v.cost_verified)) && v.base_cost !== null ? Number(v.base_cost) : null]));
  for (const variant of generated.variants) variant.verifiedCost = costBySku.get(variant.supplierSku) || null;
  const overrides = saved.overrides || {};
  // Paid personalization: a "Personalization" option whose values carry the charge in the variant price.
  const levels = repo.personalizationLevels ? await repo.personalizationLevels(customized.id) : [];
  const withLevels = levels.length ? require("./personalization-service").applyLevels(generated, levels) : generated;
  const listing = {
    ...withLevels,
    title: overrides.title || generated.title,
    descriptionHtml: overrides.descriptionHtml || generated.descriptionHtml,
    seoTitle: overrides.seoTitle || generated.seoTitle,
    seoDescription: overrides.seoDescription || generated.seoDescription,
    tags: Array.isArray(overrides.tags) && overrides.tags.length ? overrides.tags : generated.tags
  };
  return { listing, generated, overrides, mockups, selectedIds, product };
}

async function handleCommerceApi({ request, route, url, env, fetchImpl, repo, send, readJson, response }) {
  const method = request.method;

  // ---------- pricing settings ----------
  if (route === "/pricing/settings") {
    if (method === "PUT") {
      const body = await readJson(request);
      if (body.defaults) await repo.setSetting("pricing_defaults", cleanSettings(body.defaults));
      if (body.categoryMargins && typeof body.categoryMargins === "object") {
        const margins = {};
        for (const [key, value] of Object.entries(body.categoryMargins)) {
          if (value === "" || value === null) continue;
          const n = Number(value);
          if (!Number.isFinite(n) || n < 0 || n > 0.95) throw new CommerceError(400, `Margin for ${key} must be between 0% and 95%.`);
          margins[String(key).slice(0, 120)] = n;
        }
        await repo.setSetting("pricing_category_margins", margins);
      }
      if (typeof body.salesPriceVerified === "boolean") {
        await repo.setSetting("salesprice_verified", body.salesPriceVerified);
        await repo.logApproval("setting", "salesprice_verified", "change", body.salesPriceVerified ? "approved" : "rejected", body.note || null);
      }
    } else if (method !== "GET") throw new CommerceError(405, "Method not allowed.");
    await send(response, 200, {
      defaults: pricing.resolveSettings(await repo.getSetting("pricing_defaults", {})),
      builtInDefaults: pricing.DEFAULTS,
      categoryMargins: await repo.getSetting("pricing_category_margins", {}),
      salesPriceVerified: (await repo.getSetting("salesprice_verified", false)) === true
    });
    return true;
  }

  // ---------- cost verification for one supplier product ----------
  const costsMatch = route.match(/^\/products\/(\d+)\/costs$/);
  if (costsMatch && method === "GET") {
    const { trusted, status } = await costStatusMap(repo, Number(costsMatch[1]));
    await send(response, 200, { trusted, variants: Object.fromEntries(status) });
    return true;
  }

  const verifyMatch = route.match(/^\/products\/(\d+)\/costs\/verify$/);
  if (verifyMatch && method === "POST") {
    const body = await readJson(request);
    if (body.confirm !== true) throw new CommerceError(400, "Confirm that these costs match your supplier account.");
    const count = await repo.verifySupplierCosts(Number(verifyMatch[1]), body.note);
    await send(response, 200, { verified: count });
    return true;
  }

  // ---------- Shopify connection ----------
  // Diagnostics for Settings. POST forces a freshly issued token (the Refresh Connection button).
  if (route === "/shopify/diagnostics" && (method === "GET" || method === "POST")) {
    await send(response, 200, await diagnostics(env, fetchImpl, repo, { refresh: method === "POST" }));
    return true;
  }
  if (route === "/shopify/status" && method === "GET") {
    const config = shopify.adminConfig(env);
    // Names only (never values), to diagnose missing or misnamed variables.
    const present = {
      SHOPIFY_STORE_DOMAIN: Boolean(config.domain), SHOPIFY_ADMIN_CLIENT_ID: Boolean(config.clientId), SHOPIFY_ADMIN_CLIENT_SECRET: Boolean(config.clientSecret)
    };
    // Format hints only — never the values — to spot copy/paste mistakes.
    const rawSecret = String(env.SHOPIFY_ADMIN_CLIENT_SECRET || "");
    const rawId = String(env.SHOPIFY_ADMIN_CLIENT_ID || "");
    const format = {
      clientIdLength: config.clientId.length,
      clientSecretLength: config.clientSecret.length,
      clientSecretHasShopifyPrefix: config.clientSecret.startsWith("shpss_"),
      secretEqualsClientId: Boolean(config.clientSecret) && config.clientSecret === config.clientId,
      extraSpacesOrQuotes: rawSecret !== rawSecret.trim() || rawId !== rawId.trim() || /["'\s]/.test(config.clientSecret) || /["'\s]/.test(config.clientId)
    };
    if (!config.configured) { await send(response, 200, { configured: false, domain: config.domain || null, present, format }); return true; }
    try {
      const check = await shopify.connectionCheck(env, fetchImpl);
      await send(response, 200, { configured: true, connected: true, present, requiredScopes: shopify.REQUIRED_SCOPES, ...check });
    } catch (error) {
      await send(response, 200, { configured: true, connected: false, present, format, error: error.message });
    }
    return true;
  }

  const match = route.match(new RegExp(`^/customized/(${UUID})/(pricing|listing|shopify-draft|shopify-cost)$`));
  if (!match) return false;
  const [, id, section] = match;
  const customized = await repo.getCustomized(id);
  if (!customized) throw new CommerceError(404, "Customized product not found.");
  if (customized.status === "archived") throw new CommerceError(409, "Restore this product before pricing, editing or creating a Shopify draft.");

  if (section === "pricing") {
    if (method === "PUT") {
      const body = await readJson(request);
      const overrides = body.overrides ? cleanSettings(body.overrides) : customized.pricing?.overrides || {};
      const prices = {};
      for (const [sku, value] of Object.entries(body.prices || {})) {
        const n = Number(value);
        if (!Number.isFinite(n) || n <= 0 || n > 100000) throw new CommerceError(400, `Invalid price for ${sku}.`);
        prices[String(sku).slice(0, 80)] = Math.round(n * 100) / 100;
      }
      await repo.savePricing(id, { overrides, prices });
      const context = await pricingContext(env, fetchImpl, repo, await repo.getCustomized(id));
      await repo.saveRetailPrices(id, context.rows.filter((row) => row.price !== null).map((row) => ({ supplierVariantId: row.supplierVariantId, price: row.price, targetMargin: context.settings.targetMargin })));
      await send(response, 200, context);
      return true;
    }
    if (method === "GET") { await send(response, 200, await pricingContext(env, fetchImpl, repo, customized)); return true; }
  }

  if (section === "listing") {
    if (method === "PUT") {
      const body = await readJson(request);
      const listing = { ...(customized.listing || {}) };
      if (Array.isArray(body.selectedMockupIds)) listing.selectedMockupIds = body.selectedMockupIds.map(String).slice(0, 30);
      if (body.overrides && typeof body.overrides === "object") {
        const o = body.overrides;
        listing.overrides = {
          title: o.title ? String(o.title).slice(0, 255) : undefined,
          descriptionHtml: o.descriptionHtml ? String(o.descriptionHtml).slice(0, 20000) : undefined,
          seoTitle: o.seoTitle ? String(o.seoTitle).slice(0, 70) : undefined,
          seoDescription: o.seoDescription ? String(o.seoDescription).slice(0, 320) : undefined,
          tags: Array.isArray(o.tags) ? o.tags.map((t) => String(t).slice(0, 40)).slice(0, 25) : undefined
        };
      }
      await repo.saveListing(id, listing);
    } else if (method !== "GET") throw new CommerceError(405, "Method not allowed.");
    const fresh = await repo.getCustomized(id);
    const prices = Object.entries(fresh.pricing?.prices || {}).map(([sku, price]) => ({ sku, price }));
    const context = await listingContext(env, fetchImpl, repo, fresh, prices);
    await send(response, 200, { ...context, mappings: await repo.getShopifyMappings(id) });
    return true;
  }

  // Updates ONLY the "Cost per item" on an existing Shopify draft (no duplicate, no media/listing changes).
  if (section === "shopify-cost" && method === "POST") {
    const body = await readJson(request);
    if (body.confirm !== true) throw new CommerceError(400, "Confirm updating the Shopify cost per item.");
    const mappings = await repo.getShopifyMappings(id);
    const productGid = mappings.find((row) => row.shopify_product_gid)?.shopify_product_gid;
    if (!productGid) throw new CommerceError(400, "This product has no Shopify draft yet.");
    const { status: costStatus } = await costStatusMap(repo, customized.supplier_product_id);
    const variants = await repo.listVariantsWithCosts(customized.supplier_product_id);
    const updates = [];
    const skipped = [];
    for (const mapping of mappings.filter((row) => row.shopify_variant_gid)) {
      const variant = variants.find((v) => String(v.id) === String(mapping.supplier_variant_id));
      const status = variant && costStatus.get(String(variant.id));
      if (!variant || !(status?.verified ?? (variant.cost_verified && variant.base_cost !== null))) { skipped.push({ variant: mapping.shopify_variant_gid, reason: status?.how || "no verified cost" }); continue; }
      updates.push({ variantGid: mapping.shopify_variant_gid, cost: Number(variant.base_cost) });
    }
    const updated = updates.length ? await shopify.updateVariantCosts(env, fetchImpl, productGid, updates) : [];
    await repo.logApproval("customized_product", id, "update_shopify_cost", "approved", null, { productGid, updates });
    await send(response, 200, { productGid, updated, skipped });
    return true;
  }

  if (section === "shopify-draft" && method === "GET") {
    const mapping = (await repo.getShopifyMappings(id)).find((row) => row.shopify_product_gid);
    if (!mapping) { await send(response, 200, { exists: false }); return true; }
    const product = await shopify.draftDetails(env, fetchImpl, mapping.shopify_product_gid);
    await send(response, 200, { exists: Boolean(product), product, adminUrl: shopify.adminProductUrl(env, mapping.shopify_product_gid) });
    return true;
  }

  if (section === "shopify-draft" && method === "POST") {
    const body = await readJson(request);
    if (body.confirm !== true) throw new CommerceError(400, "Confirm creating a Shopify draft.");
    if (!shopify.adminConfig(env).configured) throw new CommerceError(503, "Shopify Admin access isn't set up yet.");
    if (customized.approval_status !== "approved") throw new CommerceError(400, "Approve this product before creating a Shopify draft.");
    // Rights are checked again here: a license may have expired or hit its limit since approval.
    {
      const { licenseCheck } = require("./design-library");
      const designIds = [...new Set([customized.design_id, ...(customized.placements || []).filter((p) => p.mode !== "none").map((p) => p.designId)].filter(Boolean))];
      const pod = customized.supplier_kind === "print_on_demand" || customized.fulfillment === "print_on_demand";
      for (const designId of designIds) {
        const design = await repo.getDesign(designId);
        const rights = design ? licenseCheck(design, { pod }) : null;
        if (rights?.status === "block") throw new CommerceError(400, `${design.code}: ${rights.reasons[0]}`);
      }
    }
    const prices = Object.entries(customized.pricing?.prices || {}).map(([sku, price]) => ({ sku, price }));
    const { listing } = await listingContext(env, fetchImpl, repo, customized, prices);
    if (listing.missingPrices.length) throw new CommerceError(400, `Set a retail price for every variant first (${listing.missingPrices.length} missing).`);
    if (!listing.images.length) throw new CommerceError(400, "Select at least one mockup image.");
    let existing = (await repo.getShopifyMappings(id)).find((row) => row.shopify_product_gid);
    const syncKey = `shopify_sync:${id}`;
    if (existing) {
      const current = await shopify.syncState(env, fetchImpl, existing.shopify_product_gid);
      if (!current) existing = null; // deleted in Shopify: a fresh draft is made (no duplicate exists)
      else if (current.status !== "DRAFT") {
        throw new CommerceError(409, `This product is ${current.status === "ACTIVE" ? "live" : String(current.status).toLowerCase()} in Shopify, so the Studio won't change it (it never unpublishes or edits live products). Make changes in Shopify admin.`);
      } else {
        const last = await repo.getSetting(syncKey, null);
        const changes = last ? shopify.syncDifferences(last, shopify.syncSnapshot(current)) : null;
        if ((!last || changes.length) && body.overwrite !== true) {
          const error = new CommerceError(409, last
            ? `This draft was edited in Shopify since the Studio last synced it (${changes.map((c) => c.label.toLowerCase()).join(", ")}). Updating would replace those edits.`
            : "The Studio has no record of this draft's last sync, so it can't tell whether it was edited in Shopify. Updating would replace what's in Shopify now.");
          error.conflict = { changes: changes || [], noBaseline: !last, adminUrl: shopify.adminProductUrl(env, existing.shopify_product_gid) };
          throw error;
        }
      }
    }
    const collectionIds = [];
    for (const title of listing.collections) collectionIds.push((await shopify.ensureCollection(env, fetchImpl, title)).id);
    listing.fulfillmentRoute = routeFor(customized);
    const product = await shopify.upsertDraftProduct(env, fetchImpl, listing, { productId: existing?.shopify_product_gid || null, collectionIds });
    const bySku = new Map(listing.variants.map((variant) => [variant.sku, variant]));
    // productSet returns the first 100 variants; personalization levels can make more, so read them all.
    const nodes = listing.variants.length > product.variants.nodes.length ? await shopify.allVariants(env, fetchImpl, product.id) : product.variants.nodes;
    await repo.saveShopifyMappings(id, product.id, nodes.map((node) => ({ gid: node.id, supplierVariantId: bySku.get(node.sku)?.supplierVariantId ?? null, level: bySku.get(node.sku)?.personalizationLevel || null })), customized.fulfillment);
    if (listing.personalizationLevels && repo.markPersonalizationSynced) await repo.markPersonalizationSynced(id, listing.personalizationLevels.map((l) => l.label));
    // Snapshot of what Shopify now holds, so the next sync can detect edits made in Shopify.
    try {
      const after = await shopify.syncState(env, fetchImpl, product.id);
      if (after) await repo.setSetting(syncKey, { ...shopify.syncSnapshot(after), productGid: product.id, at: new Date().toISOString() });
    } catch (error) { console.warn(`Sync snapshot not saved for ${customized.code}: ${error.message}`); }
    await repo.logApproval("customized_product", id, existing ? "update_shopify_draft" : "create_shopify_draft", "approved", null, { productGid: product.id, ...(body.overwrite === true ? { overwroteShopifyEdits: true } : {}) });
    await repo.markWorkflowDraft(id);
    // Stock the draft at its provider's Shopify location and put it in that provider's shipping profile.
    const fulfillmentAssignment = await assignNewDraft(env, fetchImpl, repo, { code: customized.code, name: customized.name, supplier_id: customized.supplier_id, supplier_kind: customized.supplier_kind, fulfillment: customized.fulfillment, productGid: product.id });
    await send(response, existing ? 200 : 201, { product, updated: Boolean(existing), adminUrl: shopify.adminProductUrl(env, product.id), fulfillmentAssignment });
    return true;
  }

  throw new CommerceError(405, "Method not allowed.");
}

module.exports = { handleCommerceApi, pricingContext, listingContext, CommerceError };
