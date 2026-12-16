"use strict";

// Orders: every Shopify order in one place. Yoycol items are sent to Yoycol only when you approve an order (they arrive
// unpaid; you pay on yoycol.com). Tracking comes back automatically and is added to Shopify, which emails the customer.
// In-house and wholesale items are marked fulfilled here when you ship them. All text is set with textContent.

(function () {
  const S = window.Studio;
  const { h, api, toast, money, when } = S;
  const fill = (node, ...children) => { node.replaceChildren(...children.flat().filter(Boolean)); return node; };
  const local = { filter: "", openId: null, data: null, syncing: false, setup: null };
  const ROUTE_LABEL = { yoycol: "Yoycol", in_house: "In-house", local_delivery: "Local delivery", wholesale: "Wholesale", other: "Other", unmapped: "Unlinked", fee: "Fee" };
  const TONE = { ready: "pink", needs_attention: "off", check_yoycol: "off", yoycol_attention: "off", pay_yoycol: "pink", on_hold: "off", fulfilled: "ok", shipped: "ok", cancelled: "", awaiting_payment: "", in_production: "navy", to_do: "pink", sending: "" };
  const FILTERS = [["", "All"], ["ready", "Ready for approval"], ["needs_attention", "Needs attention"], ["pay_yoycol", "Pay in Yoycol"], ["in_production", "In production"], ["to_do", "To fulfil"], ["shipped", "Shipped"], ["fulfilled", "Fulfilled"]];
  const YOYCOL_ORDERS = "https://www.yoycol.com/personal_center/orderList";

  const chip = (status) => h("span", { class: `chip ${TONE[status.key] || ""}`, text: status.label });
  const pct = (m) => (m === null || m === undefined ? "—" : `${Math.round(m * 100)}%`);

  async function act(path, body, message, after) {
    try {
      const res = await api(path, { method: "POST", body: JSON.stringify(body || {}) });
      if (message) toast(message);
      if (after) after(res);
      return res;
    } catch (error) { toast(error.message, true); throw error; }
  }

  // ---------- setup ----------
  function setupPanel() {
    const box = h("details", { class: "panel-card" }, h("summary", { text: "Order setup & connections" }));
    const body = h("div", { class: "stack", style: "margin-top:12px" }, h("p", { class: "loading", text: "Checking…" }));
    box.append(body);
    box.addEventListener("toggle", async () => {
      if (!box.open) return;
      try { local.setup = await api("/orders/setup"); } catch (error) { fill(body, h("p", { class: "warn", text: error.message })); return; }
      const s = local.setup;
      const level = h("input", { type: "text", value: s.settings.shippingLevelName || "", "aria-label": "Yoycol shipping level name" });
      fill(body,
        h("ul", { class: "launch-list" }, s.checks.map((c) => h("li", { class: `launch-task is-${c.ok === true ? "completed" : c.ok === false ? "blocked" : "pending"}` },
          h("span", { class: `launch-status is-${c.ok === true ? "completed" : c.ok === false ? "blocked" : "pending"}`, text: c.ok === true ? "Ready" : c.ok === false ? "Action needed" : "Not yet" }),
          h("div", { class: "launch-body" }, h("strong", { text: c.label }), h("p", { class: "small", text: c.detail })) ))),
        h("p", { class: "hint", text: `Yoycol tracking webhook URL (paste into Yoycol → Store Settings for your API store): ${s.webhookUrl}` }),
        s.webhookDeliveries?.length ? h("details", {}, h("summary", { class: "small", text: `Recent webhook deliveries (${s.webhookDeliveries.length})` }),
          h("ul", { class: "small" }, s.webhookDeliveries.map((d) => h("li", { text: `${S.when(d.at)} · ${d.outcome}: ${d.reason}${d.eventType ? ` · ${d.eventType}` : ""} · signature header ${d.signatureHeader}, timestamp ${d.timestampHeader}${d.clockSkewSeconds === null || d.clockSkewSeconds === undefined ? "" : ` (${d.clockSkewSeconds}s)`} · ${d.bytes} bytes` }))),
          h("p", { class: "hint", text: "Only the outcome and header checks are kept: never message contents, order numbers, addresses or keys." }))
          : h("p", { class: "hint", text: "No webhook deliveries recorded yet." }),
        h("label", { class: "row" }, h("span", { class: "small", text: "Yoycol shipping level for orders:" }), level,
          h("button", { class: "btn", type: "button", text: "Save", onclick: async () => {
            try { await api("/orders/settings", { method: "PUT", body: JSON.stringify({ shippingLevelName: level.value, shippingLevelCode: null }) }); toast("Saved."); } catch (error) { toast(error.message, true); }
          } })),
        h("p", { class: "hint", text: "Standard Shipping matches the shipping cost your prices were built on and the 10–20 business days in your shipping policy." }));
    });
    return box;
  }

  // ---------- list ----------
  async function render() {
    const root = document.querySelector("#orders-root");
    if (local.openId) return renderDetail(root, local.openId);
    fill(root, h("p", { class: "loading", text: "Loading orders…" }));
    try { local.data = await api("/orders"); } catch (error) { fill(root, h("p", { class: "warn", text: error.message })); return; }
    const last = local.data.lastSync?.at ? new Date(local.data.lastSync.at).getTime() : 0;
    draw(root);
    if (Date.now() - last > 5 * 60 * 1000) sync(root, true); // keep the list fresh without a click
  }

  async function sync(root, quiet = false) {
    if (local.syncing) return;
    local.syncing = true;
    draw(root);
    try {
      const res = await api("/orders/sync", { method: "POST", body: "{}" });
      local.data = res;
      const r = res.report;
      const problems = [...r.yoycol.errors, ...r.fulfillments.errors];
      if (!quiet || problems.length || r.shopify.imported || r.fulfillments.pushed) toast(`Synced: ${r.shopify.imported} new order(s), ${r.yoycol.checked} Yoycol order(s) checked, ${r.fulfillments.pushed} tracking update(s) sent to Shopify${problems.length ? `. ${problems.length} problem(s): ${problems[0]}` : ""}.`, problems.length > 0);
    } catch (error) { toast(error.message, true); }
    local.syncing = false;
    draw(root);
  }

  function draw(root) {
    const data = local.data || { orders: [], counts: {} };
    const shown = data.orders.filter((o) => !local.filter || o.status.key === local.filter);
    // Totals count real orders only: Shopify test orders and cancelled orders are left out.
    const counted = shown.filter((o) => !o.test && !o.cancelledAt);
    const total = (key) => counted.reduce((sum, o) => sum + (Number(o.estimate?.[key]) || 0), 0);
    const left = [shown.filter((o) => o.test).length && `${shown.filter((o) => o.test).length} test`, shown.filter((o) => !o.test && o.cancelledAt).length && `${shown.filter((o) => !o.test && o.cancelledAt).length} cancelled`].filter(Boolean);
    fill(root,
      h("div", { class: "row launch-filters" },
        FILTERS.map(([key, label]) => h("button", { type: "button", class: `btn${local.filter === key ? " btn-primary" : ""}`, text: key ? `${label} (${data.counts[key] || 0})` : `${label} (${data.orders.length})`, onclick: () => { local.filter = key; draw(root); } })),
        h("button", { type: "button", class: "btn", disabled: local.syncing, text: local.syncing ? "Syncing…" : "Sync now", onclick: () => sync(root) })),
      h("p", { class: "hint", text: `Last sync ${when(data.lastSync?.at)}${data.lastSync?.since ? ` (Shopify orders placed since ${data.lastSync.since})` : ""}. Yoycol orders are never paid automatically: approve here, then pay on yoycol.com.` }),
      setupPanel(),
      shown.length ? h("p", { class: "small", text: `${shown.length} order(s) shown · sales from ${counted.length} real order(s): revenue ${money(total("revenue"))} · costs ${money(total("supplierCost") + total("fees"))} · profit ${money(total("profit"))}${left.length ? ` · not counted: ${left.join(", ")}` : ""}` }) : null,
      shown.length ? h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
        h("thead", {}, h("tr", {}, ["Order", "Placed", "Status", "Items", "Revenue", "Costs", "Profit", ""].map((t) => h("th", { text: t })))),
        h("tbody", {}, shown.map((o) => h("tr", {},
          h("td", {}, h("strong", { text: o.name }), o.test ? h("span", { class: "chip", style: "margin-left:6px", text: "Test" }) : null),
          h("td", { text: when(o.placedAt) }),
          h("td", {}, chip(o.status), o.issues.some((i) => i.level === "block") ? h("span", { class: "chip off", style: "margin-left:6px", text: "Blocked" }) : null),
          h("td", { text: Object.entries(o.routes).map(([r, n]) => `${n} ${ROUTE_LABEL[r] || r}`).join(" · ") || "—" }),
          h("td", { text: money(o.estimate?.revenue, o.currency) }),
          h("td", { text: `${money((o.estimate?.supplierCost || 0) + (o.estimate?.fees || 0), o.currency)}${o.estimate?.estimated ? " (est.)" : ""}` }),
          h("td", {}, h("strong", { text: money(o.estimate?.profit, o.currency) }), h("span", { class: "small muted", text: ` ${pct(o.estimate?.margin)}` })),
          h("td", {}, h("button", { class: "btn", type: "button", text: "Open", onclick: () => { local.openId = o.id; render(); } })))))),
      )
        : h("p", { class: "ok-note", text: data.orders.length ? "No orders with this status." : "No orders yet. Paid Shopify orders appear here automatically." }));
  }

  // ---------- detail ----------
  async function renderDetail(root, id) {
    fill(root, h("p", { class: "loading", text: "Loading order…" }));
    let order;
    try { order = (await api(`/orders/${id}`)).order; } catch (error) { fill(root, h("p", { class: "warn", text: error.message }), backButton()); return; }
    const reload = (res) => { if (res?.order) drawDetail(root, res.order); else renderDetail(root, id); };
    drawDetail(root, order, reload);
  }

  function backButton() {
    return h("button", { class: "btn", type: "button", text: "← All orders", onclick: () => { local.openId = null; render(); } });
  }

  function drawDetail(root, o, reload = (res) => drawDetail(root, res.order, reload)) {
    const e = o.estimate || {};
    const yoycolLines = o.lines.filter((l) => l.route === "yoycol" && l.quantity > 0);
    const manualLines = o.lines.filter((l) => ["in_house", "local_delivery", "wholesale", "other"].includes(l.route) && l.quantity > 0 && l.requiresShipping);
    fill(root,
      h("div", { class: "row" }, backButton(),
        h("button", { class: "btn", type: "button", text: "Refresh from Shopify", onclick: () => act(`/orders/${o.id}/refresh`, {}, "Updated from Shopify.", reload) }),
        o.adminUrl ? h("a", { class: "btn", href: o.adminUrl, target: "_blank", rel: "noopener", text: "Open in Shopify ↗" }) : null),
      h("div", { class: "row" }, h("h2", { text: `Order ${o.name}` }), chip(o.status), o.test ? h("span", { class: "chip", text: "Shopify test order" }) : null),
      h("p", { class: "hint", text: `Placed ${when(o.placedAt)} · Payment ${String(o.financialStatus || "").toLowerCase().replace(/_/g, " ")} · Shopify fulfillment ${String(o.fulfillmentStatus || "").toLowerCase().replace(/_/g, " ")}${o.shippingTitle ? ` · ${o.shippingTitle}` : ""}` }),
      o.issues.length ? h("div", { class: "stack" }, o.issues.map((i) => h("p", { class: i.level === "block" ? "warn" : "hint", text: i.message }))) : null,

      // Items
      h("section", { class: "panel-card stack" }, h("h3", { text: "Items" }),
        h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
          h("thead", {}, h("tr", {}, ["Item", "Qty", "Route", "Yoycol SKU / design", "Price"].map((t) => h("th", { text: t })))),
          h("tbody", {}, o.lines.map((l) => h("tr", {},
            h("td", {}, h("strong", { text: l.name }), l.code ? h("div", { class: "small muted", text: l.code }) : null, l.personalization ? h("div", { class: "small", text: `Personalization ${l.personalization}` }) : null),
            h("td", { text: l.quantity === l.orderedQuantity ? String(l.quantity) : `${l.quantity} (of ${l.orderedQuantity})` }),
            h("td", { text: ROUTE_LABEL[l.route] || l.route }),
            h("td", { class: "small", text: l.route === "yoycol" ? `${l.supplierSku || "—"} · ${l.designCode || "no design"}` : "—" }),
            h("td", { text: money(l.lineTotal, o.currency) }))))))),

      // Money
      h("section", { class: "panel-card stack" }, h("h3", { text: e.estimated ? "Profit (estimated)" : "Profit" }),
        h("div", { class: "table-wrap" }, h("table", { class: "data-table" }, h("tbody", {},
          h("tr", {}, h("td", { text: "Revenue (items + shipping charged − refunds)" }), h("td", { text: money(e.revenue, o.currency) })),
          ...Object.entries(e.parts || {}).map(([route, p]) => h("tr", {}, h("td", { text: `${ROUTE_LABEL[route] || route}: ${route === "yoycol" && e.actualYoycol ? "Yoycol's amount for this order" : `product ${money(p.product)}${p.shipping ? ` + shipping ${money(p.shipping)}` : ""}${p.verifiedCosts ? "" : " (some costs unconfirmed)"}`}` }),
            h("td", { text: `− ${money(route === "yoycol" && e.actualYoycol ? e.actualYoycol.total : p.total, o.currency)}` }))),
          h("tr", {}, h("td", { text: "Payment processing (estimated)" }), h("td", { text: `− ${money(e.fees, o.currency)}` })),
          h("tr", {}, h("td", {}, h("strong", { text: "Profit" })), h("td", {}, h("strong", { text: `${money(e.profit, o.currency)} (${pct(e.margin)})` })))))),
        h("p", { class: "hint", text: `${e.note || ""} Sales tax (${money(o.totals?.tax, o.currency)}) is collected for the state and not counted as revenue.` })),

      yoycolLines.length ? yoycolSection(o, reload) : null,
      manualLines.length ? manualSection(o, manualLines, reload) : null,

      // Hold & notes
      h("section", { class: "panel-card stack" }, h("h3", { text: "Hold & notes" }), holdControl(o, reload), notesControl(o, reload)),

      o.events?.length ? h("details", { class: "panel-card" }, h("summary", { text: `History (${o.events.length})` }),
        h("ul", { class: "small" }, o.events.map((ev) => h("li", { text: `${when(ev.at)} · ${ev.kind.replace(/_/g, " ")}${ev.detail?.storeOrderSn ? ` · ${ev.detail.storeOrderSn}` : ""}${ev.detail?.number ? ` · tracking ${ev.detail.number}` : ""}${ev.detail?.note ? ` · “${ev.detail.note}”` : ""}` })))) : null);
  }

  function yoycolSection(o, reload) {
    const y = o.yoycol;
    const section = h("section", { class: "panel-card stack" }, h("h3", { text: "Yoycol (print on demand)" }));
    const box = { append: (...nodes) => section.append(...nodes.filter(Boolean)) };
    if (!y) {
      const est = o.estimate?.parts?.yoycol;
      const note = h("input", { type: "text", placeholder: "Note (optional)", "aria-label": "Approval note", maxlength: "500" });
      box.append(
        h("p", { class: "small", text: `${o.lines.filter((l) => l.route === "yoycol" && l.quantity > 0).reduce((n, l) => n + l.quantity, 0)} item(s) to send. Estimated Yoycol cost ${money(est?.total)} (product ${money(est?.product)} + shipping ${money(est?.shipping)}).` }),
        o.history?.length ? h("p", { class: "hint", text: `Earlier attempts: ${o.history.map((s) => `${s.storeOrderSn} ${s.status}${s.error ? ` (${s.error})` : ""}`).join("; ")}` }) : null,
        o.canSubmit
          ? h("div", { class: "row" }, note, h("button", { class: "btn btn-primary", type: "button", text: "Approve & send to Yoycol", onclick: async (event) => {
              if (!window.confirm(`Send ${o.name} to Yoycol?\n\nYoycol receives it UNPAID. Nothing is charged and production doesn't start until you pay it on yoycol.com.`)) return;
              event.target.disabled = true;
              try { await act(`/orders/${o.id}/submit`, { confirm: true, note: note.value }, "Sent to Yoycol (unpaid). Pay it on yoycol.com to start production.", reload); }
              catch { event.target.disabled = false; }
            } }))
          : h("p", { class: "hint", text: o.hold ? "On hold." : o.cancelledAt ? "Cancelled in Shopify." : "Not ready to send: see the notes above." }));
      return section;
    }
    box.append(
      h("div", { class: "row" }, h("span", { class: "chip navy", text: y.statusLabel || y.status }), h("span", { class: "small", text: `Order number ${y.storeOrderSn}${y.yoycolOrderNo ? ` · Yoycol ${y.yoycolOrderNo}` : ""}` })),
      y.amounts?.total !== undefined && y.amounts?.total !== null ? h("p", { class: "small", text: `Yoycol amount: ${money(y.amounts.total)} (goods ${money(y.amounts.goods)}, shipping ${money(y.amounts.shipping)}, tax ${money(y.amounts.taxes)})` }) : null,
      y.error ? h("p", { class: "warn", text: y.error }) : null,
      ["unpaid", "need_approval"].includes(y.status) ? h("p", { class: "ok-note", text: y.status === "need_approval" ? "Yoycol needs something fixed before this order can be paid. Open it on yoycol.com." : "Waiting for your payment on yoycol.com. Production starts after you pay." }) : null,
      y.packages?.length ? h("ul", { class: "small" }, y.packages.map((p) => h("li", {}, `Tracking ${p.number || "pending"}${p.company ? ` (${p.company})` : ""}${p.shopifyFulfilled ? " · added to Shopify, customer emailed" : " · not yet in Shopify"} `,
        p.url ? h("a", { href: p.url, target: "_blank", rel: "noopener", text: "track ↗" }) : null))) : null,
      h("div", { class: "row" },
        h("a", { class: "btn", href: YOYCOL_ORDERS, target: "_blank", rel: "noopener", text: "Open Yoycol orders ↗" }),
        h("button", { class: "btn", type: "button", text: "Check Yoycol now", onclick: () => act(`/orders/${o.id}/yoycol/refresh`, {}, "Checked Yoycol.", reload) }),
        ["unpaid", "need_approval"].includes(y.status) ? h("button", { class: "btn", type: "button", text: "Cancel unpaid Yoycol order", onclick: () => {
          if (window.confirm(`Cancel ${y.storeOrderSn} at Yoycol? It's unpaid, so nothing is refunded or charged. The Shopify order isn't changed.`)) act(`/orders/${o.id}/yoycol/cancel`, { confirm: true }, "Cancelled at Yoycol.", reload).catch(() => {});
        } }) : null,
        y.status === "unknown" ? h("button", { class: "btn", type: "button", text: "It's not in Yoycol", onclick: () => {
          if (window.confirm(`Only continue if you checked Yoycol's Orders page and ${y.storeOrderSn} is NOT there. The order can then be approved again under a new number.`)) act(`/orders/${o.id}/yoycol/not-received`, { confirm: true }, "Marked as not received.", reload).catch(() => {});
        } }) : null));
    return section;
  }

  function manualSection(o, lines, reload) {
    const picks = lines.map((l) => ({ l, box: h("input", { type: "checkbox", checked: true }) }));
    const number = h("input", { type: "text", placeholder: "Tracking number (optional)", maxlength: "80" });
    const company = h("input", { type: "text", placeholder: "Carrier, e.g. USPS", maxlength: "80" });
    const notify = h("input", { type: "checkbox", checked: true });
    return h("section", { class: "panel-card stack" }, h("h3", { text: "In-house, local delivery & wholesale" }),
      h("p", { class: "hint", text: "Ship or deliver these yourself (or order them from the wholesaler), then record it here. Shopify marks them fulfilled and, if ticked, emails the customer." }),
      h("ul", { class: "stack" }, picks.map(({ l, box }) => h("li", {}, h("label", { class: "row" }, box, h("span", { text: `${l.quantity} × ${l.name} (${ROUTE_LABEL[l.route]})` }))))),
      h("div", { class: "row" }, number, company, h("label", { class: "row" }, notify, h("span", { class: "small", text: "Email the customer" }))),
      h("button", { class: "btn btn-primary", type: "button", text: "Mark selected as fulfilled", onclick: () => {
        const chosen = picks.filter((p) => p.box.checked).map((p) => ({ lineItemId: p.l.id, quantity: p.l.quantity }));
        if (!chosen.length) return toast("Choose at least one item.", true);
        if (!window.confirm(`Mark ${chosen.length} item(s) as fulfilled in Shopify?`)) return;
        act(`/orders/${o.id}/fulfill`, { confirm: true, lines: chosen, notifyCustomer: notify.checked, tracking: number.value ? { number: number.value, company: company.value } : null }, "Fulfilled in Shopify.", reload).catch(() => {});
      } }));
  }

  function holdControl(o, reload) {
    const reason = h("input", { type: "text", placeholder: "Reason", maxlength: "300", value: o.holdReason || "" });
    return o.hold
      ? h("div", { class: "row" }, h("span", { class: "chip off", text: `On hold${o.holdReason ? `: ${o.holdReason}` : ""}` }), h("button", { class: "btn", type: "button", text: "Release hold", onclick: () => act(`/orders/${o.id}/hold`, { hold: false }, "Hold released.", reload) }))
      : h("div", { class: "row" }, reason, h("button", { class: "btn", type: "button", text: "Put on hold", onclick: () => act(`/orders/${o.id}/hold`, { hold: true, reason: reason.value }, "On hold.", reload) }));
  }

  function notesControl(o, reload) {
    const area = h("textarea", { rows: "3", maxlength: "2000", "aria-label": "Order notes", style: "width:100%" });
    area.value = o.notes || "";
    return h("div", { class: "stack" }, area, h("button", { class: "btn", type: "button", text: "Save notes", onclick: () => act(`/orders/${o.id}/notes`, { notes: area.value }, "Notes saved.", reload) }));
  }

  S.registerView("orders", () => { local.openId = null; render(); });
})();
