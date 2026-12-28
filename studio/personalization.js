"use strict";

// Customer Personalization Engine: pure rules (no I/O).
//   • Templates: fields (21 types), personalization areas, conditional fields, pricing rules.
//   • Validation of what a customer submits, done on the server (the browser is never trusted).
//   • Pricing: fixed (per order), per item and quantity-tier charges, by product and decoration method.
//   • Price levels: the distinct per-item charges a template can produce. Each becomes a value of a
//     "Personalization" option on the Shopify product, so Shopify's own variant price carries the charge and
//     checkout stays standard (Shop Pay, discounts, local delivery, calculated shipping, mixed carts).
//   • Fulfillment capability: what each route can really make; nothing about a supplier is assumed.

const crypto = require("node:crypto");

class PersonalizationError extends Error {
  constructor(status, message, details = null) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

// ---------- fields ----------
const FIELD_TYPES = {
  first_name: { label: "First name", kind: "text", maxLength: 20 },
  last_name: { label: "Last name", kind: "text", maxLength: 24 },
  initials: { label: "Initials", kind: "text", maxLength: 3, pattern: "letters" },
  monogram: { label: "Monogram", kind: "text", maxLength: 3, pattern: "letters" },
  custom_text: { label: "Custom text", kind: "text", maxLength: 40 },
  jersey_number: { label: "Jersey number", kind: "number", min: 0, max: 99 },
  birth_year: { label: "Birth year", kind: "year" },
  date: { label: "Date", kind: "date" },
  message: { label: "Custom message", kind: "text", maxLength: 160, multiline: true },
  font: { label: "Font", kind: "font" },
  text_color: { label: "Text color", kind: "color" },
  design_choice: { label: "Design", kind: "choice" },
  image_choice: { label: "Image", kind: "choice" },
  photo_upload: { label: "Photo", kind: "upload", allowed: ["png", "jpg"] },
  logo_upload: { label: "Logo", kind: "upload", allowed: ["png", "svg", "pdf"] },
  artwork_upload: { label: "Artwork", kind: "upload", allowed: ["png", "jpg", "svg", "pdf"] },
  dropdown: { label: "Choose one", kind: "choice" },
  radio: { label: "Choose one", kind: "choice" },
  checkbox: { label: "Add this", kind: "boolean" },
  swatches: { label: "Color", kind: "choice" }
};
const UPLOAD_TYPES = ["png", "jpg", "svg", "pdf"];
const TEXT_KINDS = new Set(["text", "number", "year", "date"]);
const PRINTABLE = /^[\p{L}\p{M}\p{N}\p{Zs}.,'’"“”!?&@#%()+\-/:;*]*$/u;
const LETTERS = /^[\p{L}]*$/u;

const STATUSES = {
  pending: "Personalization saved (not ordered yet)",
  received: "Personalization received",
  artwork_review: "Artwork review required",
  proof_preparing: "Proof being prepared",
  proof_sent: "Proof sent",
  changes_requested: "Changes requested",
  proof_approved: "Proof approved",
  ready: "Ready for production",
  in_production: "In production",
  completed: "Completed",
  held: "On hold",
  cancelled: "Cancelled",
  expired: "Expired (never ordered)"
};
// Allowed manual moves in the Studio (orders arrive as "received" or "held" from the order check).
const TRANSITIONS = {
  pending: ["cancelled"],
  received: ["artwork_review", "proof_preparing", "ready", "held", "cancelled"],
  artwork_review: ["proof_preparing", "ready", "held", "cancelled"],
  proof_preparing: ["proof_sent", "held", "cancelled"],
  proof_sent: ["proof_preparing", "held", "cancelled"],
  changes_requested: ["proof_preparing", "held", "cancelled"],
  proof_approved: ["ready", "held", "cancelled"],
  ready: ["in_production", "held", "cancelled"],
  in_production: ["completed", "held"],
  completed: [],
  held: ["received", "artwork_review", "proof_preparing", "ready", "cancelled"],
  cancelled: [],
  expired: []
};

const DECORATION_LABELS = {
  dtf: "DTF", uv_dtf: "UV DTF", sublimation: "Sublimation", htv: "Heat transfer vinyl", screen_print: "Screen printing",
  embroidery: "Embroidery", rhinestones: "Rhinestones", laser_engraving: "Laser engraving", laser_cutting: "Laser cutting",
  dtg: "Direct-to-garment", permanent_vinyl: "Permanent vinyl", full_wrap: "Full-wrap printing", none: "No decoration"
};
// Methods that reproduce full-color photographs.
const PHOTO_METHODS = new Set(["dtf", "uv_dtf", "sublimation", "dtg", "full_wrap"]);
// Methods with a single "color" set by the material (no customer color choice).
const ONE_COLOR_METHODS = new Set(["laser_engraving", "laser_cutting"]);

const FONTS = ["Playfair Display", "Cormorant Garamond", "Bodoni Moda", "DM Serif Display", "Cinzel", "Libre Baskerville", "Raleway",
  "Montserrat", "Josefin Sans", "Oswald", "Bebas Neue", "Archivo Black", "Graduate", "Alfa Slab One",
  "Abril Fatface", "Baskervville", "Cardo", "Cormorant Infant", "Cormorant SC", "DM Serif Text", "EB Garamond", "Forum", "Fraunces", "GFS Didot", "Gilda Display", "Italiana", "Libre Caslon Display", "Libre Caslon Text", "Lora", "Marcellus", "Newsreader", "Noto Serif", "Prata", "Spectral", "Tinos",
  "Barlow Condensed", "DM Sans", "Figtree", "Inter", "Jost", "League Spartan", "Manrope", "Nunito Sans", "Outfit", "Poppins", "Quicksand", "Tenor Sans", "Urbanist",
  "Anton", "Arvo", "Bungee", "Roboto Slab", "Staatliches", "Zilla Slab",
  "Yellowtail", "Great Vibes", "Pinyon Script"];
const BRAND_COLORS = [
  { value: "#1B3F66", label: "Navy" }, { value: "#E0097A", label: "Pink" }, { value: "#FFFFFF", label: "White" }, { value: "#111111", label: "Black" },
  { value: "#C9A96E", label: "Gold" }, { value: "#24452F", label: "Hunter" }, { value: "#6E1E2B", label: "Burgundy" }, { value: "#D6E6F5", label: "Sky" }
];

// ---------- small cleaners ----------
const str = (v, max) => String(v ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, max);
const int = (v, min, max, fallback = null) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };
const num = (v, min, max, fallback = null) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };
const money = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 10000 ? Math.round(n * 100) / 100 : 0; };
const slug = (v) => str(v, 40).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
const hex = (v) => (/^#[0-9a-f]{6}$/i.test(String(v || "")) ? String(v).toUpperCase() : null);
const fmt = (n) => `$${Number(n).toFixed(2)}`;

function cleanOption(o, index) {
  const value = str(o?.value ?? o?.label, 60) || `option_${index + 1}`;
  return {
    value, label: str(o?.label ?? value, 60) || value, price: money(o?.price), premium: o?.premium === true,
    ...(hex(o?.hex) ? { hex: hex(o.hex) } : {}), ...(o?.imageUrl ? { imageUrl: str(o.imageUrl, 500) } : {}), ...(o?.designId ? { designId: str(o.designId, 36) } : {})
  };
}

function cleanCondition(c) {
  if (!c || !c.field) return null;
  const op = ["equals", "not_equals", "filled", "empty", "in"].includes(c.op) ? c.op : "equals";
  return { field: slug(c.field), op, value: Array.isArray(c.value) ? c.value.map((v) => str(v, 60)).slice(0, 20) : str(c.value, 60) };
}

function cleanField(f, index) {
  const type = FIELD_TYPES[f?.type] ? f.type : null;
  if (!type) throw new PersonalizationError(400, `Field ${index + 1}: unknown field type.`);
  const spec = FIELD_TYPES[type];
  const out = {
    id: slug(f.id) || `${type}_${index + 1}`,
    type,
    label: str(f.label, 60) || spec.label,
    instructions: str(f.instructions, 300),
    placeholder: str(f.placeholder, 60),
    required: f.required === true,
    area: f.area ? slug(f.area) : null,
    condition: cleanCondition(f.condition)
  };
  if (spec.kind === "text") {
    out.maxLength = int(f.maxLength, 1, spec.multiline ? 500 : 80, spec.maxLength);
    out.minLength = int(f.minLength, 0, out.maxLength, 0);
    out.lines = int(f.lines, 1, 6, spec.multiline ? 3 : 1);
    out.uppercase = f.uppercase === true || ["initials", "monogram"].includes(type);
  }
  if (spec.kind === "number") { out.min = int(f.min, 0, 9999, spec.min); out.max = int(f.max, out.min, 9999, spec.max); }
  if (spec.kind === "year") { out.min = int(f.min, 1800, 2200, 1900); out.max = int(f.max, out.min, 2200, new Date().getUTCFullYear() + 1); }
  if (["choice", "font", "color"].includes(spec.kind)) {
    let options = (Array.isArray(f.options) ? f.options : []).map(cleanOption).slice(0, 60);
    if (!options.length && spec.kind === "font") options = FONTS.slice(0, 8).map((name) => ({ value: name, label: name, price: 0, premium: false }));
    if (!options.length && spec.kind === "color") options = BRAND_COLORS.map((c) => ({ ...c, price: 0, premium: false, hex: c.value }));
    if (spec.kind === "font") options = options.filter((o) => FONTS.includes(o.value));
    if (spec.kind === "color") options = options.filter((o) => hex(o.hex || o.value)).map((o) => ({ ...o, hex: hex(o.hex || o.value) }));
    if (!options.length) throw new PersonalizationError(400, `${out.label}: add at least one choice.`);
    out.options = options;
    out.default = options.some((o) => o.value === f.default) ? f.default : null;
  }
  if (spec.kind === "upload") {
    const allowed = (Array.isArray(f.allowed) ? f.allowed : spec.allowed).filter((t) => UPLOAD_TYPES.includes(t));
    out.allowed = allowed.length ? [...new Set(allowed)] : spec.allowed;
    out.maxMB = num(f.maxMB, 1, 25, 20);
    out.minDpi = int(f.minDpi, 72, 600, 150);
    out.allowTransform = f.allowTransform !== false;
  }
  if (spec.kind === "boolean") out.price = money(f.price);
  return out;
}

// Photo perspective is a four-corner convex quadrilateral (TL, TR, BR, BL), normalized to the selected mockup.
function cleanPhotoQuad(value) {
  if (value == null) return null;
  if (!Array.isArray(value) || value.length !== 4 || value.some(p => !p || typeof p.x !== "number" || typeof p.y !== "number" || !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1)) {
    throw new PersonalizationError(400, "Photo perspective needs four points inside the photo.");
  }
  const quad = value.map(p => ({x:p.x,y:p.y}));
  const cross = (a,b,c) => (b.x-a.x)*(c.y-b.y)-(b.y-a.y)*(c.x-b.x);
  if (quad.some((p,i)=>cross(p,quad[(i+1)%4],quad[(i+2)%4]) < 0.0001)) throw new PersonalizationError(400,"Photo perspective corners must form a convex, non-crossing shape.");
  return quad;
}
function cleanArea(a, index) {
  const id = slug(a?.id || a?.placement || a?.label) || `area_${index + 1}`;
  const photoQuad = cleanPhotoQuad(a?.photoQuad);
  const photoMockupId = /^\d{1,18}$/.test(String(a?.photoMockupId ?? "")) ? String(a.photoMockupId) : null;
  return {
    id,
    label: str(a?.label, 40) || `Area ${index + 1}`,
    placement: slug(a?.placement) || id,
    view: slug(a?.view) || "front",
    layout: ["stack", "arc", "monogram", "jersey", "photo", "free"].includes(a?.layout) ? a.layout : "stack",
    widthIn: num(a?.widthIn, 0.25, 60, 4),
    heightIn: num(a?.heightIn, 0.25, 60, 4),
    dpi: int(a?.dpi, 72, 1200, 300),
    // Where the area sits on the product photo (fractions of the image), used when no mockup template exists.
    box: {
      x: num(a?.box?.x, 0, 1, 0.3), y: num(a?.box?.y, 0, 1, 0.3),
      w: num(a?.box?.w, 0.02, 1, 0.4), h: num(a?.box?.h, 0.02, 1, 0.3)
    },
    ...(photoQuad ? {photoQuad, photoMockupId} : {}),
    ...(a?.letterSpacing != null ? {letterSpacing: num(a.letterSpacing,-.15,.4,0)} : {}),
    ...(["classic","straight","stacked","diamond","circle","oval","round_block","diamond_block","hex_block","oct_block","shield_block","tall_block","double_round","square_block","interlock","formal_script","ornate_script","heritage","crest","flourished","framed","deco","varsity","split_stack","heirloom_tall","estate_serif","romantic_script","ribbon_interlock","french_scroll","botanical_heirloom","ornamental_diamond","cameo_oval","clover_medallion","antique_crest","victorian_filigree","deco_cartouche","baroque_lace","regal_fleur","oval_garland","wedding_duogram","couture_duogram","filigree_duogram","engraved_capitals","florentine_capitals","calligraphic_heirloom","lace_calligraphy","intertwined_calligraphy","script_duet","ornate_floral","ornate_copperplate","ornate_romance","ornate_imperial","ornate_regency","ornate_prima","ornate_italian","ornate_serenade","ornate_luxe","ornate_royale","ornate_venetian","ornate_engraved","ornate_gothic","ornate_fleur_weave","ornate_vow","ornate_couture_weave","ornate_ballet_weave","ornate_adorned","ornate_filigree","ornate_florentine","ornate_royal_cameo","ornate_lily","ornate_garland","ornate_wedding_stack","cipher_edwardian","cipher_diamond","cipher_botanical","cipher_classic","cipher_baroque"].includes(a?.monogramStyle) ? {monogramStyle:a.monogramStyle} : {}),
    ...(a?.ornaments && typeof a.ornaments==="object" ? {ornaments:{
      ...Object.fromEntries(["top","bottom","left","right"].map(side=>[side,["line","double","swash","swirl","flourish"].includes(a.ornaments[side])?a.ornaments[side]:"none"])),
      size:num(a.ornaments.size,.5,1.25,1),weight:num(a.ornaments.weight,.5,2,1)
    }} : {}),
    allowTransform: a?.allowTransform === true,
    defaults: { font: FONTS.includes(a?.defaults?.font) ? a.defaults.font : "Montserrat", color: hex(a?.defaults?.color) || "#1B3F66" }
  };
}

const RULE_KINDS = {
  text: "Personalized text",
  extra_line: "Each additional line of text",
  photo_upload: "Photo upload",
  logo_upload: "Logo upload",
  artwork_upload: "Artwork upload",
  extra_area: "Each additional decoration area",
  front_back: "Front and back personalization",
  premium_font: "Premium font",
  premium_option: "Premium design option",
  method: "Decoration method",
  artwork_prep: "Artwork preparation",
  proof: "Proof approval"
};

function cleanPricing(p = {}) {
  const rules = (Array.isArray(p.rules) ? p.rules : []).filter((r) => RULE_KINDS[r?.kind]).map((r, i) => ({
    id: slug(r.id) || `${r.kind}_${i + 1}`,
    kind: r.kind,
    label: str(r.label, 60) || RULE_KINDS[r.kind],
    amount: money(r.amount),
    basis: r.basis === "per_order" ? "per_order" : "per_item",
    ...(r.kind === "method" ? { methods: Object.fromEntries(Object.entries(r.methods || {}).filter(([k]) => DECORATION_LABELS[k]).map(([k, v]) => [k, money(v)])) } : {})
  })).slice(0, 30);
  // Quantity tiers lower the per-item personalization charge: { minQty, percentOff }.
  const tiers = (Array.isArray(p.tiers) ? p.tiers : []).map((t) => ({ minQty: int(t?.minQty, 2, 10000, null), percentOff: num(t?.percentOff, 0, 100, 0) }))
    .filter((t) => t.minQty && t.percentOff > 0).sort((a, b) => a.minQty - b.minQty).slice(0, 6);
  return { rules, tiers, proof: ["off", "optional", "required"].includes(p.proof) ? p.proof : "optional" };
}

function cleanTemplate(input = {}) {
  const name = str(input.name, 80);
  if (!name) throw new PersonalizationError(400, "Give the template a name.");
  let areas = (Array.isArray(input.areas) ? input.areas : []).map(cleanArea).slice(0, 8);
  if (!areas.length) areas = [cleanArea({ id: "front", label: "Front", placement: "front" }, 0)];
  const areaIds = new Set(areas.map((a) => a.id));
  const seen = new Set();
  const fields = (Array.isArray(input.fields) ? input.fields : []).slice(0, 40).map(cleanField).map((f) => {
    let id = f.id;
    for (let n = 2; seen.has(id); n += 1) id = `${f.id}_${n}`;
    seen.add(id);
    const global = ["font", "text_color", "checkbox"].includes(f.type);
    return { ...f, id, area: f.area && areaIds.has(f.area) ? f.area : global ? null : areas[0].id };
  });
  const ids = new Set(fields.map((f) => f.id));
  for (const f of fields) if (f.condition && (!ids.has(f.condition.field) || f.condition.field === f.id)) f.condition = null;
  return {
    name,
    category: str(input.category, 40) || null,
    description: str(input.description, 500),
    fields,
    areas,
    pricing: cleanPricing(input.pricing),
    settings: {
      intro: str(input.settings?.intro, 300),
      rightsText: str(input.settings?.rightsText, 400) || "I own this artwork or photo, or have permission to use it, and it may be printed on this product.",
      maxQuantity: int(input.settings?.maxQuantity, 1, 500, 50)
    }
  };
}

// ---------- conditions & validation ----------
function isFilled(v) { return v !== undefined && v !== null && v !== "" && v !== false && !(Array.isArray(v) && !v.length); }

function conditionMet(field, values) {
  const c = field.condition;
  if (!c) return true;
  const v = values[c.field];
  if (c.op === "filled") return isFilled(v);
  if (c.op === "empty") return !isFilled(v);
  if (c.op === "in") return (Array.isArray(c.value) ? c.value : [c.value]).includes(String(v));
  if (c.op === "not_equals") return String(v ?? "") !== String(c.value);
  return String(v === true ? "true" : v ?? "") === String(c.value);
}

// Which fields apply given the values (conditions can chain: a hidden field hides fields that depend on it).
function activeFields(template, values) {
  const active = new Map();
  for (let pass = 0; pass < 4; pass += 1) {
    active.clear();
    for (const f of template.fields) {
      const parent = f.condition ? template.fields.find((x) => x.id === f.condition.field) : null;
      if (parent && !active.has(parent.id) && template.fields.indexOf(parent) < template.fields.indexOf(f)) continue;
      if (conditionMet(f, values)) active.set(f.id, f);
    }
  }
  return [...active.values()];
}

// Validates a submission. `files` maps a field id to the stored upload record (from customer_files) or null.
function validateSubmission(template, rawValues = {}, { files = {}, method = null, rightsConfirmed = false } = {}) {
  const errors = [];
  const warnings = [];
  const values = {};
  const fields = activeFields(template, rawValues);
  for (const f of fields) {
    const spec = FIELD_TYPES[f.type];
    const raw = rawValues[f.id];
    if (!isFilled(raw)) {
      if (f.required) errors.push({ field: f.id, message: `${f.label} is required.` });
      continue;
    }
    if (spec.kind === "text") {
      let v = str(raw, 2000).replace(/\s+/g, f.lines > 1 ? " " : " ");
      if (f.lines > 1) v = String(raw).replace(/\r/g, "").split("\n").map((line) => str(line, 500)).filter(Boolean).slice(0, f.lines).join("\n");
      if (f.uppercase) v = v.toUpperCase();
      if ([...v.replace(/\n/g, "")].length > f.maxLength) errors.push({ field: f.id, message: `${f.label}: at most ${f.maxLength} characters.` });
      else if ([...v].length < f.minLength) errors.push({ field: f.id, message: `${f.label}: at least ${f.minLength} characters.` });
      else if (!PRINTABLE.test(v.replace(/\n/g, ""))) errors.push({ field: f.id, message: `${f.label}: use letters, numbers and common punctuation only (no emoji or symbols).` });
      else if (FIELD_TYPES[f.type].pattern === "letters" && !LETTERS.test(v)) errors.push({ field: f.id, message: `${f.label}: letters only.` });
      else values[f.id] = v;
    } else if (spec.kind === "number") {
      const s = String(raw).trim();
      const n = Number(s);
      if (!/^\d{1,4}$/.test(s) || n < f.min || n > f.max) errors.push({ field: f.id, message: `${f.label}: a whole number from ${f.min} to ${f.max}.` });
      else values[f.id] = s;
    } else if (spec.kind === "year") {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < f.min || n > f.max) errors.push({ field: f.id, message: `${f.label}: a year from ${f.min} to ${f.max}.` });
      else values[f.id] = String(n);
    } else if (spec.kind === "date") {
      const s = String(raw).trim();
      const d = new Date(`${s}T00:00:00Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) errors.push({ field: f.id, message: `${f.label}: choose a valid date.` });
      else values[f.id] = s;
    } else if (["choice", "font", "color"].includes(spec.kind)) {
      const option = f.options.find((o) => o.value === String(raw));
      if (!option) errors.push({ field: f.id, message: `${f.label}: choose one of the options.` });
      else values[f.id] = option.value;
    } else if (spec.kind === "boolean") {
      values[f.id] = raw === true || raw === "true";
    } else if (spec.kind === "upload") {
      const file = files[f.id];
      if (!file) { errors.push({ field: f.id, message: `${f.label}: the upload wasn't found. Please upload it again.` }); continue; }
      if (!f.allowed.includes(file.format)) errors.push({ field: f.id, message: `${f.label}: ${file.format?.toUpperCase()} files aren't accepted here.` });
      if (file.checks?.errors?.length) errors.push({ field: f.id, message: `${f.label}: ${file.checks.errors[0]}` });
      for (const w of file.checks?.warnings || []) warnings.push({ field: f.id, message: `${f.label}: ${w}` });
      values[f.id] = file.id;
    }
  }
  const usesUploads = fields.some((f) => FIELD_TYPES[f.type].kind === "upload" && values[f.id]);
  if (usesUploads && !rightsConfirmed) errors.push({ field: "_rights", message: "Please confirm you own the uploaded artwork or have permission to use it." });
  // Decoration limits: what this method can physically make.
  if (method) for (const issue of capabilityIssues(template, values, method)) (issue.block ? errors : warnings).push({ field: issue.field, message: issue.message });
  return { ok: errors.length === 0, values, errors, warnings, activeFieldIds: fields.map((f) => f.id) };
}

// ---------- pricing ----------
function areasUsed(template, values) {
  const used = new Set();
  for (const f of template.fields) {
    if (!isFilled(values[f.id]) || ["font", "text_color", "checkbox"].includes(f.type)) continue;
    if (f.area) used.add(f.area);
  }
  return [...used];
}

function textLines(template, values) {
  let lines = 0;
  for (const f of template.fields) {
    if (FIELD_TYPES[f.type].kind === "upload" || !TEXT_KINDS.has(FIELD_TYPES[f.type].kind) || !isFilled(values[f.id])) continue;
    lines += String(values[f.id]).split("\n").length;
  }
  return lines;
}

// Product-level overrides let one template carry different amounts per product (and per method).
function effectiveRules(pricing, overrides = {}) {
  return pricing.rules.map((r) => (overrides[r.id] !== undefined ? { ...r, amount: money(overrides[r.id]) } : r));
}

function tierFor(pricing, quantity) {
  return [...pricing.tiers].reverse().find((t) => quantity >= t.minQty) || null;
}

// Charges for one personalized item. quantity = the total quantity this price applies to (a line, or a whole bulk order).
function computeCharges(template, values, { method = null, quantity = 1, wantsProof = false, overrides = {} } = {}) {
  const pricing = template.pricing || cleanPricing({});
  const rules = effectiveRules(pricing, overrides);
  const lines = [];
  const used = areasUsed(template, values);
  const nLines = textLines(template, values);
  const fieldsBy = (types) => template.fields.filter((f) => types.includes(f.type) && isFilled(values[f.id]));
  const add = (rule, times = 1, label = rule.label) => { if (times > 0 && rule.amount > 0) lines.push({ rule: rule.id, label: times > 1 ? `${label} × ${times}` : label, amount: Math.round(rule.amount * times * 100) / 100, basis: rule.basis }); };
  for (const r of rules) {
    if (r.kind === "text") add(r, nLines > 0 ? 1 : 0);
    else if (r.kind === "extra_line") add(r, Math.max(0, nLines - 1));
    else if (r.kind === "photo_upload") add(r, fieldsBy(["photo_upload"]).length);
    else if (r.kind === "logo_upload") add(r, fieldsBy(["logo_upload"]).length);
    else if (r.kind === "artwork_upload") add(r, fieldsBy(["artwork_upload"]).length);
    else if (r.kind === "extra_area") add(r, Math.max(0, used.length - 1));
    else if (r.kind === "front_back") {
      const placements = new Set(used.map((id) => template.areas.find((a) => a.id === id)?.placement));
      add(r, placements.has("front") && placements.has("back") ? 1 : 0);
    } else if (r.kind === "premium_font") {
      add(r, template.fields.filter((f) => f.type === "font" && f.options.find((o) => o.value === values[f.id])?.premium).length);
    } else if (r.kind === "premium_option") {
      for (const f of template.fields) {
        if (f.type === "checkbox" && values[f.id] === true && f.price > 0) lines.push({ rule: r.id, label: f.label, amount: f.price, basis: r.basis });
        const option = f.options?.find((o) => o.value === values[f.id]);
        if (option?.price > 0) lines.push({ rule: r.id, label: `${f.label}: ${option.label}`, amount: option.price, basis: r.basis });
      }
    } else if (r.kind === "method") {
      const amount = money(r.methods?.[method] ?? 0);
      if (amount > 0 && used.length) lines.push({ rule: r.id, label: `${DECORATION_LABELS[method] || method}`, amount, basis: r.basis });
    } else if (r.kind === "artwork_prep") add(r, fieldsBy(["photo_upload", "logo_upload", "artwork_upload"]).length ? 1 : 0);
    else if (r.kind === "proof") add(r, wantsProof || pricing.proof === "required" ? 1 : 0);
  }
  const tier = tierFor(pricing, quantity);
  let perItem = 0;
  let perOrder = 0;
  for (const line of lines) {
    if (line.basis === "per_order") perOrder += line.amount;
    else {
      if (tier) { line.amount = Math.round(line.amount * (100 - tier.percentOff)) / 100; line.tier = `${tier.percentOff}% off for ${tier.minQty}+`; }
      perItem += line.amount;
    }
  }
  return { lines, perItem: Math.round(perItem * 100) / 100, perOrder: Math.round(perOrder * 100) / 100, tier, free: perItem === 0 && perOrder === 0 };
}

// Every per-item charge the template can produce (for the Shopify "Personalization" option).
// Each rule contributes a set of possible amounts; their sums, under every quantity tier, are the levels.
const MAX_LEVELS = 30;
function possiblePerItem(template, { methods = [], overrides = {} } = {}) {
  const pricing = template.pricing || cleanPricing({});
  const rules = effectiveRules(pricing, overrides).filter((r) => r.basis === "per_item");
  const count = (types) => template.fields.filter((f) => types.includes(f.type)).length;
  const textFieldLines = template.fields.filter((f) => TEXT_KINDS.has(FIELD_TYPES[f.type].kind)).reduce((n, f) => n + (f.lines || 1), 0);
  const placements = new Set(template.areas.map((a) => a.placement));
  const sets = [];
  const multiples = (amount, max) => Array.from({ length: max + 1 }, (_, i) => Math.round(amount * i * 100) / 100);
  for (const r of rules) {
    if (!r.amount && r.kind !== "premium_option" && r.kind !== "method") continue;
    if (r.kind === "text") sets.push(textFieldLines ? [0, r.amount] : [0]);
    else if (r.kind === "extra_line") sets.push(multiples(r.amount, Math.max(0, textFieldLines - 1)));
    else if (r.kind === "photo_upload") sets.push(multiples(r.amount, count(["photo_upload"])));
    else if (r.kind === "logo_upload") sets.push(multiples(r.amount, count(["logo_upload"])));
    else if (r.kind === "artwork_upload") sets.push(multiples(r.amount, count(["artwork_upload"])));
    else if (r.kind === "extra_area") sets.push(multiples(r.amount, Math.max(0, template.areas.length - 1)));
    else if (r.kind === "front_back") sets.push(placements.has("front") && placements.has("back") ? [0, r.amount] : [0]);
    else if (r.kind === "premium_font") sets.push(multiples(r.amount, count(["font"])));
    else if (r.kind === "artwork_prep") sets.push(count(["photo_upload", "logo_upload", "artwork_upload"]) ? [0, r.amount] : [0]);
    else if (r.kind === "proof") sets.push(pricing.proof === "off" ? [0] : pricing.proof === "required" ? [r.amount] : [0, r.amount]);
    else if (r.kind === "method") sets.push([0, ...new Set((methods.length ? methods : Object.keys(r.methods || {})).map((m) => money(r.methods?.[m] ?? 0)))]);
    else if (r.kind === "premium_option") {
      for (const f of template.fields) {
        if (f.type === "checkbox" && f.price > 0) sets.push([0, f.price]);
        if (f.options?.some((o) => o.price > 0)) sets.push([0, ...new Set(f.options.map((o) => o.price))]);
      }
    }
  }
  let sums = new Set([0]);
  for (const set of sets) {
    const next = new Set();
    for (const a of sums) for (const b of set) next.add(Math.round((a + b) * 100) / 100);
    sums = next;
    if (sums.size > 5000) throw new PersonalizationError(400, "This pricing has too many combinations. Simplify the charges (fewer priced options).");
  }
  const all = new Set();
  for (const s of sums) {
    all.add(s);
    for (const t of pricing.tiers) all.add(Math.round(s * (100 - t.percentOff)) / 100);
  }
  return [...all].sort((a, b) => a - b);
}

function levelLabel(amount) {
  return amount === 0 ? "Standard" : `Personalized +${fmt(amount)}`;
}

// Plans the Shopify "Personalization" option for a product: levels, option count and variant count.
const SHOPIFY_MAX_OPTIONS = 3;
const SHOPIFY_MAX_VARIANTS = 2048;
function planLevels(template, { baseOptions = [], baseVariantCount = 1, methods = [], overrides = {} } = {}) {
  const amounts = possiblePerItem(template, { methods, overrides });
  const paid = amounts.some((a) => a > 0);
  const levels = paid ? amounts.map((amount, index) => ({ index, amount, label: levelLabel(amount), code: `P${index}` })) : [];
  const realOptions = baseOptions.filter((o) => o.name !== "Title");
  const optionCount = realOptions.length + (paid ? 1 : 0);
  const variantCount = baseVariantCount * Math.max(1, levels.length);
  const problems = [];
  const warnings = [];
  if (levels.length > MAX_LEVELS) problems.push(`${levels.length} different personalization prices. Keep it to ${MAX_LEVELS} or fewer (combine or remove priced options).`);
  if (optionCount > SHOPIFY_MAX_OPTIONS) problems.push(`Shopify allows ${SHOPIFY_MAX_OPTIONS} options per product; this product already uses ${realOptions.map((o) => o.name).join(", ")}. Remove one, or make personalization free.`);
  if (variantCount > SHOPIFY_MAX_VARIANTS) problems.push(`${variantCount} variants (${baseVariantCount} × ${levels.length} price levels). Shopify allows ${SHOPIFY_MAX_VARIANTS}.`);
  else if (variantCount > SHOPIFY_MAX_VARIANTS * 0.8) warnings.push(`${variantCount} of Shopify's ${SHOPIFY_MAX_VARIANTS} variants are used.`);
  if (levels.length > 12) warnings.push(`${levels.length} price levels makes a long list in Shopify's admin. Fewer priced options keeps it tidy.`);
  return { paid, levels, optionCount, variantCount, problems, warnings, ok: problems.length === 0 };
}

function levelFor(levels, amount) {
  if (!levels.length) return amount === 0 ? null : undefined;
  return levels.find((l) => Math.abs(l.amount - amount) < 0.005);
}

// ---------- fulfillment capability ----------
// What can actually be made. Yoycol and other suppliers are "unverified" until you confirm in writing that they
// accept order-specific artwork; nothing is ever sent to them automatically.
function capabilityIssues(template, values, method) {
  const issues = [];
  const filled = (types) => template.fields.filter((f) => types.includes(f.type) && isFilled(values[f.id]));
  if (filled(["photo_upload"]).length && !PHOTO_METHODS.has(method)) {
    issues.push({ field: filled(["photo_upload"])[0].id, block: true, message: `Photos can't be reproduced with ${DECORATION_LABELS[method] || method}. Choose a printed option, or use text instead.` });
  }
  if (ONE_COLOR_METHODS.has(method) && filled(["text_color"]).length) {
    issues.push({ field: filled(["text_color"])[0].id, block: false, message: `${DECORATION_LABELS[method]} has no ink colors: the color comes from the material, so the chosen color is only shown in the preview.` });
  }
  if (method === "screen_print" && filled(["first_name", "last_name", "custom_text", "jersey_number", "message", "photo_upload"]).length) {
    issues.push({ field: null, block: false, message: "Screen printing each item differently needs a screen per item: personalized names and numbers are usually done with vinyl or DTF instead." });
  }
  if (["embroidery", "rhinestones", "htv", "permanent_vinyl"].includes(method) && filled(["logo_upload", "artwork_upload"]).length) {
    issues.push({ field: filled(["logo_upload", "artwork_upload"])[0].id, block: false, message: `${DECORATION_LABELS[method]} needs the artwork converted (digitized or cut paths). Allow time for artwork preparation.` });
  }
  return issues;
}

function routeCapability(route, { verifiedSuppliers = [] } = {}) {
  if (route === "in_house" || route === "local_delivery") return { status: "supported", label: "Made in-house", note: "Production files are prepared in the Studio." };
  if (route === "yoycol" || route === "print_on_demand") {
    return verifiedSuppliers.includes("yoycol")
      ? { status: "supported", label: "Yoycol (verified by you)", note: "Prepare the order in Yoycol manually with the production file." }
      : { status: "unverified", label: "Yoycol: not verified", note: "Yoycol's support for a different artwork on every order hasn't been confirmed. Keep personalization off for Yoycol products until you confirm it with Yoycol; orders are always placed manually." };
  }
  return { status: "unverified", label: "Outside supplier: not verified", note: "Confirm with the supplier that they accept order-specific artwork before offering personalization. Orders stay manual." };
}

// ---------- references, summaries ----------
const REF_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
function newRef(prefix = "P") {
  const bytes = crypto.randomBytes(10);
  let out = "";
  for (const b of bytes) out += REF_ALPHABET[b % REF_ALPHABET.length];
  return `IDS-${prefix}-${out}`;
}
const isRef = (v, prefix = "P") => new RegExp(`^IDS-${prefix}-[${REF_ALPHABET}]{10}$`).test(String(v || ""));

function summarize(template, values) {
  const parts = [];
  for (const f of template.fields) {
    const v = values[f.id];
    if (!isFilled(v)) continue;
    const kind = FIELD_TYPES[f.type].kind;
    if (kind === "upload") parts.push(`${f.label}: uploaded file`);
    else if (kind === "boolean") parts.push(f.label);
    else if (f.options) parts.push(`${f.label}: ${f.options.find((o) => o.value === v)?.label || v}`);
    else parts.push(`${f.label}: ${String(v).replace(/\n/g, " / ")}`);
  }
  return parts.join(" · ").slice(0, 480);
}

// ---------- bulk spreadsheets (CSV/TSV) ----------
function parseDelimited(text) {
  const src = String(text || "").replace(/^﻿/, "");
  const delimiter = (src.split("\n")[0].match(/\t/g) || []).length > (src.split("\n")[0].match(/,/g) || []).length ? "\t" : ",";
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === delimiter) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i += 1;
      row.push(cell); cell = "";
      if (row.some((v) => v.trim())) rows.push(row);
      row = [];
    } else cell += c;
    if (rows.length > 1001) break;
  }
  row.push(cell);
  if (row.some((v) => v.trim())) rows.push(row);
  return rows;
}

// Maps spreadsheet columns to template fields (by id or label, case-insensitive) plus Size, Color, Quantity.
function bulkRows(template, text, { maxRows = 500 } = {}) {
  const rows = parseDelimited(text);
  if (rows.length < 2) throw new PersonalizationError(400, "The spreadsheet needs a header row and at least one row of names.");
  if (rows.length - 1 > maxRows) throw new PersonalizationError(400, `Up to ${maxRows} rows per upload.`);
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
  const header = rows[0].map(norm);
  // "Size", "Color" and "Quantity" always mean the product's own options. A field whose label is one of those
  // words (e.g. a lettering "Color") is matched as "Text color" (or its field ID when that differs).
  const RESERVED = new Set(["size", "color", "colour", "quantity", "qty", "count"]);
  const columns = {};
  for (const f of template.fields) {
    if (FIELD_TYPES[f.type].kind === "upload") continue;
    const names = [norm(f.id), norm(f.label), `text${norm(f.label)}`].filter((n) => n && !RESERVED.has(n));
    const at = header.findIndex((h) => !RESERVED.has(h) && names.includes(h));
    if (at >= 0) columns[f.id] = at;
  }
  const special = Object.fromEntries(["size", "color", "quantity"].map((k) => [k, header.findIndex((h) => h === k || (k === "color" && h === "colour") || (k === "quantity" && ["qty", "count"].includes(h)))]));
  // Choice cells may use the label customers see ("Navy") instead of the stored value ("#1B3F66").
  const optionValue = (f, cell) => {
    if (!f.options?.length || !cell) return cell;
    const hit = f.options.find((o) => o.value.toLowerCase() === cell.toLowerCase() || o.label.toLowerCase() === cell.toLowerCase());
    return hit ? hit.value : cell;
  };
  const byId = Object.fromEntries(template.fields.map((f) => [f.id, f]));
  if (!Object.keys(columns).length) throw new PersonalizationError(400, `No columns match this product's fields. Use these headings: ${template.fields.filter((f) => FIELD_TYPES[f.type].kind !== "upload").map((f) => f.label).join(", ")}, plus Size and Quantity.`);
  return {
    columns: Object.keys(columns),
    unmatched: rows[0].filter((_, i) => !Object.values(columns).includes(i) && !Object.values(special).includes(i)),
    rows: rows.slice(1).map((cells, i) => ({
      row: i + 2,
      values: Object.fromEntries(Object.entries(columns).map(([id, at]) => [id, optionValue(byId[id], (cells[at] ?? "").trim())])),
      size: special.size >= 0 ? (cells[special.size] || "").trim() : null,
      color: special.color >= 0 ? (cells[special.color] || "").trim() : null,
      quantity: special.quantity >= 0 ? int(cells[special.quantity], 0, 1000, null) : 1
    }))
  };
}

// ---------- quotes ----------
const QUOTE_KINDS = { corporate: "Corporate merchandise", school: "School spiritwear", team: "Sports team", large_order: "Large personalized order", other: "Something else" };
function cleanQuote(body = {}) {
  const kind = QUOTE_KINDS[body.kind] ? body.kind : "other";
  const email = str(body.email, 120).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new PersonalizationError(400, "Enter a valid email address so we can reply.");
  const name = str(body.name, 80);
  if (!name) throw new PersonalizationError(400, "Tell us your name.");
  const quantity = int(body.quantity, 1, 100000, null);
  if (!quantity) throw new PersonalizationError(400, "About how many items do you need?");
  return {
    kind,
    contact: { name, email, phone: str(body.phone, 40), organization: str(body.organization, 120) },
    details: {
      products: str(body.products, 400), quantity, neededBy: /^\d{4}-\d{2}-\d{2}$/.test(String(body.neededBy || "")) ? body.neededBy : null,
      personalization: str(body.personalization, 1000), decoration: DECORATION_LABELS[body.decoration] ? body.decoration : null,
      budget: str(body.budget, 80), notes: str(body.notes, 2000), fileIds: (Array.isArray(body.fileIds) ? body.fileIds : []).map(String).filter((id) => /^[0-9a-f-]{36}$/.test(id)).slice(0, 5)
    }
  };
}

// ---------- starter templates (charges start at $0: you set your own prices) ----------
const text = (id, label, extra = {}) => ({ id, type: "custom_text", label, ...extra });
const STARTERS = {
  family_name: { name: "Family name gift", category: "Family name gifts", areas: [{ id: "front", label: "Front", layout: "arc" }],
    fields: [{ id: "family", type: "last_name", label: "Family name", required: true, maxLength: 18, uppercase: true }, { id: "est", type: "birth_year", label: "Established (year)" }, { id: "font", type: "font", label: "Font", area: "front" }, { id: "color", type: "text_color", label: "Text color", area: "front" }] },
  monogram: { name: "Monogram", category: "Monogrammed merchandise", areas: [{ id: "front", label: "Monogram", layout: "monogram", widthIn: 3, heightIn: 3 }],
    fields: [{ id: "initials", type: "monogram", label: "Initials (first, LAST, middle)", required: true, maxLength: 3, instructions: "Classic order: first initial, last initial (center, larger), middle initial." }, { id: "font", type: "font", label: "Monogram style", area: "front", options: [{ value: "Cinzel" }, { value: "Playfair Display" }, { value: "Great Vibes" }, { value: "Bodoni Moda" }] }, { id: "color", type: "text_color", label: "Thread or ink color", area: "front" }] },
  sports: { name: "Sports apparel: name & number", category: "Sports apparel", areas: [{ id: "back", label: "Back", placement: "back", view: "back", layout: "jersey", widthIn: 12, heightIn: 14 }],
    fields: [{ id: "name", type: "last_name", label: "Name on back", maxLength: 14, uppercase: true }, { id: "number", type: "jersey_number", label: "Number", required: true }, { id: "font", type: "font", label: "Lettering", area: "back", options: [{ value: "Graduate" }, { value: "Oswald" }, { value: "Bebas Neue" }] }, { id: "color", type: "text_color", label: "Color", area: "back" }] },
  school_spirit: { name: "School spiritwear", category: "School spiritwear", areas: [{ id: "front", label: "Front", layout: "arc" }],
    fields: [{ id: "school", type: "custom_text", label: "School name", required: true, maxLength: 24, uppercase: true }, { id: "year", type: "birth_year", label: "Class of", min: 2020, max: 2045 }, { id: "name", type: "first_name", label: "Student name (optional)" }, { id: "font", type: "font", label: "Font", area: "front", options: [{ value: "Graduate" }, { value: "Alfa Slab One" }, { value: "Cinzel" }] }, { id: "color", type: "text_color", label: "School color", area: "front" }] },
  graduation: { name: "Graduation gift", category: "Graduation gifts", areas: [{ id: "front", label: "Front" }],
    fields: [{ id: "name", type: "first_name", label: "Graduate's name", required: true }, { id: "school", type: "custom_text", label: "School" }, { id: "year", type: "birth_year", label: "Class of", min: 2020, max: 2045, required: true }, { id: "font", type: "font", label: "Font", area: "front" }] },
  wedding: { name: "Wedding gift", category: "Wedding gifts", areas: [{ id: "front", label: "Front" }],
    fields: [{ id: "names", type: "custom_text", label: "Couple's names", required: true, maxLength: 40, placeholder: "Anna & James" }, { id: "date", type: "date", label: "Wedding date", required: true }, { id: "font", type: "font", label: "Font", area: "front", options: [{ value: "Great Vibes" }, { value: "Pinyon Script" }, { value: "Cormorant Garamond" }, { value: "Playfair Display" }] }, { id: "color", type: "text_color", label: "Color", area: "front" }] },
  baby: { name: "Baby gift", category: "Baby gifts", areas: [{ id: "front", label: "Front" }],
    fields: [{ id: "name", type: "first_name", label: "Baby's name", required: true }, { id: "date", type: "date", label: "Birth date" }, { id: "font", type: "font", label: "Font", area: "front" }, { id: "color", type: "text_color", label: "Color", area: "front" }] },
  pet: { name: "Pet merchandise", category: "Pet merchandise", areas: [{ id: "front", label: "Front", layout: "photo" }],
    fields: [{ id: "pet", type: "first_name", label: "Pet's name", required: true }, { id: "photo", type: "photo_upload", label: "Pet photo (optional)" }, { id: "font", type: "font", label: "Font", area: "front" }] },
  memorial: { name: "Memorial gift", category: "Memorial gifts", areas: [{ id: "front", label: "Front", layout: "photo" }],
    fields: [{ id: "name", type: "custom_text", label: "Name", required: true, maxLength: 30 }, { id: "years", type: "custom_text", label: "Years", placeholder: "1948 – 2026", maxLength: 20 }, { id: "message", type: "message", label: "Message", maxLength: 80, lines: 2 }, { id: "photo", type: "photo_upload", label: "Photo (optional)" }, { id: "font", type: "font", label: "Font", area: "front" }] },
  birthday: { name: "Birthday", category: "Birthdays", areas: [{ id: "front", label: "Front" }],
    fields: [{ id: "name", type: "first_name", label: "Name", required: true }, { id: "age", type: "jersey_number", label: "Age", min: 1, max: 120 }, { id: "message", type: "message", label: "Message", maxLength: 60, lines: 2 }, { id: "color", type: "text_color", label: "Color", area: "front" }] },
  holiday: { name: "Holiday gift", category: "Holiday gifts", areas: [{ id: "front", label: "Front" }],
    fields: [{ id: "name", type: "custom_text", label: "Name or family", required: true, maxLength: 24 }, { id: "year", type: "birth_year", label: "Year", min: 2020, max: 2045 }, { id: "design", type: "design_choice", label: "Design", options: [{ value: "classic", label: "Classic" }, { value: "plaid", label: "Plaid" }, { value: "snow", label: "Snowflakes" }] }, { id: "font", type: "font", label: "Font", area: "front" }] },
  business: { name: "Business merchandise", category: "Business merchandise", areas: [{ id: "front", label: "Front (logo)", layout: "photo" }, { id: "sleeve", label: "Sleeve or back (optional text)", placement: "back", view: "back" }],
    fields: [{ id: "logo", type: "logo_upload", label: "Company logo", required: true, area: "front", instructions: "Vector (SVG or PDF) or a PNG with a transparent background prints best." }, { id: "tagline", type: "custom_text", label: "Text (optional)", area: "sleeve", maxLength: 30 }, { id: "color", type: "text_color", label: "Text color", area: "sleeve" }] },
  team: { name: "Team apparel", category: "Team apparel", areas: [{ id: "front", label: "Front", layout: "arc" }, { id: "back", label: "Back", placement: "back", view: "back", layout: "jersey", widthIn: 12, heightIn: 14 }],
    fields: [{ id: "team", type: "custom_text", label: "Team name", required: true, maxLength: 20, uppercase: true, area: "front" }, { id: "name", type: "last_name", label: "Player name", maxLength: 14, uppercase: true, area: "back" }, { id: "number", type: "jersey_number", label: "Number", area: "back" }, { id: "font", type: "font", label: "Lettering", area: "back", options: [{ value: "Graduate" }, { value: "Oswald" }] }, { id: "color", type: "text_color", label: "Color", area: "front" }] },
  photo: { name: "Photo gift", category: "Photo gifts", areas: [{ id: "front", label: "Photo", layout: "photo" }],
    fields: [{ id: "photo", type: "photo_upload", label: "Your photo", required: true, minDpi: 150 }, { id: "caption", type: "custom_text", label: "Caption (optional)", maxLength: 40 }, { id: "font", type: "font", label: "Caption font", area: "front" }] }
};
const starter = (key) => (STARTERS[key] ? cleanTemplate({ ...STARTERS[key], pricing: { rules: [], tiers: [], proof: "optional" } }) : null);

// A Product Library product marked "can be personalized" (Phase 2) works as a simple text template.
function templateFromLibrary(personalization, product) {
  if (!personalization?.eligible) return null;
  const fields = (personalization.fields || []).map((f, i) => ({ id: `field_${i + 1}`, type: "custom_text", label: f.label, maxLength: f.maxLength, required: i === 0 }));
  if (!fields.length) fields.push({ id: "text", type: "custom_text", label: "Personalization", required: true, maxLength: 20 });
  const fee = Number(personalization.fee?.amount ?? personalization.fee ?? 0) || 0;
  return cleanTemplate({
    name: `${product?.name || "Product"} personalization`, category: "Product Library",
    fields, pricing: { rules: fee > 0 ? [{ id: "text", kind: "text", amount: fee }] : [], tiers: [], proof: "optional" },
    settings: { intro: personalization.note || "" }
  });
}

module.exports = {
  PersonalizationError, FIELD_TYPES, UPLOAD_TYPES, STATUSES, TRANSITIONS, DECORATION_LABELS, PHOTO_METHODS, FONTS, BRAND_COLORS, RULE_KINDS,
  STARTERS, QUOTE_KINDS, MAX_LEVELS, SHOPIFY_MAX_OPTIONS, SHOPIFY_MAX_VARIANTS,
  cleanTemplate, cleanPricing, activeFields, validateSubmission, computeCharges, possiblePerItem, planLevels, levelFor, levelLabel,
  capabilityIssues, routeCapability, newRef, isRef, summarize, parseDelimited, bulkRows, cleanQuote, starter, templateFromLibrary, isFilled
};
