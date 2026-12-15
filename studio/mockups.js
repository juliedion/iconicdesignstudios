"use strict";

// Universal Mockup Generator: pure helpers (no I/O).
//
// Rendering happens in the browser (canvas), so nothing is billed per image and nothing leaves the Studio except the
// finished images saved to your own storage. Each render records HOW it was made, and the Studio never calls a result
// photorealistic:
//   overlay    – artwork drawn flat on the photo (no warp, no lighting)
//   enhanced   – warped to the surface (perspective / curve / displacement) and lit by the photo's own shadows
//   simulated  – enhanced plus a decoration effect (embroidery stitches, engraving, rhinestones…): a stylized
//                approximation for browsing, not a production proof.

const crypto = require("node:crypto");

const VIEWS = {
  front: "Front", back: "Back", left: "Left side", right: "Right side", angled: "Angled", detail: "Close-up detail", lifestyle: "Lifestyle",
  flat_lay: "Flat lay", on_model: "On-model", packaging: "Packaging", dimensions: "Product dimensions"
};

// Starting list only: you can add product types (stored in settings), and templates take any type.
const DEFAULT_PRODUCT_TYPES = [
  "T-shirts", "Sweatshirts", "Hoodies", "Tank tops", "Hats", "Bags & totes", "Tumblers", "Mugs", "Water bottles", "Pillows", "Blankets", "Jewelry",
  "Ornaments", "Phone cases", "Signs", "Wall art", "Stickers", "Car decals", "Stationery", "Promotional merchandise", "Handmade products", "Digital products"
];

const ASSET_KINDS = {
  photo: "Blank product photo", transparent_png: "Transparent PNG mockup", psd: "PSD (flattened)", licensed: "Licensed mockup", supplier_photo: "Supplier photo",
  background: "Background", texture: "Texture overlay", mask: "Mask", displacement: "Displacement map", scene: "Lifestyle scene"
};

// Bases a template can be built on.
const BASE_KINDS = ["photo", "transparent_png", "psd", "licensed", "supplier_photo", "scene"];

const WARPS = { flat: "Flat (position, scale, rotation)", perspective: "Perspective (four corners)", cylinder: "Curved surface (tumbler, mug, bottle)", arc: "Arc / bend" };
const BLENDS = ["source-over", "multiply", "screen", "overlay", "soft-light", "hard-light", "darken", "lighten", "color-burn", "luminosity"];

// How each decoration is rendered, and how honest that rendering is.
const DECORATION_EFFECTS = {
  dtf: { effect: "print", mode: "enhanced", note: "Printed film with the garment's folds and lighting." },
  uv_dtf: { effect: "gloss", mode: "enhanced", note: "Glossy transfer with a light sheen." },
  sublimation: { effect: "dye", mode: "enhanced", note: "Dyed into the surface: texture shows through, no edge." },
  htv: { effect: "vinyl", mode: "enhanced", note: "Solid vinyl with a slight edge and sheen." },
  permanent_vinyl: { effect: "vinyl", mode: "enhanced", note: "Solid vinyl with a slight edge and sheen." },
  screen_print: { effect: "ink", mode: "enhanced", note: "Ink pressed into the fabric texture." },
  dtg: { effect: "dye", mode: "enhanced", note: "Ink absorbed into the fabric." },
  full_wrap: { effect: "dye", mode: "enhanced", note: "Covers the whole wrap area." },
  embroidery: { effect: "embroidery", mode: "simulated", note: "Stylized stitch texture with raised thread shading: an approximation, not a stitch-file preview." },
  rhinestones: { effect: "rhinestones", mode: "simulated", note: "Artwork redrawn as rows of stones with highlights: an approximation of stone layout." },
  laser_engraving: { effect: "engraving", mode: "simulated", note: "Etched into the surface (no color, recessed edges): an approximation of the finish." },
  laser_cutting: { effect: "engraving", mode: "simulated", note: "Shown as a cut/etched shape." },
  none: { effect: "none", mode: "overlay", note: "Product photo only." }
};

const EXPORT_PRESETS = {
  shopify_square: { label: "Shopify square (2048 × 2048)", width: 2048, height: 2048 },
  square: { label: "Square (1600 × 1600)", width: 1600, height: 1600 },
  portrait: { label: "Portrait 4:5 (1600 × 2000)", width: 1600, height: 2000 },
  landscape: { label: "Landscape 4:3 (2000 × 1500)", width: 2000, height: 1500 },
  instagram: { label: "Instagram post (1080 × 1080)", width: 1080, height: 1080 },
  instagram_portrait: { label: "Instagram portrait (1080 × 1350)", width: 1080, height: 1350 },
  story: { label: "Story / Reel (1080 × 1920)", width: 1080, height: 1920 },
  pinterest: { label: "Pinterest (1000 × 1500)", width: 1000, height: 1500 },
  original: { label: "Original size", width: null, height: null }
};
const FORMATS = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };

const MAX_JOB_RENDERS = 5000;

const num = (v, min, max, fallback) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };
const str = (v, max = 120) => (v === undefined || v === null ? "" : String(v).replace(/[\u0000-\u001f<>]/g, " ").trim().slice(0, max));
const uuidOrNull = (v) => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(String(v || "")) ? String(v) : null);
const hex = (v) => (/^#[0-9a-f]{6}$/i.test(String(v || "")) ? String(v).toUpperCase() : null);
const point = (p) => ({ x: num(p?.x, -0.5, 1.5, 0), y: num(p?.y, -0.5, 1.5, 0) });

class MockupError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// License of a mockup asset: your own photo, a licensed mockup, supplier photography or public domain.
function cleanAssetLicense(v = {}) {
  const source = ["own", "licensed", "supplier", "public_domain"].includes(v.source) ? v.source : "own";
  return {
    source, commercialUse: source === "own" || source === "public_domain" ? true : v.commercialUse === true,
    vendor: str(v.vendor, 120) || null, url: str(v.url, 500) || null, proofAssetId: uuidOrNull(v.proofAssetId), notes: str(v.notes, 500) || null,
    // Supplier photos: may you use them to sell (most suppliers allow it for their products only)?
    supplierPermission: source === "supplier" ? v.supplierPermission === true : null
  };
}

// Can this mockup asset be used in images you sell with?
function assetRights(asset) {
  const l = asset?.license || {};
  if (!l.source || l.source === "own" || l.source === "public_domain") return { ok: true, reason: null };
  if (l.source === "licensed" && !l.commercialUse) return { ok: false, reason: `${asset.name}: the mockup license doesn't allow commercial use.` };
  if (l.source === "supplier" && !l.supplierPermission) return { ok: false, reason: `${asset.name}: confirm the supplier allows you to use their photos.` };
  return { ok: true, reason: null };
}

// One artwork layer of a template (a template can have several: e.g. front print + sleeve).
function cleanLayer(l = {}, i = 0) {
  const warp = WARPS[l.warp] ? l.warp : "perspective";
  const quad = Array.isArray(l.quad) && l.quad.length === 4 ? l.quad.map(point) : [{ x: 0.3, y: 0.25 }, { x: 0.7, y: 0.25 }, { x: 0.7, y: 0.65 }, { x: 0.3, y: 0.65 }];
  return {
    key: str(l.key, 40) || `area-${i + 1}`, label: str(l.label, 40) || `Area ${i + 1}`, placement: str(l.placement, 60) || null,
    quad, warp,
    // "stretch": the print area fills the quad exactly (used by Customizer live previews: the quad IS the print area).
    fit: ["contain", "cover", "width", "stretch"].includes(l.fit) ? l.fit : "contain",
    anchor: ["center", "top"].includes(l.anchor) ? l.anchor : "center",
    scale: num(l.scale, 0.1, 2, 1), rotation: num(l.rotation, -180, 180, 0), offsetX: num(l.offsetX, -0.5, 0.5, 0), offsetY: num(l.offsetY, -0.5, 0.5, 0),
    curvature: num(l.curvature, 0, 1, warp === "cylinder" ? 0.35 : 0), bend: num(l.bend, -0.5, 0.5, 0),
    wrapAngle: num(l.wrapAngle, 30, 300, 120),
    opacity: num(l.opacity, 0, 1, 0.96), blend: BLENDS.includes(l.blend) ? l.blend : "source-over",
    shadows: num(l.shadows, 0, 1.5, 0.85), highlights: num(l.highlights, 0, 1.5, 0.5), displacement: num(l.displacement, 0, 30, 4),
    displacementMapId: uuidOrNull(l.displacementMapId), maskId: uuidOrNull(l.maskId),
    textureId: uuidOrNull(l.textureId), textureStrength: num(l.textureStrength, 0, 1, 0.25), textureBlend: BLENDS.includes(l.textureBlend) ? l.textureBlend : "overlay",
    clipToProduct: l.clipToProduct === true,
    widthIn: l.widthIn ? num(l.widthIn, 0.1, 120, null) : null, heightIn: l.heightIn ? num(l.heightIn, 0.1, 120, null) : null
  };
}

function cleanSettings(s = {}) {
  const layers = (Array.isArray(s.layers) && s.layers.length ? s.layers : [{}]).slice(0, 6).map(cleanLayer);
  const bg = s.background || {};
  const pc = s.productColor || {};
  return {
    layers,
    background: { mode: ["original", "color", "image", "remove"].includes(bg.mode) ? bg.mode : "original", color: hex(bg.color) || "#FFFFFF", imageId: uuidOrNull(bg.imageId), tolerance: num(bg.tolerance, 2, 120, 28), shadow: num(bg.shadow, 0, 1, 0), reflection: num(bg.reflection, 0, 1, 0) },
    // Recolor a light/white blank photo to each variant color (inside the product mask, or every non-background pixel).
    productColor: { enabled: pc.enabled === true, maskId: uuidOrNull(pc.maskId), strength: num(pc.strength, 0, 1, 0.9) },
    colors: (Array.isArray(s.colors) ? s.colors : []).map((c) => ({ name: str(c?.name, 40), hex: hex(c?.hex) })).filter((c) => c.name && c.hex).slice(0, 40),
    sampleDesignId: uuidOrNull(s.sampleDesignId)
  };
}

// Same template version + design + color + decoration + export → same key: never rendered or stored twice.
function renderKey({ templateId, version, designId, color, decoration, exportKey }) {
  return crypto.createHash("sha256").update(JSON.stringify([templateId, version, designId || "", (color || "").toLowerCase(), decoration || "", exportKey || ""])).digest("hex").slice(0, 40);
}

// Rough storage per image (full size + thumbnail), for the estimate shown before a batch.
function bytesPerImage(format, width, height) {
  const px = (width || 2048) * (height || 2048);
  const ratio = format === "png" ? 1.6 : format === "webp" ? 0.12 : 0.22;
  return Math.round(px * ratio + 30000);
}

function estimate({ count, format = "jpeg", width = 2048, height = 2048, existing = 0 }) {
  const fresh = Math.max(0, count - existing);
  const bytes = fresh * bytesPerImage(format, width, height);
  return {
    renders: count, alreadyMade: existing, toRender: fresh, bytes,
    minutes: Math.max(1, Math.ceil(fresh / 40)),
    note: "Rendering is free: it runs in this browser. Images are stored in your Vercel Blob store, which counts toward your plan's storage and transfer; usage beyond the included amount can be billed by Vercel."
  };
}

function cleanExport(v = {}) {
  const preset = EXPORT_PRESETS[v.preset] ? v.preset : "shopify_square";
  const format = FORMATS[v.format] ? v.format : "jpeg";
  const width = preset === "original" ? null : v.width ? num(v.width, 200, 6000, 2048) : EXPORT_PRESETS[preset].width;
  const height = preset === "original" ? null : v.height ? num(v.height, 200, 6000, 2048) : EXPORT_PRESETS[preset].height;
  return { preset, format, width, height, background: hex(v.background) || "#FFFFFF", fit: v.fit === "cover" ? "cover" : "contain" };
}

// Photos a product already has (supplier display image, Product Library photos): the only URLs the Studio will copy into
// the Mockup Library for live previews, so the import can't be pointed at arbitrary addresses.
// Yoycol's photos of a blank design: one per color and view (sizes share photos), https only, at most 60.
function blankMockupImages(detail) {
  const viewOf = (name) => {
    const t = String(name || "").toLowerCase();
    if (/back/.test(t)) return "back";
    if (/left/.test(t)) return "left";
    if (/right/.test(t)) return "right";
    if (/front|main|^$/.test(t)) return "front";
    if (/flat/.test(t)) return "flat_lay";
    if (/detail|close/.test(t)) return "detail";
    return "angled";
  };
  const seen = new Set();
  const out = [];
  for (const v of detail?.variants || []) {
    const attr = (v.attributes || []).find((a) => a.valueText && a.valueText === v.color);
    for (const image of v.mockupImage || []) {
      const imageUrl = String(image?.url || "");
      if (!/^https:\/\//.test(imageUrl)) continue;
      const key = `${String(v.color || "").toLowerCase()}|${image.direction ?? image.directionName}|${imageUrl}`;
      if (seen.has(imageUrl) || seen.has(key)) continue;
      seen.add(imageUrl); seen.add(key);
      const rgb = String(attr?.valueRgb || v.colorRgb || "").replace(/^#/, "");
      out.push({ url: imageUrl, color: v.color || null, colorHex: /^[0-9a-f]{6}$/i.test(rgb) ? `#${rgb}` : null, view: viewOf(image.directionName), direction: image.directionName || null });
      if (out.length >= 60) return out;
    }
  }
  return out;
}

function productPhotoUrls(product) {
  const urls = [product?.image_url, ...((product?.details?.photos || []).map((p) => (typeof p === "string" ? p : p?.url)))];
  return [...new Set(urls.filter((u) => typeof u === "string" && (/^https:\/\/[^\s]+$/i.test(u) || /^\/api\/studio\/files\/studio\/[\w/.-]+$/.test(u))))].slice(0, 20);
}

module.exports = {
  productPhotoUrls, blankMockupImages,
  VIEWS, DEFAULT_PRODUCT_TYPES, ASSET_KINDS, BASE_KINDS, WARPS, BLENDS, DECORATION_EFFECTS, EXPORT_PRESETS, FORMATS, MAX_JOB_RENDERS,
  MockupError, cleanAssetLicense, assetRights, cleanLayer, cleanSettings, renderKey, bytesPerImage, estimate, cleanExport, str, uuidOrNull, hex
};
