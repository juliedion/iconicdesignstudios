"use strict";

// Shopify Admin GraphQL API for creating DRAFT products and explicit owner-requested archival.
// Auth: Dev Dashboard app + client credentials grant (token valid ~24 h, cached per instance).
// This module never publishes products or collections and never sets a product ACTIVE.

const API_VERSION_FALLBACK = "2026-10";

class ShopifyAdminError extends Error {
  constructor(status, message, details = null) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

function adminConfig(env) {
  const domain = String(env.SHOPIFY_STORE_DOMAIN || "").trim().replace(/^https?:\/\//, "").replace(/\/$/, "");
  const clientId = String(env.SHOPIFY_ADMIN_CLIENT_ID || "").trim();
  const clientSecret = String(env.SHOPIFY_ADMIN_CLIENT_SECRET || "").trim();
  const apiVersion = /^\d{4}-\d{2}$/.test(String(env.SHOPIFY_API_VERSION || "")) ? env.SHOPIFY_API_VERSION : API_VERSION_FALLBACK;
  return { domain, clientId, clientSecret, apiVersion, configured: Boolean(/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(domain) && clientId && clientSecret) };
}

const tokens = new Map();

async function accessToken(env, fetchImpl) {
  const config = adminConfig(env);
  if (!config.configured) throw new ShopifyAdminError(503, "Shopify Admin access isn't set up yet. Add SHOPIFY_ADMIN_CLIENT_ID and SHOPIFY_ADMIN_CLIENT_SECRET.");
  const cached = tokens.get(config.domain);
  if (cached && cached.expiresAt - Date.now() > 5 * 60 * 1000) return cached.token;
  let response;
  try {
    response = await fetchImpl(`https://${config.domain}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: config.clientId, client_secret: config.clientSecret }).toString(),
      signal: AbortSignal.timeout(20000)
    });
  } catch {
    throw new ShopifyAdminError(502, "Shopify could not be reached.");
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.access_token) {
    // Shopify's OAuth error fields (no secrets) explain why the grant was refused.
    const reason = [payload.error, payload.error_description].filter(Boolean).join(": ").slice(0, 300);
    throw new ShopifyAdminError(502, `Shopify didn't issue an Admin token (HTTP ${response.status}${reason ? ` — ${reason}` : ""}). Check the app's client ID/secret, that a version is released, and that it's installed on this store.`);
  }
  tokens.set(config.domain, { token: payload.access_token, scope: payload.scope || "", expiresAt: Date.now() + Number(payload.expires_in || 3600) * 1000 });
  return payload.access_token;
}

async function graphql(env, fetchImpl, query, variables = {}) {
  const config = adminConfig(env);
  const token = await accessToken(env, fetchImpl);
  let response;
  try {
    response = await fetchImpl(`https://${config.domain}/admin/api/${config.apiVersion}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(45000)
    });
  } catch {
    throw new ShopifyAdminError(502, "Shopify could not be reached.");
  }
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401 || response.status === 403) {
    tokens.delete(config.domain);
    throw new ShopifyAdminError(502, "Shopify refused the request. Check the app has read_products, write_products and write_files access.");
  }
  if (!response.ok || payload.errors) {
    throw new ShopifyAdminError(502, `Shopify error: ${payload.errors?.[0]?.message || `HTTP ${response.status}`}`, payload.errors || null);
  }
  return payload.data;
}

const REQUIRED_SCOPES = ["read_products", "write_products", "write_files"];

// Shopify treats write_X as including read_X, and may list only the write scope (tokens usually do).
function hasScope(list, scope) {
  return list.includes(scope) || (scope.startsWith("read_") && list.includes(scope.replace("read_", "write_")));
}

// Scopes in `a` that `b` doesn't cover, counting write_X as covering read_X.
function scopesNotCoveredBy(a, b) {
  return a.filter((scope) => !hasScope(b, scope));
}

// Drops the cached Admin token so the next call is issued a fresh one (and its scopes are re-read).
function clearToken(env) {
  tokens.delete(adminConfig(env).domain);
}

// Scopes carried by the token this instance is currently using (from Shopify's token response).
function tokenScopes(env) {
  return String(tokens.get(adminConfig(env).domain)?.scope || "").split(",").map((scope) => scope.trim()).filter(Boolean);
}

async function shopInfo(env, fetchImpl) {
  const data = await graphql(env, fetchImpl, "query { shop { name myshopifyDomain currencyCode plan { displayName } } }");
  return data.shop;
}

// Verifies the connection end to end: token issuance, granted scopes (as installed, not as requested) and shop access.
async function connectionCheck(env, fetchImpl) {
  const data = await graphql(env, fetchImpl, `query {
    shop { id name myshopifyDomain currencyCode plan { displayName } }
    currentAppInstallation { launchUrl app { id handle title embedded } accessScopes { handle } }
  }`);
  const granted = (data.currentAppInstallation?.accessScopes || []).map((scope) => scope.handle);
  // A token issued before a new app version was released keeps the old scopes for up to 24 h.
  // If the installation now grants scopes the cached token lacks, drop it so the next call gets a fresh one.
  const cached = tokens.get(adminConfig(env).domain);
  const tokenScopes = String(cached?.scope || "").split(",").map((scope) => scope.trim()).filter(Boolean);
  if (cached && tokenScopes.length && scopesNotCoveredBy(granted, tokenScopes).length) tokens.delete(adminConfig(env).domain);
  const has = (scope) => hasScope(granted, scope);
  return {
    shop: data.shop,
    app: data.currentAppInstallation?.app?.title || null,
    appHandle: data.currentAppInstallation?.app?.handle || null,
    appId: data.currentAppInstallation?.app?.id || null,
    apiVersion: adminConfig(env).apiVersion,
    configuredDomain: adminConfig(env).domain,
    // The Studio is hosted on Vercel and refuses to be framed, so the app must NOT be embedded in Shopify admin.
    embedded: data.currentAppInstallation?.app?.embedded ?? null,
    launchUrl: data.currentAppInstallation?.launchUrl || null,
    grantedScopes: granted,
    // Scopes on the token that made this request (captured before any refresh below drops it).
    tokenScopes,
    missingScopes: REQUIRED_SCOPES.filter((scope) => !has(scope))
  };
}

const PRODUCT_SET = `mutation StudioProductSet($input: ProductSetInput!, $identifier: ProductSetIdentifiers) {
  productSet(input: $input, identifier: $identifier, synchronous: true) {
    product { id handle status title variants(first: 100) { nodes { id sku price selectedOptions { name value } } } }
    userErrors { field message code }
  }
}`;

// Creates or updates (when productId is given) a DRAFT product from a Studio listing.
async function upsertDraftProduct(env, fetchImpl, listing, { productId = null, collectionIds = [] } = {}) {
  try {
    return await upsertDraftProductOnce(env, fetchImpl, listing, { productId, collectionIds, variantImages: true });
  } catch (error) {
    // Variant images are a nicety: if Shopify refuses them, the draft is still made with the gallery images only.
    const usedVariantImages = listing.variants.some((variant) => variant.imageUrl);
    if (!usedVariantImages || !(error instanceof ShopifyAdminError) || !/file|media|image/i.test(error.message)) throw error;
    return upsertDraftProductOnce(env, fetchImpl, listing, { productId, collectionIds, variantImages: false });
  }
}

async function upsertDraftProductOnce(env, fetchImpl, listing, { productId = null, collectionIds = [], variantImages = true } = {}) {
  // Shopify can't share one stock count between variants. Personalization price levels are extra variants of the
  // same physical item, so they (and the Standard variants) must never carry their own stock counts.
  if (listing.personalizationLevels?.length && listing.variants.some((v) => v.inventoryTracked === true)) {
    throw new ShopifyAdminError(400, "Personalization price levels can't be used on stock-tracked variants (each variant would get its own stock count and could oversell). Keep this product made to order.");
  }
  const input = {
    title: listing.title,
    status: "DRAFT",
    descriptionHtml: listing.descriptionHtml,
    productType: listing.productType,
    vendor: listing.vendor,
    tags: listing.tags,
    seo: { title: listing.seoTitle, description: listing.seoDescription },
    productOptions: listing.options.map((option) => ({ name: option.name, values: option.values.map((value) => ({ name: value })) })),
    // Made to order: inventory isn't tracked, so the product never shows as sold out.
    // Unit cost is only sent once the supplier cost has been verified.
    variants: listing.variants.map((variant) => ({
      optionValues: variant.optionValues,
      price: Number(variant.price).toFixed(2),
      sku: variant.sku,
      inventoryItem: { tracked: false, ...(listing.requiresShipping === false ? { requiresShipping: false } : {}), ...(variant.verifiedCost ? { cost: Number(variant.verifiedCost).toFixed(2) } : {}) },
      inventoryPolicy: "CONTINUE",
      ...(variantImages && variant.imageUrl ? { file: { originalSource: variant.imageUrl, contentType: "IMAGE", alt: listing.images.find((i) => i.url === variant.imageUrl)?.alt || listing.title } } : {})
    })),
    ...(collectionIds.length ? { collections: collectionIds } : {}),
    // Machine-readable fulfillment route, used by the Studio's routing audit (never shown on the storefront).
    ...(listing.fulfillmentRoute ? { metafields: [{ namespace: "iconic_studio", key: "fulfillment_route", type: "single_line_text_field", value: listing.fulfillmentRoute }] } : {}),
    files: listing.images.map((image) => ({ originalSource: image.url, alt: image.alt, contentType: "IMAGE" }))
  };
  const data = await graphql(env, fetchImpl, PRODUCT_SET, { input, identifier: productId ? { id: productId } : null });
  const result = data.productSet;
  if (result.userErrors?.length) throw new ShopifyAdminError(400, `Shopify: ${result.userErrors.map((e) => e.message).join("; ")}`, result.userErrors);
  if (result.product?.status !== "DRAFT") throw new ShopifyAdminError(500, "Safety check: Shopify product is not a draft.");
  return result.product;
}

// ---- Safe re-sync ----
// What the Studio controls on a draft, read back from Shopify. After each sync the Studio keeps this snapshot; before
// the next one it reads the product again, so edits made in Shopify in between are found and shown, never silently
// overwritten. Live and archived products are never changed by the draft sync; explicit archival is separate.
async function syncState(env, fetchImpl, productGid) {
  const data = await graphql(env, fetchImpl, `query($id: ID!) {
    product(id: $id) {
      id status title descriptionHtml productType tags seo { title description }
      variants(first: 250) { nodes { sku price } }
    }
  }`, { id: productGid });
  return data.product || null;
}

const plainText = (html) => String(html || "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

function syncSnapshot(product) {
  return {
    title: String(product.title || "").trim(),
    description: plainText(product.descriptionHtml),
    productType: String(product.productType || ""),
    tags: [...(product.tags || [])].map(String).sort(),
    seoTitle: String(product.seo?.title || ""),
    seoDescription: String(product.seo?.description || ""),
    prices: Object.fromEntries((product.variants?.nodes || []).map((v) => [String(v.sku || ""), Number(v.price).toFixed(2)]))
  };
}

// Fields that differ between the snapshot taken at the last sync and Shopify now (empty: nothing was edited).
function syncDifferences(last, now) {
  const out = [];
  const LABELS = { title: "Title", description: "Description", productType: "Product type", seoTitle: "SEO title", seoDescription: "SEO description" };
  for (const [key, label] of Object.entries(LABELS)) if ((last[key] ?? "") !== (now[key] ?? "")) out.push({ field: key, label, shopify: String(now[key] ?? "").slice(0, 160) });
  if ((last.tags || []).join("|") !== (now.tags || []).join("|")) out.push({ field: "tags", label: "Tags", shopify: (now.tags || []).join(", ").slice(0, 160) });
  const skus = [...new Set([...Object.keys(last.prices || {}), ...Object.keys(now.prices || {})])];
  const priced = skus.filter((sku) => (last.prices || {})[sku] !== (now.prices || {})[sku]);
  if (priced.length) out.push({ field: "prices", label: "Variants or prices", shopify: priced.slice(0, 6).map((sku) => `${sku || "(no SKU)"}: ${now.prices?.[sku] ? `$${now.prices[sku]}` : "removed"}`).join(", ") + (priced.length > 6 ? ` and ${priced.length - 6} more` : "") });
  return out;
}

// Every variant of a product (id, sku), paging past productSet's first 100.
async function allVariants(env, fetchImpl, productGid) {
  const out = [];
  let after = null;
  for (let page = 0; page < 12; page += 1) {
    const data = await graphql(env, fetchImpl, `query($id: ID!, $after: String) { product(id: $id) { variants(first: 250, after: $after) { nodes { id sku } pageInfo { hasNextPage endCursor } } } }`, { id: productGid, after });
    out.push(...data.product.variants.nodes);
    if (!data.product.variants.pageInfo.hasNextPage) break;
    after = data.product.variants.pageInfo.endCursor;
  }
  return out;
}

// Finds a collection by exact title or creates it (Shopify creates it unpublished).
async function ensureCollection(env, fetchImpl, title) {
  const escaped = String(title).replace(/["\\]/g, "\\$&");
  const found = await graphql(env, fetchImpl, `query($q: String!) { collections(first: 10, query: $q) { nodes { id title } } }`, { q: `title:"${escaped}"` });
  const match = found.collections.nodes.find((node) => node.title.toLowerCase() === String(title).toLowerCase());
  if (match) return { ...match, created: false };
  const created = await graphql(env, fetchImpl, `mutation($collection: CollectionCreateInput!) { collectionCreate(collection: $collection) { collection { id title } userErrors { field message } } }`, { collection: { title } });
  if (created.collectionCreate.userErrors?.length) throw new ShopifyAdminError(400, `Shopify: ${created.collectionCreate.userErrors[0].message}`);
  return { ...created.collectionCreate.collection, created: true };
}

// Shopify collections with product counts (read_products).
async function listCollections(env, fetchImpl) {
  const data = await graphql(env, fetchImpl, `query { collections(first: 100, sortKey: TITLE) { nodes { id title handle updatedAt productsCount { count } } } }`);
  return data.collections.nodes.map((c) => ({ id: c.id, numericId: c.id.split("/").pop(), title: c.title, handle: c.handle, updatedAt: c.updatedAt, products: c.productsCount?.count ?? null }));
}

// Renames a collection (write_products). Only the title changes: the handle, and so the URL, stays the same.
async function renameCollection(env, fetchImpl, id, title) {
  const clean = String(title || "").replace(/\s+/g, " ").trim().slice(0, 255);
  if (!clean) throw new ShopifyAdminError(400, "Give the collection a name.");
  if (!/^gid:\/\/shopify\/Collection\/\d+$/.test(String(id))) throw new ShopifyAdminError(400, "Unknown collection.");
  const data = await graphql(env, fetchImpl, `mutation($input: CollectionInput!) { collectionUpdate(input: $input) { collection { id title handle } userErrors { field message } } }`, { input: { id, title: clean } });
  if (data.collectionUpdate.userErrors?.length) throw new ShopifyAdminError(400, `Shopify: ${data.collectionUpdate.userErrors[0].message}`);
  return data.collectionUpdate.collection;
}

// Finds a collection by exact title (case-insensitive), or null.
async function findCollectionByTitle(env, fetchImpl, title) {
  const escaped = String(title).replace(/["\\]/g, "\\$&");
  const found = await graphql(env, fetchImpl, `query($q: String!) { collections(first: 10, query: $q) { nodes { id title handle } } }`, { q: `title:"${escaped}"` });
  return found.collections.nodes.find((node) => node.title.toLowerCase() === String(title).toLowerCase()) || null;
}

// Updates only "Cost per item" (inventory item unit cost) on existing variants; needs write_products.
async function updateVariantCosts(env, fetchImpl, productGid, updates) {
  const data = await graphql(env, fetchImpl, `mutation($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
    productVariantsBulkUpdate(productId: $productId, variants: $variants) {
      productVariants { id sku inventoryItem { unitCost { amount currencyCode } } }
      userErrors { field message }
    }
  }`, { productId: productGid, variants: updates.map((u) => ({ id: u.variantGid, inventoryItem: { cost: Number(u.cost).toFixed(2) } })) });
  const result = data.productVariantsBulkUpdate;
  if (result.userErrors?.length) throw new ShopifyAdminError(400, `Shopify: ${result.userErrors.map((e) => e.message).join("; ")}`);
  return result.productVariants;
}

// Read-only: what Shopify actually stored for a Studio draft.
async function draftDetails(env, fetchImpl, productGid) {
  const data = await graphql(env, fetchImpl, `query($id: ID!) {
    product(id: $id) {
      id title handle status productType vendor tags onlineStoreUrl publishedAt
      seo { title description }
      media(first: 20) { nodes { mediaContentType status alt } }
      collections(first: 10) { nodes { title } }
      variants(first: 100) { nodes { sku price inventoryPolicy inventoryItem { tracked unitCost { amount } } } }
    }
  }`, { id: productGid });
  return data.product;
}

// Explicit removal only; never publish, permanently delete, or change listing content.
async function archiveProduct(env, fetchImpl, productGid) {
  if (!/^gid:\/\/shopify\/Product\/\d+$/.test(String(productGid))) throw new ShopifyAdminError(400, "Invalid linked Shopify product ID.");
  const current = (await graphql(env, fetchImpl, "query($id: ID!) { product(id: $id) { id status } }", { id: productGid })).product;
  if (!current) return { status: "missing" };
  if (current.id !== productGid) throw new ShopifyAdminError(409, "Linked product identity could not be verified.");
  if (current.status === "ARCHIVED") return { status: "ARCHIVED", alreadyArchived: true };
  const data = await graphql(env, fetchImpl, `mutation ArchiveProduct($product: ProductUpdateInput!) {
    productUpdate(product: $product) { product { id status } userErrors { field message } }
  }`, { product: { id: productGid, status: "ARCHIVED" } });
  const result = data.productUpdate;
  if (result?.userErrors?.length) throw new ShopifyAdminError(400, result.userErrors.map(e => e.message).join("; "));
  if (result?.product?.id !== productGid || result.product.status !== "ARCHIVED") throw new ShopifyAdminError(502, "Shopify did not confirm that the linked product was archived.");
  return { status: "ARCHIVED" };
}

function adminProductUrl(env, productGid) {
  const { domain } = adminConfig(env);
  const id = String(productGid).split("/").pop();
  return `https://${domain}/admin/products/${id}`;
}

module.exports = { archiveProduct, syncState, syncSnapshot, syncDifferences, allVariants, hasScope, scopesNotCoveredBy, clearToken, tokenScopes, updateVariantCosts, draftDetails, REQUIRED_SCOPES, connectionCheck, adminConfig, accessToken, graphql, shopInfo, upsertDraftProduct, ensureCollection, listCollections, renameCollection, findCollectionByTitle, adminProductUrl, ShopifyAdminError };
