"use strict";

// Order management: Shopify order sync, Yoycol submission (approval, duplicate protection, unclear results),
// status/tracking sync, the signed Yoycol webhook, and Shopify fulfillment for Yoycol and in-house items.
// Shopify and Yoycol are mocked; nothing here reaches a real service.

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { getDatabase } = require("./studio/db");
const { createRepo } = require("./studio/repo");
const yoycol = require("./studio/yoycol");
const orders = require("./studio/orders");

const SHOP = "iconic-test.myshopify.com";
const ADDRESS = { firstName: "Ada", lastName: "Lovelace", company: null, address1: "12 Analytical Way", address2: null, city: "Albany", province: "New York", provinceCode: "NY", zip: "12207", countryCodeV2: "US", phone: null };
const YOY_LOC = { name: "Yoycol — Print on Demand", location: { id: "gid://shopify/Location/2" } };
const HOME_LOC = { name: "Shop location", location: { id: "gid://shopify/Location/1" } };

function env() {
  return {
    STUDIO_DB_MEMORY: "1", STUDIO_DB_INSTANCE: crypto.randomUUID(),
    YOYCOL_ACCESS_KEY: "test-access", YOYCOL_SECRET_KEY: "test-secret",
    SHOPIFY_STORE_DOMAIN: SHOP, SHOPIFY_ADMIN_CLIENT_ID: "cid", SHOPIFY_ADMIN_CLIENT_SECRET: "csecret"
  };
}

async function seed(e) {
  const db = await getDatabase(e);
  const repo = createRepo(db);
  // Yoycol tote: cost 12.68, shipping 17.20 first / 13.94 additional; current design succeeded.
  const tote = await repo.upsertSupplierProduct("yoycol", { id: 3091, spuCode: "2ABSST03", name: "Women's Tote Bag", group: "Accessories", subcategory: "Bags & totes", placements: [] });
  await repo.upsertVariants(tote.id, [{ id: 31, skuCode: "ADS-2ABSST03-00000-FFFFFF-U", color: "White", size: "U", price: 12.68, currency: "USD" }]);
  const [toteVariant] = await repo.listVariantsWithCosts(tote.id);
  await repo.recordShippingCosts(toteVariant.id, { region: "US", level: "Standard Shipping", first: 17.2, additional: 13.94 });
  await repo.setSetting("salesprice_verified", true);
  const toteProduct = await repo.createCustomized({ name: "Bon Voyage Tote", supplierProductId: tote.id });
  const old = await repo.recordTemplateTask({ customizedId: toteProduct.id, supplierId: "yoycol", taskId: "1" });
  await repo.updateTemplate(old.id, { status: "success", designCode: "OLD-DESIGN" });
  const current = await repo.recordTemplateTask({ customizedId: toteProduct.id, supplierId: "yoycol", taskId: "2" });
  await repo.updateTemplate(current.id, { status: "success", designCode: "DSN-TOTE-7" });
  await repo.saveShopifyMappings(toteProduct.id, "gid://shopify/Product/501", [{ gid: "gid://shopify/ProductVariant/601", supplierVariantId: toteVariant.id }], "print_on_demand");
  // In-house candle.
  const candleBase = await repo.upsertSupplierProduct("in-house", { id: "candle-1", spuCode: "CANDLE", name: "Soy Candle", group: "Home", subcategory: "Candles", placements: [] });
  await repo.upsertVariants(candleBase.id, [{ id: "c1", skuCode: "CANDLE-8OZ", color: "", size: "8oz", price: 6, currency: "USD" }]);
  const [candleVariant] = await repo.listVariantsWithCosts(candleBase.id);
  const candle = await repo.createCustomized({ name: "Harbor Candle", supplierProductId: candleBase.id, fulfillment: "in_house" });
  await repo.saveShopifyMappings(candle.id, "gid://shopify/Product/502", [{ gid: "gid://shopify/ProductVariant/602", supplierVariantId: candleVariant.id }], "in_house");
  return { db, repo, toteProduct, candle };
}

function line(id, variant, name, qty, price, extra = {}) {
  return { id: `gid://shopify/LineItem/${id}`, name, sku: extra.sku || null, quantity: qty, currentQuantity: qty, requiresShipping: true,
    variant: variant ? { id: `gid://shopify/ProductVariant/${variant}`, legacyResourceId: String(variant) } : null, product: { id: "gid://shopify/Product/1", legacyResourceId: "1" },
    originalUnitPriceSet: { shopMoney: { amount: String(price) } }, discountedTotalSet: { shopMoney: { amount: String(price * qty) } }, customAttributes: extra.attrs || [] };
}

function shopifyOrder(over = {}) {
  const m = (n) => ({ shopMoney: { amount: String(n) } });
  return {
    id: "gid://shopify/Order/9001", legacyResourceId: "9001", name: "#1001", createdAt: "2026-12-15T15:00:00Z", cancelledAt: null, test: false,
    displayFinancialStatus: "PAID", displayFulfillmentStatus: "UNFULFILLED", currencyCode: "USD",
    subtotalPriceSet: m(127.85), totalDiscountsSet: m(0), totalShippingPriceSet: m(0), totalTaxSet: m(10.23), totalPriceSet: m(138.08), totalRefundedSet: m(0),
    shippingLine: { title: "Free shipping" },
    lineItems: { nodes: [line(701, 601, "Bon Voyage Tote", 2, 51.95), line(702, 602, "Harbor Candle", 1, 23.95), line(703, null, "Gift card", 1, 0)] },
    ...over
  };
}

// A mock Shopify + Yoycol world. Records every call; behaviour can be adjusted per test.
function world(order = shopifyOrder()) {
  const calls = [];
  const state = {
    order, yoycolOrders: [], fulfillments: [], trackingUpdates: [], createMode: "ok", addressDenied: false,
    fo: [
      { id: "gid://shopify/FulfillmentOrder/1", status: "OPEN", assignedLocation: YOY_LOC, lineItems: { nodes: [{ id: "gid://shopify/FulfillmentOrderLineItem/11", remainingQuantity: 2, totalQuantity: 2, lineItem: { id: "gid://shopify/LineItem/701" } }] } },
      { id: "gid://shopify/FulfillmentOrder/2", status: "OPEN", assignedLocation: HOME_LOC, lineItems: { nodes: [
        { id: "gid://shopify/FulfillmentOrderLineItem/12", remainingQuantity: 1, totalQuantity: 1, lineItem: { id: "gid://shopify/LineItem/702" } },
        { id: "gid://shopify/FulfillmentOrderLineItem/13", remainingQuantity: 1, totalQuantity: 1, lineItem: { id: "gid://shopify/LineItem/703" } }] } }
    ],
    yoycolStatus: 1, tracking: null
  };
  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(url);
    if (parsed.host === "www.yoycol.com") {
      const route = parsed.pathname.replace(yoycol.API_PREFIX, "");
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ to: "yoycol", method: init.method || "GET", route, body });
      const ok = (data) => Response.json({ code: "100000", data });
      if (route === "/shipping/levels") return ok([{ code: "Ut3dML9C", enName: "Express Shipping" }, { code: "vSt5rbZe", enName: "Standard Shipping" }]);
      if (route === "/orders" && init.method === "POST") {
        if (state.createMode === "network") throw new TypeError("fetch failed");
        if (state.createMode === "reject") return Response.json({ code: "321001", msg: "invalid order parameters" });
        if (state.yoycolOrders.some((o) => o.storeOrderSn === body.storeOrderSn)) return Response.json({ code: "321002", msg: "duplicate storeOrderSn" });
        const created = { orderId: 5000 + state.yoycolOrders.length, orderNo: `9129000${state.yoycolOrders.length}`, storeOrderSn: body.storeOrderSn, orderRealAmount: 22.11, shippingFee: 31.14, taxes: 0, currency: "USD", orderStatus: 1, statusLabel: "Unpaid", payStatus: 1, canPay: true };
        state.yoycolOrders.push(created);
        if (state.createMode === "lost") throw new TypeError("socket hang up"); // created at Yoycol, but our side never heard back
        return ok(created);
      }
      if (route === "/orders" && (init.method || "GET") === "GET") return ok({ total: 1, pages: 1, records: state.yoycolOrders });
      const detail = route.match(/^\/orders\/(\d+)$/);
      if (detail) { const o = state.yoycolOrders.find((x) => String(x.orderId) === detail[1]); return ok({ order: { ...o, orderStatus: state.yoycolStatus, statusLabel: `S${state.yoycolStatus}` }, items: [] }); }
      if (/^\/orders\/\d+\/tracking$/.test(route)) return state.tracking ? ok(state.tracking) : Response.json({ code: "321005", msg: "tracking not found" });
      if (/^\/orders\/\d+\/cancel$/.test(route)) { const id = route.split("/")[2]; state.yoycolOrders.find((x) => String(x.orderId) === id).cancelled = true; return ok(true); }
      return Response.json({ code: "320001", msg: "not found" });
    }
    if (parsed.host === SHOP) {
      if (parsed.pathname === "/admin/oauth/access_token") return Response.json({ access_token: "shpat_test", scope: "read_orders,write_merchant_managed_fulfillment_orders,write_products", expires_in: 86399 });
      const { query, variables } = JSON.parse(init.body);
      calls.push({ to: "shopify", query: query.slice(0, 60), variables });
      if (/orders\(first: 10/.test(query)) return Response.json({ data: { orders: { nodes: [state.order], pageInfo: { hasNextPage: false, endCursor: null } } } });
      if (/shippingAddress/.test(query)) {
        if (state.addressDenied) return Response.json({ errors: [{ message: "This app is not approved to access the Order object. See https://shopify.dev/docs/apps/launch/protected-customer-data" }] });
        return Response.json({ data: { order: { id: variables.id, shippingAddress: ADDRESS } } });
      }
      if (/fulfillmentOrders/.test(query)) return Response.json({ data: { order: { id: variables.id, cancelledAt: state.order.cancelledAt, fulfillmentOrders: { nodes: state.fo } } } });
      if (/fulfillmentCreate/.test(query)) {
        state.fulfillments.push(variables.fulfillment);
        for (const group of variables.fulfillment.lineItemsByFulfillmentOrder) {
          const fo = state.fo.find((f) => f.id === group.fulfillmentOrderId);
          for (const item of group.fulfillmentOrderLineItems) fo.lineItems.nodes.find((n) => n.id === item.id).remainingQuantity -= item.quantity;
        }
        return Response.json({ data: { fulfillmentCreate: { fulfillment: { id: `gid://shopify/Fulfillment/${state.fulfillments.length}`, status: "SUCCESS" }, userErrors: [] } } });
      }
      if (/fulfillmentTrackingInfoUpdate/.test(query)) { state.trackingUpdates.push(variables); return Response.json({ data: { fulfillmentTrackingInfoUpdate: { fulfillment: { id: variables.fulfillmentId }, userErrors: [] } } }); }
      if (/order\(id: \$id\)/.test(query)) return Response.json({ data: { order: state.order } });
      throw new Error(`unexpected Shopify query ${query.slice(0, 80)}`);
    }
    throw new Error(`unexpected request to ${parsed.host}`);
  };
  const yoycolPosts = () => calls.filter((c) => c.to === "yoycol" && c.method === "POST" && c.route === "/orders");
  return { fetchImpl, state, calls, yoycolPosts };
}

function signed(body, secret = "test-secret", ts = Math.floor(Date.now() / 1000)) {
  const raw = Buffer.from(JSON.stringify(body));
  const sig = crypto.createHmac("sha256", secret).update(Buffer.concat([Buffer.from(`${ts}\n`), raw])).digest("hex");
  return { rawBody: raw, headers: { "x-yoycol-webhook-timestamp": String(ts), "x-yoycol-webhook-signature": `sha256=${sig}`, "x-api-access-key": "test-access" } };
}

async function imported(e, w) {
  const s = await seed(e);
  await orders.syncShopifyOrders({ env: e, fetchImpl: w.fetchImpl, db: s.db, repo: s.repo });
  const [row] = (await orders.listOrders(s.db)).orders;
  return { ...s, orderId: row.id, row };
}

test("sync imports paid orders, routes each line and estimates profit from confirmed costs", async () => {
  const e = env();
  const w = world();
  const { row } = await imported(e, w);
  assert.equal(row.name, "#1001");
  assert.equal(row.status.key, "ready");
  assert.deepEqual(row.routes, { yoycol: 2, in_house: 1, other: 1 });
  const tote = row.lines.find((l) => l.route === "yoycol");
  assert.equal(tote.designCode, "DSN-TOTE-7", "the current (latest) design is used, not an older one");
  assert.equal(tote.supplierSku, "ADS-2ABSST03-00000-FFFFFF-U");
  // Yoycol estimate: 2 × 12.68 product + one parcel (17.20 first + 13.94 additional).
  assert.deepEqual(row.estimate.parts.yoycol, { product: 25.36, shipping: 31.14, total: 56.5, verifiedCosts: true, items: 2 });
  assert.equal(row.estimate.revenue, 127.85);
  assert.equal(row.estimate.fees, Math.round((0.029 * 138.08 + 0.3) * 100) / 100);
  assert.ok(row.estimate.estimated);
  assert.equal(row.canSubmit, true);
  // Nothing was sent anywhere by a sync.
  assert.equal(w.yoycolPosts().length, 0);
  // Syncing again updates, never duplicates.
  const repo = createRepo(await getDatabase(e));
  const again = await orders.syncShopifyOrders({ env: e, fetchImpl: w.fetchImpl, db: await getDatabase(e), repo });
  assert.equal(again.imported, 0);
  assert.equal((await orders.listOrders(await getDatabase(e))).orders.length, 1);
});

test("approved order goes to Yoycol once, unpaid, with the design, SKU and line ids; the address is never stored", async () => {
  const e = env();
  const w = world();
  const { db, repo, orderId } = await imported(e, w);
  const detail = await orders.submitToYoycol({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId, note: "Looks right" });
  assert.equal(w.yoycolPosts().length, 1);
  const body = w.yoycolPosts()[0].body;
  assert.equal(body.storeOrderSn, "IDS-1001");
  assert.equal(body.shippingLevelCode, "vSt5rbZe");
  assert.equal(body.address.city, "Albany");
  assert.deepEqual(body.items.map((i) => [i.designCode, i.skuCode, i.thirdItemId, i.quantity, i.source]), [["DSN-TOTE-7", "ADS-2ABSST03-00000-FFFFFF-U", "701", 2, "productTemplate"]]);
  assert.equal(detail.yoycol.status, "unpaid");
  assert.equal(detail.status.key, "pay_yoycol");
  assert.equal(detail.estimate.actualYoycol.total, 53.25, "Yoycol's own amount (goods + shipping + tax) replaces the estimate");
  // The candle (in-house) and the gift card were not sent.
  assert.equal(body.items.length, 1);
  // No customer address anywhere in the database.
  const dump = JSON.stringify(await db.query("SELECT * FROM orders", [])) + JSON.stringify(await db.query("SELECT * FROM supplier_orders", [])) + JSON.stringify(await db.query("SELECT * FROM order_events", []));
  assert.doesNotMatch(dump, /Analytical|Lovelace|12207/);
  // An approval record exists.
  assert.equal((await db.query("SELECT count(*)::int AS n FROM approvals WHERE action = 'submit_to_yoycol'", []))[0].n, 1);

  await assert.rejects(orders.submitToYoycol({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId }), /already been sent/);
  assert.equal(w.yoycolPosts().length, 1, "a second approval never reaches Yoycol");
});

test("two simultaneous approvals send one order", async () => {
  const e = env();
  const w = world();
  const { db, repo, orderId } = await imported(e, w);
  const results = await Promise.allSettled([1, 2, 3].map(() => orders.submitToYoycol({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId })));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(w.yoycolPosts().length, 1);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM supplier_orders", []))[0].n, 1);
});

test("unpaid, cancelled, held or blocked orders can't be sent", async () => {
  const e = env();
  const w = world(shopifyOrder({ displayFinancialStatus: "PENDING" }));
  const { db, repo, orderId, row } = await imported(e, w);
  assert.equal(row.status.key, "awaiting_payment");
  await assert.rejects(orders.submitToYoycol({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId }), /isn't paid/);
  w.state.order = shopifyOrder({ cancelledAt: "2026-12-16T00:00:00Z" });
  await assert.rejects(orders.submitToYoycol({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId }), /cancelled in Shopify/);
  w.state.order = shopifyOrder();
  await orders.hold({ db, orderId, hold: true, reason: "Customer asked to wait" });
  await assert.rejects(orders.submitToYoycol({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId }), /on hold/);
  await orders.hold({ db, orderId, hold: false });
  w.state.addressDenied = true;
  await assert.rejects(orders.submitToYoycol({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId }), /Protected customer data/);
  assert.equal(w.yoycolPosts().length, 0);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM supplier_orders", []))[0].n, 0, "a refused address claims nothing");
});

test("a personalized or unlinked Studio item blocks automatic submission", async () => {
  const e = env();
  const order = shopifyOrder();
  order.lineItems.nodes[0] = line(701, 601, "Bon Voyage Tote", 1, 51.95, { attrs: [{ key: "_Personalization ID", value: "P-ABC" }] });
  order.lineItems.nodes.push(line(704, 999, "Mystery tote", 1, 40, { sku: "ICP000099-WHITE-U" }));
  const w = world(order);
  const { db, repo, orderId, row } = await imported(e, w);
  assert.equal(row.status.key, "needs_attention");
  assert.equal(row.canSubmit, false);
  assert.ok(row.issues.some((i) => /personalized/.test(i.message)));
  assert.ok(row.issues.some((i) => /isn't linked/.test(i.message)));
  await assert.rejects(orders.submitToYoycol({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId }), /Resolve these first/);
  assert.equal(w.yoycolPosts().length, 0);
});

test("an unclear send is never resent: it is found in Yoycol by its order number and linked", async () => {
  const e = env();
  const w = world();
  w.state.createMode = "lost";
  const { db, repo, orderId } = await imported(e, w);
  const detail = await orders.submitToYoycol({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId });
  assert.equal(detail.yoycol.status, "unpaid", "linked from Yoycol's order list");
  assert.equal(detail.yoycol.yoycolOrderNo, "91290000");
  assert.equal(w.yoycolPosts().length, 1);

  // Network failure where Yoycol never got it: stays "unknown" and blocks any resend until you confirm.
  const e2 = env();
  const w2 = world();
  w2.state.createMode = "network";
  const s2 = await imported(e2, w2);
  await assert.rejects(orders.submitToYoycol({ env: e2, fetchImpl: w2.fetchImpl, db: s2.db, repo: s2.repo, orderId: s2.orderId }), /won't be sent again/);
  const after = await orders.orderDetail(s2.db, s2.orderId);
  assert.equal(after.yoycol.status, "unknown");
  assert.equal(after.canSubmit, false);
  await assert.rejects(orders.submitToYoycol({ env: e2, fetchImpl: w2.fetchImpl, db: s2.db, repo: s2.repo, orderId: s2.orderId }), /already been sent/);
  // You check yoycol.com, it isn't there: confirm, then resend under a NEW number.
  await orders.markNotReceived({ db: s2.db, orderId: s2.orderId, note: "Not in Yoycol" });
  w2.state.createMode = "ok";
  const resent = await orders.submitToYoycol({ env: e2, fetchImpl: w2.fetchImpl, db: s2.db, repo: s2.repo, orderId: s2.orderId });
  assert.equal(resent.yoycol.storeOrderSn, "IDS-1001-2");
});

test("a Yoycol rejection can be fixed and resent under the same number", async () => {
  const e = env();
  const w = world();
  w.state.createMode = "reject";
  const { db, repo, orderId } = await imported(e, w);
  await assert.rejects(orders.submitToYoycol({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId }), /didn't accept/);
  const failed = await orders.orderDetail(db, orderId);
  assert.equal(failed.yoycol, null);
  assert.equal(failed.canSubmit, true);
  w.state.createMode = "ok";
  const ok = await orders.submitToYoycol({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId });
  assert.equal(ok.yoycol.storeOrderSn, "IDS-1001");
  assert.equal((await db.query("SELECT count(*)::int AS n FROM supplier_orders", []))[0].n, 1);
});

test("signed Yoycol webhook adds tracking, fulfils the Yoycol items in Shopify once and emails the customer", async () => {
  const e = env();
  const w = world();
  const { db, repo, orderId } = await imported(e, w);
  await orders.submitToYoycol({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId });
  const message = { eventId: "evt-1", eventType: "shipment_shipped", eventTime: "2026-12-20T10:00:00+08:00", dataVersion: 1,
    data: { orderNo: "91290000", logisticsId: "L1", deliveryStatus: 4, lpName: "USPS", tailWaybillCode: "9400111", trackingUrl: "https://t.17track.net/en#nums=9400111",
      items: [{ orderItemId: "1", storeLineItemId: "701", sku: "ADS-2ABSST03-00000-FFFFFF-U", quantity: 2 }] } };

  const forged = signed(message, "wrong-secret");
  assert.equal((await orders.handleWebhook({ env: e, fetchImpl: w.fetchImpl, db, ...forged })).status, 401);
  const stale = signed(message, "test-secret", Math.floor(Date.now() / 1000) - 600);
  assert.equal((await orders.handleWebhook({ env: e, fetchImpl: w.fetchImpl, db, ...stale })).status, 401);

  const res = await orders.handleWebhook({ env: e, fetchImpl: w.fetchImpl, db, ...signed(message) });
  assert.equal(res.status, 200);
  assert.equal(w.state.fulfillments.length, 1);
  const f = w.state.fulfillments[0];
  assert.equal(f.notifyCustomer, true);
  assert.deepEqual(f.trackingInfo, { number: "9400111", company: "USPS", url: "https://t.17track.net/en#nums=9400111" });
  assert.deepEqual(f.lineItemsByFulfillmentOrder, [{ fulfillmentOrderId: "gid://shopify/FulfillmentOrder/1", fulfillmentOrderLineItems: [{ id: "gid://shopify/FulfillmentOrderLineItem/11", quantity: 2 }] }]);
  const detail = await orders.orderDetail(db, orderId);
  assert.equal(detail.yoycol.status, "shipped");
  assert.equal(detail.yoycol.packages[0].shopifyFulfilled, true);

  // Retried message (same eventId): acknowledged, nothing repeated.
  assert.equal((await orders.handleWebhook({ env: e, fetchImpl: w.fetchImpl, db, ...signed(message) })).body.duplicate, true);
  // A later sync doesn't fulfil again either.
  await orders.pushYoycolFulfillments({ env: e, fetchImpl: w.fetchImpl, db, orderId });
  assert.equal(w.state.fulfillments.length, 1);

  // A changed tracking number updates the same Shopify fulfillment.
  const update = { ...message, eventId: "evt-2", eventType: "shipment_tracking_updated", dataVersion: 2, data: { ...message.data, deliveryStatus: 5, tailWaybillCode: "9400222", trackingUrl: null } };
  await orders.handleWebhook({ env: e, fetchImpl: w.fetchImpl, db, ...signed(update) });
  assert.equal(w.state.fulfillments.length, 1);
  assert.equal(w.state.trackingUpdates.length, 1);
  assert.equal(w.state.trackingUpdates[0].trackingInfoInput.number, "9400222");
  // An older version arriving late is ignored.
  const late = { ...message, eventId: "evt-0", dataVersion: 0, data: { ...message.data, tailWaybillCode: "OLD" } };
  await orders.handleWebhook({ env: e, fetchImpl: w.fetchImpl, db, ...signed(late) });
  assert.equal((await orders.orderDetail(db, orderId)).yoycol.packages[0].number, "9400222");
});

test("status sync follows Yoycol to shipped and fulfils from the tracking endpoint when no webhook arrived", async () => {
  const e = env();
  const w = world();
  const { db, repo, orderId } = await imported(e, w);
  await orders.submitToYoycol({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId });
  w.state.yoycolStatus = 11;
  await orders.syncAll({ env: e, fetchImpl: w.fetchImpl, db, repo });
  assert.equal((await orders.orderDetail(db, orderId)).yoycol.status, "in_production");
  assert.equal(w.state.fulfillments.length, 0);
  w.state.yoycolStatus = 3;
  w.state.tracking = { orderNo: "91290000", lpName: "USPS", waybillCode: "YT123", tailTrackCode: "9400999", deliveryStatus: 4 };
  await orders.syncAll({ env: e, fetchImpl: w.fetchImpl, db, repo });
  assert.equal(w.state.fulfillments.length, 1);
  assert.equal(w.state.fulfillments[0].trackingInfo.number, "9400999");
  await orders.syncAll({ env: e, fetchImpl: w.fetchImpl, db, repo });
  assert.equal(w.state.fulfillments.length, 1, "repeat syncs don't fulfil twice");
  // The candle is still open for you; Yoycol items are never fulfilled by hand.
  await assert.rejects(orders.fulfillManual({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId, lines: [{ lineItemId: "gid://shopify/LineItem/701" }] }), /fulfilled by Yoycol/);
});

test("in-house items are fulfilled separately, with optional tracking", async () => {
  const e = env();
  const w = world();
  const { db, repo, orderId } = await imported(e, w);
  await orders.fulfillManual({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId, lines: [{ lineItemId: "gid://shopify/LineItem/702" }], tracking: { number: "1Z999", company: "UPS" } });
  assert.equal(w.state.fulfillments.length, 1);
  assert.deepEqual(w.state.fulfillments[0].lineItemsByFulfillmentOrder, [{ fulfillmentOrderId: "gid://shopify/FulfillmentOrder/2", fulfillmentOrderLineItems: [{ id: "gid://shopify/FulfillmentOrderLineItem/12", quantity: 1 }] }]);
  assert.equal(w.state.fulfillments[0].trackingInfo.company, "UPS");
  await assert.rejects(orders.fulfillManual({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId, lines: [{ lineItemId: "gid://shopify/LineItem/702" }] }), /already fulfilled/);
  assert.equal(w.yoycolPosts().length, 0);
});

test("an unpaid Yoycol order can be cancelled (free); then the order can be approved again under a new number", async () => {
  const e = env();
  const w = world();
  const { db, repo, orderId } = await imported(e, w);
  await orders.submitToYoycol({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId });
  const cancelled = await orders.cancelYoycol({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId });
  assert.equal(cancelled.yoycol, null);
  assert.equal(w.state.yoycolOrders[0].cancelled, true);
  const again = await orders.submitToYoycol({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId });
  assert.equal(again.yoycol.storeOrderSn, "IDS-1001-2");
  w.state.yoycolStatus = 10;
  await orders.syncAll({ env: e, fetchImpl: w.fetchImpl, db, repo });
  await assert.rejects(orders.cancelYoycol({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId }), /Only unpaid/);
});

test("Yoycol webhook signature check follows Yoycol's documented format", () => {
  const raw = Buffer.from('{"eventId":"x"}');
  const ts = "1766000000";
  const sig = crypto.createHmac("sha256", "s3cret").update(`${ts}\n{"eventId":"x"}`).digest("hex");
  const headers = { "x-yoycol-webhook-timestamp": ts, "x-yoycol-webhook-signature": `sha256=${sig}` };
  assert.equal(yoycol.verifyWebhook({ rawBody: raw, headers, secretKey: "s3cret", nowMs: 1766000000 * 1000 }).ok, true);
  assert.equal(yoycol.verifyWebhook({ rawBody: Buffer.from('{"eventId":"y"}'), headers, secretKey: "s3cret", nowMs: 1766000000 * 1000 }).ok, false);
  assert.equal(yoycol.verifyWebhook({ rawBody: raw, headers, secretKey: "s3cret", nowMs: (1766000000 + 301) * 1000 }).ok, false);
});

test("over HTTP: order routes need sign-in and confirmation; the webhook verifies the raw body", async (context) => {
  const { createServer } = require("./server");
  const auth = require("./studio/auth");
  const e = { ...env(), STUDIO_PASSWORD_HASH: auth.hashPassword("pw-123456789012"), STUDIO_SESSION_SECRET: crypto.randomBytes(32).toString("base64url") };
  const w = world();
  const { db, repo, orderId } = await imported(e, w);
  await orders.submitToYoycol({ env: e, fetchImpl: w.fetchImpl, db, repo, orderId });
  const server = createServer({ env: e, fetchImpl: w.fetchImpl });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;

  assert.equal((await fetch(`${origin}/api/studio/orders`)).status, 401);
  const login = await fetch(`${origin}/api/studio/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: "pw-123456789012" }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async (p, method = "GET", body) => {
    const r = await fetch(`${origin}/api/studio${p}`, { method, headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, ...(await r.json()) };
  };
  const list = await call("/orders");
  assert.equal(list.orders.length, 1);
  assert.equal(list.orders[0].status.key, "pay_yoycol");
  assert.equal((await call(`/orders/${orderId}/fulfill`, "POST", { lines: [{ lineItemId: "gid://shopify/LineItem/702" }] })).status, 400, "confirm is required");
  assert.equal((await call(`/orders/${orderId}/submit`, "POST", { confirm: true })).status, 409);

  // Webhook: raw bytes as Yoycol sends them (spacing kept), no session cookie.
  const raw = '{ "eventId": "evt-http", "eventType": "shipment_shipped", "dataVersion": 1, "data": { "orderNo": "91290000", "logisticsId": "L9", "deliveryStatus": 4, "lpName": "USPS", "tailWaybillCode": "9400777", "items": [ { "storeLineItemId": "701", "sku": "x", "quantity": 2 } ] } }';
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac("sha256", "test-secret").update(`${ts}\n${raw}`).digest("hex");
  const post = (signature) => fetch(`${origin}/api/studio/webhooks/yoycol`, { method: "POST", headers: { "Content-Type": "application/json; charset=utf-8", "User-Agent": "Yoycol-Webhook/1.0", "X-API-Access-Key": "test-access", "X-Yoycol-Webhook-Timestamp": ts, "X-Yoycol-Webhook-Signature": signature }, body: raw });
  assert.equal((await post(`sha256=${"0".repeat(64)}`)).status, 401);
  assert.equal((await post(`sha256=${sig}`)).status, 200);
  assert.equal(w.state.fulfillments.length, 1);
  assert.equal(w.state.fulfillments[0].trackingInfo.number, "9400777");
});

test("rejected and accepted webhook deliveries are logged without customer details or secrets", async () => {
  const e = env();
  const db = await getDatabase(e);
  const repo = createRepo(db);
  const message = { eventId: "evt-diag", eventType: "order_canceled", dataVersion: 1,
    data: { orderNo: "SECRET-ORDER-123", storeOrderSn: "IDS-9999", cancelScope: "full", shippingAddress: { name: "Ada Lovelace", address1: "12 Analytical Way" } } };
  const forged = signed(message, "wrong-secret");
  assert.equal((await orders.handleWebhook({ env: e, fetchImpl: async () => { throw new Error("no network"); }, db, ...forged })).status, 401);
  const missing = { rawBody: Buffer.from(JSON.stringify(message)), headers: {} };
  assert.equal((await orders.handleWebhook({ env: e, fetchImpl: async () => { throw new Error("no network"); }, db, ...missing })).status, 401);
  const stale = signed(message, "test-secret", Math.floor(Date.now() / 1000) - 900);
  assert.equal((await orders.handleWebhook({ env: e, fetchImpl: async () => { throw new Error("no network"); }, db, ...stale })).status, 401);
  assert.equal((await orders.handleWebhook({ env: e, fetchImpl: async () => { throw new Error("no network"); }, db, ...signed(message) })).status, 200);

  const log = await orders.webhookLog(repo);
  assert.deepEqual(log.map((d) => d.outcome), ["accepted", "rejected", "rejected", "rejected"]);
  assert.equal(log[0].reason, "no matching Studio order");
  assert.equal(log[1].reason, "timestamp outside the 5-minute window");
  assert.ok(log[1].clockSkewSeconds >= 899);
  assert.equal(log[2].reason, "missing or malformed signature headers");
  assert.equal(log[2].signatureHeader, "missing");
  assert.equal(log[3].reason, "signature mismatch");
  assert.equal(log[3].signatureHeader, "ok");
  assert.equal(log[3].eventType, "order_canceled");
  const stored = JSON.stringify(log);
  for (const secret of ["SECRET-ORDER-123", "IDS-9999", "Ada", "Analytical", "test-secret", "test-access", "evt-diag"]) assert.equal(stored.includes(secret), false, secret);

  const setup = await orders.setupCheck({ env: e, fetchImpl: async () => { throw new Error("offline"); }, db, repo, host: "www.example.com" }).catch((error) => ({ error }));
  if (!setup.error) {
    assert.equal(setup.webhookDeliveries.length, 4);
    assert.ok(setup.checks.some((c) => /last rejected delivery/.test(c.label)));
  }
});

test("sales and profit totals leave out Shopify test orders and cancelled orders", () => {
  const report = orders.salesReport([
    { test: true, estimate: { revenue: 23.95, supplierCost: 13.8, fees: 0.99, profit: 9.16 } },
    { test: false, cancelledAt: "2026-12-16T20:41:27Z", estimate: { revenue: 30, supplierCost: 10, fees: 1, profit: 19 } },
    { test: false, cancelledAt: null, estimate: { revenue: 40, supplierCost: 15, fees: 1.5, profit: 23.5 } }
  ]);
  assert.deepEqual(report, { orders: 1, revenue: 40, costs: 16.5, profit: 23.5, excludedTest: 1, excludedCancelled: 1 });
});
