"use strict";

const crypto = require("node:crypto");

const COOKIE_NAME = "studio_session";
const SESSION_TTL_SECONDS = 12 * 60 * 60;
const SCRYPT = { N: 32768, r: 8, p: 1, keylen: 64, maxmem: 96 * 1024 * 1024 };

// Stored format: scrypt:N:r:p:saltBase64url:hashBase64url (no "$", so it is safe in .env files).
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: SCRYPT.maxmem });
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64url"), hash.toString("base64url")].join(":");
}

function verifyPassword(password, stored) {
  const parts = String(stored || "").trim().split(":");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, N, r, p, saltText, hashText] = parts;
  try {
    const expected = Buffer.from(hashText, "base64url");
    const actual = crypto.scryptSync(String(password), Buffer.from(saltText, "base64url"), expected.length, {
      N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem
    });
    return expected.length > 0 && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function hmac(secret, value) {
  return crypto.createHmac("sha256", secret).update(value).digest("base64url");
}

function createSessionToken(secret, { now = Date.now } = {}) {
  const payload = Buffer.from(JSON.stringify({
    v: 1,
    iat: Math.floor(now() / 1000),
    exp: Math.floor(now() / 1000) + SESSION_TTL_SECONDS,
    n: crypto.randomBytes(8).toString("base64url")
  })).toString("base64url");
  return `${payload}.${hmac(secret, payload)}`;
}

function verifySessionToken(token, secret, { now = Date.now } = {}) {
  if (!token || !secret) return false;
  const [payload, signature] = String(token).split(".");
  if (!payload || !signature) return false;
  const expected = Buffer.from(hmac(secret, payload));
  const provided = Buffer.from(signature);
  if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return data.v === 1 && Number(data.exp) > Math.floor(now() / 1000);
  } catch {
    return false;
  }
}

function parseCookies(header = "") {
  const cookies = {};
  for (const part of String(header).split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (key) cookies[key] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return cookies;
}

function isSecureRequest(request) {
  return String(request.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https" || Boolean(request.socket?.encrypted);
}

function sessionCookie(token, request) {
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}${isSecureRequest(request) ? "; Secure" : ""}`;
}

function clearedSessionCookie(request) {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${isSecureRequest(request) ? "; Secure" : ""}`;
}

function readAuthConfig(env) {
  const passwordHash = String(env.STUDIO_PASSWORD_HASH || "").trim();
  const sessionSecret = String(env.STUDIO_SESSION_SECRET || "").trim();
  return {
    passwordHash,
    sessionSecret,
    configured: passwordHash.startsWith("scrypt:") && sessionSecret.length >= 32
  };
}

function isAuthenticated(request, env) {
  const { configured, sessionSecret } = readAuthConfig(env);
  if (!configured) return false;
  return verifySessionToken(parseCookies(request.headers.cookie)[COOKIE_NAME], sessionSecret);
}

// Per-instance sign-in limiter: 5 failed attempts per client per 15 minutes.
// Serverless instances don't share memory, so this slows guessing rather than
// guaranteeing a global limit; the database-backed limiter arrives in a later phase.
function createLoginLimiter({ maxFailures = 5, windowMs = 15 * 60 * 1000, now = Date.now } = {}) {
  const failures = new Map();
  const current = (key) => {
    const entry = failures.get(key);
    if (!entry || now() - entry.first > windowMs) {
      failures.delete(key);
      return null;
    }
    return entry;
  };
  return {
    isBlocked(key) {
      const entry = current(key);
      return Boolean(entry && entry.count >= maxFailures);
    },
    recordFailure(key) {
      const entry = current(key) || { count: 0, first: now() };
      entry.count += 1;
      failures.set(key, entry);
      if (failures.size > 5000) failures.delete(failures.keys().next().value);
    },
    reset(key) {
      failures.delete(key);
    }
  };
}

function clientKey(request) {
  return String(request.headers["x-forwarded-for"] || "").split(",")[0].trim() || request.socket?.remoteAddress || "unknown";
}

module.exports = {
  COOKIE_NAME,
  hashPassword,
  verifyPassword,
  createSessionToken,
  verifySessionToken,
  parseCookies,
  sessionCookie,
  clearedSessionCookie,
  readAuthConfig,
  isAuthenticated,
  isSecureRequest,
  createLoginLimiter,
  clientKey
};
