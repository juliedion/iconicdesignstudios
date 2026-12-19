"use strict";

// Shipping & fulfillment: routing rules, an order-routing simulator, a read-only Shopify audit and an
// approval-gated free-shipping delivery profile. Nothing here submits supplier orders or pays for anything.
//
// Routes: yoycol (Yoycol API store; orders are prepared in the Studio and paid manually, never automatic),
// in_house, local_delivery, wholesale (e.g. Glass America, manual). Studio products are never routed to PrintKK.

const shopify = require("./shopify-admin");

const ROUTES = {
  yoycol: { label: "Yoycol (print on demand)", automatic: false, note: "Studio prepares the Yoycol order; you review and pay it in Yoycol. Never sent to PrintKK." },
  in_house: { label: "In-house production", automatic: false, note: "You make and ship it." },
  local_delivery: { label: "Local delivery", automatic: false, note: "You deliver it locally (zones are set in Shopify admin → Shipping and delivery → Local delivery)." },
  wholesale: { label: "Outside supplier", automatic: false, note: "Ordered manually from the supplier (wholesale, blanks, or a print-on-demand company other than Yoycol). The Studio never places supplier orders." }
};
const METAFIELD = { namespace: "iconic_studio", key: "fulfillment_route" };
const PRINTKK = /printkk|print\s*kk/i;
const SHIPPING_SCOPES = ["read_shipping", "write_shipping"];
const AUDIT_SCOPES = ["read_shipping", "read_inventory", "read_locations", "read_publications"];
// Keep the existing Shopify delivery profile identifier until its live configuration is migrated; avoid creating a duplicate during the rebrand.
const PROFILE_NAME = "Iconic Design Studios · Free shipping (print on demand)";

// Route for a customized product: supplier + fulfillment choice.
function routeFor({ supplier_id: supplierId, supplier_kind: supplierKind, fulfillment }) {
  if (fulfillment === "in_house") return "in_house";
  if (fulfillment === "local_delivery") return "local_delivery";
  if (fulfillment === "wholesale" || supplierId === "glass-america") return "wholesale";
  if (supplierId === "yoycol") return "yoycol";
  // Other suppliers (another print-on-demand company, wholesale, blanks) are ordered manually, like wholesale.
  if (["print_on_demand", "wholesale", "blank_apparel"].includes(supplierKind)) return "wholesale";
  return "in_house";
}

// Simulates routing for order lines. Lines are matched by Shopify variant ID or by Studio SKU.
// Yoycol (print on demand) items are never locally delivered; local-delivery eligibility is checked in local-delivery.js.
function routeOrder(lines, products, { shippingMethod = "" } = {}) {
  const byVariant = new Map();
  for (const product of products) for (const gid of product.variantGids || []) byVariant.set(gid, product);
  // Studio SKUs are "<code without dash>-<color>-<size>", e.g. ICP000002-WHITE-U.
  const bySku = (sku) => products.find((p) => p.code && String(sku || "").toUpperCase().startsWith(`${p.code.replace("-", "")}-`));
  const local = /local|deliver/i.test(shippingMethod);
  return lines.map((line) => {
    const product = byVariant.get(line.variantId) || bySku(line.sku);
    if (!product) {
      const studioSku = /^ICP\d{6}-/i.test(String(line.sku || ""));
      return { ...line, route: "unmapped", ok: false, detail: studioSku ? "Studio SKU with no mapping: hold for manual review (never auto-routed)." : "Not a Studio product: handled by its own app or by you." };
    }
    const route = routeFor(product);
    const detail = [ROUTES[route].note];
    if (route === "yoycol" && local) detail.push("Not eligible for local delivery: print-on-demand items ship directly, so an order containing one ships instead.");
    if (line.fulfillmentService && PRINTKK.test(line.fulfillmentService)) {
      return { ...line, route, ok: false, code: product.code, detail: `Conflict: Shopify assigned this line to ${line.fulfillmentService}. Studio products must not go to PrintKK; reassign it before fulfilling.` };
    }
    return { ...line, route, ok: true, code: product.code, detail: detail.join(" ") };
  });
}

async function scopes(env, fetchImpl) {
  const check = await shopify.connectionCheck(env, fetchImpl);
  const granted = new Set(check.grantedScopes);
  const has = (s) => shopify.hasScope([...granted], s);
  return { check, granted: check.grantedScopes, has, missingAudit: AUDIT_SCOPES.filter((s) => !has(s)), missingShipping: SHIPPING_SCOPES.filter((s) => !has(s)) };
}

async function section(fn) {
  try { return { ok: true, data: await fn() }; } catch (error) { return { ok: false, error: error.message }; }
}

// Read-only Shopify audit: delivery profiles, locations / fulfillment services, and for each Studio product its
// status, its route tag, and where its variants are stocked (a PrintKK fulfillment-service location means PrintKK
// would fulfil it). A query that fails is reported as unknown, never as a missing route.
async function audit(env, fetchImpl, studioProducts) {
  shopify.clearToken(env); // always audit with a freshly issued token, so newly released scopes apply
  const s = await scopes(env, fetchImpl);
  const result = {
    scopes: { granted: s.granted, token: s.check.tokenScopes || [], missing: s.missingAudit, missingForShippingSetup: s.missingShipping },
    profiles: null, locations: null, products: [], issues: []
  };
  if (s.has("read_shipping")) {
    result.profiles = await section(async () => (await shopify.graphql(env, fetchImpl, `query {
      deliveryProfiles(first: 20) { nodes { id name default activeMethodDefinitionsCount zoneCountryCount productVariantsCount { count } } }
    }`)).deliveryProfiles.nodes);
  }
  // Shopify accepts read_locations or read_markets_home for location names. Rather than trust scope names alone,
  // test the real permission with a one-location read and report exactly what Shopify said.
  const locationProbe = await section(async () => (await shopify.graphql(env, fetchImpl, "query { locations(first: 1) { nodes { name } } }")).locations.nodes.length);
  const canReadLocations = s.has("read_locations") || s.has("read_markets_home") || locationProbe.ok;
  if (canReadLocations) s.missingAudit = s.missingAudit.filter((scope) => scope !== "read_locations");
  result.scopes.missing = s.missingAudit;
  const tokenList = result.scopes.token;
  result.scopes.onlyInstalled = tokenList.length ? shopify.scopesNotCoveredBy(s.granted, tokenList) : [];
  result.scopes.onlyInToken = shopify.scopesNotCoveredBy(tokenList, s.granted);
  result.scopes.locationTest = locationProbe.ok ? { ok: true, message: "Shopify allowed a test read of your locations." } : { ok: false, message: locationProbe.error };
  const c = s.check;
  result.connection = {
    store: c.shop?.myshopifyDomain || null, storeName: c.shop?.name || null, configuredStore: c.configuredDomain,
    storeId: c.shop?.id || null,
    // Requests go to the configured domain, so the store that answers is the configured store; a different
    // myshopifyDomain means the configured domain is an alias of the permanent one.
    storeMatches: Boolean(c.shop?.myshopifyDomain),
    configuredIsAlias: Boolean(c.shop?.myshopifyDomain) && c.shop.myshopifyDomain !== c.configuredDomain,
    app: c.app, appHandle: c.appHandle, apiVersion: c.apiVersion
  };
  if (!result.connection.storeMatches) result.issues.push({ level: "error", message: `Shopify didn't identify the store behind ${c.configuredDomain}. Check SHOPIFY_STORE_DOMAIN in Vercel.` });
  if (!canReadLocations) {
    const inToken = tokenList.includes("read_locations") || tokenList.includes("read_markets_home");
    result.issues.push({ level: "warn", message: inToken
      ? "The new token lists read_locations, but Shopify still refused a test read of your locations. Shopify's answer is shown under Permissions."
      : `Shopify has not granted read_locations to the "${c.app || "Studio"}" app on ${c.shop?.myshopifyDomain || "this store"}: it's missing from both the installation and a freshly issued token. Adding a scope to an app version doesn't grant it until the store accepts the update. In Shopify admin → Settings → Apps → ${c.app || "the app"}, look for a prompt to review and approve updated permissions. If there's none, the released version may not be the one installed (check the app's Versions page for which version is active).` });
  }
  if (canReadLocations) {
    result.locations = await section(async () => (await shopify.graphql(env, fetchImpl, `query {
      locations(first: 50, includeLegacy: true, includeInactive: true) { nodes { id name isActive isFulfillmentService fulfillmentService { serviceName handle } } }
    }`)).locations.nodes);
    if (result.locations.ok) {
      const printkk = result.locations.data.filter((l) => PRINTKK.test(`${l.name} ${l.fulfillmentService?.serviceName || ""}`));
      if (printkk.length) result.issues.push({ level: "info", message: `PrintKK is installed (fulfillment location: ${printkk.map((l) => l.name).join(", ")}). Studio products are checked below so none are stocked there.` });
    }
  }
  for (const product of studioProducts.filter((p) => p.productGid).slice(0, 50)) {
    const expected = routeFor(product);
    // Status and route tag need only read_products.
    const basic = await section(async () => (await shopify.graphql(env, fetchImpl, `query($id: ID!) {
      product(id: $id) { id title status metafield(namespace: "${METAFIELD.namespace}", key: "${METAFIELD.key}") { value } }
    }`, { id: product.productGid })).product);
    if (!basic.ok || !basic.data) {
      const error = basic.ok ? "Product not found in Shopify (it may have been deleted)." : basic.error;
      result.products.push({ code: product.code, route: expected, tag: "unknown", status: null, ok: false, error: `Couldn't read this product: ${error}` });
      result.issues.push({ level: "error", message: `${product.code}: couldn't read the product from Shopify, so its route tag and status are unknown (${error}).` });
      continue;
    }
    const p = basic.data;
    const tagged = p.metafield?.value || null;
    const tag = tagged === expected ? "tagged" : tagged ? "mismatch" : "missing";
    // Stock locations need read_locations (location names) as well as read_inventory.
    let locations = null;
    let locationsError = null;
    if (!canReadLocations || !s.has("read_inventory")) {
      locationsError = `Not checked: needs ${["read_inventory", "read_locations"].filter((scope) => !s.has(scope)).join(" and ")}.`;
    } else {
      const stock = await section(async () => (await shopify.graphql(env, fetchImpl, `query($id: ID!) {
        product(id: $id) { variants(first: 20) { nodes { inventoryItem { inventoryLevels(first: 10) { nodes { location { name isFulfillmentService fulfillmentService { serviceName } } } } } } } }
      }`, { id: product.productGid })).product);
      if (stock.ok) locations = [...new Set((stock.data?.variants?.nodes || []).flatMap((v) => v.inventoryItem?.inventoryLevels?.nodes || []).map((l) => l.location?.fulfillmentService?.serviceName || l.location?.name).filter(Boolean))];
      else locationsError = `Couldn't read stock locations: ${stock.error}`;
    }
    // Which sales channels the product is published to (needs read_publications).
    let channels = null;
    if (s.has("read_publications")) {
      const pub = await section(async () => (await shopify.graphql(env, fetchImpl, `query($id: ID!) {
        product(id: $id) { resourcePublications(first: 20) { nodes { isPublished publication { name } } } }
      }`, { id: product.productGid })).product?.resourcePublications?.nodes || []);
      channels = pub.ok ? pub.data.filter((n) => n.isPublished).map((n) => n.publication?.name).filter(Boolean) : [`(couldn't read: ${pub.error})`];
    }
    const routedToPrintkk = (locations || []).some((name) => PRINTKK.test(name));
    const row = { code: product.code, title: p.title, status: p.status, route: expected, metafieldRoute: tagged, tag, locations, locationsError, channels, ok: !routedToPrintkk && tag === "tagged" && p.status === "DRAFT" };
    if (routedToPrintkk) result.issues.push({ level: "error", message: `${product.code} is stocked at a PrintKK location: PrintKK could fulfil it. Remove that location from the product in Shopify.` });
    if (tag === "missing") result.issues.push({ level: "warn", message: `${product.code} has no Studio fulfillment route on its Shopify draft. Use "Tag Shopify drafts with their route".` });
    if (tag === "mismatch") result.issues.push({ level: "warn", message: `${product.code} is tagged "${tagged}" in Shopify but the Studio expects "${expected}". Re-tag the drafts.` });
    if (p.status !== "DRAFT") result.issues.push({ level: "warn", message: `${product.code} is ${p.status} in Shopify, not a draft.` });
    result.products.push(row);
  }
  if (s.missingAudit.length) result.issues.push({ level: "warn", message: `Shopify app is missing ${s.missingAudit.join(", ")}: add these scopes to the "Iconic Studio" app to run the full audit.` });
  return result;
}

// The free-shipping profile the Studio proposes for its print-on-demand drafts (not applied until approved).
function shippingPlan(studioProducts, { locationId = null } = {}) {
  const variantGids = studioProducts.filter((p) => routeFor(p) === "yoycol").flatMap((p) => p.variantGids || []);
  return {
    name: PROFILE_NAME,
    variants: variantGids.length,
    zone: "United States (all states)",
    rate: "Free shipping, $0.00 (cost is built into the retail price)",
    locationId,
    note: "Applies only to Studio print-on-demand products. Your other products keep their current shipping. Local delivery zones are set in Shopify admin (not available through the API).",
    input: {
      name: PROFILE_NAME,
      variantsToAssociate: variantGids,
      ...(locationId ? {
        locationGroupsToCreate: [{
          locationsToAdd: [locationId],
          zonesToCreate: [{ name: "United States", countries: [{ code: "US", includeAllProvinces: true }], methodDefinitionsToCreate: [{ name: "Free shipping", active: true, rateDefinition: { price: { amount: 0, currencyCode: "USD" } } }] }]
        }]
      } : {})
    }
  };
}

async function applyShippingPlan(env, fetchImpl, plan) {
  const s = await scopes(env, fetchImpl);
  if (s.missingShipping.length) throw Object.assign(new Error(`The Shopify app needs ${s.missingShipping.join(" and ")} before the Studio can create a shipping profile.`), { status: 403 });
  if (!plan.input.variantsToAssociate.length) throw Object.assign(new Error("No Studio print-on-demand drafts to add yet."), { status: 400 });
  if (!plan.locationId) throw Object.assign(new Error("Choose the Shopify location to ship from."), { status: 400 });
  const data = await shopify.graphql(env, fetchImpl, `mutation($profile: DeliveryProfileInput!) {
    deliveryProfileCreate(profile: $profile) { profile { id name } userErrors { field message } }
  }`, { profile: plan.input });
  const out = data.deliveryProfileCreate;
  if (out.userErrors?.length) throw Object.assign(new Error(`Shopify: ${out.userErrors.map((e) => e.message).join("; ")}`), { status: 400 });
  return out.profile;
}

// Writes ONLY the fulfillment-route metafield on existing Shopify drafts (no other product fields change).
async function tagDrafts(env, fetchImpl, studioProducts) {
  const targets = studioProducts.filter((p) => p.productGid);
  const results = [];
  for (let i = 0; i < targets.length; i += 25) {
    const batch = targets.slice(i, i + 25);
    const data = await shopify.graphql(env, fetchImpl, `mutation($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) { metafields { owner { ... on Product { id } } value } userErrors { field message } }
    }`, { metafields: batch.map((p) => ({ ownerId: p.productGid, namespace: METAFIELD.namespace, key: METAFIELD.key, type: "single_line_text_field", value: routeFor(p) })) });
    const out = data.metafieldsSet;
    if (out.userErrors?.length) throw Object.assign(new Error(`Shopify: ${out.userErrors.map((e) => e.message).join("; ")}`), { status: 400 });
    results.push(...batch.map((p) => ({ code: p.code, route: routeFor(p) })));
  }
  return results;
}

module.exports = { tagDrafts, ROUTES, METAFIELD, PRINTKK, PROFILE_NAME, SHIPPING_SCOPES, AUDIT_SCOPES, routeFor, routeOrder, audit, shippingPlan, applyShippingPlan };
