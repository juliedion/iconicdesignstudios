"use strict";

// Market-based pricing. Comparable retail listings are researched with Perplexity (~1¢ per product,
// confirmed before running, cached 30 days), then a price is recommended that balances what similar
// products sell for against the owner's margin rules. The minimum margin is never undercut.

const { extract } = require("./research");
const { evaluate, suggestPrice, roundUpToEnding } = require("./pricing");

const BASE_URL = "https://api.perplexity.ai";
const MAX_AGE_DAYS = 30;
const STRATEGIES = ["balanced", "market", "margin"];
// Suppliers and print-on-demand production platforms sell at production cost, not retail.
const PRODUCTION = /yoycol|interestprint|inpo ?print|printify|printful|gelato|customcat|printkk|alibaba|aliexpress|temu|dhgate|wholesale/i;
const MIN_COMPS = 5;
const DIGITAL = /\b(digital|download(able)?|printable|png|svg|jpe?g file|sublimation design|template|instant)\b/i;

// Nearest price with the chosen ending (e.g. 39.99 → 39.95, 22.40 → 21.95), never below the floor.
function nearestEnding(price, ending, floor) {
  const up = roundUpToEnding(price, ending);
  const down = Math.round((up - 1) * 100) / 100;
  const best = down >= floor - 1e-9 && price - down < up - price ? down : up;
  return Math.max(best, roundUpToEnding(floor, ending));
}

class MarketError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function describeProduct(product) {
  const name = String(product.name || "").split("|")[0].trim();
  return `${name}${product.subcategory ? ` (${product.subcategory})` : ""}, custom printed with an original design`;
}

function marketPrompt(product) {
  const included = /pillow/i.test(product.name || "") ? " The Studio's item is a printed pillow COVER only (no insert)." : "";
  return [
    `Find current US retail prices for products comparable to: "${describeProduct(product)}".${included}`,
    "Cover all four channels where possible: Etsy shops, Amazon, independent boutiques, and established retailers (department or gift stores).",
    "Only custom or designer-printed versions (not blank wholesale, not bulk/promotional pricing, not digital downloads or printable files).",
    "Only include the same kind of item (for example a pillow cover without an insert is not comparable to a pillow with an insert).",
    "Return 8 to 14 real listings you can cite. Never invent listings, prices or shipping costs; use null when a value isn't stated.",
    "Return ONLY a JSON object inside a ```json code block:",
    `{"comps":[{"title":"","retailer":"","channel":"etsy|amazon|boutique|retailer","price":0.00,"shipping":0.00,"personalization":"none|name/monogram|custom design|...","material":"","quality":"construction or quality notes if stated","url":"https://...","notes":"size and what is included"}],"notes":"two sentences on the price range and what drives it (shipping, personalization, materials, quality)"}`,
    "price = item price in USD; shipping = US shipping charge in USD for one item (0 if free shipping is stated, null if unknown)."
  ].join("\n");
}

function parseMarketJson(answer) {
  const fenced = String(answer).match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : String(answer).slice(String(answer).indexOf("{"), String(answer).lastIndexOf("}") + 1);
  try {
    const parsed = JSON.parse(candidate);
    return { comps: Array.isArray(parsed?.comps) ? parsed.comps : [], notes: String(parsed?.notes || "").slice(0, 400) };
  } catch {
    return { comps: [], notes: "" };
  }
}

const quantile = (sorted, q) => {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return Math.round((sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)) * 100) / 100;
};

// Cleans comps (valid https URL and plausible price) and drops outliers (Tukey fences).
function summarize(rawComps) {
  const comps = [];
  const seen = new Set();
  for (const c of rawComps) {
    const price = Number(c?.price);
    const url = String(c?.url || "");
    if (!Number.isFinite(price) || price < 3 || price > 1000 || !/^https:\/\//.test(url) || seen.has(url)) continue;
    // Digital downloads (PNG/SVG designs, printables, templates) aren't physical competitors.
    if (DIGITAL.test(`${c.title || ""} ${c.notes || ""}`)) continue;
    if (PRODUCTION.test(`${c.retailer || ""} ${url}`)) continue;
    seen.add(url);
    const shipping = c.shipping === null || c.shipping === undefined || c.shipping === "" || !Number.isFinite(Number(c.shipping)) ? null : Math.max(0, Math.min(100, Number(c.shipping)));
    const round = (v) => Math.round(v * 100) / 100;
    comps.push({
      title: String(c.title || "").slice(0, 140), retailer: String(c.retailer || "").slice(0, 60),
      channel: ["etsy", "amazon", "boutique", "retailer"].includes(String(c.channel || "").toLowerCase()) ? String(c.channel).toLowerCase() : null,
      price: round(price), shipping: shipping === null ? null : round(shipping),
      // Your prices include free shipping, so competitors are compared on what the customer pays in total.
      delivered: round(price + (shipping ?? 0)),
      personalization: String(c.personalization || "").slice(0, 80), material: String(c.material || "").slice(0, 80), quality: String(c.quality || "").slice(0, 140),
      url: url.slice(0, 500), notes: String(c.notes || "").slice(0, 160)
    });
  }
  // Older research has no delivered price; fall back to the item price.
  const value = (c) => (Number.isFinite(c.delivered) ? c.delivered : c.price);
  const prices = comps.map(value).sort((a, b) => a - b);
  const q1 = quantile(prices, 0.25);
  const q3 = quantile(prices, 0.75);
  const iqr = q3 - q1;
  const kept = prices.length >= 4 ? comps.filter((c) => value(c) >= q1 - 1.5 * iqr && value(c) <= q3 + 1.5 * iqr) : comps;
  const keptPrices = kept.map(value).sort((a, b) => a - b);
  const byChannel = {};
  for (const c of kept) if (c.channel) (byChannel[c.channel] ||= []).push(value(c));
  return {
    comps: comps.map((c) => ({ ...c, outlier: !kept.includes(c) })),
    summary: keptPrices.length ? {
      count: keptPrices.length, min: keptPrices[0], low: quantile(keptPrices, 0.25), median: quantile(keptPrices, 0.5), high: quantile(keptPrices, 0.75), max: keptPrices[keptPrices.length - 1],
      basis: kept.some((c) => c.shipping !== null && c.shipping !== undefined) ? "delivered price (item + shipping)" : "item price",
      withShipping: kept.filter((c) => c.shipping !== null && c.shipping !== undefined).length,
      channels: Object.fromEntries(Object.entries(byChannel).map(([k, v]) => [k, { count: v.length, median: quantile(v.sort((a, b) => a - b), 0.5) }]))
    } : { count: 0 }
  };
}

async function researchComps(env, product, fetchImpl = fetch) {
  const key = String(env.PERPLEXITY_API_KEY || "").trim();
  if (!key) throw new MarketError(503, "Perplexity isn't connected, so market prices can't be researched. Margin-based pricing still works.");
  let response;
  try {
    response = await fetchImpl(`${BASE_URL}/v1/agent`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "fast", stream: false, input: [{ type: "message", role: "user", content: marketPrompt(product) }] }),
      signal: AbortSignal.timeout(120000)
    });
  } catch {
    throw new MarketError(502, "Perplexity could not be reached or took too long.");
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new MarketError(502, `Perplexity: ${payload?.error?.message || `HTTP ${response.status}`}`);
  const { answer, sources } = extract(payload);
  const parsed = parseMarketJson(answer);
  // Only keep listings whose URL Perplexity actually retrieved, when it reports sources.
  const sourceUrls = new Set(sources.map((s) => s.url));
  const comps = sourceUrls.size ? parsed.comps.filter((c) => sourceUrls.has(String(c?.url || "")) || [...sourceUrls].some((u) => String(c?.url || "").startsWith(u))) : parsed.comps;
  const result = summarize(comps.length >= 3 ? comps : parsed.comps);
  return { query: describeProduct(product), ...result, notes: parsed.notes, cost: Number(payload.usage?.cost?.total_cost) || null, verifiedAgainstSources: comps.length >= 3 && sourceUrls.size > 0 };
}

// Price recommendation for one variant. floor = minimum-margin price, target = target-margin price.
function recommend({ cost, shippingFirst, shippingAdditional }, settings, summary, strategy = "balanced") {
  const inputs = { cost, shippingFirst, shippingAdditional };
  const floor = suggestPrice(inputs, { ...settings, targetMargin: settings.minMargin });
  const target = suggestPrice(inputs, settings);
  if (!floor.ok || !target.ok) return { ok: false, reason: target.reason || floor.reason };
  const flags = [];
  let price;
  let basis;
  let market = summary?.count >= MIN_COMPS ? summary : null;
  // Sanity guard: a market far above or below this product's economics means the comparables aren't like-for-like.
  if (market && (market.median > target.price * 3 || market.median < floor.price * 0.4)) {
    flags.push(`Comparable listings ($${market.low}–$${market.high}) don't look like-for-like with this product, so they were ignored.`);
    market = null;
  }
  if (!market || strategy === "margin") {
    price = target.price;
    basis = market ? "Target margin (strategy: margin)." : `Target margin (needs at least ${MIN_COMPS} reliable comparable listings).`;
  } else {
    const anchor = strategy === "market" ? market.median : (market.median + target.price) / 2;
    const ceiling = Math.max(market.high, floor.price);
    price = nearestEnding(Math.min(Math.max(anchor, floor.price), ceiling), settings.priceEnding, floor.price);
    basis = strategy === "market" ? `Market median $${market.median}.` : `Midpoint of the market median ($${market.median}) and your target-margin price ($${target.price}).`;
  }
  if (market) {
    if (floor.price > market.high) flags.push(`Even at your ${Math.round(settings.minMargin * 100)}% minimum margin ($${floor.price}) this costs more than most comparable products (upper range $${market.high}).`);
    else if (target.price > market.high) flags.push(`Your ${Math.round(settings.targetMargin * 100)}% target-margin price ($${target.price}) is above most comparable products (upper range $${market.high}).`);
    if (price < market.low) flags.push(`Priced below most competitors ($${market.low}–$${market.high}); you may be leaving money on the table.`);
  }
  const breakdown = evaluate(price, inputs, settings);
  if (breakdown.belowMinimum) flags.push(`Below your ${Math.round(settings.minMargin * 100)}% minimum margin.`);
  return { ok: true, price, basis, floorPrice: floor.price, targetPrice: target.price, market, margin: breakdown.margin, profit: breakdown.profit, belowMinimum: breakdown.belowMinimum, flags };
}

function createMarketRepo(db) {
  return {
    // All research rounds from the last 30 days, merged (newest first; duplicates by URL removed).
    latest: async (productId) => {
      const rows = await db.query(
        `SELECT * FROM market_comps WHERE supplier_product_id = $1 AND created_at > now() - ($2 || ' days')::interval ORDER BY created_at DESC LIMIT 10`, [productId, String(MAX_AGE_DAYS)]);
      if (!rows.length) return null;
      const seen = new Set();
      const comps = rows.flatMap((r) => r.comps || []).filter((c) => !seen.has(c.url) && seen.add(c.url));
      return { ...rows[0], comps, rounds: rows.length, notes: rows.map((r) => r.notes).filter(Boolean).join(" ") };
    },
    save: async (productId, { query, comps, summary, notes, cost }) => (await db.query(
      `INSERT INTO market_comps (supplier_product_id, query, comps, summary, notes, cost) VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6) RETURNING *`,
      [productId, query, JSON.stringify(comps), JSON.stringify(summary), notes || null, cost]))[0]
  };
}

module.exports = { MIN_COMPS, nearestEnding, researchComps, recommend, summarize, parseMarketJson, marketPrompt, createMarketRepo, STRATEGIES, MAX_AGE_DAYS, MarketError };
