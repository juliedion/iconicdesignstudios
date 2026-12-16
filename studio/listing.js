"use strict";

// Builds a Shopify listing from verified data only: the supplier's product name,
// variants and size guide, plus your design and collection. Nothing is invented:
// missing information (e.g. care instructions) is left out and reported.

const BRAND = "Iconic Design Studios";

// Maps supplier categories to the storefront's categories (see public/app.js CATEGORIES).
const STOREFRONT_TYPES = [
  [/hoodies|sweatshirts|t-shirts|long sleeves|tank tops|polos/i, "Shirts"],
  [/bags & totes/i, "Handbags"],
  [/tumblers/i, "Tumblers"],
  [/glassware|mugs/i, "Glassware"],
  [/jewelry/i, "Jewelry"],
  [/wall art|signs|posters|canvas/i, "Signs"],
  [/home & living|home textiles|pillows?|cushions?|blankets?|throws?|towels?|candles?|coasters?|ornaments?|home decor|decor/i, "Home & Living"],
  [/kitchen/i, "Cutting boards"],
  [/stationery/i, "Planners & notepads"]
];

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// "Women's Tote Bag | Diving Cloth" → { base: "Women's Tote Bag", detail: "Diving Cloth" }
function splitSupplierName(name) {
  const [base, ...rest] = String(name || "").split("|").map((part) => part.trim()).filter(Boolean);
  return { base: base || String(name || "Product"), detail: rest.join(", ") || null };
}

function truncate(text, max) {
  const clean = String(text).replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max * 0.6)).replace(/[,;:\-–|]+$/, "")}…`;
}

// Keeps only plain table markup from supplier size guides (no styles, images, links or scripts).
function sanitizeSizeGuide(html) {
  if (!html || !/<table/i.test(html)) return null;
  const table = html.slice(html.search(/<table/i), html.search(/<\/table>/i) + 8);
  const allowed = new Set(["table", "thead", "tbody", "tr", "td", "th", "strong", "b"]);
  const cleaned = table
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\/?([a-z0-9]+)[^>]*>/gi, (tag, name) => (allowed.has(name.toLowerCase()) ? (tag.startsWith("</") ? `</${name.toLowerCase()}>` : `<${name.toLowerCase()}>`) : ""))
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return /<td>|<th>/.test(cleaned) ? cleaned : null;
}

function storefrontType(subcategory, group) {
  const label = `${subcategory || ""} ${group || ""}`;
  return STOREFRONT_TYPES.find(([pattern]) => pattern.test(label))?.[1] || subcategory || group || "Accessories";
}

function skuPart(value) {
  return String(value || "").toUpperCase().replace(/[^A-Z0-9]+/g, "").slice(0, 6) || "X";
}

// Mockups from staged scenes can include props with third-party branding (e.g. magazines).
// Without image recognition we flag by view type and require a human check.
function flagMockup(mockup) {
  const view = String(mockup.view_name || "").toLowerCase();
  const flags = [];
  if (/upper|inside|interior|scene|lifestyle|model|top/.test(view)) {
    flags.push("Staged view: check for props with brand names, logos or watermarks before using.");
  }
  return flags;
}

// "The Iconic Collection" → "The Iconic Collection"; "Coastal" → "our Coastal collection" (never "the The … collection collection").
function collectionPhrase(name) {
  const n = String(name || "").trim();
  if (!n) return null;
  const full = /\bcollection$/i.test(n) ? n : `${n} collection`;
  return /^the\s/i.test(full) ? full : `our ${full}`;
}

function buildListing({ customized, product, variants, design, collectionName, sizeGuideHtml, prices, selectedMockups }) {
  const { base, detail } = splitSupplierName(product.name);
  const designName = design?.name ? String(design.name).trim() : null;
  const title = truncate(customized.name && customized.name !== product.name ? customized.name : [designName, base].filter(Boolean).join(" "), 120);
  const available = variants.filter((variant) => variant.available !== false);
  const colors = [...new Set(available.map((v) => v.color).filter(Boolean))];
  const sizes = [...new Set(available.map((v) => v.size).filter(Boolean))];
  const missing = [];
  // Library products carry their own facts (entered by you or imported from the supplier's catalog).
  const lib = product.details || {};
  const mode = lib.inventoryMode || (product.supplier_id === "yoycol" ? "print_on_demand" : null);
  const madeToOrder = ["print_on_demand", "made_to_order"].includes(mode);

  // ---- Description (only supplier facts + your design) ----
  const facts = [];
  if (lib.materials) facts.push(`Material: ${esc(lib.materials)}`);
  else if (detail) facts.push(`Material: ${esc(detail)}`);
  const dims = lib.dimensions && ["length", "width", "height"].map((k) => lib.dimensions[k]).filter(Boolean);
  if (dims?.length) facts.push(`Dimensions: ${dims.join(" × ")} ${lib.dimensions.unit || "in"}`);
  if (lib.care) facts.push(`Care: ${esc(lib.care)}`);
  if (product.all_over_print) facts.push("All-over print: the design is printed edge to edge");
  if (sizes.length && !(sizes.length === 1 && /^(u|one size|os)$/i.test(sizes[0]))) facts.push(`Sizes: ${esc(sizes.join(", "))}`);
  if (colors.length > 1) facts.push(`Colors: ${esc(colors.join(", "))}`);
  if (madeToOrder) facts.push("Made to order just for you");
  if (mode === "digital") facts.push("Digital product: nothing is shipped");
  if (lib.personalization?.eligible) facts.push("Can be personalized");
  const sizeTable = sanitizeSizeGuide(sizeGuideHtml);
  if (!sizeTable && sizes.length > 1) missing.push("Size guide (the supplier didn't provide one)");
  if (!lib.care && mode !== "digital") missing.push(product.supplier_id === "yoycol" ? "Care instructions (the supplier's API doesn't provide them; add your own if you know them)" : "Care instructions (add them in the Product Library)");
  if (!product.supplier_id || product.supplier_id !== "yoycol") {
    if (!lib.description) missing.push("Product description (add it in the Product Library)");
    if (mode === "stocked") missing.push("Stocked item: Shopify doesn't track your on-hand count for Studio drafts yet; check quantities before publishing");
  }
  const coll = collectionPhrase(collectionName);
  const intro = designName
    ? `${esc(designName)}${coll ? `, from ${esc(coll)},` : ""} on a ${esc(base.toLowerCase())}.`
    : `${esc(base)}${coll ? ` from ${esc(coll)}` : ""}.`;
  const closing = designName ? (madeToOrder ? " Designed in our studio and made to order." : " Designed in our studio.") : "";
  const descriptionHtml = [
    `<p>${intro}${closing}</p>`,
    lib.description ? `<p>${esc(lib.description).replace(/\n+/g, "</p><p>")}</p>` : "",
    `<ul>${facts.map((fact) => `<li>${fact}</li>`).join("")}</ul>`,
    sizeTable ? `<p><strong>Size guide (inches)</strong></p>${sizeTable}` : ""
  ].join("");

  // ---- SEO ----
  const seoTitle = truncate(`${title} | ${BRAND}`, 70);
  const seoDescription = truncate(`${designName ? `${designName} ` : ""}${base.toLowerCase()}${detail ? ` in ${detail.toLowerCase()}` : ""}${designName ? `, designed by ${BRAND}` : ` from ${BRAND}`}${madeToOrder ? " and made to order" : ""}.${coll ? ` Part of ${coll}.` : ""}`, 155);

  // ---- Options & variants (sizes/colors from the supplier only) ----
  const options = [];
  if (colors.length > 1) options.push({ name: "Color", values: colors });
  if (sizes.length > 1) options.push({ name: "Size", values: sizes });
  const priceBySku = new Map((prices || []).map((p) => [p.sku, p.price]));
  const listingVariants = available.map((variant) => ({
    supplierSku: variant.sku,
    supplierVariantId: variant.id,
    optionValues: [
      ...(colors.length > 1 ? [{ optionName: "Color", name: variant.color }] : []),
      ...(sizes.length > 1 ? [{ optionName: "Size", name: variant.size }] : [])
    ],
    sku: [customized.code.replace(/-/g, ""), skuPart(variant.color), skuPart(variant.size)].join("-"),
    price: priceBySku.get(variant.sku) ?? null
  }));
  if (!options.length) {
    options.push({ name: "Title", values: ["Default Title"] });
    for (const variant of listingVariants) variant.optionValues = [{ optionName: "Title", name: "Default Title" }];
    listingVariants.splice(1);
  }

  // ---- Images ----
  const images = (selectedMockups || []).map((mockup, index) => {
    const view = mockup.view_name ? String(mockup.view_name).replace(/^Studio\s*·\s*/i, "").split("·")[0].trim() : "";
    return {
      url: mockup.url,
      alt: truncate(`${title}${mockup.color ? ` in ${mockup.color}` : ""}${view ? `, ${view.toLowerCase()} view` : index ? ` view ${index + 1}` : ""}`, 120),
      view: mockup.view_name || null,
      color: mockup.color || null
    };
  });
  if (!images.length) missing.push("Product images (select at least one mockup)");
  // Each color variant shows its own color's first image, when there is one.
  if (colors.length > 1) {
    for (const variant of listingVariants) {
      const color = variant.optionValues.find((o) => o.optionName === "Color")?.name;
      const match = color && images.find((image) => image.color && image.color.toLowerCase() === String(color).toLowerCase());
      if (match) variant.imageUrl = match.url;
    }
  }

  const tags = [...new Set([
    ...(design?.tags || []).filter((tag) => !/^(ai|ideogram|pattern|typography)$/i.test(tag)),
    collectionName, product.subcategory, madeToOrder ? "made to order" : null, product.all_over_print ? "all-over print" : null,
    lib.personalization?.eligible ? "personalized" : null, ...(lib.tags || [])
  ].filter(Boolean).map((tag) => String(tag).toLowerCase().slice(0, 40)))].slice(0, 20);

  return {
    title,
    descriptionHtml,
    seoTitle,
    seoDescription,
    productType: storefrontType(product.subcategory, product.category_group),
    vendor: BRAND,
    tags,
    collections: collectionName ? [collectionName] : [],
    options,
    variants: listingVariants,
    images,
    requiresShipping: mode !== "digital",
    missing,
    missingPrices: listingVariants.filter((variant) => variant.price === null).map((variant) => variant.sku)
  };
}

module.exports = { collectionPhrase, buildListing, sanitizeSizeGuide, splitSupplierName, flagMockup, storefrontType, truncate };
