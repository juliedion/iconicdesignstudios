"use strict";

// Pricing & profit math (pure functions; no I/O).
//
// Revenue per order line   R = P × (1 − promo) + S        (S = shipping charged to the customer, 0 when shipping is free)
// Costs                    C = cost + shipping + fees + returns + ads
//   fees    = paymentPct × R + paymentFixed
//   returns = returnPct × P × (1 − promo)
// Profit = R − C, margin = profit ÷ R.

const DEFAULTS = Object.freeze({
  targetMargin: 0.35,        // profit as a share of revenue
  minMargin: 0.2,            // below this a product is flagged
  paymentPct: 0.029,         // Shopify Payments Basic, US online cards
  paymentFixed: 0.3,
  returnPct: 0.03,           // allowance for returns / reprints
  promoPct: 0,               // average discount applied to sales
  adCostPerSale: 0,          // advertising cost per sale
  supplierExtraPerUnit: 0,   // extra supplier charges per unit (e.g. extra print areas, personalization, surcharges)
  costBufferPct: 0,          // safety buffer on the supplier cost for unannounced price changes
  shippingMode: "free",      // "free" (you absorb shipping) or "customer_paid"
  customerShippingCharge: null, // when customer_paid: null = charge the supplier's first-item rate
  shippingRegion: "US",
  shippingLevel: "Standard Shipping",
  priceEnding: 0.95          // round suggested prices up to x.95 (use 0 for whole dollars, 0.99, etc.)
});

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const round2 = (value) => Math.round(value * 100) / 100;

function resolveSettings(...layers) {
  const merged = { ...DEFAULTS };
  for (const layer of layers) {
    if (!layer || typeof layer !== "object") continue;
    for (const [key, value] of Object.entries(layer)) {
      if (!(key in DEFAULTS) || value === undefined || value === null || value === "") continue;
      merged[key] = typeof DEFAULTS[key] === "string" ? String(value) : num(value, DEFAULTS[key]);
    }
  }
  merged.shippingMode = merged.shippingMode === "customer_paid" ? "customer_paid" : "free";
  return merged;
}

// Rounds a price UP to the configured ending (e.g. 23.12 → 23.95, 24.10 → 24.95).
function roundUpToEnding(price, ending = 0.95) {
  if (!Number.isFinite(price) || price <= 0) return null;
  const e = Math.min(0.99, Math.max(0, num(ending, 0.95)));
  let candidate = Math.floor(price) + e;
  if (candidate + 1e-9 < price) candidate += 1;
  return round2(candidate);
}

function shippingCharge(settings, shippingFirst) {
  if (settings.shippingMode !== "customer_paid") return 0;
  return round2(settings.customerShippingCharge !== null && settings.customerShippingCharge !== undefined
    ? num(settings.customerShippingCharge)
    : num(shippingFirst));
}

// Supplier cost including the extra-charge allowance and safety buffer.
function effectiveCost(cost, settings) {
  return num(cost) * (1 + settings.costBufferPct) + settings.supplierExtraPerUnit;
}

// Full profit breakdown at a given retail price.
function evaluate(price, { cost: rawCost, shippingFirst, shippingAdditional }, settings) {
  const cost = effectiveCost(rawCost, settings);
  const p = num(price);
  const discounted = p * (1 - settings.promoPct);
  const charge = shippingCharge(settings, shippingFirst);
  const revenue = discounted + charge;
  const fees = settings.paymentPct * revenue + settings.paymentFixed;
  const returns = settings.returnPct * discounted;
  const shipping = num(shippingFirst);
  const totalCost = num(cost) + shipping + fees + returns + settings.adCostPerSale;
  const profit = revenue - totalCost;
  const margin = revenue > 0 ? profit / revenue : null;
  // A second unit in the same order ships at the additional-item rate and pays no extra fixed fee.
  const addRevenue = discounted + (settings.shippingMode === "customer_paid" ? num(shippingAdditional) : 0);
  const addProfit = addRevenue - (num(cost) + num(shippingAdditional) + settings.paymentPct * addRevenue + settings.returnPct * discounted + settings.adCostPerSale);
  return {
    price: round2(p),
    discountedPrice: round2(discounted),
    shippingCharged: charge,
    revenue: round2(revenue),
    costs: {
      product: round2(num(rawCost)),
      supplierExtras: round2(cost - num(rawCost)),
      shipping: round2(shipping),
      paymentFees: round2(fees),
      returnAllowance: round2(returns),
      advertising: round2(settings.adCostPerSale),
      total: round2(totalCost)
    },
    profit: round2(profit),
    margin: margin === null ? null : Math.round(margin * 1000) / 1000,
    additionalItem: { revenue: round2(addRevenue), profit: round2(addProfit), margin: addRevenue > 0 ? Math.round((addProfit / addRevenue) * 1000) / 1000 : null },
    belowMinimum: margin !== null && margin < settings.minMargin
  };
}

// Price that achieves the target margin, solved exactly, then rounded up to the ending.
function suggestPrice({ cost: rawCost, shippingFirst, shippingAdditional }, settings) {
  const cost = effectiveCost(rawCost, settings);
  const m = settings.targetMargin;
  const d = settings.promoPct;
  const shipping = num(shippingFirst);
  const fixedCosts = num(cost) + shipping + settings.paymentFixed + settings.adCostPerSale;
  const keep = 1 - settings.paymentPct - m;
  const denominator = keep - settings.returnPct;
  const charge = shippingCharge(settings, shippingFirst);
  if (denominator <= 0 || d >= 1) return { ok: false, reason: "The target margin plus fees, returns and discounts leave nothing to price against. Lower the target margin or allowances." };
  const discounted = (fixedCosts - charge * keep) / denominator;
  const exact = Math.max(0.01, discounted / (1 - d));
  const price = roundUpToEnding(exact, settings.priceEnding);
  return { ok: true, exactPrice: round2(exact), price, breakdown: evaluate(price, { cost: rawCost, shippingFirst, shippingAdditional }, settings) };
}

module.exports = { effectiveCost, DEFAULTS, resolveSettings, roundUpToEnding, evaluate, suggestPrice };
