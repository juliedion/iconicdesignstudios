"use strict";

// Market-based pricing. Comparable retail listings are researched with Perplexity (~1¢ per product,
// confirmed before running, cached 30 days), then a price is recommended that balances what similar
// products sell for against the owner's margin rules. The minimum margin is never undercut.

const { extract } = require("./research");
const { evaluate, suggestPrice, roundUpToEnding } = require("./pricing");

const BASE_URL = "https://api.perplexity.ai";
const MAX_AGE_DAYS = 30;
const STRATEGIES = ["balanced", "market", "margin"];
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
  return [
    `Find current US retail prices for products comparable to: "${describeProduct(product)}".`,
    "Look at independent boutiques, Etsy shops and gift retailers selling custom or designer-printed versions (not blank wholesale, not bulk/promotional pricing, not digital downloads or printable files).",
    "Only include the same kind of item (for example a pillow cover without an insert is not comparable to a pillow with an insert); say in notes what is included.",
    "Return 6 to 12 real listings you can cite. Never invent listings or prices; if you find fewer, return fewer.",
    "Return ONLY a JSON object inside a ```json code block:",
    `{"comps":[{"title":"","retailer":"","price":0.00,"url":"https://...","notes":"size/material if stated"}],"notes":"one sentence on the price range and what drives it"}`,
    "Prices in USD, item price only (exclude shipping)."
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
    seen.add(url);
    comps.push({ title: String(c.title || "").slice(0, 140), retailer: String(c.retailer || "").slice(0, 60), price: Math.round(price * 100) / 100, url: url.slice(0, 500), notes: String(c.notes || "").slice(0, 140) });
  }
  const prices = comps.map((c) => c.price).sort((a, b) => a - b);
  const q1 = quantile(prices, 0.25);
  const q3 = quantile(prices, 0.75);
  const iqr = q3 - q1;
  const kept = prices.length >= 4 ? comps.filter((c) => c.price >= q1 - 1.5 * iqr && c.price <= q3 + 1.5 * iqr) : comps;
  const keptPrices = kept.map((c) => c.price).sort((a, b) => a - b);
  return {
    comps: comps.map((c) => ({ ...c, outlier: !kept.includes(c) })),
    summary: keptPrices.length ? { count: keptPrices.length, min: keptPrices[0], low: quantile(keptPrices, 0.25), median: quantile(keptPrices, 0.5), high: quantile(keptPrices, 0.75), max: keptPrices[keptPrices.length - 1] } : { count: 0 }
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
  const market = summary?.count >= 3 ? summary : null;
  if (!market || strategy === "margin") {
    price = target.price;
    basis = market ? "Target margin (strategy: margin)." : "Target margin (not enough market data).";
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
    latest: async (productId) => (await db.query(
      `SELECT * FROM market_comps WHERE supplier_product_id = $1 AND created_at > now() - ($2 || ' days')::interval ORDER BY created_at DESC LIMIT 1`, [productId, String(MAX_AGE_DAYS)]))[0] || null,
    save: async (productId, { query, comps, summary, notes, cost }) => (await db.query(
      `INSERT INTO market_comps (supplier_product_id, query, comps, summary, notes, cost) VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6) RETURNING *`,
      [productId, query, JSON.stringify(comps), JSON.stringify(summary), notes || null, cost]))[0]
  };
}

module.exports = { nearestEnding, researchComps, recommend, summarize, parseMarketJson, marketPrompt, createMarketRepo, STRATEGIES, MAX_AGE_DAYS, MarketError };
