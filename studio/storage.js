"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_LOCAL_ROOT = path.join(__dirname, "..", ".studio-data", "files");
const localRoot = (env) => (env && env.STUDIO_FILES_DIR) || DEFAULT_LOCAL_ROOT;
const MAX_FILE_BYTES = 80 * 1024 * 1024;
const ALLOWED_TYPES = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "application/pdf": "pdf"
};

class StorageError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Vercel Blob can authenticate with a read-write token (older stores) or with
// BLOB_STORE_ID + Vercel's automatic OIDC token (newer stores). Both are supported.
function blobAuth(env) {
  if (String(env.BLOB_READ_WRITE_TOKEN || "").trim()) return "token";
  if (String(env.BLOB_STORE_ID || "").trim()) return "oidc";
  return null;
}

function blobOptions(env) {
  return blobAuth(env) === "token" ? { token: env.BLOB_READ_WRITE_TOKEN } : {};
}

function storageMode(env) {
  if (blobAuth(env)) return "blob";
  if (env.VERCEL) return "none";
  return "local";
}

function extensionFor(contentType) {
  const ext = ALLOWED_TYPES[contentType];
  if (!ext) throw new StorageError(415, "Only PNG, JPEG, WebP and SVG files are supported.");
  return ext;
}

function newKey(kind, contentType) {
  const safeKind = String(kind).replace(/[^a-z0-9_-]/gi, "").toLowerCase() || "file";
  const month = new Date().toISOString().slice(0, 7);
  return `studio/${safeKind}/${month}/${crypto.randomUUID()}.${extensionFor(contentType)}`;
}

function assertLocalKey(key) {
  if (!/^studio\/[a-z0-9_-]+\/\d{4}-\d{2}\/[0-9a-f-]{36}\.(png|jpg|webp|svg|pdf)$/.test(String(key))) {
    throw new StorageError(400, "Invalid file reference.");
  }
}

async function putFile(env, { kind, body, contentType }) {
  const mode = storageMode(env);
  if (mode === "none") throw new StorageError(503, "File storage isn't connected yet. Add Vercel Blob to this project (Storage → Blob), then redeploy.");
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body);
  if (buffer.length > MAX_FILE_BYTES) throw new StorageError(413, "That file is larger than 80 MB.");
  const key = newKey(kind, contentType);
  if (mode === "blob") {
    const { put } = require("@vercel/blob");
    const result = await put(key, buffer, { access: "public", contentType, addRandomSuffix: false, ...blobOptions(env) });
    return { storage: "blob", key: result.pathname, url: result.url, bytes: buffer.length, contentType };
  }
  const filePath = path.join(localRoot(env), key);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buffer);
  return { storage: "local", key, url: `/api/studio/files/${key}`, bytes: buffer.length, contentType };
}

function readLocalFile(key, env = process.env) {
  assertLocalKey(key);
  const root = localRoot(env);
  const filePath = path.join(root, key);
  if (!filePath.startsWith(root + path.sep) || !fs.existsSync(filePath)) throw new StorageError(404, "File not found.");
  const ext = path.extname(filePath).slice(1);
  const contentType = Object.keys(ALLOWED_TYPES).find((type) => ALLOWED_TYPES[type] === ext);
  return { body: fs.readFileSync(filePath), contentType };
}

// Confirms an uploaded file really lives in this project's Blob store before it is recorded.
async function describeBlobUpload(env, url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new StorageError(400, "Invalid upload URL.");
  }
  if (parsed.protocol !== "https:" || !parsed.hostname.endsWith(".blob.vercel-storage.com")) {
    throw new StorageError(400, `Upload URL is not in Vercel Blob (${parsed.hostname}).`);
  }
  // head() runs with this project's store credentials, so it only succeeds for files in our own store.
  const { head } = require("@vercel/blob");
  let info;
  try {
    info = await head(url, blobOptions(env));
  } catch (error) {
    throw new StorageError(400, `Upload isn't in this project's file storage (${error.message}).`);
  }
  if (!ALLOWED_TYPES[info.contentType]) throw new StorageError(415, "Unsupported file type.");
  return { storage: "blob", key: info.pathname, url: info.url, bytes: info.size, contentType: info.contentType };
}

// ---------- Private Blob stores: time-limited signed read links ----------
const isPrivateBlobUrl = (url) => {
  try {
    return new URL(url).hostname.endsWith(".private.blob.vercel-storage.com");
  } catch {
    return false;
  }
};

// One store-wide read delegation, reused until shortly before it expires.
let readDelegation = null;
async function readDelegationFor(env, minRemainingMs) {
  const now = Date.now();
  if (readDelegation && readDelegation.validUntil - now > minRemainingMs) return readDelegation.token;
  const { issueSignedToken } = require("@vercel/blob");
  const validUntil = now + Math.max(minRemainingMs * 2, 2 * 60 * 60 * 1000);
  const token = await issueSignedToken({ pathname: "*", operations: ["get"], validUntil, ...blobOptions(env) });
  readDelegation = { token, validUntil };
  return token;
}

async function signedReadUrl(env, url, { ttlMs = 60 * 60 * 1000 } = {}) {
  if (!isPrivateBlobUrl(url)) return url;
  const { presignUrl } = require("@vercel/blob");
  const token = await readDelegationFor(env, ttlMs);
  const pathname = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  const { presignedUrl } = await presignUrl(token, { operation: "get", pathname, access: "private", validUntil: Date.now() + ttlMs });
  return presignedUrl;
}

// Returns a COPY of an API payload with private Blob URLs replaced by short-lived signed links.
// Never mutates the input (payloads can contain frozen constants or shared cached objects).
async function signUrlsDeep(env, value, ttlMs) {
  if (Array.isArray(value)) return Promise.all(value.map((item) => signUrlsDeep(env, item, ttlMs)));
  if (value instanceof Date) return value;
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = await signUrlsDeep(env, item, ttlMs);
    return out;
  }
  return typeof value === "string" && isPrivateBlobUrl(value) ? signedReadUrl(env, value, { ttlMs }) : value;
}

// Deletes a stored file (generated images only: callers never pass original artwork or listing images).
async function deleteFile(env, asset) {
  if (!asset) return false;
  if (asset.storage === "blob") {
    const { del } = require("@vercel/blob");
    await del(asset.url, blobOptions(env));
    return true;
  }
  if (asset.storage === "local" && asset.storage_key) {
    assertLocalKey(asset.storage_key);
    fs.rmSync(path.join(localRoot(env), asset.storage_key), { force: true });
    return true;
  }
  return false;
}

async function fetchToStorage(env, { kind, url, maxBytes = MAX_FILE_BYTES, fetchImpl = fetch }) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new StorageError(502, `Could not download the generated image (HTTP ${response.status}).`);
  const contentType = String(response.headers.get("content-type") || "").split(";")[0].trim() || "image/png";
  const body = Buffer.from(await response.arrayBuffer());
  if (body.length > maxBytes) throw new StorageError(413, "The generated image is too large.");
  return putFile(env, { kind, body, contentType });
}

module.exports = {
  ALLOWED_TYPES,
  MAX_FILE_BYTES,
  StorageError,
  storageMode,
  blobAuth,
  isPrivateBlobUrl,
  signedReadUrl,
  signUrlsDeep,
  blobOptions,
  newKey,
  putFile,
  readLocalFile,
  describeBlobUpload,
  fetchToStorage,
  deleteFile
};
