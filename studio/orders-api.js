"use strict";

// Studio API for the order dashboard (signed-in only). Anything that sends to Yoycol, cancels at Yoycol or
// fulfils in Shopify requires confirm:true in the request body.

const orders = require("./orders");
const shopifyAdmin = require("./shopify-admin");

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const fail = (status, message) => Object.assign(new Error(message), { status });
const confirmOrFail = (body, what) => { if (body?.confirm !== true) throw fail(400, `Confirm ${what}.`); };
const clean = (value, max = 500) => (value === undefined || value === null ? null : String(value).trim().slice(0, max) || null);

async function handleOrdersApi({ request, route, url, env, fetchImpl, db, repo, send: rawSend, readJson, response }) {
  if (route !== "/orders" && !route.startsWith("/orders/")) return false;
  const method = request.method;
  const ctx = { env, fetchImpl, db, repo };
  const domain = shopifyAdmin.adminConfig(env).domain;
  // Every order sent to the browser carries a link to the same order in Shopify admin.
  const withLink = (o) => (o && domain && o.legacyId ? { ...o, adminUrl: `https://${domain}/admin/orders/${o.legacyId}` } : o);
  const send = (res, status, payload, headers) => rawSend(res, status, payload?.order ? { ...payload, order: withLink(payload.order) } : payload?.orders ? { ...payload, orders: payload.orders.map(withLink) } : payload, headers);

  if (route === "/orders" && method === "GET") {
    const list = await orders.listOrders(db, { status: clean(url.searchParams.get("status"), 40) || "", limit: url.searchParams.get("limit") });
    await send(response, 200, { ...list, lastSync: await repo.getSetting("orders_last_sync", null) });
    return true;
  }
  if (route === "/orders/sync" && method === "POST") {
    const body = await readJson(request);
    const report = await orders.syncAll({ ...ctx, sinceDays: body.sinceDays });
    await send(response, 200, { report, ...(await orders.listOrders(db)), lastSync: await repo.getSetting("orders_last_sync", null) });
    return true;
  }
  if (route === "/orders/setup" && method === "GET") {
    const host = request.headers["x-forwarded-host"] || request.headers.host || "www.iconicdesignstudios.com";
    await send(response, 200, await orders.setupCheck({ ...ctx, host }));
    return true;
  }
  if (route === "/orders/settings" && method === "PUT") {
    await send(response, 200, { settings: await orders.saveSettings({ repo, body: await readJson(request) }) });
    return true;
  }

  const match = route.match(new RegExp(`^/orders/(${UUID})(/[a-z-]+(?:/[a-z-]+)?)?$`));
  if (!match) throw fail(404, "Order route not found.");
  const [, orderId, action = ""] = match;

  if (!action && method === "GET") return send(response, 200, { order: await orders.orderDetail(db, orderId) }).then(() => true);
  if (method !== "POST" && method !== "PUT") throw fail(405, "Method not allowed.");
  const body = await readJson(request);

  if (action === "/submit") {
    confirmOrFail(body, "sending this order to Yoycol (it arrives unpaid; you pay it on yoycol.com)");
    await send(response, 200, { order: await orders.submitToYoycol({ ...ctx, orderId, note: clean(body.note) }) });
    return true;
  }
  if (action === "/yoycol/refresh") {
    const so = (await db.query("SELECT * FROM supplier_orders WHERE order_id = $1 AND status NOT IN ('failed', 'cancelled') ORDER BY id DESC LIMIT 1", [orderId]))[0];
    if (!so) throw fail(409, "This order hasn't been sent to Yoycol.");
    await orders.refreshSupplierOrder({ ...ctx, supplierOrder: so });
    await orders.pushYoycolFulfillments({ env, fetchImpl, db, orderId });
    await send(response, 200, { order: await orders.orderDetail(db, orderId) });
    return true;
  }
  if (action === "/yoycol/cancel") {
    confirmOrFail(body, "cancelling the unpaid Yoycol order");
    await send(response, 200, { order: await orders.cancelYoycol({ ...ctx, orderId, note: clean(body.note) }) });
    return true;
  }
  if (action === "/yoycol/not-received") {
    confirmOrFail(body, "that you checked Yoycol's Orders page and this order isn't there");
    await send(response, 200, { order: await orders.markNotReceived({ db, orderId, note: clean(body.note) }) });
    return true;
  }
  if (action === "/fulfill") {
    confirmOrFail(body, "marking these items as fulfilled in Shopify");
    await send(response, 200, { order: await orders.fulfillManual({ ...ctx, orderId, lines: body.lines, tracking: body.tracking, notifyCustomer: body.notifyCustomer !== false }) });
    return true;
  }
  if (action === "/hold") {
    await send(response, 200, { order: await orders.hold({ db, orderId, hold: body.hold !== false, reason: clean(body.reason, 300) }) });
    return true;
  }
  if (action === "/notes") {
    await send(response, 200, { order: await orders.saveNotes({ db, orderId, notes: body.notes }) });
    return true;
  }
  if (action === "/refresh") {
    await orders.refreshShopifyOrder({ ...ctx, order: await orders.getOrderRow(db, orderId) });
    await send(response, 200, { order: await orders.orderDetail(db, orderId) });
    return true;
  }
  throw fail(404, "Order route not found.");
}

module.exports = { handleOrdersApi };
