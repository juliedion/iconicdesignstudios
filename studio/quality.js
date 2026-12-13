"use strict";

// Automated product quality review. Checks a customized product before approval:
// placement, cropping, resolution, readability, contrast, spelling, duplicates and IP risk.
// Results are pass / warn / fail per check; a "fail" blocks approval unless the owner overrides it.
// These are aids, not guarantees: the owner still looks at the real mockups before approving.

const { trademarkHits } = require("./concepts");
const { licenseCheck } = require("./design-library");
const { profilesForProduct } = require("./placements");

const BASE_DPI = 300;
const TEXT_FIELDS = ["title", "top", "subtitle", "arc", "bottom", "ringTop", "ringBottom", "initials"];
const COLOR_NAMES = {
  white: "#FFFFFF", black: "#111111", navy: "#1F2A44", natural: "#EFE6D2", cream: "#F3EBDD", beige: "#E8DCC4", ivory: "#FFFFF0",
  grey: "#9A9A9A", gray: "#9A9A9A", "heather grey": "#B5B5B5", red: "#C0262D", pink: "#F4B6C2", blue: "#2E5AAC", green: "#2F6B3A",
  brown: "#6B4A2B", khaki: "#C3B091", silver: "#C0C0C0", clear: "#FFFFFF", transparent: "#FFFFFF"
};

let dictionary = null;
function words() {
  if (!dictionary) dictionary = new Set(require("an-array-of-english-words"));
  return dictionary;
}

// WCAG relative-luminance contrast ratio between two hex colors.
function contrastRatio(a, b) {
  const lum = (hex) => {
    const n = parseInt(String(hex).replace("#", ""), 16);
    const channel = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

function baseColorHex(colorName) {
  const key = String(colorName || "white").trim().toLowerCase();
  return COLOR_NAMES[key] || (/^#[0-9a-f]{6}$/i.test(key) ? key : null);
}

// Unknown words in design wording (case-insensitive; ignores numbers, initials and very short tokens).
function spellingIssues(texts, allow = []) {
  const dict = words();
  const allowed = new Set(allow.map((w) => String(w).toLowerCase()));
  const unknown = new Set();
  for (const value of texts) {
    for (const raw of String(value || "").split(/[^A-Za-z']+/)) {
      const word = raw.replace(/^'+|'+$/g, "");
      if (word.length < 3 || /^[A-Z]{2,4}$/.test(word)) continue; // initials / abbreviations
      const lower = word.toLowerCase().replace(/'s$/, "");
      if (dict.has(lower) || allowed.has(lower)) continue;
      unknown.add(word);
    }
  }
  return [...unknown];
}

const check = (id, label, status, detail) => ({ id, label, status, detail });

async function reviewCustomized({ db, repo }, customized, { allowWords = [] } = {}) {
  const checks = [];
  const product = await repo.getSupplierProduct(customized.supplier_product_id);
  const profiles = await profilesForProduct(db, product);
  const active = (customized.placements || []).filter((p) => p.mode !== "none");
  const designIds = [...new Set(active.map((p) => p.designId).filter(Boolean).concat(customized.design_id ? [customized.design_id] : []))];
  const designs = new Map();
  for (const id of designIds) { const d = await repo.getDesign(id); if (d) designs.set(id, d); }

  const asIs = !active.length && !customized.design_id && customized.decoration === "none";
  if (asIs) checks.push(check("placement", "Artwork placement", "pass", "Sold as is: no artwork needed."));
  else if (!active.length) checks.push(check("placement", "Artwork placement", "fail", "No artwork is placed on this product."));

  // Library products: missing facts, estimated costs and Studio-made mockups.
  if (product.supplier_id !== "yoycol") {
    const { missingInfo, DECORATION_METHODS } = require("./product-library");
    const supplier = (await db.query("SELECT * FROM suppliers WHERE id = $1", [product.supplier_id]))[0];
    const libVariants = (await repo.listVariantsWithCosts(product.id)).filter((v) => v.available !== false);
    const info = missingInfo(product, libVariants, supplier);
    checks.push(info.needs.length ? check("product", "Product details", "warn", `Missing: ${info.needs.join("; ")}.`) : check("product", "Product details", "pass", "Product facts are complete."));
    if (info.estimates.length) checks.push(check("costs", "Estimated costs", "warn", `Estimates, not confirmed: ${info.estimates.join(", ")}. Profit may differ.`));
    if (active.length) {
      const method = (product.details?.decorations || []).find((d) => d.method === customized.decoration);
      if (!customized.decoration) checks.push(check("decoration", "Decoration method", "warn", "No decoration method is chosen, so its cost isn't in the price."));
      else if (!method) checks.push(check("decoration", "Decoration method", "fail", `${DECORATION_METHODS[customized.decoration] || customized.decoration} isn't set up for this product.`));
      else {
        const outside = active.filter((p) => !method.areas.includes(p.placement)).map((p) => p.label || p.placement);
        checks.push(outside.length ? check("decoration", "Decoration method", "fail", `${DECORATION_METHODS[method.method]} can't be used on: ${outside.join(", ")}.`) : check("decoration", "Decoration method", "pass", `${DECORATION_METHODS[method.method]} on ${active.map((p) => p.label || p.placement).join(", ")}.`));
      }
    }
    const mockups = customized.mockups || [];
    if (active.length && mockups.some((m) => m.view_name === "Studio preview")) checks.push(check("mockup", "Mockup", "warn", "Studio preview: a flat overlay of the print file on your product photo. Check that it looks right; it isn't a production proof."));
  }

  // 1–3. Placement, cropping and resolution, per print area.
  for (const placement of active) {
    const area = (product.print_areas || []).find((a) => a.placement === placement.placement);
    const profile = profiles.find((p) => p.placement === placement.placement);
    const design = designs.get(placement.designId);
    const label = placement.label || placement.placement;
    if (!area) { checks.push(check("placement", `Placement · ${label}`, "fail", "This print area no longer exists on the product.")); continue; }
    if (placement.mode === "pattern") {
      checks.push(check("placement", `Placement · ${label}`, "pass", "Seamless pattern fills the whole print area."));
      checks.push(check("resolution", `Resolution · ${label}`, "pass", "Pattern is rendered at full print resolution (300 DPI)."));
      continue;
    }
    if (profile?.status === "verified") checks.push(check("placement", `Placement · ${label}`, "pass", `Verified placement (${profile.source.replace("_", " ")}).`));
    else checks.push(check("placement", `Placement · ${label}`, "warn", `Placement for this product isn't verified yet${profile?.wrap ? " and it is a wrap-around area" : ""}. Check the mockups, then verify it in the Placement Library.`));

    const t = placement.transform || {};
    const iw = Number(design?.image_width) || 0;
    const ih = Number(design?.image_height) || 0;
    if (iw && ih && Number(t.scale) > 0) {
      const w = iw * t.scale;
      const h = ih * t.scale;
      const box = { left: t.x - w / 2, right: t.x + w / 2, top: t.y - h / 2, bottom: t.y + h / 2 };
      const tolerance = 2;
      const cropped = box.left < -tolerance || box.top < -tolerance || box.right > area.printAreaWidth + tolerance || box.bottom > area.printAreaHeight + tolerance;
      if (t.rotation) checks.push(check("cropping", `Cropping · ${label}`, "warn", `Artwork is rotated ${t.rotation}°; check the corners in the mockup.`));
      else if (cropped) checks.push(check("cropping", `Cropping · ${label}`, "fail", "Artwork extends past the print area and will be cut off."));
      else if (profile?.zone) {
        const z = profile.zone;
        const slackW = z.maxWidth * 0.03;
        const slackH = z.maxHeight * 0.03;
        const outside = box.left < z.x - z.maxWidth / 2 - slackW || box.right > z.x + z.maxWidth / 2 + slackW || box.top < z.y - z.maxHeight / 2 - slackH || box.bottom > z.y + z.maxHeight / 2 + slackH;
        checks.push(outside
          ? check("cropping", `Cropping · ${label}`, "warn", "Artwork extends beyond the safe zone for this product; edges may wrap onto a seam or side.")
          : check("cropping", `Cropping · ${label}`, "pass", "Artwork sits inside the safe zone."));
      }
      const dpi = Math.round(BASE_DPI / t.scale);
      checks.push(dpi < 150 ? check("resolution", `Resolution · ${label}`, "fail", `≈${dpi} DPI: will print blurry.`)
        : dpi < 250 ? check("resolution", `Resolution · ${label}`, "warn", `≈${dpi} DPI: acceptable, but 300 is best.`)
          : check("resolution", `Resolution · ${label}`, "pass", `≈${Math.min(dpi, 9999)} DPI.`));
      // Readability: estimated smallest lettering for typography (secondary lines ≈ 4% of artwork width).
      if (design && ["typography"].includes(design.kind) && design.spec?.layout !== "monogram") {
        const widthIn = w / BASE_DPI;
        const hasSecondary = ["subtitle", "top", "bottom", "ringTop", "ringBottom"].some((f) => design.spec?.[f]);
        const smallest = (hasSecondary ? 0.04 : 0.12) * widthIn;
        checks.push(smallest < 0.08 ? check("readability", `Readability · ${label}`, "fail", `Smallest lettering ≈ ${smallest.toFixed(2)} in tall: too small to read.`)
          : smallest < 0.12 ? check("readability", `Readability · ${label}`, "warn", `Smallest lettering ≈ ${smallest.toFixed(2)} in tall: may be hard to read.`)
            : check("readability", `Readability · ${label}`, "pass", `Artwork prints ≈ ${widthIn.toFixed(1)} in wide; smallest lettering ≈ ${smallest.toFixed(2)} in.`));
      }
    } else if (design) {
      checks.push(check("resolution", `Resolution · ${label}`, "warn", "Couldn't measure the artwork size; check print quality in the mockup."));
    }
  }

  // Yoycol's own DPI report from the created design.
  const yoycolDpi = (customized.quality?.yoycolDpi || []).flatMap((p) => p.layers || []).map((l) => Number(l.dpi)).filter(Number.isFinite);
  if (yoycolDpi.length) {
    const min = Math.min(...yoycolDpi);
    checks.push(min < 150 ? check("resolution", "Yoycol DPI report", "fail", `Yoycol reports ${min} DPI.`) : check("resolution", "Yoycol DPI report", min < 250 ? "warn" : "pass", `Yoycol reports ${yoycolDpi.join(" / ")} DPI.`));
  }

  // 4–5. Contrast and spelling (generated designs; uploaded artwork can't be read automatically).
  const variants = await repo.listVariantsWithCosts(product.id);
  const bases = [...new Set(variants.map((v) => v.color).filter(Boolean))];
  for (const design of designs.values()) {
    const spec = design.spec || {};
    if (design.kind === "typography" && spec.color) {
      for (const colorName of bases.length ? bases : ["White"]) {
        const base = baseColorHex(colorName);
        if (!base) { checks.push(check("contrast", `Contrast · ${colorName}`, "warn", `Unknown product color "${colorName}": check contrast in the mockup.`)); continue; }
        const ratio = contrastRatio(spec.color, base);
        checks.push(ratio < 1.8 ? check("contrast", `Contrast · ${design.code} on ${colorName}`, "fail", `Text color ${spec.color} vs ${colorName}: ratio ${ratio}:1 (unreadable).`)
          : ratio < 3 ? check("contrast", `Contrast · ${design.code} on ${colorName}`, "warn", `Text color ${spec.color} vs ${colorName}: ratio ${ratio}:1 (low).`)
            : check("contrast", `Contrast · ${design.code} on ${colorName}`, "pass", `Ratio ${ratio}:1.`));
      }
    }
    if (design.kind === "typography") {
      const texts = TEXT_FIELDS.filter((f) => f !== "initials").map((f) => spec[f]).filter(Boolean);
      const unknown = spellingIssues(texts, allowWords);
      checks.push(unknown.length ? check("spelling", `Spelling · ${design.code}`, "warn", `Not in the dictionary: ${unknown.join(", ")}. Check these are intended (names and invented words are fine).`)
        : check("spelling", `Spelling · ${design.code}`, "pass", texts.length ? `Checked: “${texts.join(" / ")}”.` : "No wording."));
    }
    if (["artwork", "ai"].includes(design.kind)) {
      checks.push(check("spelling", `Spelling & contrast · ${design.code}`, "warn", "Uploaded or AI artwork: wording and contrast can't be read automatically. Check the mockup."));
    }
  }

  // 6. Duplicates: same design on the same product, identical files, near-identical images, identical wording.
  const twins = await db.query(
    `SELECT code FROM customized_products WHERE id <> $1 AND supplier_product_id = $2 AND design_id = $3 AND status <> 'archived'`,
    [customized.id, customized.supplier_product_id, customized.design_id]);
  if (customized.design_id && twins.length) checks.push(check("duplicates", "Duplicate listing", "warn", `This design is already on this product: ${twins.map((t) => t.code).join(", ")}.`));
  for (const design of designs.values()) {
    const { exact, similar } = await repo.findDuplicateDesigns({
      contentHashes: design.content_hash ? [design.content_hash] : [], visualHashes: design.visual_hash ? [design.visual_hash] : [], maxDistance: 4, excludeId: design.id
    });
    const sameWording = design.kind === "typography" && design.spec?.title
      ? await db.query(`SELECT code FROM designs WHERE id <> $1 AND status <> 'archived' AND kind = 'typography' AND lower(spec->>'title') = lower($2) AND spec->>'layout' = $3`, [design.id, design.spec.title, design.spec.layout || ""])
      : [];
    const names = [...new Set([...exact.map((d) => d.code), ...similar.map((d) => d.code), ...sameWording.map((d) => d.code)])];
    checks.push(names.length ? check("duplicates", `Duplicates · ${design.code}`, "warn", `Looks the same as ${names.join(", ")} in your library.`)
      : check("duplicates", `Duplicates · ${design.code}`, "pass", "No duplicate artwork found in the library."));
  }

  // 7. Intellectual property: brand/character/team screen on everything customers will see.
  const visible = [customized.name, ...[...designs.values()].flatMap((d) => [d.name, ...(d.tags || []), JSON.stringify(d.spec || {})]), JSON.stringify(customized.listing?.overrides || {})];
  const hit = trademarkHits(visible.join(" "));
  if (hit) checks.push(check("ip", "Intellectual property", "fail", `Possible trademark, brand or character reference: “${hit}”. Remove it before listing.`));
  else checks.push(check("ip", "Intellectual property", "pass", "No known brands, characters, teams or celebrities found in names, tags or wording."));
  // 8. Rights: each design's source and license must allow selling it on this kind of product.
  const pod = customized.supplier_kind === "print_on_demand" || product?.supplier_id === "yoycol" || customized.fulfillment === "print_on_demand";
  for (const design of designs.values()) {
    const rights = licenseCheck(design, { pod });
    const label = `Rights · ${design.code}`;
    if (rights.status === "block") checks.push(check("license", label, "fail", rights.reasons.join(" ")));
    else if (rights.status === "warn") checks.push(check("license", label, "warn", rights.reasons.join(" ")));
    else checks.push(check("license", label, "pass", rights.reasons.join(" ")));
  }

  const status = checks.some((c) => c.status === "fail") ? "fail" : checks.some((c) => c.status === "warn") ? "warn" : "pass";
  const review = { status, checks, reviewedAt: new Date().toISOString() };
  await db.query("UPDATE customized_products SET quality_review = $2::jsonb WHERE id = $1", [customized.id, JSON.stringify(review)]);
  return review;
}

module.exports = { reviewCustomized, contrastRatio, spellingIssues, baseColorHex };
