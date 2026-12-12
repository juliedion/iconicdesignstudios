"use strict";

// Collection visual identity ("brand kit"): one palette, type pairing, pattern set and wording
// shared by every design in a coordinated collection. Validated with the same rules as concepts
// (allowed fonts and layouts, hex colors, no brush script, trademark screen).

const { FONTS, PATTERN_TYPES, sanitizeConcept, trademarkHits } = require("./concepts");

const LAYOUTS = ["editorial", "varsity", "badge", "minimal"];
const hex = (value) => (/^#[0-9a-f]{6}$/i.test(String(value || "").trim()) ? String(value).trim().toUpperCase() : null);
const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, max);

function sanitizeIdentity(raw = {}) {
  const palette = [...new Set((Array.isArray(raw.palette) ? raw.palette : []).map(hex).filter(Boolean))].slice(0, 6);
  const fonts = {
    title: FONTS.includes(raw.fonts?.title) ? raw.fonts.title : "Playfair Display",
    sub: FONTS.includes(raw.fonts?.sub) ? raw.fonts.sub : "Raleway"
  };
  const layouts = (Array.isArray(raw.layouts) ? raw.layouts : []).filter((l) => LAYOUTS.includes(l));
  const patterns = [];
  for (const pattern of (Array.isArray(raw.patterns) ? raw.patterns : []).slice(0, 6)) {
    // Pattern colors always come from the collection palette, so every piece coordinates.
    const params = PATTERN_TYPES[pattern?.patternType] ? applyPalette(pattern.patternType, pattern.params || {}, palette.length ? palette : ["#1B3F66", "#F4EFE6", "#8FB9A8"]) : {};
    const checked = sanitizeConcept({ kind: "pattern", name: "pattern", pattern: { ...pattern, params } }, 0);
    if (checked.concept) patterns.push(checked.concept.spec);
  }
  const wording = (Array.isArray(raw.wording) ? raw.wording : []).slice(0, 12).map((w) => ({
    title: text(w?.title, 28), subtitle: text(w?.subtitle, 30), top: text(w?.top, 24), bottom: text(w?.bottom, 24)
  })).filter((w) => w.title);
  const identity = {
    palette: palette.length ? palette : ["#1B3F66", "#F4EFE6", "#8FB9A8"],
    fonts,
    layouts: layouts.length ? layouts : ["editorial", "badge"],
    patterns,
    wording,
    initials: String(raw.initials || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3),
    monogramFrame: ["circle", "diamond", "none"].includes(raw.monogramFrame) ? raw.monogramFrame : "circle",
    notes: text(raw.notes, 300)
  };
  const hit = trademarkHits(identity);
  if (hit) throw Object.assign(new Error(`Possible trademark or brand reference in the collection identity: "${hit}".`), { status: 400 });
  return identity;
}

// Concepts (typography / pattern / monogram specs) for every combination the identity allows.
// Rendering is done by the Studio's own tools, so this costs nothing.
function identityConcepts(identity, { maxTypography = 8 } = {}) {
  // Palette order: ink (text), ground (background), accent.
  const [ink = "#1B3F66", , accent = "#8FB9A8"] = identity.palette;
  const concepts = [];
  let n = 0;
  for (const words of identity.wording) {
    for (const layout of identity.layouts) {
      if (concepts.filter((c) => c.kind === "typography").length >= maxTypography) break;
      // Every wording field is explicit ("" = no text) so the renderer never fills in its sample wording.
      const spec = { layout, title: words.title, top: words.top || "", subtitle: words.subtitle || "", bottom: words.bottom || "", arc: "", ringTop: "", ringBottom: "", titleFont: identity.fonts.title, subFont: identity.fonts.sub, color: ink, accent };
      if (layout === "varsity") { spec.arc = words.top || ""; spec.top = ""; }
      if (layout === "badge") { spec.ringTop = words.subtitle || words.top || ""; spec.ringBottom = words.bottom || ""; spec.subtitle = ""; spec.top = ""; spec.bottom = ""; }
      if (layout === "minimal") spec.underline = true;
      if (layout === "editorial") spec.rules = true;
      concepts.push({ key: `id-${++n}-${layout}`, name: `${words.title} (${layout})`, kind: "typography", palette: identity.palette, spec, bestFor: [] });
    }
  }
  identity.patterns.forEach((spec) => {
    concepts.push({ key: `id-${++n}-${spec.patternType}`, name: `${spec.patternType[0].toUpperCase()}${spec.patternType.slice(1)}`, kind: "pattern", palette: identity.palette, spec, bestFor: [] });
  });
  if (identity.initials) {
    concepts.push({
      key: `id-${++n}-monogram`, name: `${identity.initials} monogram`, kind: "monogram", palette: identity.palette, bestFor: [],
      spec: { layout: "monogram", initials: identity.initials, frame: identity.monogramFrame, titleFont: identity.fonts.title, color: ink, accent, personalizable: true }
    });
  }
  return concepts;
}

// Recolors a pattern's color fields from the palette, in order (keeps numeric params).
function applyPalette(patternType, params, palette) {
  const fields = PATTERN_TYPES[patternType] || [];
  const out = { ...params };
  fields.forEach((field, index) => { out[field] = palette[index % palette.length]; });
  return out;
}

module.exports = { sanitizeIdentity, identityConcepts, applyPalette, LAYOUTS };
