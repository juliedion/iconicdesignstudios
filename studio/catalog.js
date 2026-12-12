"use strict";

// Yoycol's API has no category endpoint, so products are grouped by name.
// Rules are checked in order; the first match wins.
const CATEGORY_RULES = [
  ["Kids & baby", "Kids & baby", /\b(kids?|baby|babies|toddlers?|infants?|onesies?|youth|bodysuits?|bibs?)\b/],
  ["Apparel", "Hoodies", /\b(hoodies?|hooded|zip[- ]?ups?)\b/],
  ["Apparel", "Sweatshirts", /\b(sweatshirts?|crew ?necks?|pullovers?)/],
  ["Apparel", "Long sleeves", /\blong[- ]sleeves?\b/],
  ["Apparel", "T-shirts", /\b(t-?shirts?|tees?)\b/],
  ["Apparel", "Tank tops", /\b(tank tops?|tanks?|camisoles?|crop tops?)\b/],
  ["Apparel", "Polos & shirts", /\b(polos?|button[- ]?(up|down)|shirts?|blouses?)\b/],
  ["Apparel", "Jackets & outerwear", /\b(jackets?|coats?|windbreakers?|bombers?|cardigans?|vests?|parkas?)\b/],
  ["Apparel", "Dresses & skirts", /\b(dress(es)?|skirts?|rompers?|jumpsuits?)\b/],
  ["Apparel", "Pants & shorts", /\b(pants|joggers?|leggings?|shorts|trousers|sweatpants|overalls)\b/],
  ["Apparel", "Swimwear", /\b(swim\w*|bikinis?|rash guards?)\b/],
  ["Apparel", "Sleepwear & loungewear", /\b(pajamas?|pyjamas?|robes?|sleep\w*|lounge\w*)\b/],
  ["Apparel", "Activewear & jerseys", /\b(jerseys?|sports? bras?|yoga|athletic|cycling|uniforms?)\b/],
  ["Automotive", "Car accessories", /\b(car|cars|license plates?|windshields?|sunshades?|seat covers?|steering)\b/],
  ["Footwear", "Footwear", /\b(shoes?|sneakers?|slippers?|sandals?|boots?|flip[- ]?flops?|slides?)\b/],
  ["Accessories", "Hats & caps", /\b(hats?|caps?|beanies?|visors?|snapbacks?)\b/],
  ["Accessories", "Bags & totes", /\b(bags?|handbags?|totes?|backpacks?|pouch(es)?|purses?|wallets?|fanny packs?|waist packs?|duffels?|reticules?|luggage tags?)\b/],
  ["Accessories", "Socks", /\bsocks?\b/],
  ["Accessories", "Masks, scarves & bandanas", /\b(masks?|scarf|scarves|bandanas?|gaiters?|headbands?)\b/],
  ["Accessories", "Phone & tech", /\b(phone|iphone|airpods?|mouse ?pads?|laptop|ipad|tablet|cases?)\b/],
  ["Accessories", "Jewelry & keychains", /\b(jewelry|necklaces?|earrings?|bracelets?|keychains?|key ?rings?|pins?|hair ties?)\b/],
  ["Accessories", "Ties & umbrellas", /\b(ties|tie|umbrellas?)\b/],
  ["Drinkware", "Tumblers", /\btumblers?\b/],
  ["Drinkware", "Mugs & cups", /\b(mugs?|cups?)\b/],
  ["Drinkware", "Bottles & can coolers", /\b(bottles?|flasks?|can coolers?|koozies?)\b/],
  ["Drinkware", "Glassware", /\b(glass(es|ware)?|wine)\b/],
  ["Home & living", "Blankets & throws", /\b(blankets?|throws?|quilts?|fleece)\b/],
  ["Home & living", "Pillows & cushions", /\b(pillows?|cushions?|pillowcases?)\b/],
  ["Home & living", "Bedding", /\b(bedding|duvets?|sheets?|comforters?|bed ?sets?)\b/],
  ["Home & living", "Towels & bath", /\b(towels?|shower curtains?|bath ?mats?|bathrobes?|bathroom|toilet)\b/],
  ["Home & living", "Rugs & mats", /\b(rugs?|door ?mats?|mats?|carpets?)\b/],
  ["Home & living", "Wall art & flags", /\b(canvas|posters?|wall|tapestr(y|ies)|flags?|banners?|frames?|framed|prints?|murals?|paintings?|windsocks?)\b/],
  ["Home & living", "Kitchen & dining", /\b(aprons?|placemats?|coasters?|cutting boards?|oven|kitchen|table ?cloths?|table runners?|napkins?|gloves?)\b/],
  ["Home & living", "Decor & plaques", /\b(ornaments?|candles?|candlesticks?|clocks?|decor|signs?|curtains?|lamps?|plaques?|pendants?|light ?box|door hangers?|display stands?|flowerpots?|baskets?|acrylic)\b/],
  ["Pets", "Pets", /\b(pets?|dogs?|cats?|collars?|leash(es)?)\b/],
  ["Stationery", "Stationery & paper", /\b(notebooks?|journals?|stickers?|cards?|calendars?|planners?|notepads?)\b/]
];

const ALL_OVER_PRINT = /\b(all[- ]?over|aop|sublimation|full[- ]?print)\b/i;

function categorize(name = "") {
  const text = String(name).toLowerCase();
  for (const [group, subcategory, pattern] of CATEGORY_RULES) {
    if (pattern.test(text)) return { group, subcategory };
  }
  return { group: "Other", subcategory: "Other" };
}

function placementLabel(placement = "") {
  return String(placement).replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim().replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function normalizeProduct(record) {
  const { group, subcategory } = categorize(record.name);
  const placements = (record.placements || []).map((item) => ({
    placement: item.placement,
    label: placementLabel(item.placement),
    canvasWidth: item.canvasWidth,
    canvasHeight: item.canvasHeight,
    printAreaWidth: item.printAreaWidth,
    printAreaHeight: item.printAreaHeight,
    printAreaLeft: item.printAreaLeft,
    printAreaTop: item.printAreaTop
  }));
  return {
    id: record.id,
    spuCode: record.spuCode,
    name: record.name || record.spuCode || `Product ${record.id}`,
    image: record.spuDisplayImg || "",
    sellable: record.onlineStatus !== false,
    variantCount: record.variantCount ?? null,
    updatedAt: record.gmtModify || null,
    group,
    subcategory,
    allOverPrint: ALL_OVER_PRINT.test(record.name || ""),
    placements,
    productOptions: record.productOptions || {}
  };
}

function buildFacets(products) {
  const groups = new Map();
  const placements = new Map();
  for (const product of products) {
    if (!groups.has(product.group)) groups.set(product.group, new Map());
    const subs = groups.get(product.group);
    subs.set(product.subcategory, (subs.get(product.subcategory) || 0) + 1);
    for (const item of product.placements) {
      const key = item.label;
      placements.set(key, (placements.get(key) || 0) + 1);
    }
  }
  const groupOrder = [...new Set(CATEGORY_RULES.map(([group]) => group)), "Other"];
  return {
    categories: [...groups.entries()]
      .sort((a, b) => groupOrder.indexOf(a[0]) - groupOrder.indexOf(b[0]))
      .map(([group, subs]) => ({
        group,
        count: [...subs.values()].reduce((sum, value) => sum + value, 0),
        subcategories: [...subs.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }))
      })),
    placements: [...placements.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
    allOverPrint: products.filter((product) => product.allOverPrint).length
  };
}

const PAGE_SIZE = 50;
const MAX_PAGES = 200;
const CACHE_TTL_MS = 30 * 60 * 1000;
let cache = null;
let inFlight = null;

async function fetchFullCatalog(client) {
  const records = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const data = await client.listProducts({ page, size: PAGE_SIZE });
    const batch = data?.records || [];
    records.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  const seen = new Set();
  return records.filter((record) => !seen.has(record.id) && seen.add(record.id)).map(normalizeProduct);
}

async function getCatalog(client, { refresh = false, now = Date.now } = {}) {
  if (!refresh && cache && now() - cache.syncedAt < CACHE_TTL_MS) return { ...cache, cached: true };
  if (!inFlight) {
    const started = now();
    inFlight = fetchFullCatalog(client)
      .then((products) => {
        products.sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
        cache = { products, facets: buildFacets(products), syncedAt: now(), durationMs: now() - started };
        return cache;
      })
      .finally(() => { inFlight = null; });
  }
  return { ...(await inFlight), cached: false };
}

function resetCatalogCache() {
  cache = null;
  inFlight = null;
}

function summarizeVariants(variants = []) {
  const prices = variants.map((variant) => Number(variant.salesPrice)).filter((value) => Number.isFinite(value));
  const colors = new Map();
  const sizes = [];
  for (const variant of variants) {
    if (variant.color && !colors.has(variant.color)) colors.set(variant.color, variant.colorRgb || "");
    if (variant.size && !sizes.includes(variant.size)) sizes.push(variant.size);
  }
  return {
    count: variants.length,
    sellable: variants.filter((variant) => variant.onlineStatus !== false).length,
    currency: variants.find((variant) => variant.currency)?.currency || "USD",
    minPrice: prices.length ? Math.min(...prices) : null,
    maxPrice: prices.length ? Math.max(...prices) : null,
    colors: [...colors.entries()].map(([name, rgb]) => ({ name, rgb })),
    sizes
  };
}

module.exports = { categorize, normalizeProduct, buildFacets, getCatalog, resetCatalogCache, summarizeVariants, placementLabel };
