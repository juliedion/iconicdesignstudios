"use strict";

// Customer files (uploaded artwork and photos, personalized previews, production files, proofs).
//
// Encryption (envelope): the browser encrypts each file with its own random AES-256-GCM key before upload, so
// only ciphertext ever reaches storage. The server decrypts once to validate the file, then wraps the file key with
// CUSTOMER_FILES_KEY (AES-256-GCM, bound to the file's ID) and discards the plain key. Files live in the PRIVATE
// Blob store (sensitive kinds can never be stored public), so a storage URL alone reveals nothing: it needs a
// signed link AND the wrapped key, which only the server can unwrap.
//
// Validation is done on the decrypted bytes (never the file name or the browser's claimed type).

const crypto = require("node:crypto");
const zlib = require("node:zlib");

class FileError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

// ---------- master key ----------
// CUSTOMER_FILES_KEY: 32 random bytes, base64 (44 characters). Required on Vercel; on a development machine a
// per-process key is used so tests and local runs work (files from one run can't be read by the next).
let devKey = null;
function masterKey(env) {
  const raw = String(env.CUSTOMER_FILES_KEY || "").trim();
  if (raw) {
    const key = Buffer.from(raw, "base64");
    if (key.length !== 32) throw new FileError(503, "CUSTOMER_FILES_KEY must be 32 bytes, base64-encoded (generate it with: openssl rand -base64 32).");
    return key;
  }
  if (env.VERCEL) throw new FileError(503, "Customer uploads are off until CUSTOMER_FILES_KEY is added in Vercel.");
  devKey = devKey || crypto.randomBytes(32);
  return devKey;
}
function keyStatus(env) {
  const raw = String(env.CUSTOMER_FILES_KEY || "").trim();
  if (!raw) return env.VERCEL ? "missing" : "development";
  return Buffer.from(raw, "base64").length === 32 ? "configured" : "invalid";
}
// Identifies which key wrapped a file (a short, non-reversible fingerprint) so a key change is detectable.
const keyFingerprint = (key) => crypto.createHash("sha256").update(key).digest("hex").slice(0, 12);

function wrapKey(env, fileKey, fileId) {
  const key = masterKey(env);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(String(fileId)));
  const ct = Buffer.concat([cipher.update(fileKey), cipher.final()]);
  return `v1.${keyFingerprint(key)}.${Buffer.concat([iv, ct, cipher.getAuthTag()]).toString("base64")}`;
}

// Key rotation: set the new key as CUSTOMER_FILES_KEY and the old one as CUSTOMER_FILES_KEY_PREVIOUS; files wrapped
// with the old key still open, and Studio → Personalization → Re-wrap moves them to the new key. Then remove PREVIOUS.
function previousKey(env) {
  const raw = String(env.CUSTOMER_FILES_KEY_PREVIOUS || "").trim();
  if (!raw) return null;
  const key = Buffer.from(raw, "base64");
  return key.length === 32 ? key : null;
}
function fingerprintOf(wrapped) { return String(wrapped || "").split(".")[1] || null; }
function currentFingerprint(env) { return keyFingerprint(masterKey(env)); }
function previousFingerprint(env) { const k = previousKey(env); return k ? keyFingerprint(k) : null; }
function unwrapKey(env, wrapped, fileId) {
  const [version, fp, data] = String(wrapped).split(".");
  if (version !== "v1" || !data) throw new FileError(500, "Unknown file key format.");
  const current = masterKey(env);
  const previous = previousKey(env);
  const key = fp === keyFingerprint(current) ? current : previous && fp === keyFingerprint(previous) ? previous : null;
  if (!key) throw new FileError(500, "This file was encrypted with a different CUSTOMER_FILES_KEY (restore that key, or add it as CUSTOMER_FILES_KEY_PREVIOUS).");
  const raw = Buffer.from(data, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  decipher.setAAD(Buffer.from(String(fileId)));
  decipher.setAuthTag(raw.subarray(raw.length - 16));
  return Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]);
}

// WebCrypto AES-GCM output = ciphertext || 16-byte tag.
function decryptWith(fileKey, iv, sealed) {
  if (fileKey.length !== 32 || iv.length !== 12 || sealed.length < 17) throw new FileError(400, "The encrypted upload is incomplete.");
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", fileKey, iv);
    decipher.setAuthTag(sealed.subarray(sealed.length - 16));
    return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
  } catch {
    throw new FileError(400, "The upload couldn't be decrypted (it may have been damaged). Please upload it again.");
  }
}

function encryptWith(fileKey, iv, plain) {
  const cipher = crypto.createCipheriv("aes-256-gcm", fileKey, iv);
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

// ---------- inspection ----------
function pngInfo(buf) {
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const colorType = buf[25];
  let hasAlpha = colorType === 4 || colorType === 6;
  let dpi = null;
  let offset = 8;
  const idat = [];
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString("latin1", offset + 4, offset + 8);
    if (offset + 12 + len > buf.length) break;
    if (type === "tRNS") hasAlpha = true;
    if (type === "pHYs" && buf[offset + 16] === 1) dpi = Math.round(buf.readUInt32BE(offset + 8) * 0.0254);
    if (type === "IDAT" && idat.length < 2000) idat.push(buf.subarray(offset + 8, offset + 8 + len));
    if (type === "IEND") break;
    offset += 12 + len;
  }
  // Is the transparency actually used (any pixel not fully opaque)? Only checked for 8-bit RGBA under 40 MP.
  let usesAlpha = hasAlpha ? null : false;
  if (hasAlpha && colorType === 6 && buf[24] === 8 && width * height <= 40e6) {
    try {
      const raw = zlib.inflateSync(Buffer.concat(idat));
      const stride = width * 4 + 1;
      usesAlpha = false;
      for (let y = 0; y < height && !usesAlpha; y += Math.max(1, Math.floor(height / 400))) {
        // Filtered bytes: only rows with filter 0 can be read directly; others are sampled loosely via the raw byte.
        if (raw[y * stride] !== 0) { usesAlpha = null; break; }
        for (let x = 0; x < width; x += Math.max(1, Math.floor(width / 400))) if (raw[y * stride + 1 + x * 4 + 3] < 250) { usesAlpha = true; break; }
      }
    } catch { usesAlpha = null; }
  }
  return { format: "png", contentType: "image/png", width, height, hasAlpha, usesAlpha, dpi };
}

function jpegInfo(buf) {
  let offset = 2;
  let dpi = null;
  while (offset + 9 < buf.length) {
    if (buf[offset] !== 0xff) { offset += 1; continue; }
    const marker = buf[offset + 1];
    const len = buf.readUInt16BE(offset + 2);
    if (marker === 0xe0 && buf.toString("latin1", offset + 4, offset + 9) === "JFIF\0") {
      const unit = buf[offset + 11];
      const x = buf.readUInt16BE(offset + 12);
      if (unit === 1) dpi = x; else if (unit === 2) dpi = Math.round(x * 2.54);
    }
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      return { format: "jpg", contentType: "image/jpeg", height: buf.readUInt16BE(offset + 5), width: buf.readUInt16BE(offset + 7), hasAlpha: false, usesAlpha: false, dpi, cmyk: buf[offset + 9] === 4 };
    }
    offset += 2 + len;
  }
  throw new FileError(400, "This JPEG file is damaged or incomplete.");
}

// SVG: rejected if it carries anything executable or anything that loads from elsewhere. The original is kept
// encrypted and is only ever served to the Studio as a download (Content-Disposition: attachment, sandbox CSP);
// previews are drawn from it in an <img>, where scripts never run.
function svgInfo(text) {
  const problems = [];
  if (/<script[\s>]/i.test(text)) problems.push("scripts");
  if (/\son[a-z]+\s*=/i.test(text)) problems.push("event handlers");
  if (/<foreignObject/i.test(text)) problems.push("embedded HTML");
  if (/javascript:/i.test(text)) problems.push("javascript links");
  if (/<!ENTITY/i.test(text)) problems.push("XML entities");
  if (/(xlink:)?href\s*=\s*["'](?!#|data:image\/(png|jpe?g|gif|webp);base64,)/i.test(text)) problems.push("links to other files");
  if (/<(iframe|embed|object|audio|video|animate|set)\b/i.test(text)) problems.push("active content");
  if (problems.length) throw new FileError(400, `This SVG can't be accepted because it contains ${problems.join(", ")}. Please export a plain SVG (or a PNG or PDF).`);
  const tag = (text.match(/<svg\b[^>]*>/i) || [""])[0];
  const attr = (name) => (tag.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']+)["']`, "i")) || [])[1];
  const viewBox = (attr("viewBox") || "").split(/[\s,]+/).map(Number);
  const unit = (v) => { const m = /^([\d.]+)\s*(px|in|mm|cm|pt)?$/i.exec(String(v || "").trim()); if (!m) return null; const n = Number(m[1]); return { px: n, in: n * 96, mm: (n / 25.4) * 96, cm: (n / 2.54) * 96, pt: (n / 72) * 96 }[(m[2] || "px").toLowerCase()]; };
  const width = unit(attr("width")) || (viewBox.length === 4 ? viewBox[2] : null);
  const height = unit(attr("height")) || (viewBox.length === 4 ? viewBox[3] : null);
  const embeddedRaster = /data:image\/(png|jpe?g|gif|webp);base64,/i.test(text);
  return { format: "svg", contentType: "image/svg+xml", width: width ? Math.round(width) : null, height: height ? Math.round(height) : null, hasAlpha: true, usesAlpha: true, vector: true, embeddedRaster };
}

// PDF: accepted only without active content. It is stored and passed to production as-is (never rendered by the
// server). Page size comes from the first MediaBox.
function pdfInfo(buf) {
  const text = buf.toString("latin1");
  const problems = [];
  if (/\/(JavaScript|JS)\b/.test(text)) problems.push("JavaScript");
  if (/\/Launch\b/.test(text)) problems.push("launch actions");
  if (/\/EmbeddedFiles?\b/.test(text)) problems.push("attached files");
  if (/\/(RichMedia|XFA)\b/.test(text)) problems.push("interactive media or forms");
  if (/\/Encrypt\b/.test(text)) problems.push("password protection");
  if (problems.length) throw new FileError(400, `This PDF can't be accepted because it contains ${problems.join(", ")}. Please save a plain PDF ("Print to PDF" works) or upload a PNG or SVG.`);
  const box = /\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/.exec(text);
  const pages = (text.match(/\/Type\s*\/Page\b/g) || []).length;
  const wPt = box ? Number(box[3]) - Number(box[1]) : null;
  const hPt = box ? Number(box[4]) - Number(box[2]) : null;
  return {
    format: "pdf", contentType: "application/pdf", width: wPt ? Math.round((wPt / 72) * 96) : null, height: hPt ? Math.round((hPt / 72) * 96) : null,
    pageInches: wPt ? { w: Math.round((wPt / 72) * 100) / 100, h: Math.round((hPt / 72) * 100) / 100 } : null, pages, vector: true, hasAlpha: null
  };
}

// Production readiness of a customer PDF (used as-is as the production file, so it must be print-ready):
// one page, a real page size matching the decoration area, embedded fonts, and raster images sharp enough at that size.
// Compressed object streams are expanded so nothing hides from the checks. Anything that can't be verified fails.
function pdfObjects(buf) {
  let text = buf.toString("latin1");
  const streamRe = /stream\r?\n/g;
  let m;
  const extra = [];
  let guard = 0;
  while ((m = streamRe.exec(text)) && guard < 2000) {
    guard += 1;
    const head = text.slice(Math.max(0, m.index - 1500), m.index);
    const dict = head.slice(head.lastIndexOf(" obj") + 4);
    if (!/\/ObjStm\b/.test(dict) || !/\/FlateDecode/.test(dict)) continue;
    const end = text.indexOf("endstream", m.index);
    if (end < 0) break;
    try { extra.push(zlib.inflateSync(buf.subarray(m.index + m[0].length, end), { maxOutputLength: 20 * 1024 * 1024 }).toString("latin1")); } catch { extra.push("%UNREADABLE_OBJSTM%"); }
  }
  return text + "\n" + extra.join("\n");
}
function pdfProduction(buf, { area = null, minDpi = 150 } = {}) {
  const info = pdfInfo(buf);
  const text = pdfObjects(buf);
  const errors = [];
  const warnings = [];
  if (text.includes("%UNREADABLE_OBJSTM%")) errors.push("Part of the PDF couldn't be read, so it can't be verified. Ask for a PDF/X or a \"Print to PDF\" export.");
  const pages = Math.max(info.pages, (text.match(/\/Type\s*\/Page\b/g) || []).length);
  if (pages !== 1) errors.push(pages ? `The PDF has ${pages} pages; a production file must be a single page.` : "No page was found in the PDF.");
  const page = info.pageInches;
  if (!page) errors.push("The PDF has no page size (MediaBox).");
  else if (area?.widthIn && area?.heightIn) {
    const scale = Math.min(area.widthIn / page.w, area.heightIn / page.h);
    const fillW = (page.w * scale) / area.widthIn, fillH = (page.h * scale) / area.heightIn;
    if (Math.max(fillW, fillH) < 0.98 || Math.abs(page.w / page.h - area.widthIn / area.heightIn) > 0.35 * (area.widthIn / area.heightIn)) {
      warnings.push(`The page is ${page.w}×${page.h} in and the print area ${area.widthIn}×${area.heightIn} in: check that the artwork is cropped to the design (extra page margins print as empty space).`);
    }
  }
  const fonts = (text.match(/\/Type\s*\/Font\b/g) || []).length;
  const embedded = (text.match(/\/FontFile[23]?\b/g) || []).length;
  const type3 = (text.match(/\/Subtype\s*\/Type3\b/g) || []).length;
  if (fonts && !embedded && fonts > type3) errors.push("The PDF uses fonts that aren't embedded, so text may print in the wrong font. Ask for a PDF with fonts embedded or text converted to outlines.");
  const images = [];
  const imgRe = /\/Subtype\s*\/Image\b/g;
  let m;
  while ((m = imgRe.exec(text))) {
    const start = text.lastIndexOf("<<", m.index);
    const end = text.indexOf(">>", m.index);
    const dict = text.slice(start, end);
    const w = Number(/\/Width\s+(\d+)/.exec(dict)?.[1]); const h = Number(/\/Height\s+(\d+)/.exec(dict)?.[1]);
    if (w && h && !/\/ImageMask\s+true/.test(dict)) images.push({ w, h });
  }
  // Raster images are judged at the print size (fit inside the area), like PNG/JPEG uploads; the largest image is the artwork.
  if (images.length) {
    const target = area?.widthIn && area?.heightIn ? area : page ? { widthIn: page.w, heightIn: page.h } : null;
    const main = images.sort((a, b) => b.w * b.h - a.w * a.h)[0];
    if (target) {
      const dpi = Math.round(Math.max(main.w / target.widthIn, main.h / target.heightIn));
      if (dpi < minDpi) errors.push(`The PDF's artwork is a ${main.w}×${main.h} px image: about ${dpi} DPI at ${target.widthIn}×${target.heightIn} in (${minDpi}+ needed). Ask for vector artwork or a larger image.`);
      else warnings.push(`Contains a raster image (${main.w}×${main.h} px, about ${dpi} DPI at print size).`);
    }
  }
  if (/\/Separation\b|\/DeviceN\b/.test(text)) warnings.push("Uses spot colors: confirm how they should print.");
  if (/\/DeviceCMYK\b/.test(text)) warnings.push("Uses CMYK colors: colors may shift slightly on RGB-based printers.");
  if (!images.length && !/\b(re|[lmc])\s/.test(text) && !embedded) errors.push("No printable artwork was found in the PDF.");
  return { suitable: errors.length === 0, errors, warnings, pages, pageInches: page, images: images.length, fonts: { total: fonts, embedded } };
}

function sniff(buf) {
  if (buf.length >= 24 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  const head = buf.subarray(0, 2048).toString("utf8").replace(/^﻿/, "").trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return "svg";
  return null;
}

// Inspects a decrypted file. `area` (inches) and `minDpi` turn pixel size into print-quality checks.
function inspect(buf, { allowed = ["png", "jpg", "svg", "pdf"], maxBytes = MAX_UPLOAD_BYTES, area = null, minDpi = 150, needsTransparency = false } = {}) {
  if (!buf.length) throw new FileError(400, "The file is empty.");
  if (buf.length > maxBytes) throw new FileError(413, `Files can be up to ${Math.round(maxBytes / 1024 / 1024)} MB.`);
  const format = sniff(buf);
  if (!format) throw new FileError(415, "That file type isn't supported. Upload a PNG, JPEG, SVG or PDF.");
  if (!allowed.includes(format)) throw new FileError(415, `${format.toUpperCase()} files aren't accepted here. Accepted: ${allowed.map((f) => f.toUpperCase()).join(", ")}.`);
  let info;
  if (format === "png") info = pngInfo(buf);
  else if (format === "jpg") info = jpegInfo(buf);
  else if (format === "svg") info = svgInfo(buf.toString("utf8"));
  else info = pdfInfo(buf);
  const warnings = [];
  const errors = [];
  if (info.width && info.height && (info.width > 30000 || info.height > 30000)) errors.push("The image is larger than 30,000 pixels on a side.");
  if (["png", "jpg"].includes(format)) {
    if (info.width < 200 || info.height < 200) errors.push(`The image is only ${info.width}×${info.height} pixels: too small to print.`);
    if (info.cmyk) warnings.push("This JPEG uses CMYK colors; colors may shift. An RGB file is safer.");
    if (area?.widthIn && area?.heightIn) {
      // Scaled to fit inside the area: the limiting side sets the size, so the print DPI is the larger ratio.
      const effectiveDpi = Math.round(Math.max(info.width / area.widthIn, info.height / area.heightIn));
      info.effectiveDpi = effectiveDpi;
      if (effectiveDpi < minDpi * 0.5) errors.push(`At ${area.widthIn}×${area.heightIn} in this image prints at about ${effectiveDpi} DPI, which will look blurry. Please upload a larger file (at least ${Math.round(area.widthIn * minDpi)} pixels wide).`);
      else if (effectiveDpi < minDpi) warnings.push(`At full size this prints at about ${effectiveDpi} DPI (${minDpi}+ recommended): it may look slightly soft.`);
    }
    if (needsTransparency && format === "jpg") warnings.push("JPEG has no transparency, so the background will print as a box. A PNG with a transparent background, SVG or PDF is better for logos.");
    if (needsTransparency && format === "png" && info.usesAlpha === false) warnings.push("This PNG has no transparent areas, so its background will print as a box.");
  }
  if (format === "svg" && info.embeddedRaster) warnings.push("This SVG contains a pasted-in image, so it isn't fully vector; check the print size.");
  if (format === "pdf" && info.pages > 1) warnings.push(`This PDF has ${info.pages} pages; only the first is used.`);
  if (format === "pdf") {
    const production = pdfProduction(buf, { area, minDpi });
    info.production = production;
    if (!production.suitable) warnings.push(`This PDF isn't print-ready yet: ${production.errors[0]} We'll contact you if we need a new file.`);
    else warnings.push("PDFs are checked by our team before production (the preview shows a placeholder).");
  }
  return { ...info, bytes: buf.length, sha256: crypto.createHash("sha256").update(buf).digest("hex"), checks: { errors, warnings } };
}

module.exports = { FileError, MAX_UPLOAD_BYTES, masterKey, keyStatus, wrapKey, unwrapKey, previousKey, fingerprintOf, currentFingerprint, previousFingerprint, pdfProduction, decryptWith, encryptWith, inspect, sniff, svgInfo, pdfInfo };
