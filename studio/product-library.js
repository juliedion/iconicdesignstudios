"use strict";

// Universal Product Library: pure helpers (no I/O).
//
// A base product is a supplier_products row from any source. Library-only facts live in `details` (jsonb) so new
// suppliers and fields need no schema change. Costs keep where they came from: "confirmed" (from your account, a
// quote or an invoice) or "estimate". Nothing here invents a cost, stock level or production time: a missing value
// stays missing and is reported.

const SUPPLIER_KINDS = {
  print_on_demand: "Print on demand",
  wholesale: "Wholesale / promotional",
  blank_apparel: "Blank apparel & accessories",
  in_house: "In-house production",
  handmade: "Handmade",
  retail: "Finished retail goods",
  digital: "Digital products"
};
const INTEGRATIONS = { api: "API", manual: "Manual", local: "Your own shop", catalog_file: "Catalog files (CSV / Excel)" };

// What the product is, independent of who supplies it.
const SOURCE_TYPES = {
  print_on_demand: "Print on demand",
  wholesale: "Wholesale merchandise",
  blank: "Blank to decorate",
  in_house: "Made in-house",
  handmade: "Handmade",
  finished_retail: "Finished retail product",
  digital: "Digital product"
};
const KIND_TO_SOURCE = { print_on_demand: "print_on_demand", wholesale: "wholesale", blank_apparel: "blank", in_house: "in_house", handmade: "handmade", retail: "finished_retail", digital: "digital" };

const DECORATION_METHODS = {
  dtf: "DTF",
  uv_dtf: "UV DTF",
  sublimation: "Sublimation",
  htv: "Heat transfer vinyl",
  screen_print: "Screen printing",
  embroidery: "Embroidery",
  rhinestones: "Rhinestones",
  laser_engraving: "Laser engraving",
  laser_cutting: "Laser cutting",
  dtg: "Direct-to-garment",
  permanent_vinyl: "Permanent vinyl",
  full_wrap: "Full-wrap printing",
  none: "No decoration"
};

// How stock works. Supplier stock is never your stock: only "stocked" products count on-hand units you own.
const INVENTORY_MODES = {
  stocked: "In stock (I own the inventory)",
  buy_on_order: "Bought from the supplier after an order",
  made_to_order: "Made to order",
  print_on_demand: "Print on demand",
  digital: "Digital delivery"
};
const FULFILLMENT_METHODS = { ship: "Nationwide shipping", local_delivery: "Local delivery", pickup: "Local pickup" };

const COST_PARTS = {
  packaging: "Packaging",
  labor: "Labor",
  materials: "Decoration materials",
  supplierShipping: "Supplier shipping (per unit)",
  customerShipping: "Customer shipping (per order)"
};

const KIND_TO_FULFILLMENT = { print_on_demand: "print_on_demand", wholesale: "wholesale", blank_apparel: "wholesale", in_house: "in_house", handmade: "in_house", retail: "in_house", digital: "in_house" };

const str = (v, max = 200) => (v === undefined || v === null ? "" : String(v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max));
const optStr = (v, max = 200) => str(v, max) || null;
const money = (v) => {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(String(v).replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n >= 0 && n < 1e6 ? Math.round(n * 100) / 100 : null;
};
const int = (v, max = 1e7) => {
  if (v === undefined || v === null || v === "") return null;
  const n = Math.round(Number(String(v).replace(/[,\s]/g, "")));
  return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
};
const url = (v) => {
  const s = str(v, 600);
  if (!s) return null;
  if (/^\/api\/studio\/files\/studio\/[\w/.-]+$/.test(s)) return s; // a file in local Studio storage
  try { const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`); return /^https?:$/.test(u.protocol) ? u.href : null; } catch { return null; }
};
const slug = (v) => str(v, 80).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const list = (v, max = 40) => [...new Set((Array.isArray(v) ? v : String(v ?? "").split(/[,;|\n]/)).map((x) => str(x, 60)).filter(Boolean))].slice(0, max);

// A cost: { amount, status: confirmed | estimate }. Anything else is "missing".
function cleanCost(v) {
  if (v === undefined || v === null || v === "") return null;
  const amount = money(typeof v === "object" ? v.amount : v);
  if (amount === null) return null;
  return { amount, status: typeof v === "object" && v.status === "confirmed" ? "confirmed" : "estimate" };
}

function cleanBreaks(v, field = "unitCost") {
  const rows = (Array.isArray(v) ? v : []).map((b) => ({ minQty: int(b?.minQty, 1e6), [field]: money(b?.[field]) }))
    .filter((b) => b.minQty && b[field] !== null);
  const byQty = new Map(rows.map((b) => [b.minQty, b]));
  return [...byQty.values()].sort((a, b) => a.minQty - b.minQty).slice(0, 20);
}

function cleanDays(v) {
  const min = int(v?.min, 365);
  const max = int(v?.max, 365);
  if (min === null && max === null) return {};
  return { min: min ?? max, max: Math.max(max ?? min, min ?? max) };
}

class LibraryError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function cleanSupplier(body, { partial = false } = {}) {
  const out = {};
  if (!partial || "name" in body) {
    out.name = str(body.name, 120);
    if (!out.name) throw new LibraryError(400, "Give the supplier a name.");
  }
  if (!partial || "kind" in body) {
    out.kind = SUPPLIER_KINDS[body.kind] ? body.kind : null;
    if (!out.kind) throw new LibraryError(400, "Choose what kind of supplier this is.");
  }
  if (!partial || "integration" in body) out.integration = INTEGRATIONS[body.integration] ? body.integration : "manual";
  if ("website" in body || !partial) out.website = url(body.website);
  if ("contact" in body || !partial) {
    const c = body.contact || {};
    out.contact = { name: optStr(c.name, 120), email: optStr(c.email, 160), phone: optStr(c.phone, 40), repNotes: optStr(c.repNotes, 500) };
  }
  // A customer or account number only. Passwords and API keys belong in environment variables, never here.
  if ("accountRef" in body || !partial) {
    out.account_ref = optStr(body.accountRef, 120);
    if (out.account_ref && /(password|secret|api[_ -]?key|token)\s*[:=]/i.test(out.account_ref)) throw new LibraryError(400, "Store only an account or customer number here, never a password or API key.");
  }
  if ("terms" in body || !partial) {
    const t = body.terms || {};
    out.terms = {
      minOrder: int(t.minOrder, 1e6), minOrderValue: money(t.minOrderValue), productionDays: cleanDays(t.productionDays),
      shippingNotes: optStr(t.shippingNotes, 500), freeShippingOver: money(t.freeShippingOver), paymentTerms: optStr(t.paymentTerms, 120)
    };
  }
  if ("notes" in body || !partial) out.notes = optStr(body.notes, 2000);
  if ("active" in body) out.active = body.active !== false;
  return out;
}

function supplierId(name, taken) {
  const base = slug(name) || "supplier";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

function cleanArea(a, i) {
  const widthIn = Number(a?.widthIn);
  const heightIn = Number(a?.heightIn);
  if (!(widthIn > 0 && widthIn <= 120 && heightIn > 0 && heightIn <= 120)) return null;
  const label = str(a.label, 40) || `Area ${i + 1}`;
  return { key: slug(a.key || label) || `area-${i + 1}`, label, widthIn: Math.round(widthIn * 100) / 100, heightIn: Math.round(heightIn * 100) / 100 };
}

function cleanZone(z) {
  const v = ["x", "y", "w", "h"].map((k) => Number(z?.[k]));
  if (!v.every((n) => Number.isFinite(n) && n >= 0 && n <= 1) || v[2] < 0.02 || v[3] < 0.02) return null;
  return { x: v[0], y: v[1], w: Math.min(v[2], 1 - v[0]), h: Math.min(v[3], 1 - v[1]) };
}

// Library fields of a base product. `partial` keeps fields that weren't sent.
function cleanDetails(body, previous = {}) {
  const d = { ...previous };
  const has = (k) => k in body;
  for (const [k, max] of [["description", 5000], ["materials", 500], ["care", 1000], ["internalSku", 60], ["supplierSku", 80], ["fulfillmentLocation", 120], ["notes", 2000]]) {
    if (has(k)) d[k] = optStr(body[k], max);
  }
  if (has("supplierUrl")) d.supplierUrl = url(body.supplierUrl);
  if (has("tags")) d.tags = list(body.tags, 25).map((t) => t.toLowerCase());
  if (has("dimensions")) {
    const x = body.dimensions || {};
    const n = (v) => { const f = Number(v); return Number.isFinite(f) && f > 0 && f < 10000 ? Math.round(f * 100) / 100 : null; };
    d.dimensions = { length: n(x.length), width: n(x.width), height: n(x.height), unit: ["in", "cm"].includes(x.unit) ? x.unit : "in" };
  }
  if (has("weight")) {
    const w = body.weight || {};
    const value = Number(w.value);
    d.weight = Number.isFinite(value) && value > 0 && value < 100000 ? { value: Math.round(value * 1000) / 1000, unit: ["oz", "lb", "g", "kg"].includes(w.unit) ? w.unit : "oz" } : null;
  }
  if (has("photos")) {
    d.photos = (Array.isArray(body.photos) ? body.photos : []).map((p) => ({ url: url(typeof p === "string" ? p : p?.url), assetId: /^[0-9a-f-]{36}$/.test(p?.assetId || "") ? p.assetId : null }))
      .filter((p) => p.url).slice(0, 20);
  }
  if (has("costs")) {
    const c = body.costs || {};
    d.costs = Object.fromEntries(Object.keys(COST_PARTS).map((k) => [k, cleanCost(c[k])]).filter(([, v]) => v));
  }
  if (has("areas")) d.areas = (Array.isArray(body.areas) ? body.areas : []).map(cleanArea).filter(Boolean).slice(0, 12);
  if (has("decorations")) {
    const keys = new Set((d.areas || []).map((a) => a.key));
    const seen = new Set();
    d.decorations = (Array.isArray(body.decorations) ? body.decorations : []).filter((x) => DECORATION_METHODS[x?.method] && !seen.has(x.method) && seen.add(x.method)).map((x) => ({
      method: x.method,
      cost: x.method === "none" ? { amount: 0, status: "confirmed" } : cleanCost(x.cost),
      setupFee: cleanCost(x.setupFee),
      areas: x.method === "none" ? [] : list(x.areas, 12).filter((k) => keys.has(k)),
      notes: optStr(x.notes, 300)
    }));
  }
  if (has("mockup")) {
    const m = body.mockup || {};
    const zones = {};
    for (const [k, z] of Object.entries(m.zones || {})) { const clean = cleanZone(z); if (clean) zones[slug(k)] = clean; }
    d.mockup = { photo: url(m.photo), zones };
  }
  if (has("retailPrice")) d.retailPrice = money(body.retailPrice);
  if (has("wholesalePrice")) d.wholesalePrice = money(body.wholesalePrice);
  if (has("sellBreaks")) d.sellBreaks = cleanBreaks(body.sellBreaks, "price");
  if (has("costBreaks")) d.costBreaks = cleanBreaks(body.costBreaks, "unitCost");
  if (has("minOrder")) d.minOrder = int(body.minOrder, 1e6);
  if (has("productionDays")) d.productionDays = cleanDays(body.productionDays);
  if (has("inventoryMode")) d.inventoryMode = INVENTORY_MODES[body.inventoryMode] ? body.inventoryMode : null;
  if (has("fulfillmentMethods")) d.fulfillmentMethods = list(body.fulfillmentMethods, 5).filter((m) => FULFILLMENT_METHODS[m]);
  if (has("personalization")) {
    const p = body.personalization || {};
    d.personalization = {
      eligible: p.eligible === true,
      fields: (Array.isArray(p.fields) ? p.fields : []).map((f) => ({ label: str(f?.label, 40), maxLength: int(f?.maxLength, 200) || 20 })).filter((f) => f.label).slice(0, 6),
      fee: money(p.fee),
      note: optStr(p.note, 300)
    };
  }
  return d;
}

// Print areas in the shape the placement and print-file tools already use (pixels at 300 DPI).
function printAreasFrom(areas) {
  return (areas || []).map((a) => ({
    placement: a.key, label: a.label, printAreaWidth: Math.round(a.widthIn * 300), printAreaHeight: Math.round(a.heightIn * 300),
    printAreaLeft: 0, printAreaTop: 0, widthIn: a.widthIn, heightIn: a.heightIn, source: "library"
  }));
}

// Variants: explicit rows, or every color × size. Each keeps its own optional cost and on-hand count.
function cleanVariants(rows, { baseSku = "ITEM" } = {}) {
  const seen = new Set();
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const color = optStr(r?.color, 60);
    const size = optStr(r?.size, 30);
    const sku = str(r?.sku, 80) || [baseSku, color, size].filter(Boolean).join("-").toUpperCase().replace(/[^A-Z0-9-]+/g, "").slice(0, 80);
    if (!sku || seen.has(sku)) continue;
    seen.add(sku);
    out.push({
      sku, color, size, colorHex: /^#[0-9a-f]{6}$/i.test(r?.colorHex || "") ? r.colorHex : null,
      available: r?.available !== false, cost: cleanCost(r?.cost), onHand: int(r?.onHand, 1e6), supplierStock: int(r?.supplierStock, 1e8),
      weight: Number(r?.weightOz) > 0 ? Number(r.weightOz) : null
    });
  }
  return out.slice(0, 250);
}

function variantMatrix(colors, sizes, baseSku) {
  const c = list(colors);
  const s = list(sizes);
  const rows = [];
  for (const color of c.length ? c : [null]) for (const size of s.length ? s : [null]) rows.push({ color, size });
  return cleanVariants(rows, { baseSku });
}

// Unit cost at a quantity from price breaks (the highest break the quantity reaches), else the flat cost.
function unitCostAt(breaks, qty, flat = null) {
  let cost = flat;
  for (const b of breaks || []) if (qty >= b.minQty) cost = b.unitCost;
  return cost === null || cost === undefined ? null : Number(cost);
}

// Landed cost per unit for each supplier offer at a quantity; offers missing a cost are listed, not guessed.
function compareOffers(offers, qty = 1) {
  const rows = offers.map((o) => {
    const unit = unitCostAt(o.price_breaks, qty, o.unit_cost === null ? null : Number(o.unit_cost));
    const shipping = o.shipping_cost === null || o.shipping_cost === undefined ? null : Number(o.shipping_cost);
    const belowMin = o.min_order && qty < o.min_order;
    return {
      offerId: o.id, supplierId: o.supplier_id, supplierName: o.supplier_name, unitCost: unit, verified: Boolean(o.cost_verified),
      shippingPerUnit: shipping === null ? null : Math.round((shipping / Math.max(1, qty)) * 100) / 100,
      landed: unit === null ? null : Math.round((unit + (shipping === null ? 0 : shipping / Math.max(1, qty))) * 100) / 100,
      shippingUnknown: shipping === null, minOrder: o.min_order || null, belowMinimum: Boolean(belowMin), productionDays: o.production_days || {}
    };
  });
  const priced = rows.filter((r) => r.landed !== null && !r.belowMinimum).sort((a, b) => a.landed - b.landed);
  if (priced[0]) priced[0].cheapest = true;
  return { qty, rows: rows.sort((a, b) => (a.landed ?? Infinity) - (b.landed ?? Infinity)) };
}

// Extra per-unit costs on top of the product cost, for a decoration method. Each part says if it is estimated.
function costAddOns(details, decorationMethod) {
  const costs = details?.costs || {};
  const parts = [];
  const add = (key, label, cost) => parts.push({ key, label, amount: cost ? cost.amount : null, status: cost ? cost.status : "missing" });
  const decoration = (details?.decorations || []).find((d) => d.method === decorationMethod);
  if (decorationMethod && decorationMethod !== "none") add("decoration", `Decoration (${DECORATION_METHODS[decorationMethod] || decorationMethod})`, decoration?.cost || null);
  for (const key of ["materials", "labor", "packaging", "supplierShipping"]) if (costs[key]) add(key, COST_PARTS[key], costs[key]);
  const total = parts.reduce((sum, p) => sum + (p.amount || 0), 0);
  return { parts, total: Math.round(total * 100) / 100, missing: parts.filter((p) => p.status === "missing").map((p) => p.label), estimated: parts.filter((p) => p.status === "estimate").map((p) => p.label) };
}

// What a base product still needs before it can be sold, and which numbers are estimates.
function missingInfo(product, variants, supplier) {
  const d = product.details || {};
  const needs = [];
  const estimates = [];
  const api = supplier?.integration === "api";
  if (!api) {
    if (!d.description) needs.push("Description");
    if (!(d.photos || []).length && !product.image_url) needs.push("Product photo");
    if (!d.inventoryMode) needs.push("Inventory type (stocked, bought after an order, made to order…)");
    if (!(d.fulfillmentMethods || []).length) needs.push("How it's delivered (shipping, local delivery)");
    if (!d.costs?.customerShipping && d.inventoryMode !== "digital") needs.push("Estimated customer shipping cost");
    if (!d.productionDays?.max && ["made_to_order", "buy_on_order"].includes(d.inventoryMode)) needs.push("Production time");
    if (d.inventoryMode !== "digital" && !d.weight) needs.push("Weight (for shipping)");
  }
  if (!variants.length) needs.push("At least one variant (color / size, or a single default)");
  const uncosted = variants.filter((v) => v.base_cost === null || v.base_cost === undefined);
  if (uncosted.length) needs.push(`Product cost for ${uncosted.length === variants.length ? "every variant" : `${uncosted.length} variant(s)`}`);
  const unverified = variants.filter((v) => v.base_cost !== null && v.base_cost !== undefined && !v.cost_verified);
  if (unverified.length) estimates.push(`Product cost (${unverified.length} variant${unverified.length > 1 ? "s" : ""} not confirmed)`);
  for (const [k, c] of Object.entries(d.costs || {})) if (c?.status === "estimate") estimates.push(COST_PARTS[k]);
  for (const x of d.decorations || []) {
    if (x.method !== "none" && !x.cost) needs.push(`${DECORATION_METHODS[x.method]} cost`);
    else if (x.cost?.status === "estimate" && x.method !== "none") estimates.push(`${DECORATION_METHODS[x.method]} cost`);
    if (x.method !== "none" && !x.areas.length) needs.push(`${DECORATION_METHODS[x.method]} placement areas`);
  }
  if (d.inventoryMode === "stocked" && variants.some((v) => v.on_hand === null || v.on_hand === undefined)) needs.push("On-hand quantity for stocked variants");
  return { needs, estimates };
}

// Which existing fulfillment value a customized product from this base product gets.
function fulfillmentFor(supplier, details, { local = false } = {}) {
  if (local && (details?.fulfillmentMethods || []).includes("local_delivery") && supplier?.kind !== "print_on_demand") return "local_delivery";
  return KIND_TO_FULFILLMENT[supplier?.kind] || "in_house";
}

// Which colors / sizes a customized product sells (empty = all available variants).
function cleanVariantFilter(v) {
  if (!v || typeof v !== "object") return {};
  const out = {};
  if (Array.isArray(v.colors) && v.colors.length) out.colors = list(v.colors, 60);
  if (Array.isArray(v.sizes) && v.sizes.length) out.sizes = list(v.sizes, 40);
  return out;
}
function filterVariants(variants, filter) {
  const colors = filter?.colors?.length ? new Set(filter.colors.map((c) => c.toLowerCase())) : null;
  const sizes = filter?.sizes?.length ? new Set(filter.sizes.map((c) => c.toLowerCase())) : null;
  return variants.filter((v) => (!colors || !v.color || colors.has(String(v.color).toLowerCase())) && (!sizes || !v.size || sizes.has(String(v.size).toLowerCase())));
}

// ---------- catalog import ----------
const IMPORT_FIELDS = {
  name: ["name", "product name", "title", "product title", "style name", "item name", "description short"],
  supplierSku: ["supplier sku", "style", "style number", "style #", "item number", "item #", "product code", "part number", "mfg style", "mill style", "spu"],
  variantSku: ["sku", "variant sku", "unique key", "gtin", "upc", "variant code"],
  color: ["color", "colour", "color name", "colorname"],
  size: ["size", "size name", "sizename"],
  unitCost: ["cost", "unit cost", "price", "piece price", "case price", "your price", "wholesale cost", "net price", "customer price"],
  retailPrice: ["retail", "retail price", "msrp", "suggested retail"],
  category: ["category", "product category", "category group"],
  subcategory: ["subcategory", "sub category", "product type", "type"],
  brand: ["brand", "mill", "brand name", "manufacturer"],
  description: ["description", "long description", "product description", "features"],
  materials: ["material", "materials", "fabric", "fabric content", "composition"],
  imageUrl: ["image", "image url", "image link", "photo", "front image", "color front image", "product image"],
  weightOz: ["weight", "weight oz", "unit weight", "piece weight"],
  minOrder: ["moq", "minimum", "min qty", "minimum order", "minimum quantity"],
  supplierStock: ["stock", "qty", "inventory", "warehouse qty", "available qty", "case qty available"],
  productUrl: ["url", "product url", "link", "product link"],
  care: ["care", "care instructions"]
};
const norm = (h) => String(h || "").toLowerCase().replace(/[_\-]+/g, " ").replace(/[^a-z0-9# ]+/g, "").replace(/\s+/g, " ").trim();

function guessMapping(headers) {
  const mapping = {};
  const used = new Set();
  for (const [field, names] of Object.entries(IMPORT_FIELDS)) {
    const hit = headers.find((h) => !used.has(h) && names.includes(norm(h)));
    if (hit) { mapping[field] = hit; used.add(hit); }
  }
  return mapping;
}

// Groups spreadsheet rows into base products (by supplier SKU, else name) with variants, and validates them.
// `existing` maps lowercased supplier SKUs (and names) to library product ids, to update instead of duplicating.
function groupImport(rows, mapping, { existing = new Map(), supplierName = "", lineOffset = 0 } = {}) {
  const get = (row, field) => (mapping[field] ? row[mapping[field]] : undefined);
  const groups = new Map();
  const errors = [];
  rows.slice(0, 20000).forEach((row, index) => {
    const line = Number(row.__line) || index + 2 + lineOffset; // header is row 1
    const name = str(get(row, "name"), 160);
    const style = str(get(row, "supplierSku"), 80);
    if (!name && !style) { if (Object.entries(row).some(([k, v]) => k !== "__line" && String(v ?? "").trim())) errors.push({ line, message: "No product name or supplier SKU." }); return; }
    const key = (style || name).toLowerCase();
    if (!groups.has(key)) {
      groups.set(key, {
        key, name: name || style, supplierSku: style || null, category: optStr(get(row, "category"), 80), subcategory: optStr(get(row, "subcategory"), 80),
        brand: optStr(get(row, "brand"), 80), description: optStr(get(row, "description"), 5000), materials: optStr(get(row, "materials"), 500),
        care: optStr(get(row, "care"), 1000), retailPrice: money(get(row, "retailPrice")), minOrder: int(get(row, "minOrder"), 1e6),
        productUrl: url(get(row, "productUrl")), photos: [], variants: [], warnings: [], lines: []
      });
    }
    const g = groups.get(key);
    g.lines.push(line);
    const image = url(get(row, "imageUrl"));
    if (image && !g.photos.includes(image) && g.photos.length < 10) g.photos.push(image);
    const rawCost = get(row, "unitCost");
    const cost = money(rawCost);
    if (rawCost !== undefined && String(rawCost).trim() && cost === null) errors.push({ line, message: `Cost “${str(rawCost, 20)}” isn't a number.` });
    const color = optStr(get(row, "color"), 60);
    const size = optStr(get(row, "size"), 30);
    const sku = str(get(row, "variantSku"), 80) || [style || slug(name).toUpperCase(), color, size].filter(Boolean).join("-").toUpperCase().replace(/[^A-Z0-9-]+/g, "");
    if (g.variants.some((v) => v.sku === sku)) { g.warnings.push(`Row ${line}: duplicate variant ${sku} skipped.`); return; }
    g.variants.push({ sku, color, size, cost: cost === null ? null : { amount: cost, status: "estimate" }, supplierStock: int(get(row, "supplierStock"), 1e8), weightOz: Number(get(row, "weightOz")) > 0 ? Number(get(row, "weightOz")) : null });
  });
  const products = [...groups.values()].map((g) => {
    if (!g.variants.some((v) => v.cost)) g.warnings.push("No cost in the file: add it before pricing.");
    if (!g.photos.length) g.warnings.push("No image URL.");
    if (g.variants.length > 250) { g.warnings.push(`${g.variants.length} variants: only the first 250 are kept.`); g.variants = g.variants.slice(0, 250); }
    const match = (g.supplierSku && existing.get(`sku:${g.supplierSku.toLowerCase()}`)) || existing.get(`name:${g.name.toLowerCase()}`) || null;
    return { ...g, existingId: match, action: match ? "update" : "create", brandedName: g.brand && supplierName && !g.name.toLowerCase().includes(g.brand.toLowerCase()) ? `${g.brand} ${g.name}` : g.name };
  });
  return { products, errors: errors.slice(0, 500), totals: { rows: rows.length, products: products.length, variants: products.reduce((n, p) => n + p.variants.length, 0), updates: products.filter((p) => p.action === "update").length } };
}

const TEMPLATE_COLUMNS = ["Product name", "Supplier SKU", "Variant SKU", "Color", "Size", "Unit cost", "Retail price", "Category", "Subcategory", "Brand", "Description", "Materials", "Care", "Image URL", "Weight oz", "MOQ", "Stock", "Product URL"];
function templateCsv() {
  const sample = ["Heavyweight crewneck sweatshirt", "SW-1000", "SW-1000-BLACK-M", "Black", "M", "", "", "Apparel", "Sweatshirts", "", "", "", "", "", "", "", "", ""];
  return `${TEMPLATE_COLUMNS.join(",")}\n${sample.map((v) => (/[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(",")}\n`;
}

module.exports = {
  SUPPLIER_KINDS, INTEGRATIONS, SOURCE_TYPES, KIND_TO_SOURCE, DECORATION_METHODS, INVENTORY_MODES, FULFILLMENT_METHODS, COST_PARTS, IMPORT_FIELDS, TEMPLATE_COLUMNS,
  LibraryError, cleanSupplier, supplierId, cleanDetails, cleanCost, cleanBreaks, cleanDays, cleanVariants, variantMatrix, printAreasFrom,
  unitCostAt, compareOffers, costAddOns, cleanVariantFilter, filterVariants, missingInfo, fulfillmentFor, guessMapping, groupImport, templateCsv, money, int, url, str
};
