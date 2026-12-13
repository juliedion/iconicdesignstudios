"use strict";

// Fulfillment locations: which Shopify location (and shipping profile) each fulfillment provider uses, and the
// inventory/profile changes needed to put Studio products there. Every change is previewed first; bulk changes
// apply only with confirm:true and the exact plan hash that was previewed. Nothing here publishes products or
// places supplier orders.

const crypto = require("node:crypto");
const shopify = require("./shopify-admin");
const { routeFor, PRINTKK } = require("./fulfillment");

const SETTING = "fulfillment_locations";
const ROUTE_LABELS = {
  yoycol: "Yoycol (print on demand)",
  in_house: "In-house products",
  local_delivery: "Local delivery products",
  wholesale: "Wholesale (default)"
};
const EMPTY = { routes: {}, suppliers: {} };

async function getConfig(repo) {
  const stored = await repo.getSetting(SETTING, null);
  return { routes: { ...(stored?.routes || {}) }, suppliers: { ...(stored?.suppliers || {}) } };
}

// Supplier-specific entry (e.g. a second wholesale or POD supplier) wins over the route default.
function targetFor(config, product) {
  const route = routeFor(product);
  const supplier = product.supplier_id ? config.suppliers?.[product.supplier_id] : null;
  return { route, key: supplier?.locationId ? `supplier:${product.supplier_id}` : route, ...(supplier?.locationId ? supplier : config.routes?.[route] || {}) };
}

const LOCATIONS_QUERY = `query {
  locations(first: 50) { nodes { id name isActive fulfillsOnlineOrders isFulfillmentService fulfillmentService { serviceName } } }
  deliveryProfiles(first: 30) { nodes { id name default } }
}`;

async function shopifyOptions(env, fetchImpl) {
  const data = await shopify.graphql(env, fetchImpl, LOCATIONS_QUERY);
  return {
    locations: data.locations.nodes.map((l) => ({ id: l.id, name: l.name, active: l.isActive, online: l.fulfillsOnlineOrders, app: l.isFulfillmentService ? l.fulfillmentService?.serviceName || "app" : null })),
    profiles: data.deliveryProfiles.nodes.map((p) => ({ id: p.id, name: p.name, default: p.default }))
  };
}

const clean = (value, max = 200) => (value ? String(value).slice(0, max) : null);

// Saves route/supplier → location (+ optional shipping profile). IDs must exist in Shopify; app-managed
// fulfillment-service locations (e.g. PrintKK) can't be chosen.
async function saveConfig(env, fetchImpl, repo, body) {
  const { locations, profiles } = await shopifyOptions(env, fetchImpl);
  const pick = (entry, label) => {
    if (!entry || !entry.locationId) return null;
    const location = locations.find((l) => l.id === entry.locationId);
    if (!location) throw Object.assign(new Error(`${label}: that Shopify location wasn't found.`), { status: 400 });
    if (location.app) throw Object.assign(new Error(`${label}: ${location.name} is managed by the ${location.app} app and can't be used.`), { status: 400 });
    if (!location.active || !location.online) throw Object.assign(new Error(`${label}: ${location.name} must be active and fulfill online orders.`), { status: 400 });
    const profile = entry.profileId ? profiles.find((p) => p.id === entry.profileId) : null;
    if (entry.profileId && !profile) throw Object.assign(new Error(`${label}: that shipping profile wasn't found.`), { status: 400 });
    return { locationId: location.id, locationName: location.name, profileId: profile?.id || null, profileName: profile?.name || null };
  };
  const config = { routes: {}, suppliers: {} };
  for (const route of Object.keys(ROUTE_LABELS)) {
    const entry = pick(body.routes?.[route], ROUTE_LABELS[route]);
    if (entry) config.routes[route] = entry;
  }
  for (const [supplier, value] of Object.entries(body.suppliers || {}).slice(0, 20)) {
    const id = clean(supplier, 60);
    const entry = pick(value, `Supplier ${id}`);
    if (id && entry) config.suppliers[id] = entry;
  }
  await repo.setSetting(SETTING, config);
  return config;
}

async function setRouteProfile(repo, route, profile) {
  const config = await getConfig(repo);
  if (!config.routes[route]) return config;
  config.routes[route] = { ...config.routes[route], profileId: profile.id, profileName: profile.name };
  await repo.setSetting(SETTING, config);
  return config;
}

const STOCK_QUERY = `query($id: ID!) {
  product(id: $id) { id title status
    variants(first: 100) { nodes { id sku
      deliveryProfile { id name }
      inventoryItem { id tracked
        inventoryLevels(first: 25) { nodes { location { id name isFulfillmentService } quantities(names: ["available"]) { name quantity } } } } } } }
}`;

// Works out, for one product, which locations to activate/deactivate and which profile to join.
function planProduct(product, target, shopifyProduct) {
  const row = { code: product.code, productGid: product.productGid, title: shopifyProduct?.title || product.name || null, status: shopifyProduct?.status || null, route: target.route, target: target.locationName || null, profile: target.profileName || null, variants: [], blocked: [], ready: false };
  if (!shopifyProduct) { row.blocked.push("Product not found in Shopify."); return row; }
  if (!target.locationId) { row.blocked.push(`No Shopify location is set for ${ROUTE_LABELS[target.route] || target.route}.`); return row; }
  for (const variant of shopifyProduct.variants.nodes) {
    const item = variant.inventoryItem;
    const levels = item?.inventoryLevels?.nodes || [];
    const at = levels.map((level) => ({ id: level.location.id, name: level.location.name, app: level.location.isFulfillmentService, available: level.quantities?.find((q) => q.name === "available")?.quantity ?? 0 }));
    const activate = at.some((l) => l.id === target.locationId) ? [] : [{ id: target.locationId, name: target.locationName }];
    const deactivate = [];
    for (const level of at.filter((l) => l.id !== target.locationId)) {
      // Untracked (made-to-order) or empty stock can be moved. Physical stock elsewhere is never removed automatically.
      if (!item.tracked || level.available <= 0 || level.app) deactivate.push({ id: level.id, name: level.name });
      else row.blocked.push(`${variant.sku || variant.id}: ${level.available} on hand at ${level.name}. Move or sell that stock first.`);
    }
    const joinProfile = Boolean(target.profileId) && variant.deliveryProfile?.id !== target.profileId;
    row.variants.push({ variantGid: variant.id, sku: variant.sku, inventoryItemId: item?.id, currently: at.map((l) => l.name), currentProfile: variant.deliveryProfile?.name || null, activate, deactivate, joinProfile });
  }
  row.changes = row.variants.reduce((n, v) => n + v.activate.length + v.deactivate.length + (v.joinProfile ? 1 : 0), 0);
  row.ready = !row.blocked.length && row.changes === 0;
  return row;
}

function planHash(rows) {
  const essence = rows.map((r) => [r.productGid, r.variants.map((v) => [v.inventoryItemId, v.activate.map((l) => l.id), v.deactivate.map((l) => l.id), v.joinProfile])]);
  return crypto.createHash("sha256").update(JSON.stringify(essence)).digest("hex").slice(0, 16);
}

// Read-only preview for Studio products (all of them, or the given product GIDs).
async function inventoryPlan(env, fetchImpl, repo, studioProducts) {
  const config = await getConfig(repo);
  const rows = [];
  for (const product of studioProducts.filter((p) => p.productGid).slice(0, 100)) {
    const target = targetFor(config, product);
    let shopifyProduct = null;
    try { shopifyProduct = (await shopify.graphql(env, fetchImpl, STOCK_QUERY, { id: product.productGid })).product; }
    catch (error) { rows.push({ code: product.code, productGid: product.productGid, route: target.route, target: target.locationName || null, variants: [], blocked: [`Couldn't read inventory: ${error.message}`], changes: 0, ready: false }); continue; }
    const row = planProduct(product, target, shopifyProduct);
    if (row.variants.some((v) => v.currently.some((name) => PRINTKK.test(name)))) row.warnings = ["Currently stocked at a PrintKK location: this plan removes it."];
    rows.push(row);
  }
  const changes = rows.reduce((n, r) => n + (r.blocked.length ? 0 : r.changes || 0), 0);
  return { config, rows, changes, hash: planHash(rows), readyCount: rows.filter((r) => r.ready).length };
}

async function applyRows(env, fetchImpl, rows) {
  const results = [];
  const joins = new Map();
  for (const row of rows) {
    if (row.blocked.length || !row.changes) { results.push({ code: row.code, skipped: row.blocked.length ? row.blocked.join(" ") : "Already correct." }); continue; }
    for (const v of row.variants) {
      const updates = [...v.activate.map((l) => ({ locationId: l.id, activate: true })), ...v.deactivate.map((l) => ({ locationId: l.id, activate: false }))];
      if (updates.length) {
        const data = await shopify.graphql(env, fetchImpl, `mutation($id: ID!, $updates: [InventoryBulkToggleActivationInput!]!) {
          inventoryBulkToggleActivation(inventoryItemId: $id, inventoryItemUpdates: $updates) { userErrors { field message } }
        }`, { id: v.inventoryItemId, updates });
        const errors = data.inventoryBulkToggleActivation.userErrors || [];
        if (errors.length) throw Object.assign(new Error(`Shopify (${row.code} ${v.sku || ""}): ${errors.map((e) => e.message).join("; ")}`), { status: 400 });
      }
      if (v.joinProfile) {
        const profileId = row.profileId;
        if (!joins.has(profileId)) joins.set(profileId, []);
        joins.get(profileId).push(v.variantGid);
      }
    }
    results.push({ code: row.code, changed: row.changes });
  }
  for (const [profileId, variants] of joins) {
    const data = await shopify.graphql(env, fetchImpl, `mutation($id: ID!, $profile: DeliveryProfileInput!) {
      deliveryProfileUpdate(id: $id, profile: $profile) { profile { id } userErrors { field message } }
    }`, { id: profileId, profile: { variantsToAssociate: variants } });
    const errors = data.deliveryProfileUpdate.userErrors || [];
    if (errors.length) throw Object.assign(new Error(`Shopify shipping profile: ${errors.map((e) => e.message).join("; ")}`), { status: 400 });
  }
  return results;
}

// Applies a previewed plan. The plan is recomputed and must match the previewed hash, so what runs is exactly
// what was shown.
async function applyInventoryPlan(env, fetchImpl, repo, studioProducts, expectedHash) {
  const plan = await inventoryPlan(env, fetchImpl, repo, studioProducts);
  if (!expectedHash || plan.hash !== expectedHash) throw Object.assign(new Error("Shopify changed since the preview. Preview again, then approve."), { status: 409 });
  const config = plan.config;
  for (const row of plan.rows) row.profileId = targetFor(config, studioProducts.find((p) => p.productGid === row.productGid) || {}).profileId || null;
  return { results: await applyRows(env, fetchImpl, plan.rows), plan };
}

// For a newly created or updated Studio draft: put its stock at the provider's location and its variants in the
// provider's shipping profile. Never throws: problems come back as a note for the Studio to show.
async function assignNewDraft(env, fetchImpl, repo, product) {
  try {
    const config = await getConfig(repo);
    const target = targetFor(config, product);
    if (!target.locationId) return { ok: false, note: `No Shopify location is set for ${ROUTE_LABELS[target.route] || target.route} yet (Shipping & fulfillment → Fulfillment locations). Shopify's default location was used.` };
    const shopifyProduct = (await shopify.graphql(env, fetchImpl, STOCK_QUERY, { id: product.productGid })).product;
    const row = planProduct(product, target, shopifyProduct);
    row.profileId = target.profileId || null;
    if (row.blocked.length) return { ok: false, note: row.blocked.join(" ") };
    if (row.changes) await applyRows(env, fetchImpl, [row]);
    return { ok: true, note: `Stocked at ${target.locationName}${target.profileName ? `, shipping profile ${target.profileName}` : ""}.` };
  } catch (error) {
    return { ok: false, note: `Location assignment didn't run: ${error.message}` };
  }
}

module.exports = { SETTING, ROUTE_LABELS, EMPTY, getConfig, saveConfig, setRouteProfile, targetFor, shopifyOptions, planProduct, planHash, inventoryPlan, applyInventoryPlan, assignNewDraft };
