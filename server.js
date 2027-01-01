"use strict";

const http = require("node:http");
const path = require("node:path");
const { readFile } = require("node:fs/promises");

const { handleStudioRequest } = require("./studio/routes");
const { redact } = require("./studio/redact");
const storefrontAccess = require("./studio/storefront-access");

const PUBLIC_ROOT = path.join(__dirname, "public");
const MAX_BODY_BYTES = 64 * 1024;
// Keep in sync with the /studio headers in vercel.json.
const STUDIO_PAGE_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' https: data: blob:; connect-src 'self' https://vercel.com https://*.private.blob.vercel-storage.com; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; upgrade-insecure-requests"
};
const PUBLIC_FILES = new Map([
  ["/", "index.html"],
  ["/index.html", "index.html"],
  ["/styles.css", "styles.css"],
  ["/app.js", "app.js"],
  ["/policy.js", "policy.js"],
  ["/policies", "policy.html"],
  ["/personalize.js", "personalize.js"],
  ["/quote", "quote.html"],
  ["/quote.js", "quote.js"],
  ["/proof.js", "proof.js"],
  ["/studio/personalization", "studio/index.html"],
  ["/studio/personalization.js", "studio/personalization.js"],
  ["/iconic-logo.png", "iconic-logo.png"],
  ["/iconic-favicon.png", "iconic-favicon.png"],
  ["/iconic-favicon.svg", "iconic-favicon.svg"],
  ["/iconic-studios-logo.png", "iconic-studios-logo.png"],
  ["/og-image.png", "og-image.png"],
  ["/robots.txt", "robots.txt"],
  ["/llms.txt", "llms.txt"],
  ["/brand/iconic-design-studios-wordmark-navy.png", "brand/iconic-design-studios-wordmark-navy.png"],
  ["/brand/iconic-design-studios-wordmark-white.png", "brand/iconic-design-studios-wordmark-white.png"],
  ["/brand/iconic-design-shoppe-wordmark-navy.png", "brand/iconic-design-shoppe-wordmark-navy.png"],
  ["/brand/iconic-design-shoppe-wordmark-white.png", "brand/iconic-design-shoppe-wordmark-white.png"],
  ["/brand/iconic-design-shoppe-wordmark-navy.svg", "brand/iconic-design-shoppe-wordmark-navy.svg"],
  ["/brand/iconic-design-shoppe-wordmark-white.svg", "brand/iconic-design-shoppe-wordmark-white.svg"],
  ["/brand/iconic-design-shoppe-square.svg", "brand/iconic-design-shoppe-square.svg"],
  ["/brand/iconic-design-shoppe-social.svg", "brand/iconic-design-shoppe-social.svg"],
  ["/studio", "studio/index.html"],
  ["/studio/", "studio/index.html"],
  ["/studio/catalog", "studio/index.html"],
  ["/studio/library", "studio/index.html"],
  ["/studio/suppliers", "studio/index.html"],
  ["/studio/product-library.js", "studio/product-library.js"],
  ["/studio/mockups", "studio/index.html"],
  ["/studio/mockups.js", "studio/mockups.js"],
  ["/studio/mockup-engine.js", "studio/mockup-engine.js"],
  ["/studio/live-preview.js", "studio/live-preview.js"],
  ["/studio/selections", "studio/index.html"],
  ["/studio/index.html", "studio/index.html"],
  ["/studio/studio.css", "studio/studio.css"],
  ["/studio/studio.js", "studio/studio.js"],
  ["/studio/designs", "studio/index.html"],
  ["/studio/customize", "studio/index.html"],
  ["/studio/collections", "studio/index.html"],
  ["/studio/settings", "studio/index.html"],
  ["/studio/products", "studio/index.html"],
  ["/studio/products.js", "studio/products.js"],
  ["/studio/workflows", "studio/index.html"],
  ["/studio/workflows.js", "studio/workflows.js"],
  ["/studio/quality", "studio/index.html"],
  ["/studio/placements", "studio/index.html"],
  ["/studio/fulfillment", "studio/index.html"],
  ["/studio/launch", "studio/index.html"],
  ["/studio/orders", "studio/index.html"],
  ["/studio/orders.js", "studio/orders.js"],
  ["/studio/launch.js", "studio/launch.js"],
  ["/studio/automation.js", "studio/automation.js"],
  ["/studio/design-tools.js", "studio/design-tools.js"],
  ["/studio/designs.js", "studio/designs.js"],
  ["/studio/library-tools.js", "studio/library-tools.js"],
  ["/studio/customize.js", "studio/customize.js"],
  ["/studio/vendor/blob-upload.js", "studio/vendor/blob-upload.js"],
  ...["shirts", "signs", "tumblers", "jewelry", "handbags", "glassware", "leather", "cutting-boards", "planners", "home-living", "personalized", "rhinestone-earrings"]
    .map((name) => [`/images/${name}.jpg`, `images/${name}.jpg`])
]);

const CART_FIELDS = `id checkoutUrl totalQuantity cost { subtotalAmount { amount currencyCode } }
  lines(first: 100) {
    nodes {
      id quantity
      merchandise { ... on ProductVariant { id title price { amount currencyCode } product { title featuredImage { url altText } } } }
      attributes { key value }
    }
  }`;

// Store policies from Shopify (the source of truth), shown on /policies/<handle>.
const POLICIES_QUERY = `query StorePolicies {
  shop {
    privacyPolicy { title handle body }
    refundPolicy { title handle body }
    shippingPolicy { title handle body }
    termsOfService { title handle body }
  }
}`;

// Policy HTML is the merchant's own content, but strip anything executable before serving it.
function cleanPolicyHtml(html) {
  return String(html || "")
    .replace(/<(script|style|iframe|object|embed|form)[\s\S]*?<\/\1>/gi, "")
    .replace(/<(script|iframe|object|embed|form|meta|link)[^>]*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|src)\s*=\s*("|')\s*javascript:[^"']*\2/gi, "$1=\"#\"");
}

const CATALOG_QUERY = `query StoreCatalog($productCursor: String, $collectionCursor: String) {
  products(first: 100, after: $productCursor, sortKey: BEST_SELLING) {
    nodes {
      id title handle description descriptionHtml productType availableForSale
      seo { title description }
      featuredImage { url altText }
      images(first: 10) { nodes { url altText } }
      priceRange { minVariantPrice { amount currencyCode } maxVariantPrice { amount currencyCode } }
      collections(first: 25) { nodes { id title handle } }
      variants(first: 100) {
        nodes { id title availableForSale price { amount currencyCode } selectedOptions { name value } image { url altText } }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
  collections(first: 100, after: $collectionCursor, sortKey: TITLE) {
    nodes { id title handle description }
    pageInfo { hasNextPage endCursor }
  }
}`;

const DISCOVERY_PRODUCT_QUERY = `query DiscoveryProduct($handle: String!) {
  product(handle: $handle) {
    title handle description productType availableForSale
    seo { title description }
    featuredImage { url altText }
    images(first: 5) { nodes { url altText } }
    priceRange { minVariantPrice { amount currencyCode } maxVariantPrice { amount currencyCode } }
    variants(first: 100) { nodes { id title availableForSale price { amount currencyCode } selectedOptions { name value } } pageInfo { hasNextPage } }
  }
}`;

const SITEMAP_QUERY = `query SitemapProducts($cursor: String) {
  products(first: 250, after: $cursor) { nodes { handle updatedAt } pageInfo { hasNextPage endCursor } }
}`;

const SITE_ORIGIN = "https://www.iconicdesignshoppe.com";
const POLICY_PATHS = ["/policies/shipping-policy", "/policies/refund-policy", "/policies/privacy-policy", "/policies/terms-of-service"];

function xmlEscape(value) {
  return String(value).replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]);
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(JSON.stringify(payload));
}

function getShopifyConfig(env) {
  const rawDomain = String(env.SHOPIFY_STORE_DOMAIN || "").trim();
  const privateToken = String(env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN || "").trim();
  const publicToken = String(env.SHOPIFY_STOREFRONT_ACCESS_TOKEN || "").trim();
  const token = privateToken || publicToken;
  const tokenHeader = privateToken ? "Shopify-Storefront-Private-Token" : "X-Shopify-Storefront-Access-Token";
  const apiVersion = String(env.SHOPIFY_API_VERSION || "2026-10").trim();
  if (!rawDomain || !token) throw new HttpError(503, "Shopify is not configured on the server.");

  const domain = rawDomain.replace(/^https?:\/\//i, "").replace(/\/$/, "");
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(domain)) {
    throw new HttpError(500, "SHOPIFY_STORE_DOMAIN must be a *.myshopify.com hostname.");
  }
  if (!/^\d{4}-\d{2}$/.test(apiVersion)) throw new HttpError(500, "SHOPIFY_API_VERSION is invalid.");
  return { domain, token, tokenHeader, apiVersion };
}

async function shopifyRequest(env, fetchImpl, query, variables = {}) {
  const { domain, token, tokenHeader, apiVersion } = getShopifyConfig(env);
  let response;
  try {
    response = await fetchImpl(`https://${domain}/api/${apiVersion}/graphql.json`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [tokenHeader]: token
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(15000)
    });
  } catch {
    throw new HttpError(502, "Shopify could not be reached. Please try again.");
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new HttpError(502, "Shopify returned an unreadable response.");
  }
  if (!response.ok || result.errors?.length) {
    throw new HttpError(502, "Shopify could not complete that request.");
  }
  return result.data;
}

async function readJson(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) throw new HttpError(413, "Request body is too large.");
    chunks.push(chunk);
  }
  if (!bytes) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Request body must be valid JSON.");
  }
}

function requireShopifyId(value, type, label) {
  if (typeof value !== "string" || !value.startsWith(`gid://shopify/${type}/`) || value.length > 512) {
    throw new HttpError(400, `${label} is invalid.`);
  }
  return value;
}

function validateAddLines(lines) {
  if (!Array.isArray(lines) || lines.length < 1 || lines.length > 100) {
    throw new HttpError(400, "Provide between 1 and 100 cart lines.");
  }
  return lines.map((line) => {
    const merchandiseId = requireShopifyId(line?.merchandiseId, "ProductVariant", "Variant ID");
    const quantity = Number(line?.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      throw new HttpError(400, "Quantity must be between 1 and 99.");
    }
    // A personalized line names its personalization; its variant, quantity and attributes are then set by the
    // server from the stored personalization (never from the browser).
    if (line?.personalization !== undefined) return { merchandiseId, quantity, personalization: String(line.personalization).slice(0, 40), fee: line.fee === true };
    return { merchandiseId, quantity };
  });
}

// Lines without a personalization are passed through exactly as before; the personalization module (and its
// database) is only loaded when a line names one.
async function resolveCartLines(request, lines, env) {
  if (!lines.some((line) => line.personalization !== undefined)) return lines;
  const { getDatabase } = require("./studio/db");
  const { cartLinesForRequest } = require("./studio/personalization-service");
  const { existingSession } = require("./studio/personalization-api");
  const auth = require("./studio/auth");
  const db = await getDatabase(env);
  const session = auth.isAuthenticated(request, env) ? null : existingSession(request);
  if (!session && !auth.isAuthenticated(request, env)) throw new HttpError(400, "That personalization has expired. Please personalize the item again.");
  try {
    return await cartLinesForRequest(db, lines, session);
  } catch (error) {
    throw new HttpError(error.status || 400, error.message);
  }
}

function assertMutationSucceeded(payload) {
  if (payload?.userErrors?.length) throw new HttpError(400, payload.userErrors[0].message);
  if (!payload?.cart) throw new HttpError(502, "Shopify did not return an updated cart.");
  return payload.cart;
}

async function handleApi(request, response, url, env, fetchImpl) {
  if (url.pathname === "/api/personalize" || url.pathname.startsWith("/api/personalize/")) {
    const { handlePersonalizePublic } = require("./studio/personalization-api");
    return handlePersonalizePublic(request, response, url, env, fetchImpl);
  }

  if (url.pathname === "/api/discovery") {
    if (request.method !== "GET" && request.method !== "HEAD") throw new HttpError(405, "Method not allowed.");
    // Deliberately ignore authentication: this is the public view, even for the Studio owner.
    const shop = await storefrontAccess.access({ headers: {} }, env);
    const { describeProduct, renderProductPage } = require("./discovery");
    if (url.searchParams.get("kind") === "feed") {
      if (!shop.catalogPublic) return sendJson(response, 404, { error: "Public catalog is not available." });
      const data = await shopifyRequest(env, fetchImpl, CATALOG_QUERY, { productCursor: url.searchParams.get("cursor") || null, collectionCursor: null });
      return sendJson(response, 200, {
        store: "Iconic Design Shoppe", catalogOnly: !shop.open,
        products: data.products.nodes.filter((p) => p.featuredImage?.url || p.images?.nodes?.length).map((p) => describeProduct(p, shop.open)),
        nextCursor: data.products.pageInfo.hasNextPage ? data.products.pageInfo.endCursor : null
      });
    }
    const handle = url.searchParams.get("handle") || "";
    if (!/^[a-z0-9][a-z0-9-]{0,254}$/i.test(handle)) throw new HttpError(404, "Not found.");
    const shell = await readFile(path.join(PUBLIC_ROOT, "index.html"), "utf8");
    const headers = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
    if (!shop.catalogPublic) {
      response.writeHead(200, { ...headers, "X-Robots-Tag": "noindex, nofollow" });
      return response.end(request.method === "HEAD" ? undefined : shell);
    }
    let data;
    try { data = await shopifyRequest(env, fetchImpl, DISCOVERY_PRODUCT_QUERY, { handle }); }
    catch {
      response.writeHead(503, { ...headers, "Retry-After": "60", "X-Robots-Tag": "noindex" });
      return response.end(request.method === "HEAD" ? undefined : shell);
    }
    if (!data.product || !(data.product.featuredImage?.url || data.product.images?.nodes?.length)) {
      response.writeHead(404, { ...headers, "X-Robots-Tag": "noindex" });
      return response.end(request.method === "HEAD" ? undefined : shell);
    }
    response.writeHead(200, headers);
    return response.end(request.method === "HEAD" ? undefined : renderProductPage(shell, data.product, shop.open));
  }

  if (request.method === "GET" && url.pathname === "/api/status") {
    const hasToken = String(env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN || "").trim()
      || String(env.SHOPIFY_STOREFRONT_ACCESS_TOKEN || "").trim();
    const shop = await storefrontAccess.access(request, env);
    return sendJson(response, 200, {
      configured: Boolean(String(env.SHOPIFY_STORE_DOMAIN || "").trim() && hasToken),
      shop: shop.mode
    });
  }

  if (request.method === "GET" && url.pathname === "/api/policies") {
    const data = await shopifyRequest(env, fetchImpl, POLICIES_QUERY);
    const shop = data.shop || {};
    const policies = [shop.shippingPolicy, shop.refundPolicy, shop.privacyPolicy, shop.termsOfService]
      .filter((policy) => policy && String(policy.body || "").trim())
      .map((policy) => ({ title: policy.title, handle: policy.handle, body: cleanPolicyHtml(policy.body) }));
    return sendJson(response, 200, { policies });
  }

  if (request.method === "GET" && url.pathname === "/api/sitemap") {
    // Products are listed only once the shop is open to the public.
    const open = (await storefrontAccess.access({ headers: {} }, env)).catalogPublic;
    const urls = ["/", ...POLICY_PATHS].map((loc) => ({ loc }));
    if (open) {
      urls.splice(1, 0, { loc: "/collections/all" });
      let cursor = null;
      for (let page = 0; page < 20; page += 1) {
        const data = await shopifyRequest(env, fetchImpl, SITEMAP_QUERY, { cursor });
        for (const product of data.products.nodes) urls.push({ loc: `/products/${encodeURIComponent(product.handle)}`, lastmod: product.updatedAt });
        if (!data.products.pageInfo.hasNextPage) break;
        cursor = data.products.pageInfo.endCursor;
      }
    }
    const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${xmlEscape(SITE_ORIGIN + u.loc)}</loc>${u.lastmod ? `<lastmod>${xmlEscape(u.lastmod.slice(0, 10))}</lastmod>` : ""}</url>`).join("\n")}\n</urlset>\n`;
    response.writeHead(200, { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff" });
    return response.end(body);
  }

  // Until the owner opens the shop, products and the bag exist only for the signed-in owner (private preview).
  const isShopRoute = url.pathname === "/api/catalog" || url.pathname === "/api/cart";
  const shop = isShopRoute ? await storefrontAccess.access(request, env) : null;
  if (shop && !shop.allowed && !(url.pathname === "/api/catalog" && request.method === "GET" && shop.catalogPublic)) {
    if (url.pathname === "/api/catalog" && request.method === "GET") {
      const none = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } };
      return sendJson(response, 200, { closed: true, products: none, collections: none });
    }
    throw new HttpError(403, "The shop opens soon. Purchasing isn't available yet.");
  }

  if (request.method === "GET" && url.pathname === "/api/catalog") {
    const productCursor = url.searchParams.get("productCursor") || null;
    const collectionCursor = url.searchParams.get("collectionCursor") || null;
    const catalog = await shopifyRequest(env, fetchImpl, CATALOG_QUERY, { productCursor, collectionCursor });
    // Product descriptions come from the Studio, but strip anything executable before the storefront renders them.
    for (const product of catalog.products?.nodes || []) if (product.descriptionHtml) product.descriptionHtml = cleanPolicyHtml(product.descriptionHtml);
    return sendJson(response, 200, catalog);
  }

  if (request.method === "GET" && url.pathname === "/api/cart") {
    const cartId = requireShopifyId(url.searchParams.get("id"), "Cart", "Cart ID");
    const result = await shopifyRequest(
      env,
      fetchImpl,
      `query StoreCart($id: ID!) { cart(id: $id) { ${CART_FIELDS} } }`,
      { id: cartId }
    );
    if (!result.cart) throw new HttpError(404, "Cart not found.");
    return sendJson(response, 200, { cart: result.cart });
  }

  if (request.method === "POST" && url.pathname === "/api/cart") {
    const body = await readJson(request);
    const lines = await resolveCartLines(request, validateAddLines(body.lines), env);
    let data;
    let payload;
    if (body.cartId) {
      const cartId = requireShopifyId(body.cartId, "Cart", "Cart ID");
      data = await shopifyRequest(
        env,
        fetchImpl,
        `mutation AddCartLines($cartId: ID!, $lines: [CartLineInput!]!) { cartLinesAdd(cartId: $cartId, lines: $lines) { cart { ${CART_FIELDS} } userErrors { message } } }`,
        { cartId, lines }
      );
      payload = data.cartLinesAdd;
    } else {
      data = await shopifyRequest(
        env,
        fetchImpl,
        `mutation CreateCart($input: CartInput!) { cartCreate(input: $input) { cart { ${CART_FIELDS} } userErrors { message } } }`,
        { input: { lines } }
      );
      payload = data.cartCreate;
    }
    return sendJson(response, 200, { cart: assertMutationSucceeded(payload) });
  }

  if (request.method === "PATCH" && url.pathname === "/api/cart") {
    const body = await readJson(request);
    const cartId = requireShopifyId(body.cartId, "Cart", "Cart ID");
    if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > 100) {
      throw new HttpError(400, "Provide between 1 and 100 cart lines.");
    }
    const lines = body.lines.map((line) => {
      const id = requireShopifyId(line?.id, "CartLine", "Cart line ID");
      const quantity = Number(line?.quantity);
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
        throw new HttpError(400, "Quantity must be between 1 and 99.");
      }
      return { id, quantity };
    });
    const data = await shopifyRequest(
      env,
      fetchImpl,
      `mutation UpdateCartLines($cartId: ID!, $lines: [CartLineUpdateInput!]!) { cartLinesUpdate(cartId: $cartId, lines: $lines) { cart { ${CART_FIELDS} } userErrors { message } } }`,
      { cartId, lines }
    );
    return sendJson(response, 200, { cart: assertMutationSucceeded(data.cartLinesUpdate) });
  }

  if (request.method === "DELETE" && url.pathname === "/api/cart") {
    const body = await readJson(request);
    const cartId = requireShopifyId(body.cartId, "Cart", "Cart ID");
    if (!Array.isArray(body.lineIds) || body.lineIds.length < 1 || body.lineIds.length > 250) {
      throw new HttpError(400, "Provide between 1 and 250 cart line IDs.");
    }
    const lineIds = body.lineIds.map((id) => requireShopifyId(id, "CartLine", "Cart line ID"));
    const data = await shopifyRequest(
      env,
      fetchImpl,
      `mutation RemoveCartLines($cartId: ID!, $lineIds: [ID!]!) { cartLinesRemove(cartId: $cartId, lineIds: $lineIds) { cart { ${CART_FIELDS} } userErrors { message } } }`,
      { cartId, lineIds }
    );
    return sendJson(response, 200, { cart: assertMutationSucceeded(data.cartLinesRemove) });
  }

  throw new HttpError(404, "API route not found.");
}

function contentType(file) {
  if (file.endsWith(".html")) return "text/html; charset=utf-8";
  if (file.endsWith(".css")) return "text/css; charset=utf-8";
  if (file.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (file.endsWith(".svg")) return "image/svg+xml";
  if (file.endsWith(".png")) return "image/png";
  if (file.endsWith(".jpg")) return "image/jpeg";
  if (file.endsWith(".txt")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

function createServer({ env = process.env, fetchImpl = fetch } = {}) {
  return http.createServer(async (request, response) => {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    const url = new URL(request.url, "http://localhost");
    try {
      if (url.pathname === "/api/studio" || url.pathname.startsWith("/api/studio/")) {
        await handleStudioRequest(request, response, url, env, fetchImpl);
        return;
      }
      const discoveryMatch = /^\/products\/([a-z0-9-]+)\/?$/i.exec(url.pathname);
      if (discoveryMatch || url.pathname === "/product-feed.json") {
        url.searchParams.set("kind", discoveryMatch ? "product" : "feed");
        if (discoveryMatch) url.searchParams.set("handle", discoveryMatch[1]);
        url.pathname = "/api/discovery";
        await handleApi(request, response, url, env, fetchImpl);
        return;
      }
      if (url.pathname.startsWith("/api/")) {
        await handleApi(request, response, url, env, fetchImpl);
        return;
      }
      if (request.method !== "GET" && request.method !== "HEAD") throw new HttpError(405, "Method not allowed.");
      const file = PUBLIC_FILES.get(url.pathname)
        || (/^\/(products|collections)\/[^/]+\/?$/.test(url.pathname) ? "index.html" : null)
        || (/^\/policies\/[a-z0-9-]+\/?$/.test(url.pathname) ? "policy.html" : null)
        || (/^\/proof\/[A-Za-z0-9_-]{43}$/.test(url.pathname) ? "proof.html" : null);
      if (url.pathname === "/sitemap.xml") {
        url.pathname = "/api/sitemap";
        await handleApi(request, response, url, env, fetchImpl);
        return;
      }
      if (!file) throw new HttpError(404, "Not found.");
      const content = await readFile(path.join(PUBLIC_ROOT, file));
      const isStudio = file.startsWith("studio/");
      response.writeHead(200, {
        "Content-Type": contentType(file),
        "Cache-Control": isStudio ? "no-store" : file === "index.html" ? "no-cache" : "public, max-age=300",
        ...(isStudio ? STUDIO_PAGE_HEADERS : {}),
        ...(file === "proof.html" ? { "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "no-store" } : {})
      });
      response.end(request.method === "HEAD" ? undefined : content);
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      if (status >= 500) console.error("Request failed:", redact(error.message));
      if (!response.headersSent) sendJson(response, status, { error: error.message || "Unexpected server error." });
      else response.end();
    }
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const server = createServer();
  server.listen(port, "0.0.0.0", () => console.log(`Iconic Design Shoppe listening on ${port}`));
}

module.exports = { cleanPolicyHtml, createServer, handleApi, HttpError, sendJson };