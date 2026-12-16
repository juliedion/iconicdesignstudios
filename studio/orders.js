"use strict";

// Order management: one place to see every Shopify order, what it cost and earned, and where each item is.
//
//   Shopify (paid orders) ──sync──▶ Studio orders ──your approval──▶ Yoycol (unpaid order) ──you pay on yoycol.com──▶
//   production ──Yoycol webhook / status sync──▶ tracking ──▶ Shopify fulfillment + the customer's shipping email
//
// Safety rules:
// - Nothing is sent to Yoycol without your approval of that order (submitToYoycol requires confirm in the API).
// - Yoycol's Open API cannot charge you: API orders start Unpaid and wait for payment on yoycol.com.
// - Duplicate submissions are blocked twice: a partial unique index allows one active Yoycol order per Shopify order,
//   and Yoycol rejects a repeated store order number. If a submission's outcome is unclear, the order is marked
//   "unknown" (never "failed"), so it can't be sent again until Yoycol has been checked.
// - No customer names, emails or addresses are stored. The shipping address is read from Shopify only at the
//   moment an approved order is sent to Yoycol.

const shopify = require("./shopify-admin");
const { routeFor, ROUTES } = require("./fulfillment");
const { createYoycolOrderClient, readCredentials, verifyWebhook, YoycolError } = require("./yoycol");
const pricing = require("./pricing");

const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const money = (set) => (set?.shopMoney?.amount === undefined || set?.shopMoney?.amount === null ? 0 : Number(set.shopMoney.amount));
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const numericTail = (gid) => String(gid || "").split("/").pop();

const REF_ATTR = "_Personalization ID";
const FEE_ATTR = "_Personalization fee for";
const PAID = new Set(["PAID", "PARTIALLY_REFUNDED"]);
const SETTINGS_KEY = "orders_settings";
const DEFAULT_SETTINGS = Object.freeze({ shippingLevelName: "Standard Shipping", shippingLevelCode: null, syncDays: 60 });
// Supplier order states that still need watching (until Shopify shows the items fulfilled).
const ACTIVE = ["submitting", "unknown", "need_approval", "unpaid", "paid", "in_production", "shipped", "delivered", "completed"];
const OPEN_FULFILLMENT = new Set(["OPEN", "IN_PROGRESS"]);

// ---------- Shopify queries (no customer fields) ----------
const ORDER_FIELDS = `id legacyResourceId name createdAt cancelledAt test displayFinancialStatus displayFulfillmentStatus currencyCode
      subtotalPriceSet { shopMoney { amount } } totalDiscountsSet { shopMoney { amount } } totalShippingPriceSet { shopMoney { amount } }
      totalTaxSet { shopMoney { amount } } totalPriceSet { shopMoney { amount } } totalRefundedSet { shopMoney { amount } }
      shippingLine { title }
      lineItems(first: 30) { nodes { id name sku quantity currentQuantity requiresShipping variant { id legacyResourceId } product { id legacyResourceId }
        originalUnitPriceSet { shopMoney { amount } } discountedTotalSet { shopMoney { amount } } customAttributes { key value } } }`;
const ORDERS_QUERY = `query($q: String, $after: String) {
  orders(first: 10, after: $after, query: $q, sortKey: CREATED_AT, reverse: true) {
    nodes { ${ORDER_FIELDS} }
    pageInfo { hasNextPage endCursor }
  }
}`;
const ORDER_QUERY = `query($id: ID!) { order(id: $id) { ${ORDER_FIELDS} } }`;
const FULFILLMENT_ORDERS_QUERY = `query($id: ID!) { order(id: $id) { id cancelledAt
  fulfillmentOrders(first: 10) { nodes { id status assignedLocation { name location { id } }
    lineItems(first: 50) { nodes { id remainingQuantity totalQuantity lineItem { id } } } } } } }`;
// Protected customer data: read only when an approved order is being sent to Yoycol, never stored.
const ADDRESS_QUERY = `query($id: ID!) { order(id: $id) { id shippingAddress { firstName lastName company address1 address2 city province provinceCode zip countryCodeV2 phone } } }`;
const FULFILL_MUTATION = `mutation($fulfillment: FulfillmentInput!) {
  fulfillmentCreate(fulfillment: $fulfillment) { fulfillment { id status } userErrors { field message } } }`;
const TRACKING_UPDATE_MUTATION = `mutation($fulfillmentId: ID!, $trackingInfoInput: FulfillmentTrackingInput!, $notifyCustomer: Boolean) {
  fulfillmentTrackingInfoUpdate(fulfillmentId: $fulfillmentId, trackingInfoInput: $trackingInfoInput, notifyCustomer: $notifyCustomer) { fulfillment { id } userErrors { field message } } }`;

// ---------- settings ----------
async function settings(repo) {
  const stored = (await repo.getSetting(SETTINGS_KEY, null)) || {};
  return { ...DEFAULT_SETTINGS, ...stored };
}

// ---------- line classification ----------
// Every Shopify variant the Studio created, with what fulfillment needs: route, Yoycol SKU and the current design.
async function variantCatalog(db) {
  const rows = await db.query(
    `SELECT sm.shopify_variant_gid AS gid, cp.id AS "customizedId", cp.code, cp.name, cp.fulfillment, cp.status AS "productStatus",
            p.supplier_id, s.kind AS supplier_kind, sm.supplier_variant_id AS "supplierVariantId", sv.sku AS "supplierSku",
            t.design_code AS "designCode", t.status AS "designStatus"
     FROM shopify_mappings sm
     JOIN customized_products cp ON cp.id = sm.customized_product_id
     JOIN supplier_products p ON p.id = cp.supplier_product_id
     LEFT JOIN suppliers s ON s.id = p.supplier_id
     LEFT JOIN supplier_variants sv ON sv.id = sm.supplier_variant_id
     LEFT JOIN LATERAL (SELECT design_code, status FROM supplier_templates st WHERE st.customized_product_id = cp.id ORDER BY st.id DESC LIMIT 1) t ON true
     WHERE sm.shopify_variant_gid IS NOT NULL`, []);
  return new Map(rows.map((r) => [r.gid, r]));
}

async function heldPersonalizations(db, orderGid) {
  const rows = await db.query("SELECT ref, status, hold_reason FROM personalizations WHERE order_gid = $1", [orderGid]);
  return new Map(rows.map((r) => [r.ref, r]));
}

function classifyLines(order, catalog, personalizations) {
  const issues = [];
  const lines = (order.lineItems?.nodes || []).map((li) => {
    const attr = (key) => li.customAttributes?.find((a) => a.key === key)?.value || null;
    const quantity = li.currentQuantity ?? li.quantity;
    const base = {
      id: li.id, name: li.name, sku: li.sku || null, quantity, orderedQuantity: li.quantity, requiresShipping: li.requiresShipping !== false,
      variantGid: li.variant?.id || null, variantId: li.variant?.legacyResourceId || numericTail(li.variant?.id) || null,
      productGid: li.product?.id || null, productId: li.product?.legacyResourceId || numericTail(li.product?.id) || null,
      unitPrice: money(li.originalUnitPriceSet), lineTotal: money(li.discountedTotalSet), personalization: attr(REF_ATTR)
    };
    if (attr(FEE_ATTR)) return { ...base, route: "fee", detail: "Personalization setup fee (nothing to ship)." };
    const mapped = base.variantGid ? catalog.get(base.variantGid) : null;
    if (!mapped) {
      const studioSku = /^ICP\d{6}-/i.test(String(base.sku || ""));
      if (studioSku) issues.push({ level: "block", route: "unmapped", lineId: li.id, message: `${li.name}: Studio SKU ${base.sku} isn't linked to a Studio product. Check it before fulfilling.` });
      return { ...base, route: studioSku ? "unmapped" : "other", detail: studioSku ? "Studio SKU with no product link." : "Not a Studio product: fulfil it in Shopify or with its own app." };
    }
    const route = routeFor(mapped);
    const line = { ...base, route, code: mapped.code, customizedId: mapped.customizedId, supplierVariantId: mapped.supplierVariantId, supplierSku: mapped.supplierSku, designCode: mapped.designCode || null };
    if (quantity === 0) return { ...line, detail: "Removed from the order." };
    if (base.personalization) {
      const p = personalizations.get(base.personalization);
      if (p?.status === "held") issues.push({ level: "block", route, lineId: li.id, message: `${li.name}: personalization ${base.personalization} is on hold${p.hold_reason ? ` (${p.hold_reason})` : ""}. Resolve it in Personalization first.` });
      if (route === "yoycol") issues.push({ level: "block", route, lineId: li.id, message: `${li.name} is personalized. The Yoycol design is the standard artwork, so this item can't be sent automatically. Order it by hand in Yoycol.` });
    }
    if (route === "yoycol") {
      if (!mapped.supplierSku) issues.push({ level: "block", route, lineId: li.id, message: `${mapped.code}: this variant has no Yoycol SKU linked.` });
      if (mapped.designStatus !== "success" || !mapped.designCode) issues.push({ level: "block", route, lineId: li.id, message: `${mapped.code}: the Yoycol design isn't ready (${mapped.designStatus || "no design yet"}).` });
    }
    return { ...line, detail: ROUTES[route]?.note || "" };
  });
  return { lines, issues };
}

// ---------- costs and profit ----------
// Costs come from the Studio's confirmed supplier costs (estimate) and, once Yoycol has the order, Yoycol's own amount.
async function costRows(env, fetchImpl, repo, customizedIds) {
  const { pricingContext } = require("./commerce"); // lazy: commerce loads fulfillment helpers at require time
  const out = new Map();
  let settingsUsed = null;
  for (const id of customizedIds) {
    try {
      const customized = await repo.getCustomized(id);
      if (!customized) continue;
      const ctx = await pricingContext(env, fetchImpl, repo, customized);
      settingsUsed = settingsUsed || ctx.settings;
      for (const row of ctx.rows) out.set(String(row.supplierVariantId), { cost: row.productCost ?? row.cost, first: row.shipping?.first ?? null, additional: row.shipping?.additional ?? null, verified: Boolean(row.costVerified) });
    } catch { /* a product whose costs can't be read is reported as unknown below */ }
  }
  return { rows: out, settings: settingsUsed };
}

function estimateOrder(order, lines, costs, pricingSettings, supplierOrder = null) {
  const s = pricingSettings || pricing.resolveSettings({});
  const totals = order.totals;
  const revenue = round2(totals.subtotal + totals.shipping - totals.refunded);
  const fees = round2((s.paymentPct || 0) * totals.total + (s.paymentFixed || 0));
  const groups = {};
  const unknown = [];
  for (const line of lines.filter((l) => l.quantity > 0 && !["fee", "other", "unmapped"].includes(l.route))) {
    const c = costs.get(String(line.supplierVariantId));
    const g = (groups[line.route] ||= { product: 0, shipping: 0, items: 0, verified: true, shipRates: [] });
    if (!c || !Number.isFinite(Number(c.cost))) { unknown.push(`${line.code || line.name}: product cost`); g.verified = false; continue; }
    g.product += Number(c.cost) * line.quantity;
    g.items += line.quantity;
    g.verified = g.verified && c.verified;
    if (line.route === "yoycol") {
      if (!Number.isFinite(Number(c.first))) { unknown.push(`${line.code}: Yoycol shipping`); continue; }
      for (let i = 0; i < line.quantity; i += 1) g.shipRates.push({ first: Number(c.first), additional: Number(c.additional ?? c.first) });
    }
  }
  // Yoycol ships an order as one parcel: the dearest first-item rate once, every other piece at its additional rate.
  if (groups.yoycol?.shipRates.length) {
    const rates = [...groups.yoycol.shipRates].sort((a, b) => b.first - a.first);
    groups.yoycol.shipping = rates[0].first + rates.slice(1).reduce((sum, r) => sum + r.additional, 0);
  }
  const parts = Object.fromEntries(Object.entries(groups).map(([route, g]) => [route, { product: round2(g.product), shipping: round2(g.shipping), total: round2(g.product + g.shipping), verifiedCosts: g.verified, items: g.items }]));
  let actualYoycol = null;
  const amounts = supplierOrder?.amounts || {};
  if (Number.isFinite(Number(amounts.total)) && amounts.total !== null && ["unpaid", "need_approval", "paid", "in_production", "shipped", "delivered", "completed"].includes(supplierOrder.status)) {
    actualYoycol = { total: round2(amounts.total), shipping: amounts.shipping ?? null, taxes: amounts.taxes ?? null, fromYoycol: true };
  }
  const supplierCost = round2(Object.entries(parts).reduce((sum, [route, p]) => sum + (route === "yoycol" && actualYoycol ? actualYoycol.total : p.total), 0));
  const profit = round2(revenue - supplierCost - fees);
  return {
    revenue, fees, supplierCost, profit, margin: revenue > 0 ? round2((profit / revenue) * 100) / 100 : null,
    parts, actualYoycol, unknown, estimated: !actualYoycol || Object.keys(parts).some((r) => r !== "yoycol") || unknown.length > 0,
    note: "Revenue is items plus shipping charged, less refunds (sales tax excluded). Fees are estimated from your payment-fee settings. In-house and wholesale shipping you pay yourself isn't included."
  };
}

// ---------- status ----------
const YOYCOL_STATUS = { 1: "unpaid", 9: "need_approval", 10: "paid", 11: "in_production", 12: "in_production", 13: "in_production", 2: "in_production", 3: "shipped", 8: "delivered", 4: "completed", 14: "completed", 15: "completed", 5: "cancelled", 6: "cancelled", 7: "cancelled" };
const STAGE = ["submitting", "unknown", "failed", "need_approval", "unpaid", "paid", "in_production", "shipped", "delivered", "completed"];

function mapYoycolStatus(summary, current) {
  const mapped = YOYCOL_STATUS[Number(summary?.orderStatus)];
  if (!mapped) return current; // e.g. 16 = migrating: keep what we had
  if (mapped === "cancelled") return mapped;
  // Never move backwards (an out-of-date answer can't undo a shipment).
  if (STAGE.indexOf(mapped) < STAGE.indexOf(current) && STAGE.indexOf(current) >= STAGE.indexOf("shipped")) return current;
  return mapped;
}

function displayStatus(order, supplierOrders) {
  if (order.cancelled_at) return { key: "cancelled", label: "Cancelled in Shopify" };
  if (!PAID.has(order.financial_status)) return { key: "awaiting_payment", label: `Payment: ${String(order.financial_status || "unknown").toLowerCase().replace(/_/g, " ")}` };
  if (order.fulfillment_status === "FULFILLED") return { key: "fulfilled", label: "Fulfilled" };
  if (order.hold) return { key: "on_hold", label: "On hold" };
  const lines = (order.lines || []).filter((l) => l.quantity > 0);
  const yoycol = lines.some((l) => l.route === "yoycol");
  const so = activeSupplierOrder(supplierOrders);
  const blocking = (order.issues || []).some((i) => i.level === "block");
  if (yoycol && !so) return blocking ? { key: "needs_attention", label: "Needs attention" } : { key: "ready", label: "Ready for your approval" };
  if (so) {
    const map = {
      submitting: ["sending", "Sending to Yoycol…"], unknown: ["check_yoycol", "Check Yoycol: send result unclear"], need_approval: ["yoycol_attention", "Yoycol: needs attention"],
      unpaid: ["pay_yoycol", "Pay in Yoycol"], paid: ["in_production", "Paid · waiting for production"], in_production: ["in_production", "In production"],
      shipped: ["shipped", "Shipped"], delivered: ["shipped", "Delivered"], completed: ["shipped", "Completed at Yoycol"]
    }[so.status];
    if (map) return { key: map[0], label: map[1] };
  }
  if (lines.some((l) => ["in_house", "local_delivery", "wholesale", "other"].includes(l.route))) return { key: "to_do", label: "To fulfil (in-house / wholesale)" };
  return { key: "open", label: "Open" };
}

function activeSupplierOrder(supplierOrders = []) {
  return supplierOrders.find((s) => ACTIVE.includes(s.status)) || null;
}

// ---------- storage ----------
function shopifyTotals(o) {
  return {
    subtotal: money(o.subtotalPriceSet), discounts: money(o.totalDiscountsSet), shipping: money(o.totalShippingPriceSet),
    tax: money(o.totalTaxSet), total: money(o.totalPriceSet), refunded: money(o.totalRefundedSet)
  };
}

async function event(db, orderId, kind, detail = {}, externalId = null) {
  const rows = await db.query(
    `INSERT INTO order_events (order_id, kind, detail, external_id) VALUES ($1, $2, $3::jsonb, $4)
     ON CONFLICT (external_id) DO NOTHING RETURNING id`, [orderId, kind, JSON.stringify(detail), externalId]);
  return rows.length > 0;
}

async function supplierOrdersFor(db, orderId) {
  return db.query("SELECT * FROM supplier_orders WHERE order_id = $1 ORDER BY attempt DESC, id DESC", [orderId]);
}

async function saveShopifyOrder({ env, fetchImpl, db, repo, node, catalog }) {
  const personalizations = await heldPersonalizations(db, node.id);
  const { lines, issues } = classifyLines(node, catalog, personalizations);
  const totals = shopifyTotals(node);
  const existing = (await db.query("SELECT id FROM orders WHERE shopify_order_gid = $1", [node.id]))[0];
  const supplierOrders = existing ? await supplierOrdersFor(db, existing.id) : [];
  const { rows: costs, settings: pricingSettings } = await costRows(env, fetchImpl, repo, [...new Set(lines.map((l) => l.customizedId).filter(Boolean))]);
  const estimate = estimateOrder({ totals }, lines, costs, pricingSettings, activeSupplierOrder(supplierOrders));
  if (estimate.unknown.length) issues.push({ level: "warn", route: "costs", message: `Missing costs: ${estimate.unknown.join(", ")}. Profit is incomplete.` });
  const params = [node.id, node.legacyResourceId || numericTail(node.id), node.name, node.createdAt, node.displayFinancialStatus, node.displayFulfillmentStatus, node.cancelledAt || null,
    Boolean(node.test), node.currencyCode || "USD", JSON.stringify(totals), node.shippingLine?.title || null, JSON.stringify(lines), JSON.stringify(estimate), JSON.stringify(issues)];
  const row = (await db.query(
    `INSERT INTO orders (shopify_order_gid, legacy_id, name, placed_at, financial_status, fulfillment_status, cancelled_at, test, currency, totals, shipping_title, lines, estimate, issues)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12::jsonb, $13::jsonb, $14::jsonb)
     ON CONFLICT (shopify_order_gid) DO UPDATE SET name = EXCLUDED.name, financial_status = EXCLUDED.financial_status, fulfillment_status = EXCLUDED.fulfillment_status,
       cancelled_at = EXCLUDED.cancelled_at, test = EXCLUDED.test, currency = EXCLUDED.currency, totals = EXCLUDED.totals, shipping_title = EXCLUDED.shipping_title,
       lines = EXCLUDED.lines, estimate = EXCLUDED.estimate, issues = EXCLUDED.issues, synced_at = now(), updated_at = now()
     RETURNING id, (xmax = 0) AS inserted`, params))[0];
  if (row.inserted) await event(db, row.id, "imported", { name: node.name });
  return { id: row.id, inserted: row.inserted };
}

// ---------- Shopify order sync ----------
async function syncShopifyOrders({ env, fetchImpl, db, repo, sinceDays, maxPages = 10 }) {
  const s = await settings(repo);
  const days = Math.max(1, Math.min(365, Number(sinceDays || s.syncDays) || 60));
  const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const catalog = await variantCatalog(db);
  const report = { checked: 0, imported: 0, updated: 0, since };
  let after = null;
  for (let page = 0; page < maxPages; page += 1) {
    const data = await shopify.graphql(env, fetchImpl, ORDERS_QUERY, { q: `created_at:>=${since}`, after }).catch((error) => { throw scopeError(error, "read_orders"); });
    for (const node of data.orders.nodes) {
      const saved = await saveShopifyOrder({ env, fetchImpl, db, repo, node, catalog });
      report.checked += 1;
      if (saved.inserted) report.imported += 1; else report.updated += 1;
    }
    if (!data.orders.pageInfo.hasNextPage) break;
    after = data.orders.pageInfo.endCursor;
  }
  await repo.setSetting("orders_last_sync", { at: new Date().toISOString(), ...report });
  return report;
}

async function refreshShopifyOrder({ env, fetchImpl, db, repo, order }) {
  const data = await shopify.graphql(env, fetchImpl, ORDER_QUERY, { id: order.shopify_order_gid });
  if (!data.order) throw fail(404, "Shopify no longer has this order.");
  await saveShopifyOrder({ env, fetchImpl, db, repo, node: data.order, catalog: await variantCatalog(db) });
  return getOrderRow(db, order.id);
}

function scopeError(error, scope) {
  if (/access denied|not approved|protected customer|scope/i.test(error.message)) return fail(403, `Shopify refused: the Studio app needs ${scope}. ${error.message}`);
  return error;
}

// ---------- reading ----------
async function getOrderRow(db, id) {
  const row = (await db.query("SELECT * FROM orders WHERE id = $1", [id]))[0];
  if (!row) throw fail(404, "Order not found.");
  return row;
}

function present(order, supplierOrders = [], events = null) {
  const so = activeSupplierOrder(supplierOrders);
  const lines = order.lines || [];
  const byRoute = (route) => lines.filter((l) => l.route === route && l.quantity > 0);
  return {
    id: order.id, gid: order.shopify_order_gid, legacyId: order.legacy_id, name: order.name, placedAt: order.placed_at, test: order.test, currency: order.currency,
    financialStatus: order.financial_status, fulfillmentStatus: order.fulfillment_status, cancelledAt: order.cancelled_at,
    shippingTitle: order.shipping_title, totals: order.totals, estimate: order.estimate, issues: order.issues || [],
    hold: order.hold, holdReason: order.hold_reason, notes: order.notes, syncedAt: order.synced_at,
    status: displayStatus(order, supplierOrders),
    routes: Object.fromEntries(["yoycol", "in_house", "local_delivery", "wholesale", "other", "unmapped"].map((r) => [r, byRoute(r).reduce((n, l) => n + l.quantity, 0)]).filter(([, n]) => n > 0)),
    lines,
    yoycol: so ? presentSupplierOrder(so) : null,
    history: supplierOrders.filter((s) => s !== so).map(presentSupplierOrder),
    canSubmit: Boolean(byRoute("yoycol").length) && !so && !order.hold && !order.cancelled_at && PAID.has(order.financial_status) && !(order.issues || []).some((i) => i.level === "block" && ["yoycol", "unmapped"].includes(i.route)),
    ...(events ? { events } : {})
  };
}

function presentSupplierOrder(s) {
  return {
    id: s.id, status: s.status, storeOrderSn: s.store_order_sn, attempt: s.attempt, yoycolOrderNo: s.external_no, yoycolOrderId: s.external_id,
    statusLabel: s.status_label, canPay: s.can_pay, amounts: s.amounts, items: s.items, error: s.error,
    packages: Object.values(s.packages || {}).map((p) => ({ number: p.number, company: p.company, url: p.url, deliveryStatus: p.deliveryStatus, shopifyFulfilled: Boolean(p.shopifyFulfillmentId), lines: p.items?.length || null })),
    approvedAt: s.approved_at, approvedNote: s.approved_note, submittedAt: s.submitted_at, lastSyncedAt: s.last_synced_at
  };
}

async function listOrders(db, { status = "", limit = 100 } = {}) {
  const orders = await db.query("SELECT * FROM orders ORDER BY placed_at DESC NULLS LAST LIMIT $1", [Math.min(500, Number(limit) || 100)]);
  const so = orders.length ? await db.query("SELECT * FROM supplier_orders WHERE order_id = ANY($1::uuid[]) ORDER BY attempt DESC, id DESC", [orders.map((o) => o.id)]) : [];
  const bySo = new Map();
  for (const s of so) (bySo.get(s.order_id) || bySo.set(s.order_id, []).get(s.order_id)).push(s);
  const all = orders.map((o) => present(o, bySo.get(o.id) || []));
  const counts = {};
  for (const o of all) counts[o.status.key] = (counts[o.status.key] || 0) + 1;
  return { orders: status ? all.filter((o) => o.status.key === status) : all, counts, report: salesReport(all) };
}

// Sales and profit count only real orders: Shopify test orders (test-mode payments) and cancelled orders are left out.
function salesReport(orders) {
  const counted = orders.filter((o) => !o.test && !o.cancelledAt);
  const sum = (key) => round2(counted.reduce((total, o) => total + (Number(o.estimate?.[key]) || 0), 0));
  return {
    orders: counted.length, revenue: sum("revenue"), costs: round2(sum("supplierCost") + sum("fees")), profit: sum("profit"),
    excludedTest: orders.filter((o) => o.test).length, excludedCancelled: orders.filter((o) => !o.test && o.cancelledAt).length
  };
}

async function orderDetail(db, id) {
  const order = await getOrderRow(db, id);
  const events = await db.query("SELECT kind, detail, created_at FROM order_events WHERE order_id = $1 ORDER BY created_at DESC, id DESC LIMIT 100", [id]);
  return present(order, await supplierOrdersFor(db, id), events.map((e) => ({ kind: e.kind, detail: e.detail, at: e.created_at })));
}

// ---------- Yoycol submission ----------
function yoycolOrders(env, fetchImpl) {
  const credentials = readCredentials(env);
  if (!credentials) throw fail(503, "Yoycol API keys are not configured.");
  return createYoycolOrderClient({ ...credentials, fetchImpl });
}

async function shippingLevel(repo, client) {
  const s = await settings(repo);
  const levels = await client.listShippingLevels();
  const wanted = (levels || []).find((l) => (s.shippingLevelCode && l.code === s.shippingLevelCode) || (!s.shippingLevelCode && l.enName === s.shippingLevelName));
  if (!wanted) throw fail(409, `Yoycol has no "${s.shippingLevelCode || s.shippingLevelName}" shipping level. Choose one under Orders → Settings.`);
  return { code: wanted.code, name: wanted.enName };
}

async function shippingAddress(env, fetchImpl, orderGid) {
  let data;
  try {
    data = await shopify.graphql(env, fetchImpl, ADDRESS_QUERY, { id: orderGid });
  } catch (error) {
    if (/access denied|not approved|protected customer|shippingAddress/i.test(error.message)) {
      throw fail(403, "Shopify won't share this order's shipping address with the Studio app yet. In the Shopify Dev Dashboard, open the Iconic Studio app → API access → Protected customer data, request access to Name, Address and Phone, then release a new app version and accept it in the store. Nothing was sent to Yoycol.");
    }
    throw error;
  }
  const a = data.order?.shippingAddress;
  if (!a) throw fail(409, "This order has no shipping address in Shopify, so it can't be sent to Yoycol.");
  const missing = [["address1", "street address"], ["city", "city"], ["zip", "ZIP code"], ["countryCodeV2", "country"]].filter(([k]) => !String(a[k] || "").trim()).map(([, label]) => label);
  if (!String(a.firstName || a.lastName || a.company || "").trim()) missing.push("recipient name");
  if (missing.length) throw fail(409, `The Shopify shipping address is missing: ${missing.join(", ")}. Fix it in Shopify, then try again.`);
  return {
    firstName: String(a.firstName || a.lastName || a.company).trim(), lastName: a.firstName ? String(a.lastName || "").trim() : "",
    company: a.company || undefined, phone: a.phone || undefined, country: a.countryCodeV2, province: a.provinceCode || a.province || "", city: a.city,
    address1: a.address1, address2: a.address2 || undefined, zip: a.zip
  };
}

function storeOrderSn(order, attempt) {
  const base = `IDS-${String(order.name).replace(/^#/, "").replace(/[^A-Za-z0-9-]/g, "")}`;
  return attempt > 1 ? `${base}-${attempt}` : base;
}

function yoycolItems(order) {
  return (order.lines || []).filter((l) => l.route === "yoycol" && l.quantity > 0).map((l) => ({
    source: "productTemplate", designCode: l.designCode, skuCode: l.supplierSku, externalSkuCode: l.sku || undefined,
    thirdItemId: numericTail(l.id), productId: l.productId ? String(l.productId) : undefined, variantId: l.variantId ? String(l.variantId) : undefined,
    title: l.name, quantity: l.quantity, salesPrice: l.unitPrice, realPrice: l.quantity ? round2(l.lineTotal / l.quantity) : l.unitPrice
  }));
}

// Yoycol's orderRealAmount is the goods only: the live test order IDS-1001 returned orderRealAmount 2.39 and
// shippingFee 11.41 while Yoycol's Orders page asked $13.80. What you pay Yoycol is goods + shipping + tax.
function amountsFrom(summary) {
  if (!summary) return {};
  const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  const goods = num(summary.orderRealAmount), shipping = num(summary.shippingFee), taxes = num(summary.taxes);
  const total = goods === null ? null : round2(goods + (shipping || 0) + (taxes || 0));
  return { total, goods, shipping, taxes, currency: summary.currency || "USD" };
}

async function claimSubmission(db, order, note) {
  const previous = await supplierOrdersFor(db, order.id);
  if (activeSupplierOrder(previous)) throw fail(409, "This order has already been sent to Yoycol. It can't be sent twice.");
  const latest = previous[0];
  // A Yoycol rejection created nothing there, so its order number can be reused. After a cancellation it can't.
  if (latest?.status === "failed") {
    const claimed = await db.query(`UPDATE supplier_orders SET status = 'submitting', error = NULL, approved_note = $2, approved_at = now(), updated_at = now()
      WHERE id = $1 AND status = 'failed' AND NOT EXISTS (SELECT 1 FROM supplier_orders o WHERE o.order_id = $3 AND o.supplier_id = 'yoycol' AND o.status NOT IN ('failed', 'cancelled')) RETURNING *`, [latest.id, note, order.id]).catch(() => []);
    if (!claimed.length) throw fail(409, "This order is already being sent to Yoycol.");
    return claimed[0];
  }
  const attempt = (latest?.attempt || 0) + 1;
  try {
    return (await db.query(`INSERT INTO supplier_orders (order_id, supplier_id, store_order_sn, attempt, status, approved_note, approved_at)
      VALUES ($1, 'yoycol', $2, $3, 'submitting', $4, now()) RETURNING *`, [order.id, storeOrderSn(order, attempt), attempt, note]))[0];
  } catch (error) {
    if (/duplicate key|unique/i.test(error.message)) throw fail(409, "This order has already been sent to Yoycol (or is being sent right now). It can't be sent twice.");
    throw error;
  }
}

async function submitToYoycol({ env, fetchImpl, db, repo, orderId, note = null }) {
  let order = await getOrderRow(db, orderId);
  // Re-read the order from Shopify first, so a cancellation, refund or edit since the last sync is caught.
  order = await refreshShopifyOrder({ env, fetchImpl, db, repo, order });
  const view = present(order, await supplierOrdersFor(db, order.id));
  if (order.cancelled_at) throw fail(409, "This order was cancelled in Shopify.");
  if (!PAID.has(order.financial_status)) throw fail(409, "This order isn't paid yet.");
  if (order.hold) throw fail(409, "This order is on hold. Release the hold first.");
  if (view.yoycol) throw fail(409, "This order has already been sent to Yoycol. It can't be sent twice.");
  const blocking = (order.issues || []).filter((i) => i.level === "block" && ["yoycol", "unmapped"].includes(i.route));
  if (blocking.length) throw fail(409, `Resolve these first: ${blocking.map((i) => i.message).join(" ")}`);
  const items = yoycolItems(order);
  if (!items.length) throw fail(409, "This order has no Yoycol items.");

  const client = yoycolOrders(env, fetchImpl);
  const level = await shippingLevel(repo, client);
  const address = await shippingAddress(env, fetchImpl, order.shopify_order_gid); // throws before anything is claimed
  const claim = await claimSubmission(db, order, note);
  const body = {
    storeOrderSn: claim.store_order_sn, thirdCreatedAt: order.placed_at ? new Date(order.placed_at).toISOString() : undefined,
    shippingLevelCode: level.code, autoSwitchShippingLevel: false, currency: order.currency || "USD", address, items
  };
  await event(db, order.id, "approved", { storeOrderSn: claim.store_order_sn, items: items.length, shippingLevel: level.name, note });
  await repo.logApproval("order", order.name, "submit_to_yoycol", "approved", note, { storeOrderSn: claim.store_order_sn, items: items.map((i) => ({ sku: i.skuCode, design: i.designCode, quantity: i.quantity })) });
  const storedItems = items.map(({ title, skuCode, designCode, quantity, thirdItemId }) => ({ title, skuCode, designCode, quantity, lineItemId: `gid://shopify/LineItem/${thirdItemId}` }));
  let summary;
  try {
    summary = await client.createOrder(body);
  } catch (error) {
    const definite = error instanceof YoycolError && error.code && error.code !== "321002" && error.code !== "321006";
    if (definite) {
      await db.query("UPDATE supplier_orders SET status = 'failed', error = $2, items = $3::jsonb, updated_at = now() WHERE id = $1", [claim.id, error.message, JSON.stringify(storedItems)]);
      await event(db, order.id, "yoycol_rejected", { storeOrderSn: claim.store_order_sn, code: error.code, message: error.message });
      throw fail(400, `Yoycol didn't accept the order: ${error.message}`, { yoycolCode: error.code });
    }
    // Unclear (network, timeout, "already exists"): never treat as failed. Look for it in Yoycol instead.
    await db.query("UPDATE supplier_orders SET status = 'unknown', error = $2, items = $3::jsonb, submitted_at = now(), updated_at = now() WHERE id = $1",
      [claim.id, error.code === "321002" ? `Yoycol already has order ${claim.store_order_sn}.` : "Couldn't confirm whether Yoycol received the order.", JSON.stringify(storedItems)]);
    await event(db, order.id, "yoycol_unclear", { storeOrderSn: claim.store_order_sn, code: error.code || null });
    const found = await reconcileUnknown({ env, fetchImpl, db, supplierOrder: { ...claim, status: "unknown" } }).catch(() => null);
    if (found) return orderDetail(db, order.id);
    throw fail(502, `Couldn't confirm whether Yoycol received ${claim.store_order_sn}. It won't be sent again. Use "Check Yoycol" on this order to link it once it appears.`);
  }
  const status = mapYoycolStatus(summary, "unpaid");
  await db.query(`UPDATE supplier_orders SET status = $2, external_id = $3, external_no = $4, status_code = $5, status_label = $6, can_pay = $7, amounts = $8::jsonb,
    items = $9::jsonb, error = NULL, submitted_at = now(), last_synced_at = now(), updated_at = now() WHERE id = $1`,
  [claim.id, status, String(summary.orderId ?? ""), summary.orderNo || null, summary.orderStatus ?? null, summary.statusLabel || null, summary.canPay ?? null, JSON.stringify(amountsFrom(summary)), JSON.stringify(storedItems)]);
  await event(db, order.id, "sent_to_yoycol", { storeOrderSn: claim.store_order_sn, yoycolOrderNo: summary.orderNo || null, status: summary.statusLabel || status, total: amountsFrom(summary).total });
  await reestimate({ env, fetchImpl, db, repo, orderId: order.id });
  return orderDetail(db, order.id);
}

async function reestimate({ env, fetchImpl, db, repo, orderId }) {
  const order = await getOrderRow(db, orderId);
  const supplierOrders = await supplierOrdersFor(db, orderId);
  const { rows, settings: s } = await costRows(env, fetchImpl, repo, [...new Set((order.lines || []).map((l) => l.customizedId).filter(Boolean))]);
  const estimate = estimateOrder(order, order.lines || [], rows, s, activeSupplierOrder(supplierOrders));
  await db.query("UPDATE orders SET estimate = $2::jsonb, updated_at = now() WHERE id = $1", [orderId, JSON.stringify(estimate)]);
}

// Finds a submission with an unclear result in Yoycol's order list (by our store order number) and links it.
async function reconcileUnknown({ env, fetchImpl, db, supplierOrder, pages = 5 }) {
  const client = yoycolOrders(env, fetchImpl);
  for (let page = 1; page <= pages; page += 1) {
    const result = await client.listOrders({ page, size: 50 });
    const match = (result?.records || []).find((r) => r.storeOrderSn === supplierOrder.store_order_sn);
    if (match) {
      const status = mapYoycolStatus(match, "unpaid");
      await db.query(`UPDATE supplier_orders SET status = $2, external_id = $3, external_no = $4, status_code = $5, status_label = $6, can_pay = $7, amounts = $8::jsonb, error = NULL,
        last_synced_at = now(), updated_at = now() WHERE id = $1`,
      [supplierOrder.id, status, String(match.orderId ?? ""), match.orderNo || null, match.orderStatus ?? null, match.statusLabel || null, match.canPay ?? null, JSON.stringify(amountsFrom(match))]);
      await event(db, supplierOrder.order_id, "yoycol_linked", { storeOrderSn: supplierOrder.store_order_sn, yoycolOrderNo: match.orderNo || null });
      return true;
    }
    if (!result?.records?.length || page >= Number(result.total || 1)) break;
  }
  return false;
}

// After checking yoycol.com yourself: confirm an unclear submission never arrived, so the order can be approved again
// (with a new order number, so Yoycol can never hold two copies under one number).
async function markNotReceived({ db, orderId, note }) {
  const so = (await db.query("SELECT * FROM supplier_orders WHERE order_id = $1 AND status = 'unknown' ORDER BY id DESC LIMIT 1", [orderId]))[0];
  if (!so) throw fail(409, "Only a submission with an unclear result can be marked as not received.");
  await db.query("UPDATE supplier_orders SET status = 'cancelled', error = $2, updated_at = now() WHERE id = $1", [so.id, `Marked not received in Yoycol: ${note || "checked by you"}`]);
  await event(db, orderId, "marked_not_received", { storeOrderSn: so.store_order_sn, note });
  return orderDetail(db, orderId);
}

// Cancels an UNPAID Yoycol order (free; Yoycol refuses paid ones).
async function cancelYoycol({ env, fetchImpl, db, repo, orderId, note }) {
  const so = activeSupplierOrder(await supplierOrdersFor(db, orderId));
  if (!so || !so.external_id) throw fail(409, "There's no Yoycol order to cancel.");
  if (!["unpaid", "need_approval"].includes(so.status)) throw fail(409, "Only unpaid Yoycol orders can be cancelled here. Paid orders are cancelled on yoycol.com before production starts.");
  const client = yoycolOrders(env, fetchImpl);
  await client.cancelOrder(so.external_id);
  await db.query("UPDATE supplier_orders SET status = 'cancelled', status_label = 'Cancelled', updated_at = now() WHERE id = $1", [so.id]);
  await event(db, orderId, "yoycol_cancelled", { storeOrderSn: so.store_order_sn, note });
  await reestimate({ env, fetchImpl, db, repo, orderId });
  return orderDetail(db, orderId);
}

// ---------- status and tracking ----------
async function refreshSupplierOrder({ env, fetchImpl, db, repo, supplierOrder }) {
  if (supplierOrder.status === "unknown" || (supplierOrder.status === "submitting" && Date.now() - new Date(supplierOrder.updated_at).getTime() > 120000)) {
    if (supplierOrder.status === "submitting") await db.query("UPDATE supplier_orders SET status = 'unknown', updated_at = now() WHERE id = $1 AND status = 'submitting'", [supplierOrder.id]);
    await reconcileUnknown({ env, fetchImpl, db, supplierOrder });
    supplierOrder = (await db.query("SELECT * FROM supplier_orders WHERE id = $1", [supplierOrder.id]))[0];
    if (!supplierOrder.external_id) return supplierOrder;
  }
  if (!supplierOrder.external_id) return supplierOrder;
  const client = yoycolOrders(env, fetchImpl);
  const detail = await client.getOrder(supplierOrder.external_id);
  const summary = detail?.order || detail;
  const status = mapYoycolStatus(summary, supplierOrder.status);
  await db.query(`UPDATE supplier_orders SET status = $2, status_code = $3, status_label = $4, can_pay = $5, amounts = $6::jsonb, last_synced_at = now(), updated_at = now() WHERE id = $1`,
    [supplierOrder.id, status, summary?.orderStatus ?? null, summary?.statusLabel || null, summary?.canPay ?? null, JSON.stringify(amountsFrom(summary))]);
  if (status !== supplierOrder.status) await event(db, supplierOrder.order_id, "yoycol_status", { from: supplierOrder.status, to: status, label: summary?.statusLabel || null });
  if (["shipped", "delivered", "completed"].includes(status)) {
    const tracking = await client.getTracking(supplierOrder.external_id).catch(() => null);
    const number = tracking?.tailTrackCode || tracking?.waybillCode;
    if (number) {
      const packages = { ...(supplierOrder.packages || {}) };
      const known = Object.values(packages).some((p) => p.number === number);
      // The tracking endpoint describes the main parcel; webhook packages (with exact items) take priority.
      if (!known && !Object.keys(packages).length) {
        packages[`poll-${number}`] = { number, company: tracking.lpName || tracking.carrier || null, url: `https://t.17track.net/en#nums=${encodeURIComponent(number)}`, deliveryStatus: tracking.deliveryStatus ?? null, items: null, dataVersion: 0 };
        await db.query("UPDATE supplier_orders SET packages = $2::jsonb, updated_at = now() WHERE id = $1", [supplierOrder.id, JSON.stringify(packages)]);
      }
    }
  }
  return (await db.query("SELECT * FROM supplier_orders WHERE id = $1", [supplierOrder.id]))[0];
}

async function fulfillmentOrders(env, fetchImpl, orderGid) {
  const data = await shopify.graphql(env, fetchImpl, FULFILLMENT_ORDERS_QUERY, { id: orderGid }).catch((error) => { throw scopeError(error, "read_merchant_managed_fulfillment_orders"); });
  return { cancelled: Boolean(data.order?.cancelledAt), nodes: data.order?.fulfillmentOrders?.nodes || [] };
}

// Builds Shopify's fulfillment input for the wanted quantities of given order lines (only what is still open).
function fulfillmentInput(foNodes, wanted) {
  const left = new Map(wanted.map((w) => [w.lineItemId, w.quantity]));
  const groups = [];
  for (const fo of foNodes.filter((f) => OPEN_FULFILLMENT.has(f.status))) {
    const items = [];
    for (const li of fo.lineItems?.nodes || []) {
      const want = left.get(li.lineItem?.id) || 0;
      const qty = Math.min(want, li.remainingQuantity || 0);
      if (qty > 0) { items.push({ id: li.id, quantity: qty }); left.set(li.lineItem.id, want - qty); }
    }
    if (items.length) groups.push({ fulfillmentOrderId: fo.id, fulfillmentOrderLineItems: items });
  }
  return groups;
}

async function createFulfillment(env, fetchImpl, groups, tracking, notifyCustomer) {
  const fulfillment = { lineItemsByFulfillmentOrder: groups, notifyCustomer: Boolean(notifyCustomer), ...(tracking?.number ? { trackingInfo: { number: tracking.number, ...(tracking.company ? { company: tracking.company } : {}), ...(tracking.url ? { url: tracking.url } : {}) } } : {}) };
  const data = await shopify.graphql(env, fetchImpl, FULFILL_MUTATION, { fulfillment }).catch((error) => { throw scopeError(error, "write_merchant_managed_fulfillment_orders"); });
  const out = data.fulfillmentCreate;
  if (out.userErrors?.length) throw fail(400, `Shopify: ${out.userErrors.map((e) => e.message).join("; ")}`);
  return out.fulfillment;
}

// Pushes Yoycol parcels to Shopify: one fulfillment per parcel (with its tracking), the customer is emailed by Shopify.
// Safe to repeat: parcels already pushed are skipped, and only quantities Shopify still has open are fulfilled.
async function pushYoycolFulfillments({ env, fetchImpl, db, orderId }) {
  const order = await getOrderRow(db, orderId);
  const so = activeSupplierOrder(await supplierOrdersFor(db, orderId));
  if (!so || !Object.keys(so.packages || {}).length) return { pushed: 0 };
  const packages = { ...so.packages };
  let pushed = 0;
  let fos = null;
  const yoycolLines = (order.lines || []).filter((l) => l.route === "yoycol" && l.quantity > 0);
  for (const [key, pkg] of Object.entries(packages)) {
    if (!pkg.number) continue;
    const tracking = { number: pkg.number, company: pkg.company || undefined, url: pkg.url || undefined };
    if (pkg.shopifyFulfillmentId && pkg.shopifyFulfillmentId !== "none" && pkg.pushedNumber !== pkg.number) {
      const data = await shopify.graphql(env, fetchImpl, TRACKING_UPDATE_MUTATION, { fulfillmentId: pkg.shopifyFulfillmentId, trackingInfoInput: tracking, notifyCustomer: true });
      const errors = data.fulfillmentTrackingInfoUpdate?.userErrors || [];
      if (errors.length) throw fail(400, `Shopify: ${errors.map((e) => e.message).join("; ")}`);
      packages[key] = { ...pkg, pushedNumber: pkg.number };
      await event(db, orderId, "tracking_updated", { number: pkg.number });
      pushed += 1;
      continue;
    }
    if (pkg.shopifyFulfillmentId) continue;
    fos ||= await fulfillmentOrders(env, fetchImpl, order.shopify_order_gid);
    if (fos.cancelled) break;
    const wanted = pkg.items?.length
      ? pkg.items.map((i) => ({ lineItemId: i.storeLineItemId ? `gid://shopify/LineItem/${numericTail(i.storeLineItemId)}` : null, quantity: i.quantity })).filter((w) => w.lineItemId)
      : yoycolLines.map((l) => ({ lineItemId: l.id, quantity: l.quantity }));
    const groups = fulfillmentInput(fos.nodes, wanted);
    if (!groups.length) { packages[key] = { ...pkg, shopifyFulfillmentId: "none", pushedNumber: pkg.number }; continue; }
    const fulfillment = await createFulfillment(env, fetchImpl, groups, tracking, true);
    packages[key] = { ...pkg, shopifyFulfillmentId: fulfillment.id, pushedNumber: pkg.number };
    fos = null; // quantities changed
    await event(db, orderId, "shopify_fulfilled", { source: "yoycol", number: pkg.number, company: pkg.company || null, fulfillment: fulfillment.id });
    pushed += 1;
  }
  await db.query("UPDATE supplier_orders SET packages = $2::jsonb, updated_at = now() WHERE id = $1", [so.id, JSON.stringify(packages)]);
  return { pushed };
}

// In-house, local-delivery, wholesale and other items: you ship them, then record it here (tracking optional).
async function fulfillManual({ env, fetchImpl, db, repo, orderId, lines, tracking, notifyCustomer = true }) {
  const order = await getOrderRow(db, orderId);
  if (order.cancelled_at) throw fail(409, "This order was cancelled in Shopify.");
  const known = new Map((order.lines || []).map((l) => [l.id, l]));
  const wanted = [];
  for (const item of Array.isArray(lines) ? lines.slice(0, 100) : []) {
    const line = known.get(String(item.lineItemId));
    if (!line) throw fail(400, "Choose items from this order.");
    if (line.route === "yoycol") throw fail(400, `${line.name} is fulfilled by Yoycol: its tracking is added automatically when Yoycol ships it.`);
    const quantity = Math.max(1, Math.min(line.quantity, Number(item.quantity) || line.quantity));
    wanted.push({ lineItemId: line.id, quantity });
  }
  if (!wanted.length) throw fail(400, "Choose at least one item to mark as fulfilled.");
  const clean = tracking && String(tracking.number || "").trim() ? {
    number: String(tracking.number).trim().slice(0, 80), company: String(tracking.company || "").trim().slice(0, 80) || undefined,
    url: /^https:\/\/[^\s]{4,500}$/.test(String(tracking.url || "").trim()) ? String(tracking.url).trim() : undefined
  } : null;
  const fos = await fulfillmentOrders(env, fetchImpl, order.shopify_order_gid);
  const groups = fulfillmentInput(fos.nodes, wanted);
  if (!groups.length) throw fail(409, "Shopify shows these items as already fulfilled.");
  const fulfillment = await createFulfillment(env, fetchImpl, groups, clean, notifyCustomer);
  await event(db, orderId, "shopify_fulfilled", { source: "manual", items: wanted.length, number: clean?.number || null, fulfillment: fulfillment.id });
  await refreshShopifyOrder({ env, fetchImpl, db, repo, order });
  return orderDetail(db, orderId);
}

// ---------- full sync ----------
async function syncAll({ env, fetchImpl, db, repo, sinceDays }) {
  const report = { shopify: null, yoycol: { checked: 0, errors: [] }, fulfillments: { pushed: 0, errors: [] } };
  report.shopify = await syncShopifyOrders({ env, fetchImpl, db, repo, sinceDays });
  const active = await db.query(`SELECT so.* FROM supplier_orders so JOIN orders o ON o.id = so.order_id
    WHERE so.status = ANY($1::text[]) AND (o.fulfillment_status IS DISTINCT FROM 'FULFILLED' OR so.status IN ('unknown', 'submitting')) ORDER BY so.id`, [ACTIVE]);
  if (active.length && readCredentials(env)) {
    for (const so of active) {
      try { await refreshSupplierOrder({ env, fetchImpl, db, repo, supplierOrder: so }); report.yoycol.checked += 1; }
      catch (error) { report.yoycol.errors.push(`${so.store_order_sn}: ${error.message}`); }
      try { report.fulfillments.pushed += (await pushYoycolFulfillments({ env, fetchImpl, db, orderId: so.order_id })).pushed; }
      catch (error) { report.fulfillments.errors.push(`${so.store_order_sn}: ${error.message}`); }
      try { await reestimate({ env, fetchImpl, db, repo, orderId: so.order_id }); } catch { /* estimate refresh is best-effort */ }
    }
  }
  return report;
}

// ---------- Yoycol webhook diagnostics ----------
// A short, privacy-safe record of every delivery to the webhook, so a rejected message can be explained. It keeps
// only the outcome and reason, whether each signature header is present and well-formed, the clock difference, the
// body size and Yoycol's event type. Never the body, header values, order numbers, addresses, IPs or credentials.
const WEBHOOK_LOG = "yoycol_webhook_log";
const WEBHOOK_LOG_SIZE = 25;

function webhookShape({ rawBody, headers = {}, method = "POST", nowMs = Date.now() }) {
  const get = (name) => String(headers[name] ?? "");
  const ts = get("x-yoycol-webhook-timestamp");
  const sig = get("x-yoycol-webhook-signature");
  let eventType = null;
  try {
    const type = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody || "")).eventType;
    if (/^[a-z_]{1,40}$/.test(String(type))) eventType = String(type);
  } catch { /* not JSON: reported by the handler */ }
  return {
    method: /^[A-Z]{3,7}$/.test(method) ? method : "?",
    bytes: rawBody ? rawBody.length : 0,
    eventType,
    contentType: (/^[a-z]+\/[a-z0-9.+-]+/i.exec(get("content-type")) || [null])[0],
    timestampHeader: !ts ? "missing" : /^\d{9,11}$/.test(ts) ? "ok" : "malformed",
    signatureHeader: !sig ? "missing" : /^sha256=[0-9a-f]{64}$/.test(sig) ? "ok" : "malformed",
    accessKeyHeader: Boolean(get("x-api-access-key")),
    clockSkewSeconds: /^\d{9,11}$/.test(ts) ? Math.round(nowMs / 1000 - Number(ts)) : null
  };
}

async function noteWebhook(db, outcome, reason, shape) {
  const entry = { at: new Date().toISOString(), outcome, reason, ...shape };
  if (outcome !== "accepted") console.warn(`Yoycol webhook ${outcome}: ${reason} ${JSON.stringify(shape)}`);
  try {
    const { createRepo } = require("./repo");
    const repo = createRepo(db);
    const log = (await repo.getSetting(WEBHOOK_LOG, [])) || [];
    await repo.setSetting(WEBHOOK_LOG, [entry, ...(Array.isArray(log) ? log : [])].slice(0, WEBHOOK_LOG_SIZE));
  } catch { /* diagnostics never block a delivery */ }
  return entry;
}

async function webhookLog(repo) {
  const log = await repo.getSetting(WEBHOOK_LOG, []);
  return Array.isArray(log) ? log : [];
}

// ---------- Yoycol webhook ----------
// Verified, de-duplicated by eventId, stored, then applied. Returns quickly; anything not finished is completed by the next sync.
async function handleWebhook({ env, fetchImpl, db, rawBody, headers, budgetMs = 3500 }) {
  const shape = webhookShape({ rawBody, headers });
  const credentials = readCredentials(env);
  if (!credentials) { await noteWebhook(db, "rejected", "Yoycol API keys aren't configured on the server", shape); return { status: 503, body: { ok: false } }; }
  const check = verifyWebhook({ rawBody, headers, secretKey: credentials.secretKey, accessKey: credentials.accessKey });
  if (!check.ok) { await noteWebhook(db, "rejected", check.reason, shape); return { status: 401, body: { ok: false, error: "invalid signature" } }; }
  let message;
  try { message = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : rawBody); } catch { await noteWebhook(db, "rejected", "body isn't valid JSON", shape); return { status: 400, body: { ok: false } }; }
  const data = message?.data || {};
  if (!message?.eventId || !message?.eventType) { await noteWebhook(db, "rejected", "missing eventId or eventType", shape); return { status: 400, body: { ok: false } }; }
  const so = (await db.query("SELECT * FROM supplier_orders WHERE (external_no = $1 AND $1 IS NOT NULL) OR (store_order_sn = $2 AND $2 IS NOT NULL) ORDER BY id DESC LIMIT 1",
    [data.orderNo ? String(data.orderNo) : null, data.storeOrderSn ? String(data.storeOrderSn) : null]))[0];
  const fresh = await event(db, so?.order_id || null, `yoycol_webhook:${message.eventType}`, {
    eventType: message.eventType, orderNo: data.orderNo || null, logisticsId: data.logisticsId || null, dataVersion: message.dataVersion ?? null,
    deliveryStatus: data.deliveryStatus ?? null, tracking: data.tailWaybillCode || null, cancelScope: data.cancelScope || null
  }, `yoycol:${String(message.eventId).slice(0, 100)}`);
  await noteWebhook(db, "accepted", !fresh ? "duplicate delivery (already recorded)" : so ? "matched a Studio order" : "no matching Studio order", shape);
  if (!fresh || !so) return { status: 200, body: { ok: true, duplicate: !fresh, matched: Boolean(so) } };

  if (/^shipment_/.test(message.eventType) && data.logisticsId) {
    const packages = { ...(so.packages || {}) };
    const key = String(data.logisticsId);
    const prior = packages[key];
    if (!prior || Number(message.dataVersion || 0) >= Number(prior.dataVersion || 0)) {
      // A parcel found by polling is replaced by the webhook's exact parcel (same tracking number keeps its Shopify fulfillment).
      const polled = Object.entries(packages).find(([k, p]) => k.startsWith("poll-") && p.number === data.tailWaybillCode);
      if (polled) delete packages[polled[0]];
      packages[key] = {
        ...(polled?.[1] || {}), ...(prior || {}), number: data.tailWaybillCode || prior?.number || null, company: data.lpName || data.carrier || prior?.company || null,
        url: data.trackingUrl || prior?.url || null, deliveryStatus: Math.max(Number(data.deliveryStatus || 0), Number(prior?.deliveryStatus || 0)) || null,
        dataVersion: Number(message.dataVersion || 0), items: (data.items || []).map((i) => ({ storeLineItemId: i.storeLineItemId ?? null, sku: i.sku, quantity: Number(i.quantity) || 0 }))
      };
      const next = Number(data.deliveryStatus) === 6 ? "delivered" : "shipped";
      const status = STAGE.indexOf(next) > STAGE.indexOf(so.status) ? next : so.status;
      await db.query("UPDATE supplier_orders SET packages = $2::jsonb, status = $3, updated_at = now() WHERE id = $1", [so.id, JSON.stringify(packages), status]);
    }
  } else if (message.eventType === "order_canceled") {
    if (data.cancelScope === "full") {
      await db.query("UPDATE supplier_orders SET status = 'cancelled', status_label = 'Cancelled by Yoycol', updated_at = now() WHERE id = $1", [so.id]);
    } else {
      await db.query(`UPDATE orders SET issues = issues || $2::jsonb, updated_at = now() WHERE id = $1`,
        [so.order_id, JSON.stringify([{ level: "block", route: "yoycol", message: `Yoycol cancelled part of ${so.store_order_sn} (${(data.items || []).map((i) => `${i.quantity}× ${i.sku}`).join(", ")}). Check it in Yoycol and decide how to replace those items.` }])]);
    }
  }
  // Push tracking to Shopify now if it's quick; otherwise the next sync does it.
  await Promise.race([
    pushYoycolFulfillments({ env, fetchImpl, db, orderId: so.order_id }).catch((error) => event(db, so.order_id, "shopify_fulfillment_failed", { message: String(error.message).slice(0, 300) })),
    new Promise((resolve) => setTimeout(resolve, budgetMs))
  ]);
  return { status: 200, body: { ok: true } };
}

// ---------- setup check ----------
async function setupCheck({ env, fetchImpl, db, repo, host }) {
  const checks = [];
  const add = (ok, label, detail) => checks.push({ ok, label, detail });
  try {
    const c = await shopify.connectionCheck(env, fetchImpl);
    const has = (s) => shopify.hasScope(c.grantedScopes, s);
    add(has("read_orders"), "Shopify: read orders", has("read_orders") ? "Granted." : "Missing read_orders on the Iconic Studio app.");
    const fo = has("write_merchant_managed_fulfillment_orders");
    add(fo, "Shopify: fulfil orders shipped by you or Yoycol", fo ? "Granted (merchant-managed fulfillment orders)." : "Missing write_merchant_managed_fulfillment_orders.");
  } catch (error) { add(false, "Shopify connection", error.message); }
  const recent = (await db.query("SELECT shopify_order_gid FROM orders ORDER BY placed_at DESC NULLS LAST LIMIT 1", []))[0];
  if (recent) {
    try { await shippingAddress(env, fetchImpl, recent.shopify_order_gid); add(true, "Shopify: shipping address for Yoycol", "Readable (protected customer data access is in place)."); }
    catch (error) { add(error.status === 409 ? null : false, "Shopify: shipping address for Yoycol", error.message); }
  } else add(null, "Shopify: shipping address for Yoycol", "Not testable until the first order arrives. If Shopify refuses, the Studio explains the one-time permission step.");
  if (!readCredentials(env)) add(false, "Yoycol API keys", "YOYCOL_ACCESS_KEY and YOYCOL_SECRET_KEY aren't set.");
  else {
    try { const level = await shippingLevel(repo, yoycolOrders(env, fetchImpl)); add(true, "Yoycol shipping level", `${level.name} (${level.code}).`); }
    catch (error) { add(false, "Yoycol shipping level", error.message); }
  }
  const last = (await db.query("SELECT created_at FROM order_events WHERE kind LIKE 'yoycol_webhook:%' ORDER BY id DESC LIMIT 1", []))[0];
  add(last ? true : null, "Yoycol tracking webhook", last ? `Last message received ${new Date(last.created_at).toISOString()}.`
    : `No message received yet. In Yoycol → Settings → Store Settings (API store) set the callback URL to https://${host}/api/studio/webhooks/yoycol and turn the Webhook on. Until then, "Sync now" checks Yoycol for tracking.`);
  const deliveries = await webhookLog(repo);
  const rejected = deliveries.find((d) => d.outcome !== "accepted");
  if (rejected) add(deliveries[0] === rejected ? false : null, "Yoycol webhook: last rejected delivery", `${new Date(rejected.at).toISOString()}: ${rejected.reason} (signature header ${rejected.signatureHeader}, timestamp header ${rejected.timestampHeader}${rejected.clockSkewSeconds === null ? "" : `, clock difference ${rejected.clockSkewSeconds}s`}).`);
  return { checks, webhookUrl: `https://${host}/api/studio/webhooks/yoycol`, webhookDeliveries: deliveries.slice(0, 10), settings: await settings(repo), lastSync: await repo.getSetting("orders_last_sync", null) };
}

async function hold({ db, orderId, hold: on, reason }) {
  await getOrderRow(db, orderId);
  await db.query("UPDATE orders SET hold = $2, hold_reason = $3, updated_at = now() WHERE id = $1", [orderId, Boolean(on), on ? String(reason || "").slice(0, 300) || null : null]);
  await event(db, orderId, on ? "held" : "released", { reason: reason || null });
  return orderDetail(db, orderId);
}

async function saveNotes({ db, orderId, notes }) {
  await getOrderRow(db, orderId);
  await db.query("UPDATE orders SET notes = $2, updated_at = now() WHERE id = $1", [orderId, String(notes || "").slice(0, 2000) || null]);
  return orderDetail(db, orderId);
}

async function saveSettings({ repo, body }) {
  const current = await settings(repo);
  const next = { ...current };
  if (body.shippingLevelCode !== undefined) next.shippingLevelCode = /^[A-Za-z0-9]{1,40}$/.test(String(body.shippingLevelCode || "")) ? String(body.shippingLevelCode) : null;
  if (body.shippingLevelName !== undefined) next.shippingLevelName = String(body.shippingLevelName || DEFAULT_SETTINGS.shippingLevelName).slice(0, 80);
  if (body.syncDays !== undefined) next.syncDays = Math.max(1, Math.min(365, Number(body.syncDays) || 60));
  await repo.setSetting(SETTINGS_KEY, next);
  return next;
}

module.exports = {
  ORDERS_QUERY, ORDER_QUERY, ADDRESS_QUERY, SETTINGS_KEY, PAID,
  variantCatalog, classifyLines, estimateOrder, mapYoycolStatus, displayStatus, storeOrderSn, yoycolItems, fulfillmentInput,
  syncShopifyOrders, refreshShopifyOrder, getOrderRow, syncAll, listOrders, orderDetail, submitToYoycol, reconcileUnknown, markNotReceived, cancelYoycol,
  refreshSupplierOrder, pushYoycolFulfillments, fulfillManual, handleWebhook, noteWebhook, webhookShape, webhookLog, salesReport, setupCheck, hold, saveNotes, saveSettings, settings
};
