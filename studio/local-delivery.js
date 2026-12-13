"use strict";

// Local delivery as the Studio understands it. Shopify is the source of truth: checkout eligibility and delivery
// charges are decided by Shopify admin → Settings → Shipping and delivery → Local delivery (no API exists for it).
// The Studio keeps a mirror of those settings only to explain and test order routing; it never changes Shopify.
//
// Shopify's rules mirrored here:
// - every physical item in the cart must be deliverable from ONE location with local delivery (Shop location),
//   so any Yoycol / wholesale item makes the whole order ship instead;
// - distance-based delivery only reaches addresses in the same state as the location;
// - each zone has its own delivery fee and minimum order (cart subtotal).

const SETTING = "local_delivery";
const ELIGIBLE_ROUTES = new Set(["in_house", "local_delivery"]);
const MAX_ZONES = 10;

const DEFAULT = { enabled: false, mode: "radius", homeState: "NY", zones: [], zips: [], zipFee: 0, zipMinOrder: 0, notes: "" };

const money = (value, max = 10000) => Math.max(0, Math.min(max, Math.round((Number(value) || 0) * 100) / 100));

// Accepts the current shape and the old one ({ enabled, zips, fee }).
function normalize(stored) {
  if (!stored) return { ...DEFAULT };
  const legacy = !stored.mode && Array.isArray(stored.zips);
  return {
    enabled: stored.enabled === true,
    mode: stored.mode === "zip" || legacy ? (legacy && !stored.zips.length ? "radius" : "zip") : "radius",
    homeState: /^[A-Z]{2}$/.test(String(stored.homeState || "")) ? stored.homeState : "NY",
    zones: Array.isArray(stored.zones) ? stored.zones : [],
    zips: Array.isArray(stored.zips) ? stored.zips : [],
    zipFee: money(stored.zipFee ?? stored.fee ?? 0, 500),
    zipMinOrder: money(stored.zipMinOrder ?? 0),
    notes: String(stored.notes || "").slice(0, 300)
  };
}

function sanitize(body) {
  const mode = body.mode === "zip" ? "zip" : body.mode === "radius" ? "radius" : (Array.isArray(body.zips) || typeof body.zips === "string") && !body.zones ? "zip" : "radius";
  const zones = (Array.isArray(body.zones) ? body.zones : []).slice(0, MAX_ZONES).map((zone, i) => ({
    name: String(zone.name || `Zone ${i + 1}`).slice(0, 40),
    upToMiles: Math.max(0, Math.min(100, Math.round((Number(zone.upToMiles) || 0) * 10) / 10)),
    fee: money(zone.fee, 500),
    minOrder: money(zone.minOrder)
  })).filter((zone) => zone.upToMiles > 0).sort((a, b) => a.upToMiles - b.upToMiles);
  for (let i = 1; i < zones.length; i += 1) {
    if (zones[i].upToMiles === zones[i - 1].upToMiles) throw Object.assign(new Error(`Two zones end at ${zones[i].upToMiles} miles.`), { status: 400 });
  }
  if (mode === "radius" && body.enabled === true && !zones.length) throw Object.assign(new Error("Add at least one delivery zone."), { status: 400 });
  const zips = [...new Set((Array.isArray(body.zips) ? body.zips : String(body.zips || "").split(/[\s,]+/)).map((z) => String(z).trim()).filter((z) => /^\d{5}$/.test(z)))].slice(0, 300);
  const homeState = String(body.homeState || "NY").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(homeState)) throw Object.assign(new Error("Use the two-letter state code for Shop location, e.g. NY."), { status: 400 });
  return {
    enabled: body.enabled === true, mode, homeState, zones, zips,
    zipFee: money(body.zipFee ?? body.fee ?? 0, 500), zipMinOrder: money(body.zipMinOrder ?? 0),
    notes: String(body.notes || "").slice(0, 300)
  };
}

// Zone list with each zone's starting distance, as Shopify shows it ("Up to 6 mi", "6–15 mi").
function describeZones(config) {
  let from = 0;
  return config.zones.map((zone) => {
    const out = { ...zone, fromMiles: from, label: `${from ? `${from}–` : "Up to "}${zone.upToMiles} mi` };
    from = zone.upToMiles;
    return out;
  });
}

// Would Shopify offer local delivery for this cart? `lines` are routed order lines (from routeOrder).
function evaluate(config, { lines = [], distanceMiles = null, state = "", zip = "", subtotal = null } = {}) {
  const result = { eligible: false, zone: null, fee: null, minOrder: null, reasons: [], shipping: null, sourceOfTruth: "Shopify decides at checkout. This mirrors your Shopify settings and doesn't change them." };
  const notLocal = lines.filter((line) => !ELIGIBLE_ROUTES.has(line.route));
  const byRoute = (route) => lines.filter((line) => line.route === route).map((line) => line.code || line.sku || line.variantId);
  if (!config.enabled) result.reasons.push("Local delivery is turned off in the Studio's copy of your settings.");
  if (notLocal.length) {
    const yoycol = byRoute("yoycol");
    const other = notLocal.filter((line) => line.route !== "yoycol").map((line) => line.code || line.sku || line.variantId);
    result.reasons.push(`Not every item can be delivered from Shop location${yoycol.length ? ` (print on demand: ${yoycol.join(", ")})` : ""}${other.length ? ` (other: ${other.join(", ")})` : ""}. Shopify only offers local delivery when the whole order comes from one local-delivery location, so this order ships.`);
  }
  const homeState = config.homeState || "NY";
  const cleanState = String(state || "").trim().toUpperCase();
  if (cleanState && cleanState !== homeState) result.reasons.push(`The address is in ${cleanState}. Local delivery only reaches ${homeState} addresses.`);
  if (config.mode === "zip") {
    if (zip && !config.zips.includes(String(zip).trim())) result.reasons.push(`ZIP ${zip} isn't in your delivery ZIP codes.`);
    if (!zip) result.reasons.push("Enter the customer's ZIP code.");
    result.fee = config.zipFee;
    result.minOrder = config.zipMinOrder;
  } else {
    const zones = describeZones(config);
    const miles = Number(distanceMiles);
    if (distanceMiles === null || distanceMiles === "" || !Number.isFinite(miles) || miles < 0) result.reasons.push("Enter the delivery distance in miles.");
    else {
      const zone = zones.find((z) => miles <= z.upToMiles);
      if (!zone) result.reasons.push(`${miles} mi is beyond your farthest zone (${zones.at(-1)?.upToMiles ?? 0} mi).`);
      else { result.zone = zone.name; result.zoneLabel = zone.label; result.fee = zone.fee; result.minOrder = zone.minOrder; }
    }
  }
  if (result.minOrder && subtotal !== null && subtotal !== "" && Number(subtotal) < result.minOrder) {
    result.reasons.push(`The order subtotal $${Number(subtotal).toFixed(2)} is below the $${result.minOrder.toFixed(2)} minimum${result.zone ? ` for ${result.zone}` : ""}.`);
  }
  result.eligible = result.reasons.length === 0;
  // What the customer is charged instead: each shipping profile's rate is added together.
  const yoycolCount = byRoute("yoycol").length;
  const inHouseCount = lines.filter((line) => ELIGIBLE_ROUTES.has(line.route) || line.route === "wholesale").length;
  if (!result.eligible && lines.length) {
    result.shipping = [
      yoycolCount ? `${yoycolCount} print-on-demand item(s): free US shipping (Yoycol free-shipping profile).` : null,
      inHouseCount ? `${inHouseCount} other item(s): your General profile shipping rate.` : null
    ].filter(Boolean);
  }
  return result;
}

module.exports = { SETTING, DEFAULT, ELIGIBLE_ROUTES, normalize, sanitize, describeZones, evaluate };
