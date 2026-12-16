"use strict";

// Read-only Yoycol Open API v4 client.
// Docs: https://www.yoycol.com/api/2025/redoc (spec: /api/2025/v3/api-docs/open-api)
//
// The read-only client exposes no writes. Template creation (createYoycolTemplateWriter) and orders
// (createYoycolOrderClient) are separate, approval-gated clients.

const crypto = require("node:crypto");

const BASE_URL = "https://www.yoycol.com";
const API_PREFIX = "/api/2025/open/v4";
const SUCCESS_CODE = "100000";
const ALGORITHM = "HmacSHA256";
const API_VERSION = "4.0";
// Yoycol recommends <= 120 requests/minute for general endpoints.
const DEFAULT_MIN_INTERVAL_MS = 550;
const BUSY_CODES = new Set(["320014", "321006"]);

class YoycolError extends Error {
  constructor(message, { status = 502, code = "", retryable = false } = {}) {
    super(message);
    this.name = "YoycolError";
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

function createNonce() {
  return crypto.randomBytes(24).toString("base64url").replace(/[^0-9a-zA-Z]/g, "").slice(0, 32).padEnd(32, "0");
}

// Sorted "key=value&key=value" from the raw (unencoded) query values, as in Yoycol's signing guide.
function buildParamString(query = {}) {
  return Object.keys(query)
    .filter((key) => query[key] !== undefined && query[key] !== null && query[key] !== "")
    .sort()
    .map((key) => `${key}=${query[key]}`)
    .join("&");
}

function buildSignatureData({ method, path, timestamp, nonce, accessKey, query }) {
  let data = `method=${method}\npath=${path}\ntimestamp=${timestamp}\nnonce=${nonce}\naccessKey=${accessKey}\nalgorithm=${ALGORITHM}\nversion=${API_VERSION}`;
  const params = buildParamString(query);
  if (params) data += `\nparams=${params}`;
  return data;
}

function sign(signatureData, secretKey) {
  return crypto.createHmac("sha256", secretKey).update(signatureData, "utf8").digest("base64");
}

function readCredentials(env) {
  const accessKey = String(env.YOYCOL_ACCESS_KEY || "").trim();
  const secretKey = String(env.YOYCOL_SECRET_KEY || "").trim();
  return accessKey && secretKey ? { accessKey, secretKey } : null;
}

// Shared signed-request engine used by the read-only client and the approval-gated template writer.
function createRequester({
  accessKey,
  secretKey,
  fetchImpl = fetch,
  baseUrl = BASE_URL,
  now = Date.now,
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
  maxAttempts = 3,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
}) {
  if (!accessKey || !secretKey) throw new YoycolError("Yoycol API credentials are not configured.", { status: 503 });

  // Serialize requests so one function instance stays under Yoycol's recommended rate.
  let queue = Promise.resolve();
  let lastRequestAt = 0;
  function throttle() {
    const turn = queue.then(async () => {
      const wait = lastRequestAt + minIntervalMs - now();
      if (wait > 0) await sleep(wait);
      lastRequestAt = now();
    });
    queue = turn.catch(() => {});
    return turn;
  }

  async function attempt(method, endpoint, query, body) {
    await throttle();
    const path = `${API_PREFIX}${endpoint}`;
    const timestamp = String(now());
    const nonce = createNonce();
    const signature = sign(buildSignatureData({ method, path, timestamp, nonce, accessKey, query }), secretKey);
    const search = new URLSearchParams();
    for (const key of Object.keys(query).sort()) {
      if (query[key] !== undefined && query[key] !== null && query[key] !== "") search.set(key, String(query[key]));
    }
    const url = `${baseUrl}${path}${search.size ? `?${search}` : ""}`;

    let response;
    try {
      response = await fetchImpl(url, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: {
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          "X-API-Access-Key": accessKey,
          "X-API-Timestamp": timestamp,
          "X-API-Nonce": nonce,
          "X-API-Algorithm": ALGORITHM,
          "X-API-Version": API_VERSION,
          "X-API-Signature": signature
        },
        signal: AbortSignal.timeout(body === undefined ? 20000 : 45000)
      });
    } catch (error) {
      // Never blindly retry a write that may have reached Yoycol.
      throw new YoycolError("Yoycol could not be reached. Please try again.", { status: 502, retryable: body === undefined });
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new YoycolError(`Yoycol returned an unreadable response (HTTP ${response.status}).`, {
        status: 502,
        retryable: response.status >= 500 || response.status === 429
      });
    }

    const code = String(payload?.code ?? "");
    if (!response.ok || code !== SUCCESS_CODE) {
      const message = payload?.msg ? `Yoycol: ${payload.msg}` : `Yoycol request failed (HTTP ${response.status}).`;
      const isAuth = code.startsWith("300") || response.status === 401 || response.status === 403;
      throw new YoycolError(message, {
        status: isAuth ? 502 : response.status === 404 || code === "320001" ? 404 : 502,
        code,
        retryable: response.status >= 500 || response.status === 429 || BUSY_CODES.has(code)
      });
    }
    return payload.data;
  }

  return async function request(method, endpoint, query = {}, body = undefined) {
    let lastError;
    for (let index = 0; index < maxAttempts; index += 1) {
      try {
        return await attempt(method, endpoint, query, body);
      } catch (error) {
        lastError = error;
        // Writes only retry on Yoycol's explicit "busy" codes (nothing was created).
        const retry = error instanceof YoycolError && error.retryable && (body === undefined || BUSY_CODES.has(error.code));
        if (!retry || index === maxAttempts - 1) throw error;
        await sleep(1000 * 2 ** index);
      }
    }
    throw lastError;
  };
}

function numericId(value, label) {
  const text = String(value ?? "").trim();
  if (!/^\d{1,20}$/.test(text)) throw new YoycolError(`${label} must be numeric.`, { status: 400 });
  return text;
}

function createYoycolClient(options) {
  if (!options?.accessKey || !options?.secretKey) throw new YoycolError("Yoycol API credentials are not configured.", { status: 503 });
  const request = createRequester(options);
  const id = numericId;

  return {
    listProducts: async ({ page = 1, size = 50, query, ownerOnly } = {}) =>
      request("GET", "/catalog/products", { page, size, query, owner_only: ownerOnly }),
    getProduct: async (productId, { includeVariants = true } = {}) =>
      request("GET", `/catalog/products/${id(productId, "Product ID")}`, includeVariants ? { include: "variants" } : {}),
    listProductVariants: async (productId) => request("GET", `/catalog/products/${id(productId, "Product ID")}/variants`),
    getSizeGuide: async (productId) => request("GET", `/catalog/products/${id(productId, "Product ID")}/size_guide`),
    listVariantsBySku: async (skuCodes) => request("GET", "/catalog/variants", { sku_codes: skuCodes.join(",") }),
    getShippingQuotes: async (skuCode) => request("GET", "/shipping/sku_quotes", { sku_code: skuCode }),
    listShippingLevels: async () => request("GET", "/shipping/levels"),
    listTemplates: async ({ page = 1, size = 50, keyword, spuCode } = {}) =>
      request("GET", "/product_templates", { page, size, keyword, spu_code: spuCode }),
    getTemplate: async (templateId) => request("GET", `/product_templates/${id(templateId, "Template ID")}`)
  };
}

// Creates designs ("product templates") in the live Yoycol account. Requires the
// owner's explicit approval (Studio Settings) and is passed `approved` by the caller.
// Heavy-write limit: 30 requests/minute.
function createYoycolTemplateWriter(options, { approved = false } = {}) {
  if (!approved) throw new YoycolError("Creating designs in your Yoycol account needs your approval first (Studio → Settings).", { status: 403 });
  if (!options?.accessKey || !options?.secretKey) throw new YoycolError("Yoycol API credentials are not configured.", { status: 503 });
  const request = createRequester({ minIntervalMs: 2100, ...options });
  return {
    async createTemplate({ spuCode, placements, productOptions }) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(spuCode || ""))) throw new YoycolError("Invalid product code.", { status: 400 });
      if (!Array.isArray(placements) || !placements.length) throw new YoycolError("Add artwork to at least one print area.", { status: 400 });
      const body = {
        spuCode,
        ...(productOptions ? { productOptions } : {}),
        placements: placements.map((item) => ({
          placement: String(item.placement),
          layers: item.layers.slice(0, 5).map((layer) => ({
            url: String(layer.url),
            position: {
              scale: Math.min(4, Math.max(0.1, Number(Number(layer.scale).toFixed(6)))),
              left: Math.max(0, Math.round(layer.left)),
              top: Math.max(0, Math.round(layer.top))
            }
          }))
        }))
      };
      for (const placement of body.placements) {
        for (const layer of placement.layers) {
          if (!/^https:\/\//.test(layer.url)) throw new YoycolError("Artwork must be at a public https:// address (connect Vercel Blob first).", { status: 400 });
        }
      }
      const data = await request("POST", "/product_templates", {}, body);
      return { taskId: data?.taskId ?? data?.id ?? data, request: body };
    },
    // An artwork-free design: Yoycol documents `placements: []` as "a template without images". Its mockups are
    // Yoycol's own photos of the blank product, by color and view. Free (Yoycol charges only for orders).
    async createBlankTemplate({ spuCode }) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(spuCode || ""))) throw new YoycolError("Invalid product code.", { status: 400 });
      const body = { spuCode, placements: [] };
      const data = await request("POST", "/product_templates", {}, body);
      return { taskId: data?.taskId ?? data?.id ?? data, request: body };
    },
    queryTasks: async (taskIds) => request("POST", "/product_templates/tasks/query", {}, { taskIds: taskIds.map(Number) }),
    listTemplates: async ({ keyword, spuCode, page = 1, size = 20 } = {}) =>
      request("GET", "/product_templates", { page, size, keyword, spu_code: spuCode }),
    getTemplate: async (templateId) => request("GET", `/product_templates/${numericId(templateId, "Template ID")}`)
  };
}

// Orders in the Yoycol API store. Yoycol's Open API has no payment endpoint: every order created here starts
// Unpaid and never enters production until it is paid by hand on yoycol.com (Auto-Pay doesn't apply to API
// stores). Creating an order is only ever called after the owner approves it in the Studio (see studio/orders.js).
function createYoycolOrderClient(options) {
  if (!options?.accessKey || !options?.secretKey) throw new YoycolError("Yoycol API credentials are not configured.", { status: 503 });
  const request = createRequester(options);
  // Writes: Yoycol's heavy-write limit (30/minute); never retried unless Yoycol says it was busy.
  const write = createRequester({ minIntervalMs: 2100, ...options });
  return {
    createOrder: async (body) => write("POST", "/orders", {}, body),
    cancelOrder: async (orderId) => write("PUT", `/orders/${numericId(orderId, "Order ID")}/cancel`, {}, {}),
    getOrder: async (orderId) => request("GET", `/orders/${numericId(orderId, "Order ID")}`),
    listOrders: async ({ page = 1, size = 50 } = {}) => request("GET", "/orders", { page, size }),
    getTracking: async (orderId) => request("GET", `/orders/${numericId(orderId, "Order ID")}/tracking`),
    getTimeline: async (orderId) => request("GET", `/orders/${numericId(orderId, "Order ID")}/timeline`),
    listShippingLevels: async () => request("GET", "/shipping/levels")
  };
}

// Yoycol webhook signature: HMAC-SHA256(secret, `${timestamp}\n${rawBody}`) as "sha256=<hex>", timestamp within 300 s.
function verifyWebhook({ rawBody, headers, secretKey, accessKey, nowMs = Date.now() }) {
  const get = (name) => String(headers[name] ?? headers[name.toLowerCase()] ?? "");
  const timestamp = get("x-yoycol-webhook-timestamp");
  const signature = get("x-yoycol-webhook-signature");
  if (!/^\d{9,11}$/.test(timestamp) || !/^sha256=[0-9a-f]{64}$/.test(signature)) return { ok: false, reason: "missing or malformed signature headers" };
  if (accessKey && get("x-api-access-key") && get("x-api-access-key") !== accessKey) return { ok: false, reason: "signed with a different Yoycol credential" };
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > 300) return { ok: false, reason: "timestamp outside the 5-minute window" };
  const expected = crypto.createHmac("sha256", Buffer.from(secretKey, "utf8")).update(Buffer.concat([Buffer.from(`${timestamp}\n`, "ascii"), Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), "utf8")])).digest("hex");
  const given = Buffer.from(signature.slice(7), "utf8");
  const ok = given.length === expected.length && crypto.timingSafeEqual(given, Buffer.from(expected, "utf8"));
  return ok ? { ok: true } : { ok: false, reason: "signature mismatch" };
}

module.exports = {
  createYoycolOrderClient,
  verifyWebhook,
  createYoycolTemplateWriter,
  API_PREFIX,
  YoycolError,
  buildParamString,
  buildSignatureData,
  sign,
  readCredentials,
  createYoycolClient
};
