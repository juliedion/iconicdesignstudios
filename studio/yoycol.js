"use strict";

// Read-only Yoycol Open API v4 client.
// Docs: https://www.yoycol.com/api/2025/redoc (spec: /api/2025/v3/api-docs/open-api)
//
// Deliberately exposes NO order creation, template creation, store-product
// mapping or cancellation calls. Those come in a later, approval-gated phase.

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

function createYoycolClient({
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

  async function attempt(method, endpoint, query) {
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
        headers: {
          Accept: "application/json",
          "X-API-Access-Key": accessKey,
          "X-API-Timestamp": timestamp,
          "X-API-Nonce": nonce,
          "X-API-Algorithm": ALGORITHM,
          "X-API-Version": API_VERSION,
          "X-API-Signature": signature
        },
        signal: AbortSignal.timeout(20000)
      });
    } catch (error) {
      throw new YoycolError("Yoycol could not be reached. Please try again.", { status: 502, retryable: true });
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

  async function request(method, endpoint, query = {}) {
    let lastError;
    for (let index = 0; index < maxAttempts; index += 1) {
      try {
        return await attempt(method, endpoint, query);
      } catch (error) {
        lastError = error;
        if (!(error instanceof YoycolError) || !error.retryable || index === maxAttempts - 1) throw error;
        await sleep(1000 * 2 ** index);
      }
    }
    throw lastError;
  }

  const id = (value, label) => {
    const text = String(value ?? "").trim();
    if (!/^\d{1,20}$/.test(text)) throw new YoycolError(`${label} must be numeric.`, { status: 400 });
    return text;
  };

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

module.exports = {
  API_PREFIX,
  YoycolError,
  buildParamString,
  buildSignatureData,
  sign,
  readCredentials,
  createYoycolClient
};
