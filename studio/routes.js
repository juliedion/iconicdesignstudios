"use strict";

const crypto = require("node:crypto");
const auth = require("./auth");
const { redact } = require("./redact");
const { createYoycolClient, readCredentials, YoycolError } = require("./yoycol");
const { getCatalog, summarizeVariants, normalizeProduct } = require("./catalog");
const { handleDataApi } = require("./api");

const MAX_BODY_BYTES = 8 * 1024;
const loginLimiter = auth.createLoginLimiter();

class StudioError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(response, status, payload, extraHeaders = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders
  });
  response.end(JSON.stringify(payload));
}

async function readJson(request) {
  if (request.body && typeof request.body === "object") return request.body;
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new StudioError(413, "Request body is too large.");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new StudioError(400, "Request body must be valid JSON.");
  }
}

async function readRaw(request, limit) {
  if (Buffer.isBuffer(request.rawBody)) return request.rawBody;
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new StudioError(413, "Request body is too large.");
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

// Reject cross-site POSTs (in addition to SameSite=Strict cookies).
function assertSameOrigin(request) {
  const origin = request.headers.origin;
  const host = request.headers["x-forwarded-host"] || request.headers.host;
  if (!origin) return;
  let originHost;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new StudioError(403, "Request origin is not allowed.");
  }
  if (originHost !== host) throw new StudioError(403, "Request origin is not allowed.");
}

function yoycolClient(env, fetchImpl) {
  const credentials = readCredentials(env);
  if (!credentials) throw new StudioError(503, "Yoycol API keys are not configured. Add YOYCOL_ACCESS_KEY and YOYCOL_SECRET_KEY.");
  return createYoycolClient({ ...credentials, fetchImpl });
}

function studioPath(url) {
  if (url.pathname.startsWith("/api/studio/")) return url.pathname.slice("/api/studio".length);
  const rewritten = url.searchParams.get("path");
  return rewritten ? `/${rewritten.replace(/^\/+/, "")}` : "/";
}

async function handleStudioApi(request, response, url, env = process.env, fetchImpl = fetch) {
  const route = studioPath(url);
  const method = request.method;
  const authConfig = auth.readAuthConfig(env);

  // Public upgrade check: schema version and whether the last upgrade kept every record (no counts or data).
  if (method === "GET" && route === "/health") {
    const { getDatabase, describeDbError } = require("./db");
    try {
      const db = await getDatabase(env);
      const rows = await db.query("SELECT key, value FROM settings WHERE key IN ('schema_version', 'migration_log')", []);
      const value = (k) => rows.find((r) => r.key === k)?.value ?? null;
      const log = value("migration_log");
      return send(response, 200, { ok: true, schemaVersion: Number(value("schema_version")), lastUpgrade: log ? { from: log.from, to: log.to, at: log.at, backupTables: (log.backupTables || []).length, recordsPreserved: log.preserved === true } : null });
    } catch (error) {
      // Public: only the kind of failure and the Postgres error code. Server log: the redacted message.
      const info = describeDbError(error);
      const { redact } = require("./redact");
      console.error(`[studio] database unavailable: reason=${info.reason} stage=${info.stage} code=${info.code} status=${info.status} message=${redact(error?.message).slice(0, 300)}${error?.sourceError ? ` source=${redact(error.sourceError.message).slice(0, 200)}` : ""}`);
      return send(response, 503, { ok: false, error: "Database unavailable.", reason: info.reason, stage: info.stage, code: info.code, status: info.status });
    }
  }

  // Yoycol webhook (public, but every message must carry Yoycol's HMAC signature made with our API secret).
  // The raw body is read before anything parses it, because the signature covers the exact bytes.
  if (method !== "POST" && route === "/webhooks/yoycol") {
    // Not an event (Yoycol POSTs signed events). Noted so a URL check from Yoycol shows up in the diagnostics.
    const { getDatabase } = require("./db");
    const { noteWebhook, webhookShape } = require("./orders");
    try { await noteWebhook(await getDatabase(env), "rejected", `${method} request (Yoycol sends events by POST)`, webhookShape({ rawBody: Buffer.alloc(0), headers: request.headers, method })); } catch { /* diagnostics only */ }
    return send(response, 200, { ok: true });
  }
  if (method === "POST" && route === "/webhooks/yoycol") {
    const raw = await readRaw(request, 256 * 1024);
    const { getDatabase } = require("./db");
    const { handleWebhook } = require("./orders");
    const result = await handleWebhook({ env, fetchImpl, db: await getDatabase(env), rawBody: raw, headers: request.headers });
    return send(response, result.status, result.body);
  }

  if (method === "GET" && route === "/session") {
    return send(response, 200, {
      authenticated: auth.isAuthenticated(request, env),
      configured: { login: authConfig.configured, yoycol: Boolean(readCredentials(env)) }
    });
  }

  if (method === "POST" && route === "/login") {
    assertSameOrigin(request);
    if (!authConfig.configured) throw new StudioError(503, "Studio login is not set up yet. Run npm run studio:setup.");
    const key = auth.clientKey(request);
    if (loginLimiter.isBlocked(key)) throw new StudioError(429, "Too many sign-in attempts. Try again in 15 minutes.");
    const body = await readJson(request);
    const password = typeof body.password === "string" ? body.password : "";
    if (!password || password.length > 256 || !auth.verifyPassword(password, authConfig.passwordHash)) {
      loginLimiter.recordFailure(key);
      await new Promise((resolve) => setTimeout(resolve, 400));
      throw new StudioError(401, "That password isn't right.");
    }
    loginLimiter.reset(key);
    return send(response, 200, { authenticated: true }, {
      "Set-Cookie": auth.sessionCookie(auth.createSessionToken(authConfig.sessionSecret), request)
    });
  }

  if (method === "POST" && route === "/logout") {
    assertSameOrigin(request);
    return send(response, 200, { authenticated: false }, { "Set-Cookie": auth.clearedSessionCookie(request) });
  }

  // Everything below requires a signed-in session.
  if (!auth.isAuthenticated(request, env)) throw new StudioError(401, "Please sign in.");

  // Studio data (designs, collections, customized products, uploads, AI, research).
  if (!route.startsWith("/yoycol/")) {
    const handled = await handleDataApi({ request, response, route, url, env, fetchImpl, send, assertSameOrigin });
    if (handled) return;
    throw new StudioError(404, "Studio route not found.");
  }
  // Yoycol catalog browsing is read-only.
  if (method !== "GET") throw new StudioError(405, "The Yoycol catalog is read-only.");

  if (route === "/yoycol/status") {
    const client = yoycolClient(env, fetchImpl);
    const started = Date.now();
    const [levels, firstPage] = await Promise.all([client.listShippingLevels(), client.listProducts({ page: 1, size: 1 })]);
    return send(response, 200, {
      ok: true,
      latencyMs: Date.now() - started,
      checkedAt: new Date().toISOString(),
      sampleProduct: firstPage?.records?.[0] ? normalizeProduct(firstPage.records[0]).name : null,
      shippingLevels: (levels || []).map((level) => ({ code: level.code, name: level.enName, description: level.enDescription }))
    });
  }

  if (route === "/yoycol/catalog") {
    const catalog = await getCatalog(yoycolClient(env, fetchImpl), { refresh: url.searchParams.get("refresh") === "1" });
    return send(response, 200, {
      products: catalog.products,
      facets: catalog.facets,
      total: catalog.products.length,
      syncedAt: new Date(catalog.syncedAt).toISOString(),
      durationMs: catalog.durationMs,
      cached: catalog.cached
    });
  }

  const productMatch = route.match(/^\/yoycol\/products\/(\d{1,20})$/);
  if (productMatch) {
    const client = yoycolClient(env, fetchImpl);
    const detail = await client.getProduct(productMatch[1], { includeVariants: true });
    if (!detail?.product) throw new StudioError(404, "Product not found.");
    const product = normalizeProduct(detail.product);
    const [sizeGuide, templates] = await Promise.all([
      client.getSizeGuide(productMatch[1]).catch(() => null),
      client.listTemplates({ page: 1, size: 20, spuCode: product.spuCode }).catch(() => null)
    ]);
    const variants = (detail.variants || []).map((variant) => ({
      id: variant.id,
      skuCode: variant.skuCode,
      color: variant.color || "",
      colorRgb: variant.colorRgb || "",
      size: variant.size || "",
      price: variant.salesPrice ?? null,
      currency: variant.currency || "USD",
      weightKg: variant.weight ?? null,
      sellable: variant.onlineStatus !== false
    }));
    return send(response, 200, {
      product,
      variants,
      summary: summarizeVariants(detail.variants || []),
      sizeGuide: sizeGuide && (sizeGuide.sizeGuide || sizeGuide.sizeExplainImage)
        ? { type: sizeGuide.sizeGuideType, content: sizeGuide.sizeGuide || "", image: sizeGuide.sizeExplainImage || "" }
        : null,
      templates: (templates?.records || []).map((template) => ({
        id: template.id,
        designCode: template.designCode,
        name: template.designName,
        previewImage: template.previewImage,
        updatedAt: template.updatedAt
      }))
    });
  }

  if (route === "/yoycol/shipping") {
    const sku = String(url.searchParams.get("sku") || "").trim();
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(sku)) throw new StudioError(400, "Choose a valid variant SKU.");
    const quotes = await yoycolClient(env, fetchImpl).getShippingQuotes(sku);
    const regions = (quotes || []).map((region) => ({
      code: region.regionCode,
      name: region.regionName,
      primary: Boolean(region.primaryRegion),
      levels: (region.levels || [])
        .map((level) => ({
          code: level.levelCode,
          name: level.levelName,
          description: level.description,
          firstItem: level.firstPrice,
          additionalItem: level.additionalPrice,
          speedRank: level.timeEffectPriority,
          receivedWithin10Days: level.tenDaysReceiveRate,
          receivedWithin30Days: level.thirtyDaysReceiveRate
        }))
        .sort((a, b) => (a.speedRank ?? 99) - (b.speedRank ?? 99))
    })).map((region) => ({
      ...region,
      // Yoycol returns null prices for services that can't ship this item to the region.
      unavailable: region.levels.filter((level) => level.firstItem === null || level.firstItem === undefined).map((level) => level.name || level.code),
      levels: region.levels.filter((level) => level.firstItem !== null && level.firstItem !== undefined)
    }));
    regions.sort((a, b) => Number(b.primary) - Number(a.primary) || String(a.name).localeCompare(String(b.name)));
    return send(response, 200, { sku, regions });
  }

  const templateMatch = route.match(/^\/yoycol\/templates\/(\d{1,20})$/);
  if (templateMatch) {
    return send(response, 200, { template: await yoycolClient(env, fetchImpl).getTemplate(templateMatch[1]) });
  }

  throw new StudioError(404, "Studio route not found.");
}

function studioRouteLabel(url) {
  return url.pathname.startsWith("/api/studio/") ? url.pathname : `/api/studio/${url.searchParams.get("path") || ""}`;
}

async function handleStudioRequest(request, response, url, env, fetchImpl) {
  try {
    await handleStudioApi(request, response, url, env, fetchImpl);
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    // Unexpected errors get a reference ID that matches the full details in the Vercel runtime logs.
    const requestId = status === 500 ? crypto.randomUUID().slice(0, 8) : null;
    if (status >= 500) console.error(redact(`Studio request failed [${requestId || status}] ${request.method} ${url.pathname}${url.search}: ${error?.stack || error}`));
    if (!response.headersSent) {
      send(response, status, {
        error: status === 500 ? `Unexpected server error while handling ${request.method} ${studioRouteLabel(url)} (reference ${requestId}). Details are in the Vercel runtime logs.` : redact(error.message),
        ...(requestId ? { requestId } : {}),
        ...(error instanceof YoycolError && error.code ? { yoycolCode: error.code } : {}),
        ...(status === 409 && error?.conflict ? { conflict: error.conflict } : {})
      });
    } else {
      response.end();
    }
  }
}

module.exports = { handleStudioApi, handleStudioRequest, StudioError };
