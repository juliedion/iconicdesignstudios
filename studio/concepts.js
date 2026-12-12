"use strict";

// Design concept generation with Perplexity (text only), constrained to what the
// Studio can render for free: typography layouts, seamless patterns and monograms.
// Every concept is validated, and screened for trademark/brand risk before use.

const BASE_URL = "https://api.perplexity.ai";

const FONTS = ["Playfair Display", "Cormorant Garamond", "Bodoni Moda", "DM Serif Display", "Cinzel", "Libre Baskerville", "Raleway", "Montserrat", "Josefin Sans", "Oswald", "Bebas Neue", "Archivo Black", "Graduate", "Alfa Slab One"];
const TYPE_LAYOUTS = ["editorial", "varsity", "badge", "minimal"];
const PATTERN_TYPES = {
  pinstripe: ["background", "line"], stripes: ["colorA", "colorB", "colorC"], gingham: ["background", "color"],
  tartan: ["background", "band1", "band2", "band3"], polka: ["background", "dot"], checkerboard: ["colorA", "colorB"],
  chevron: ["background", "line"], argyle: ["background", "diamond", "line"]
};
const PATTERN_NUMBERS = { lineWidth: [0.5, 12], spacing: [8, 160], size: [4, 120], radius: [1, 40], width: [10, 200], height: [6, 300], thickness: [1, 40], widthA: [2, 160], widthB: [2, 160], widthC: [0, 80], band1Width: [4, 120], band2Width: [1, 20], band3Width: [0, 12], gap: [4, 80], intensity: [0.15, 0.8], opacity: [0.3, 0.9] };
const PATTERN_OPTIONS = { direction: ["vertical", "horizontal", "diagonal"], layout: ["half-drop", "grid"] };

// Brands, teams, characters and celebrities commonly infringed on merchandise. Not exhaustive:
// matches are blocked; everything else still requires the owner's review before publishing.
const TRADEMARK_PATTERN = new RegExp("\\b(" + [
  "disney", "pixar", "marvel", "star wars", "harry potter", "hogwarts", "barbie", "hello kitty", "pokemon", "sanrio", "peanuts", "snoopy", "mickey", "minnie",
  "nike", "adidas", "gucci", "louis vuitton", "chanel", "prada", "lululemon", "stanley", "yeti", "starbucks", "coca[- ]?cola", "pepsi", "taco bell",
  "nfl", "nba", "mlb", "nhl", "ncaa", "olympic", "super bowl", "world series", "march madness",
  "taylor swift", "swiftie", "eras tour", "beyonce", "elvis", "beatles", "dolly parton", "yellowstone", "friends tv", "grey'?s anatomy", "bluey",
  "jeep", "ford", "chevy", "chevrolet", "harley", "ferrari", "porsche", "tesla", "john deere",
  "barbenheimer", "tiktok", "instagram", "pinterest"
].join("|") + ")\\b", "i");

class ConceptError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const hex = (value, fallback) => (/^#[0-9a-f]{6}$/i.test(String(value || "").trim()) ? String(value).trim().toUpperCase() : fallback);
const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
const slug = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "concept";

function trademarkHits(concept) {
  const haystack = JSON.stringify(concept);
  const match = haystack.match(TRADEMARK_PATTERN);
  return match ? match[0] : null;
}

// Normalizes one raw concept to a renderable spec, or returns { rejected } with a reason.
function sanitizeConcept(raw, index) {
  if (!raw || typeof raw !== "object") return { rejected: "Not an object" };
  const kind = ["typography", "pattern", "monogram"].includes(raw.kind) ? raw.kind : null;
  if (!kind) return { rejected: `Unsupported kind "${raw.kind}"` };
  const palette = (Array.isArray(raw.palette) ? raw.palette : []).map((c) => hex(c, null)).filter(Boolean).slice(0, 5);
  const ink = palette[0] || "#1B3F66";
  const accent = palette[1] || "#E0097A";
  const base = {
    key: `${index + 1}-${slug(raw.name)}`,
    name: text(raw.name, 60) || `Concept ${index + 1}`,
    kind,
    rationale: text(raw.rationale, 300),
    audience: text(raw.audience, 120),
    palette,
    bestFor: (Array.isArray(raw.bestFor) ? raw.bestFor : []).map((v) => text(v, 20).toLowerCase()).filter((v) => ["apparel", "bags", "home", "drinkware", "accessories", "stationery"].includes(v)),
    trademarkRisk: ["low", "medium", "high"].includes(raw.trademarkRisk) ? raw.trademarkRisk : "medium",
    trademarkNotes: text(raw.trademarkNotes, 200)
  };
  if (kind === "typography") {
    const t = raw.typography || {};
    const layout = TYPE_LAYOUTS.includes(t.layout) ? t.layout : "editorial";
    const spec = {
      layout,
      titleFont: FONTS.includes(t.titleFont) ? t.titleFont : "Playfair Display",
      subFont: FONTS.includes(t.subFont) ? t.subFont : "Raleway",
      color: hex(t.color, ink), accent: hex(t.accent, accent)
    };
    // Every wording field is explicit ("" = no text) so the renderer never fills in its sample wording.
    for (const [field, max] of [["title", 28], ["top", 24], ["subtitle", 30], ["arc", 18], ["bottom", 24], ["ringTop", 30], ["ringBottom", 22]]) {
      spec[field] = t[field] ? text(t[field], max) : "";
    }
    if (!spec.title && !spec.arc) return { rejected: "Typography concept has no wording" };
    if (layout === "minimal") spec.underline = true;
    if (layout === "editorial") spec.rules = true;
    base.spec = spec;
  } else if (kind === "pattern") {
    const p = raw.pattern || {};
    const patternType = PATTERN_TYPES[p.patternType] ? p.patternType : null;
    if (!patternType) return { rejected: `Unsupported pattern "${p.patternType}"` };
    const params = {};
    for (const [key, value] of Object.entries(p.params || {})) {
      if (PATTERN_TYPES[patternType].includes(key)) { const c = hex(value, null); if (c) params[key] = c; }
      else if (PATTERN_NUMBERS[key] && Number.isFinite(Number(value))) params[key] = Math.min(PATTERN_NUMBERS[key][1], Math.max(PATTERN_NUMBERS[key][0], Number(value)));
      else if (PATTERN_OPTIONS[key]?.includes(value)) params[key] = value;
      else if (key === "doubleLine") params[key] = Boolean(value);
    }
    base.spec = { patternType, params };
  } else {
    const m = raw.monogram || {};
    base.spec = {
      layout: "monogram",
      initials: text(m.initials, 3).toUpperCase().replace(/[^A-Z]/g, "") || "ABC",
      frame: ["circle", "diamond", "none"].includes(m.frame) ? m.frame : "circle",
      titleFont: FONTS.includes(m.titleFont) ? m.titleFont : "Cinzel",
      color: hex(m.color, ink), accent: hex(m.accent, accent),
      personalizable: true
    };
  }
  if (/brush|script|swash|splatter|grunge|distress/i.test(JSON.stringify(base.spec))) return { rejected: "Uses a disallowed style (brush script, swash or grunge)" };
  const hit = trademarkHits(base);
  if (hit) return { rejected: `Possible trademark or brand reference: "${hit}"` };
  if (base.trademarkRisk === "high") return { rejected: `Flagged high trademark risk: ${base.trademarkNotes || "see notes"}` };
  return { concept: base };
}

function conceptPrompt({ topic, category, research, mix, audience, layouts = TYPE_LAYOUTS, patternTypes = Object.keys(PATTERN_TYPES), avoidNames = [] }) {
  return [
    `You are the creative director for Iconic Design Studios, a boutique selling original, modern merchandise (apparel, bags, home goods).`,
    `Create ${mix.typography + mix.pattern + mix.monogram} ORIGINAL design concepts for the niche "${topic}"${category ? ` (category: ${category})` : ""}:`,
    audience ? `These are gifts for: ${audience}. Make every concept clearly suit that gift-buying audience.` : "",
    avoidNames.length ? `Do not repeat these existing concepts: ${avoidNames.slice(0, 40).join("; ")}.` : "",
    `${mix.typography} typography concept(s), ${mix.pattern} seamless pattern concept(s), ${mix.monogram} monogram concept(s).`,
    research ? `Base them on this trend research (summarized):\n${String(research).slice(0, 3500)}` : "",
    "Rules: original wording only (no song lyrics, quotes from shows, slogans of brands, team names, characters, celebrities or trademarks).",
    "Modern professional typography with strong readability. No brush script, no paint swashes, no grunge, no clip art.",
    `Typography layouts allowed: ${layouts.join(", ")}. Fonts allowed (use exact names): ${FONTS.join(", ")}.`,
    `Pattern types allowed with their color fields: ${Object.entries(PATTERN_TYPES).filter(([k]) => patternTypes.includes(k)).map(([k, v]) => `${k} (${v.join(", ")})`).join("; ")}.`,
    "Keep wording short (title up to 28 characters).",
    "Return ONLY a JSON array inside a ```json code block. Each item:",
    `{"name":"","kind":"typography|pattern|monogram","audience":"","rationale":"why it fits the research, one sentence","palette":["#RRGGBB"],"bestFor":["apparel|bags|home|drinkware|accessories|stationery"],"trademarkRisk":"low|medium|high","trademarkNotes":"",`,
    `"typography":{"layout":"editorial|varsity|badge|minimal","title":"","top":"","subtitle":"","arc":"","bottom":"","ringTop":"","ringBottom":"","titleFont":"","subFont":"","color":"#","accent":"#"},`,
    `"pattern":{"patternType":"","params":{"<color field>":"#RRGGBB","spacing":48}},`,
    `"monogram":{"initials":"ABC","frame":"circle|diamond|none","titleFont":"","color":"#","accent":"#"}}`,
    "Only include the block matching each concept's kind."
  ].filter(Boolean).join("\n");
}

function parseConceptJson(answer) {
  const fenced = String(answer).match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : String(answer).slice(String(answer).indexOf("["), String(answer).lastIndexOf("]") + 1);
  try {
    const parsed = JSON.parse(candidate);
    return Array.isArray(parsed) ? parsed : Array.isArray(parsed?.concepts) ? parsed.concepts : [];
  } catch {
    return [];
  }
}

async function generateConcepts(env, { topic, category, research, mix = { typography: 2, pattern: 1, monogram: 1 }, preset = "fast", audience = null, layouts = null, patternTypes = null, avoidNames = [] }, fetchImpl = fetch) {
  const allowedLayouts = (layouts || []).filter((l) => TYPE_LAYOUTS.includes(l));
  const allowedPatterns = (patternTypes || []).filter((p) => PATTERN_TYPES[p]);
  const key = String(env.PERPLEXITY_API_KEY || "").trim();
  if (!key) throw new ConceptError(503, "Perplexity isn't connected. Add PERPLEXITY_API_KEY, or use manual uploads and the pattern/typography makers.");
  const counts = {
    typography: Math.min(6, Math.max(0, Number(mix.typography) || 0)),
    pattern: Math.min(6, Math.max(0, Number(mix.pattern) || 0)),
    monogram: Math.min(4, Math.max(0, Number(mix.monogram) || 0))
  };
  if (!counts.typography && !counts.pattern && !counts.monogram) throw new ConceptError(400, "Ask for at least one concept.");
  let response;
  try {
    response = await fetchImpl(`${BASE_URL}/v1/agent`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ preset: preset === "medium" ? "medium" : "fast", stream: false, input: [{ type: "message", role: "user", content: conceptPrompt({
        topic, category, research, mix: counts, audience,
        layouts: allowedLayouts.length ? allowedLayouts : TYPE_LAYOUTS, patternTypes: allowedPatterns.length ? allowedPatterns : Object.keys(PATTERN_TYPES), avoidNames
      }) }] }),
      signal: AbortSignal.timeout(180000)
    });
  } catch {
    throw new ConceptError(502, "Perplexity could not be reached or took too long.");
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new ConceptError(502, `Perplexity: ${payload?.error?.message || `HTTP ${response.status}`}`);
  const answer = (payload.output || []).filter((i) => i.type === "message").flatMap((i) => i.content || []).filter((p) => p.type === "output_text").map((p) => p.text).join("");
  const raw = parseConceptJson(answer);
  if (!raw.length) throw new ConceptError(502, "Perplexity didn't return usable concepts. Try again.");
  const concepts = [];
  const rejected = [];
  raw.forEach((item, index) => {
    const result = sanitizeConcept(item, index);
    // Keep only the styles chosen for this batch.
    if (result.concept?.kind === "typography" && allowedLayouts.length && !allowedLayouts.includes(result.concept.spec.layout)) {
      rejected.push({ name: result.concept.name, reason: `Layout "${result.concept.spec.layout}" wasn't selected` });
      return;
    }
    if (result.concept?.kind === "pattern" && allowedPatterns.length && !allowedPatterns.includes(result.concept.spec.patternType)) {
      rejected.push({ name: result.concept.name, reason: `Pattern style "${result.concept.spec.patternType}" wasn't selected` });
      return;
    }
    if (result.concept && audience) result.concept.audience = result.concept.audience || audience;
    if (result.concept) concepts.push(result.concept);
    else rejected.push({ name: text(item?.name, 60) || `#${index + 1}`, reason: result.rejected });
  });
  return { concepts, rejected, cost: Number(payload.usage?.cost?.total_cost) || null };
}

module.exports = { generateConcepts, sanitizeConcept, parseConceptJson, trademarkHits, conceptPrompt, FONTS, PATTERN_TYPES, TYPE_LAYOUTS, ConceptError };
