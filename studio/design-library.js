"use strict";

// Design Library: where every design came from and whether it may be sold (sources and licenses), what the file
// can do (dimensions, transparency, print size, orientation), free rule-based suggestions (themes, recipients,
// interests, occasions, collections), bulk edits and approvals, and which products each design fits.
// Nothing here costs money, publishes, or orders. A licensed design can't be approved or put on a product unless
// its license allows it.

const SOURCES = {
  original: "My original design",
  licensed: "Commercially licensed",
  public_domain: "Public domain",
  ai_generated: "AI-generated"
};
const ATTRIBUTE_KEYS = ["themes", "recipients", "interests", "occasions"];
const BASE_DPI = 300;
const fail = (status, message) => Object.assign(new Error(message), { status });
const today = () => new Date().toISOString().slice(0, 10);

// ---------- file analysis ----------
function analyze(design) {
  const w = Number(design.image_width) || 0;
  const h = Number(design.image_height) || 0;
  const vector = design.kind === "typography" || design.image_type === "image/svg+xml";
  const pattern = design.kind === "pattern";
  if (!w || !h) return { vector, pattern, orientation: null, notes: ["Size unknown."] };
  const ratio = w / h;
  const orientation = ratio > 1.1 ? "landscape" : ratio < 0.9 ? "portrait" : "square";
  const longest = Math.max(w, h);
  const tier = vector ? "vector" : pattern ? "pattern" : longest >= 4500 ? "large" : longest >= 3000 ? "standard" : longest >= 1500 ? "small" : "low";
  const TIER_NOTE = {
    vector: "Rendered by the Studio: prints sharp at any size.",
    pattern: "Seamless pattern: repeats to fill any print area.",
    large: "Large enough for blankets, all-over prints and full apparel fronts.",
    standard: "Good for apparel fronts, totes and pillows.",
    small: "Best for small areas: pockets, mugs, ornaments, accessories.",
    low: "Low resolution: likely to print blurry on most products."
  };
  const notes = [TIER_NOTE[tier]];
  const transparent = design.image_has_alpha === true;
  if (!vector && !pattern && design.image_has_alpha === false) notes.push("Solid background: on garments and bags it prints as a visible rectangle.");
  return {
    width: w, height: h, megapixels: Math.round((w * h) / 100000) / 10, orientation, aspect: Math.round(ratio * 100) / 100,
    transparent, vector, pattern, tier,
    printInches: { width: Math.round((w / BASE_DPI) * 10) / 10, height: Math.round((h / BASE_DPI) * 10) / 10 },
    notes
  };
}

// ---------- licenses ----------
function cleanLicense(body = {}) {
  const text = (v, max = 300) => (v === undefined || v === null ? null : String(v).trim().slice(0, max) || null);
  const date = (v) => (v && /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : null);
  const int = (v) => (v === "" || v === null || v === undefined ? null : Math.max(0, Math.floor(Number(v)) || 0));
  const source = SOURCES[body.source] && body.source !== "original" ? body.source : "licensed";
  const name = text(body.name, 160);
  if (!name) throw fail(400, "Name the license (for example the bundle or shop it came from).");
  return {
    name, source, vendor: text(body.vendor, 160), licenseType: text(body.licenseType, 160), url: text(body.url, 500), orderRef: text(body.orderRef, 160),
    commercialUse: body.commercialUse === true, podAllowed: body.podAllowed === true,
    maxUnits: int(body.maxUnits), unitsSold: int(body.unitsSold) ?? 0,
    purchasedAt: date(body.purchasedAt), expiresAt: date(body.expiresAt),
    attribution: text(body.attribution, 500), proofAssetId: body.proofAssetId ? String(body.proofAssetId) : null, notes: text(body.notes, 1000)
  };
}

// Can this design be sold (pod: on a print-on-demand product)? → { status: ok | warn | block, reasons }
function licenseCheck(design, { pod = false, on = today() } = {}) {
  const source = design.source || "original";
  const license = design.license || null;
  const block = [];
  const warn = [];
  if (source === "original" && !license) return { status: "ok", source, reasons: ["Your original design."] };
  if (source === "licensed" && !license) block.push("No license recorded. Add the license before using this design.");
  if (source === "public_domain" && !license) warn.push("Public domain: record where it came from (a license entry with the source link) in case you're ever asked.");
  if (source === "ai_generated" && !license) warn.push("AI-generated: make sure the image provider's terms allow commercial use.");
  if (license) {
    if (!license.commercial_use) block.push(`"${license.name}" doesn't allow commercial use.`);
    if (pod && !license.pod_allowed) block.push(`"${license.name}" doesn't allow print-on-demand products.`);
    if (license.expires_at) {
      const expires = String(license.expires_at).slice(0, 10);
      if (expires < on) block.push(`"${license.name}" expired on ${expires}.`);
      else {
        const days = Math.round((Date.parse(expires) - Date.parse(on)) / 86400000);
        if (days <= 30) warn.push(`"${license.name}" expires in ${days} day${days === 1 ? "" : "s"} (${expires}).`);
      }
    }
    if (license.max_units !== null && license.max_units !== undefined) {
      const used = Number(license.units_sold) || 0;
      if (used >= license.max_units) block.push(`"${license.name}" quantity limit reached (${used} of ${license.max_units} units).`);
      else if (used >= license.max_units * 0.9) warn.push(`"${license.name}" is near its quantity limit (${used} of ${license.max_units} units).`);
    }
    if (source === "licensed" && !license.proof_asset_id) warn.push(`No proof of purchase saved for "${license.name}".`);
    if (license.attribution) warn.push(`Attribution required: ${license.attribution}`);
  }
  return { status: block.length ? "block" : warn.length ? "warn" : "ok", source, reasons: block.length ? [...block, ...warn] : warn.length ? warn : ["License allows this use."] };
}

// ---------- suggestions (free, rule-based) ----------
const VOCAB = {
  recipients: {
    Mom: ["mom", "mama", "momma", "mommy", "mother", "mum"], Dad: ["dad", "daddy", "father", "papa"], Grandma: ["grandma", "nana", "gigi", "mimi", "grandmother", "granny"],
    Grandpa: ["grandpa", "grandfather", "poppy", "pop pop"], Teacher: ["teacher", "teach", "classroom", "teaching"], Nurse: ["nurse", "nursing", "rn"],
    "Bride & bridal party": ["bride", "bridal", "bridesmaid", "bachelorette", "maid of honor"], Groom: ["groom", "groomsman"], Couples: ["mr and mrs", "mr & mrs", "wifey", "hubby", "couple"],
    "Best friends": ["bestie", "best friend", "bff", "besties"], Sister: ["sister", "sis"], Aunt: ["aunt", "auntie"], "Baby & new parents": ["baby", "newborn", "new mom", "new dad"],
    Kids: ["kid", "kids", "toddler"], Graduate: ["grad", "graduate", "class of"], "Coworkers & bosses": ["boss", "coworker", "office"], Coach: ["coach"]
  },
  occasions: {
    Christmas: ["christmas", "xmas", "santa", "noel", "jingle", "merry", "holly"], Halloween: ["halloween", "spooky", "witch", "boo", "trick or treat"],
    Thanksgiving: ["thanksgiving", "thankful", "grateful", "turkey"], "Valentine's Day": ["valentine", "xoxo", "be mine", "galentine"],
    "Mother's Day": ["mother's day", "mothers day"], "Father's Day": ["father's day", "fathers day"], Easter: ["easter", "bunny"],
    "St. Patrick's Day": ["shamrock", "st patrick", "lucky", "irish"], "Fourth of July": ["fourth of july", "4th of july", "patriotic", "usa", "america", "independence"],
    Birthday: ["birthday", "bday"], Wedding: ["wedding", "bride", "groom", "mr & mrs", "mr and mrs"], Bachelorette: ["bachelorette", "bach"], "Baby shower": ["baby shower", "oh baby"],
    Graduation: ["graduation", "grad", "class of"], Retirement: ["retired", "retirement"], Anniversary: ["anniversary"], "New home": ["home sweet home", "new home", "housewarming"],
    "Back to school": ["back to school", "first day"], Summer: ["summer", "sunshine"], Fall: ["fall", "autumn", "pumpkin"], Winter: ["winter", "snow", "snowflake"], Spring: ["spring", "blossom"]
  },
  interests: {
    Coffee: ["coffee", "latte", "espresso", "caffeine"], Tea: ["tea"], Wine: ["wine", "rose", "rosé", "vino"], Cocktails: ["cocktail", "margarita", "martini", "spritz"],
    Books: ["book", "books", "reading", "read", "library"], Gardening: ["garden", "gardening", "plant", "plants"], Baking: ["bake", "baking", "cookie", "kitchen"],
    Golf: ["golf", "golfer", "tee time"], Tennis: ["tennis"], Pickleball: ["pickleball"], Running: ["run", "running", "runner", "marathon"], Yoga: ["yoga", "namaste"],
    Fitness: ["gym", "fitness", "workout", "pilates"], Beach: ["beach", "ocean", "sea", "seashell", "shell", "wave", "waves", "salty"], Lake: ["lake", "lake life"],
    Boating: ["boat", "boating", "sail", "sailing", "sailboat", "anchor", "nautical", "yacht"], Fishing: ["fish", "fishing"], Outdoors: ["camp", "camping", "hike", "hiking", "mountain", "mountains"],
    Travel: ["travel", "wanderlust", "passport", "adventure"], Music: ["music", "guitar", "vinyl", "concert"], Dogs: ["dog", "dogs", "puppy", "pup", "golden", "doodle"],
    Cats: ["cat", "cats", "kitty"], Horses: ["horse", "horses", "equestrian"], Faith: ["faith", "blessed", "pray", "jesus", "grace"]
  },
  themes: {
    Coastal: ["coastal", "beach", "seaside", "nautical", "shell", "anchor", "sailor", "lighthouse"], Preppy: ["preppy", "gingham", "pinstripe", "stripe", "stripes", "madras", "plaid", "country club", "seersucker"],
    "Floral & botanical": ["floral", "flower", "flowers", "botanical", "rose", "daisy", "peony"], Monogram: ["monogram", "initials", "initial"],
    Western: ["western", "cowgirl", "cowboy", "rodeo", "howdy"], Retro: ["retro", "vintage", "groovy", "70s", "80s", "90s"], Boho: ["boho", "bohemian"],
    Minimalist: ["minimal", "minimalist", "simple"], Humor: ["funny", "sarcastic", "sarcasm", "humor", "joke"], Inspirational: ["inspire", "inspirational", "affirmation", "positive", "quote", "motivational", "dream"],
    Celestial: ["celestial", "moon", "stars", "star"], "Hometown pride": ["hometown", "est", "established", "city", "town"]
  }
};

function tokens(design) {
  const spec = design.spec && typeof design.spec === "object" ? Object.values(design.spec).filter((v) => typeof v === "string").join(" ") : "";
  return ` ${[design.name, (design.tags || []).join(" "), spec].join(" ").toLowerCase().replace(/[_\-./]+/g, " ").replace(/[^a-z0-9'&\s]/g, " ").replace(/\s+/g, " ")} `;
}

function suggest(design, collections = []) {
  const text = tokens(design);
  const out = {};
  for (const key of ATTRIBUTE_KEYS) {
    const current = new Set(design.attributes?.[key] || []);
    out[key] = Object.entries(VOCAB[key]).filter(([label, words]) => !current.has(label) && words.some((word) => text.includes(` ${word} `))).map(([label]) => label);
  }
  // Collections whose name or member tags share words with this design.
  const words = new Set(text.trim().split(" ").filter((w) => w.length > 2));
  const already = new Set((design.collections || []).map((c) => c.id));
  out.collections = collections
    .filter((c) => !already.has(c.id))
    .map((c) => {
      const pool = new Set([...String(c.name).toLowerCase().split(/[^a-z0-9]+/), ...(c.tags || [])].filter((w) => w.length > 2));
      const shared = [...words].filter((w) => pool.has(w));
      return { id: c.id, name: c.name, score: shared.length, shared };
    })
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  return out;
}

function cleanAttributes(input = {}) {
  const out = {};
  for (const key of ATTRIBUTE_KEYS) {
    if (!Array.isArray(input[key])) continue;
    out[key] = [...new Set(input[key].map((v) => String(v).replace(/[<>]/g, "").trim().slice(0, 40)).filter(Boolean))].slice(0, 12);
  }
  return out;
}

// ---------- compatibility ----------
const PRODUCT_FAMILY = (product) => {
  const label = `${product.category_group || ""} ${product.subcategory || ""} ${product.name || ""}`.toLowerCase();
  if (/bag|tote|purse|wallet/.test(label)) return "bags";
  if (/drinkware|tumbler|mug|bottle|glass/.test(label)) return "drinkware";
  if (/pillow|blanket|towel|rug|wall|decor|kitchen|bedding|home/.test(label)) return "home";
  if (/apparel|shirt|hoodie|sweatshirt|tee|tank|kids/.test(label)) return "apparel";
  if (/stationery|notebook|planner/.test(label)) return "stationery";
  return "accessories";
};

// The main print area: the front if there is one, else the largest.
function mainArea(product, profiles) {
  const areas = (product.print_areas || []).filter((a) => a.printAreaWidth && a.printAreaHeight);
  if (!areas.length) return null;
  const front = areas.find((a) => /front/i.test(`${a.placement} ${a.label || ""}`));
  const area = front || areas.slice().sort((a, b) => b.printAreaWidth * b.printAreaHeight - a.printAreaWidth * a.printAreaHeight)[0];
  const profile = profiles.find((p) => p.placement === area.placement);
  const zone = profile?.zone || { maxWidth: area.printAreaWidth * 0.8, maxHeight: area.printAreaHeight * 0.8 };
  return { area, zone, label: area.label || area.placement };
}

// One design on one product → { status: ok | warn | block, reasons, dpi }
function fit(design, product, profiles = []) {
  const reasons = [];
  let status = "ok";
  const bump = (level, reason) => { reasons.push(reason); if (level === "block" || (level === "warn" && status === "ok")) status = level; };
  if (design.status !== "approved") bump("block", design.status === "rejected" ? "Design was rejected." : "Approve the design first.");
  const pod = product.supplier_id === "yoycol" || product.supplier_kind === "print_on_demand";
  const license = licenseCheck(design, { pod });
  if (license.status === "block") license.reasons.forEach((r) => bump("block", r));
  else if (license.status === "warn") license.reasons.forEach((r) => bump("warn", r));
  const main = mainArea(product, profiles);
  if (design.kind === "pattern") {
    if (!product.all_over_print && !main) bump("block", "Patterns need an all-over or printable area.");
    else if (!product.all_over_print) bump("warn", "Not an all-over print product: the pattern fills the print area only.");
    return { status, reasons, dpi: null, area: main?.label || null };
  }
  if (!main) { bump("block", "No printable area on this product."); return { status, reasons, dpi: null, area: null }; }
  const vector = design.kind === "typography" || design.image_type === "image/svg+xml";
  let dpi = null;
  if (!vector) {
    const w = Number(design.image_width) || 0;
    const h = Number(design.image_height) || 0;
    if (!w || !h) bump("warn", "Artwork size unknown.");
    else {
      const scale = Math.min(main.zone.maxWidth / w, main.zone.maxHeight / h);
      dpi = Math.round(BASE_DPI / scale);
      if (dpi < 150) bump("block", `Only ≈${dpi} DPI at full size on ${main.label}: would print blurry.`);
      else if (dpi < 250) bump("warn", `≈${dpi} DPI on ${main.label}: acceptable, 300 is best.`);
      const designRatio = w / h;
      const zoneRatio = main.zone.maxWidth / main.zone.maxHeight;
      if (designRatio / zoneRatio > 2.2 || zoneRatio / designRatio > 2.2) bump("warn", `Shape doesn't match the ${main.label} area: it will print small.`);
    }
    if (design.image_has_alpha === false && ["apparel", "bags"].includes(PRODUCT_FAMILY(product))) bump("warn", "Solid background will print as a rectangle.");
  }
  if (!reasons.length) reasons.push(`Fits ${main.label}${dpi ? ` at ≈${Math.min(dpi, 9999)} DPI` : ""}.`);
  return { status, reasons, dpi, area: main.label };
}

module.exports = { SOURCES, ATTRIBUTE_KEYS, VOCAB, analyze, cleanLicense, licenseCheck, suggest, cleanAttributes, fit, mainArea, PRODUCT_FAMILY };
