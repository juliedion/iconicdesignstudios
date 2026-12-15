"use strict";

// Scrubs text before it is shown in an error message or written to the logs: no credentials, tokens,
// signed links or customer contact details. Paths of stored files are kept (they identify the file, and
// private files can't be opened without a signed link).

const PATTERNS = [
  // Query strings of any URL (signed Blob links carry their signature there).
  [/(https?:\/\/[^\s"'<>?#]+)\?[^\s"'<>]*/gi, "$1?[redacted]"],
  // Credentials embedded in a URL (user:password@host), including database connection strings.
  [/(https?:\/\/)[^\s/@"'<>]+:[^\s/@"'<>]+@/gi, "$1[redacted]@"],
  [/(postgres(?:ql)?:\/\/)[^\s"'<>]*/gi, "$1[redacted]"],
  // Known token formats: Vercel Blob, Shopify, bearer tokens, JWTs.
  [/vercel_blob_[a-z]+_[A-Za-z0-9_-]+/g, "[redacted-token]"],
  [/\bshp(?:at|ss|ca|pa|ua)_[A-Za-z0-9]+/g, "[redacted-token]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, "[redacted-jwt]"],
  // key=value / "key": "value" pairs whose name says they're secret.
  [/((?:token|secret|password|signature|authorization|api[_-]?key|client[_-]?secret)["']?\s*[:=]\s*["']?)[^\s"'&,;}]+/gi, "$1[redacted]"],
  // Email addresses and phone numbers (customer contact details).
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[redacted-email]"],
  [/(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g, "[redacted-phone]"]
];

function redact(value) {
  let text = String(value ?? "");
  for (const [pattern, replacement] of PATTERNS) text = text.replace(pattern, replacement);
  return text;
}

module.exports = { redact };
