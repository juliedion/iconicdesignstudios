"use strict";

// Placement Library, Quality Review and Shipping & Fulfillment views, plus shared panels
// (quality checks, market pricing) used by the Products and Workflows pages.

(function () {
  const S = window.Studio;
  const { h, api, toast, money } = S;
  const $ = (selector) => document.querySelector(selector);
  const fill = (node, ...children) => { node.replaceChildren(...children.flat().filter(Boolean)); return node; };
  const STATUS_CLASS = { pass: "approved", warn: "needs_review", fail: "rejected", verified: "approved", unverified: "needs_review" };
  const chip = (status, text) => h("span", { class: `status ${STATUS_CLASS[status] || ""}`, text: text || status });
  const field = (label, control) => h("label", { class: "field" }, h("span", { text: label }), control);
  const shortName = (name) => String(name || "").split("|")[0].trim();
  const local = { yoycolLocation: "" };

  // ---------- shared: quality panel ----------
  function qualityPanel(customizedId, review, { onChange } = {}) {
    const box = h("div", { class: "stack" });
    const render = (r) => {
      const unknownWords = (r?.checks || []).filter((c) => c.id === "spelling" && c.status === "warn" && /Not in the dictionary: /.test(c.detail))
        .flatMap((c) => c.detail.replace(/^Not in the dictionary: /, "").split(".")[0].split(",").map((w) => w.trim()).filter(Boolean));
      fill(box,
        h("div", { class: "actions" },
          r?.status ? chip(r.status, `Quality: ${r.status}`) : h("span", { class: "muted small", text: "Not reviewed yet." }),
          r?.reviewedAt ? h("span", { class: "muted small", text: `Checked ${S.when(r.reviewedAt)}` }) : null,
          h("button", { class: "btn", type: "button", text: r?.status ? "Re-run review" : "Run quality review", onclick: run })),
        r?.checks?.length ? h("ul", { class: "plain-list" }, r.checks.map((c) => h("li", { class: "small" }, chip(c.status), " ", h("strong", { text: c.label }), ` · ${c.detail}`))) : null,
        unknownWords.length ? h("button", { class: "link-btn", type: "button", text: `These words are intended: ${unknownWords.join(", ")}`, onclick: async () => {
          await api("/quality/allow-words", { method: "POST", body: JSON.stringify({ words: unknownWords }) });
          toast("Saved. Spelling won't flag these again.");
          run();
        } }) : null);
    };
    async function run() {
      try {
        const { review: fresh } = await api(`/customized/${customizedId}/quality-review`, { method: "POST", body: "{}" });
        render(fresh);
        onChange?.(fresh);
      } catch (error) { toast(error.message, true); }
    }
    render(review);
    return box;
  }

  // ---------- shared: market pricing panel ----------
  function marketPanel(customized, { onApplied } = {}) {
    const box = h("div", { class: "stack" });
    const strategy = h("select", {}, ["balanced", "market", "margin"].map((s) => h("option", { value: s, text: { balanced: "Balanced (market + margin)", market: "Match the market", margin: "Target margin only" }[s] })));
    async function load() {
      fill(box, h("p", { class: "loading", text: "Loading market prices…" }));
      try {
        const rec = await api(`/customized/${customized.id}/market-price?strategy=${strategy.value || ""}`);
        if (!strategy.dataset.set) { strategy.value = rec.strategy; strategy.dataset.set = "1"; }
        const comps = rec.comps;
        const research = h("button", { class: "btn", type: "button", text: comps ? "Refresh market prices (~1¢)" : "Research market prices (~1¢)" });
        research.addEventListener("click", async () => {
          if (!window.confirm("Research comparable retail prices with Perplexity? Estimated cost about 1¢.")) return;
          research.disabled = true;
          try { await api(`/market/${customized.supplier_product_id}`, { method: "POST", body: JSON.stringify({ confirm: true }) }); await load(); }
          catch (error) { toast(error.message, true); research.disabled = false; }
        });
        const apply = h("button", { class: "btn btn-primary", type: "button", text: "Apply recommended prices" });
        apply.addEventListener("click", async () => {
          try {
            await api(`/customized/${customized.id}/market-price`, { method: "POST", body: JSON.stringify({ strategy: strategy.value }) });
            toast("Prices updated.");
            onApplied?.();
            load();
          } catch (error) { toast(error.message, true); }
        });
        const s = comps?.summary;
        fill(box,
          h("div", { class: "form-grid" }, field("Pricing strategy", strategy)),
          s?.count ? h("p", { class: "small", text: `${s.count} comparable listings (${S.when(comps.created_at)}): typical $${s.low}–$${s.high}, median $${s.median}.${comps.notes ? ` ${comps.notes}` : ""}` })
            : h("p", { class: "hint", text: "No market research yet for this product: prices use your target margin." }),
          comps?.comps?.length ? h("details", {}, h("summary", { class: "small", text: "Comparable listings" }),
            h("ul", { class: "plain-list" }, comps.comps.map((c) => h("li", { class: "small" }, h("a", { href: c.url, target: "_blank", rel: "noopener noreferrer", text: `${c.title || c.retailer}` }), ` · ${money(c.price)}${c.outlier ? " (outlier, ignored)" : ""}`)))) : null,
          h("div", { class: "table-wrap stack-mobile plain" }, h("table", {},
            h("thead", {}, h("tr", {}, ["Variant", "Current", "Floor (min margin)", "Target margin", "Recommended", "Margin", ""].map((t) => h("th", { text: t })))),
            h("tbody", {}, rec.rows.map((r) => h("tr", {},
              h("td", { text: [r.color, r.size].filter(Boolean).join(" / ") || r.sku }),
              h("td", { class: "num", text: money(r.currentPrice) }),
              h("td", { class: "num", text: r.ok ? money(r.floorPrice) : "—" }),
              h("td", { class: "num", text: r.ok ? money(r.targetPrice) : "—" }),
              h("td", { class: "num" }, h("strong", { text: r.ok ? money(r.price) : "—" })),
              h("td", { class: "num", text: r.ok ? `${Math.round(r.margin * 1000) / 10}%` : "—" }),
              h("td", { class: "small" }, r.ok ? [r.basis, ...(r.flags || [])].join(" ") : h("span", { class: "bad", text: r.reason }))))))),
          h("div", { class: "actions" }, research, apply));
      } catch (error) { fill(box, h("p", { class: "warn", text: error.message })); }
    }
    strategy.addEventListener("change", load);
    load();
    return box;
  }

  // ---------- Placement Library ----------
  async function renderPlacements(productId = null) {
    const root = $("#placements-root");
    if (productId) return renderPlacementDetail(root, productId);
    fill(root, h("div", { class: "loading", text: "Loading placement library…" }));
    let data;
    try { data = await api("/placements"); } catch (error) { fill(root, h("div", { class: "empty", text: error.message })); return; }
    const onlyReview = h("input", { type: "checkbox", checked: true });
    const grid = h("div", { class: "coll-grid" });
    const draw = () => fill(grid, data.products.filter((p) => !onlyReview.checked || p.unverified).map((p) =>
      h("button", { type: "button", class: "coll-card", onclick: () => renderPlacements(p.id) },
        S.img(p.image_url, p.name),
        h("div", { class: "meta" }, h("strong", { text: shortName(p.name) }),
          h("div", { class: "muted small", text: `${p.areaCount} print area${p.areaCount === 1 ? "" : "s"}${p.customized_count ? ` · used ${p.customized_count}×` : ""}${p.selected ? " · selected" : ""}` }),
          h("div", { class: "actions", style: "margin-top:6px" }, p.profiles.map((pr) => chip(pr.status, `${pr.label}: ${pr.status}${pr.wrap ? " · wrap" : ""}`)))))));
    onlyReview.addEventListener("change", draw);
    draw();
    fill(root, h("div", { class: "stack" },
      h("p", { class: "muted", text: `Saved artwork positions for each Yoycol product. ${data.summary.needsReview} of ${data.summary.products} products have placements that still need a check against a real mockup. Unverified placements are flagged in quality review.` }),
      h("label", { class: "field check-field" }, onlyReview, h("span", { text: "Only show products that need review" })),
      grid));
  }

  async function renderPlacementDetail(root, productId) {
    fill(root, h("div", { class: "loading", text: "Loading…" }));
    let data;
    try { data = await api(`/placements/${productId}`); } catch (error) { fill(root, h("div", { class: "empty", text: error.message })); return; }
    const { product, profiles, mockups } = data;
    const cards = profiles.map((profile) => {
      const area = product.print_areas.find((a) => a.placement === profile.placement);
      const z = { ...profile.zone };
      const canvas = h("canvas", { width: 360, height: 360, style: "background:#fff;border:1px solid var(--line);border-radius:8px;max-width:100%" });
      const drawZone = () => {
        const ctx = canvas.getContext("2d");
        const scale = 340 / Math.max(area.printAreaWidth, area.printAreaHeight);
        const ox = (360 - area.printAreaWidth * scale) / 2;
        const oy = (360 - area.printAreaHeight * scale) / 2;
        ctx.clearRect(0, 0, 360, 360);
        ctx.fillStyle = "#F4EFE6"; ctx.fillRect(ox, oy, area.printAreaWidth * scale, area.printAreaHeight * scale);
        ctx.strokeStyle = "#94A3B8"; ctx.strokeRect(ox, oy, area.printAreaWidth * scale, area.printAreaHeight * scale);
        ctx.fillStyle = "rgba(224,9,122,0.18)"; ctx.strokeStyle = "#E0097A"; ctx.lineWidth = 2;
        const x = ox + (z.x - z.maxWidth / 2) * scale;
        const y = oy + (z.y - z.maxHeight / 2) * scale;
        ctx.fillRect(x, y, z.maxWidth * scale, z.maxHeight * scale); ctx.strokeRect(x, y, z.maxWidth * scale, z.maxHeight * scale);
        ctx.fillStyle = "#1B3F66"; ctx.font = "12px sans-serif";
        ctx.fillText(`${area.printAreaWidth} × ${area.printAreaHeight} px print area`, 8, 352);
      };
      const num = (key) => {
        const input = h("input", { type: "number", min: "0", step: "1", value: String(z[key]) });
        input.addEventListener("input", () => { z[key] = Number(input.value) || 0; drawZone(); });
        return input;
      };
      const notes = h("input", { type: "text", maxlength: "300", value: profile.notes || "" });
      const checked = h("input", { type: "checkbox" });
      const save = async (status) => {
        try {
          await api(`/placements/${product.id}/${encodeURIComponent(profile.placement)}`, { method: "PUT", body: JSON.stringify({
            zone: z, status, checkedMockup: checked.checked, notes: notes.value, source: status === "verified" ? "approved_mockup" : "manual",
            verifiedCustomizedId: mockups[0]?.customized_id || null
          }) });
          toast(status === "verified" ? "Placement verified." : "Placement saved (unverified).");
          renderPlacementDetail(root, productId);
        } catch (error) { toast(error.message, true); }
      };
      queueMicrotask(drawZone);
      return h("div", { class: "panel-card stack" },
        h("div", { class: "actions" }, h("h3", { style: "margin:0", text: profile.label }), chip(profile.status), h("span", { class: "muted small", text: `source: ${profile.source.replace("_", " ")}` }), profile.wrap ? h("span", { class: "chip pink", text: "Wrap-around area" }) : null),
        profile.notes ? h("p", { class: "hint", text: profile.notes }) : null,
        h("div", { class: "split" }, canvas,
          h("div", { class: "stack" },
            h("p", { class: "hint", text: "The pink box is where artwork is fitted (centre and maximum size, in print-area pixels). Artwork is scaled to fit inside it and centred on it." }),
            h("div", { class: "form-grid" }, field("Centre X", num("x")), field("Centre Y", num("y")), field("Max width", num("maxWidth")), field("Max height", num("maxHeight"))),
            field("Notes", notes),
            h("label", { class: "field check-field" }, checked, h("span", { text: "I checked a real Yoycol mockup and the artwork sits correctly" })),
            h("div", { class: "actions" }, h("button", { class: "btn btn-primary", type: "button", text: "Save as verified", onclick: () => save("verified") }), h("button", { class: "btn", type: "button", text: "Save as unverified", onclick: () => save("unverified") })))));
    });
    fill(root, h("div", { class: "stack" },
      h("div", { class: "actions" }, h("button", { class: "btn", type: "button", onclick: () => renderPlacements(), text: "← All products" })),
      h("div", {}, h("h2", { style: "margin:0;font-family:var(--serif);font-weight:500;font-size:28px;color:var(--navy)", text: shortName(product.name) }), h("p", { class: "muted small", text: `Yoycol ${product.external_id} · ${product.product_code || ""}` })),
      cards,
      h("div", { class: "panel-card stack" }, h("h3", { text: "Real Yoycol mockups on this product" }),
        mockups.length ? mockups.map((m) => h("div", { class: "stack" }, h("strong", { class: "small", text: `${m.code} ${m.name}` }),
          h("div", { class: "mockups" }, (m.mockups || []).slice(0, 4).map((x) => h("figure", { style: "margin:0;width:180px" }, S.img(x.url, x.view), h("figcaption", { class: "muted small", text: x.view })))))) :
          h("p", { class: "hint", text: "No mockups yet. Create one product in the Customizer or a workflow, check its mockup, then verify the placement here." }))));
  }

  // ---------- Quality Review ----------
  async function renderQuality() {
    const root = $("#quality-root");
    const status = h("select", {}, h("option", { value: "", text: "All reviewed products" }), ["fail", "warn", "pass"].map((s) => h("option", { value: s, text: { fail: "Failed", warn: "Warnings", pass: "Passed" }[s] })));
    const list = h("div", { class: "stack" });
    async function load() {
      fill(list, h("div", { class: "loading", text: "Loading…" }));
      const { products } = await api(`/quality${status.value ? `?status=${status.value}` : ""}`);
      const reviewed = products.filter((p) => p.quality_review?.status);
      fill(list, reviewed.length ? reviewed.map((p) => h("details", { class: "panel-card" },
        h("summary", {}, chip(p.quality_review.status), " ", h("strong", { text: `${p.code} ${p.name}` }), h("span", { class: "muted small", text: ` · ${p.approval_status}` })),
        qualityPanel(p.id, p.quality_review, { onChange: load }))) : h("p", { class: "hint", text: "No reviewed products yet. Reviews run automatically when a workflow prices a product, or from a product's page." }));
    }
    status.addEventListener("change", load);
    fill(root, h("div", { class: "stack" },
      h("p", { class: "muted", text: "Automatic checks for placement, cropping, resolution, readability, contrast, spelling, duplicates and intellectual-property risk. A failed check blocks approval unless you override it. These checks help, but always look at the real mockups too." }),
      h("div", { class: "form-grid" }, field("Show", status)), list));
    load().catch((error) => fill(list, h("p", { class: "warn", text: error.message })));
  }

  // ---------- Shipping & Fulfillment ----------
  // Fulfillment locations (which Shopify location / shipping profile each provider uses) and the bulk inventory
  // reassignment preview. Changes run only after "Approve" and use the exact previewed plan.
  async function locationCards() {
    let data;
    try { data = await api("/fulfillment/locations"); }
    catch (error) { return [h("div", { class: "panel-card stack" }, h("h3", { text: "Fulfillment locations" }), h("p", { class: "warn", text: error.message }))]; }
    const usable = (data.locations || []).filter((l) => l.active && l.online && !l.app);
    local.yoycolLocation = data.config.routes.yoycol?.locationId || "";
    const selects = {};
    const rows = Object.entries(data.labels).map(([route, label]) => {
      const current = data.config.routes[route] || {};
      const loc = h("select", {}, h("option", { value: "", text: "Not set" }), usable.map((l) => h("option", { value: l.id, text: l.name })));
      loc.value = current.locationId || "";
      const prof = h("select", {}, h("option", { value: "", text: "Don't change shipping profile" }), (data.profiles || []).map((p) => h("option", { value: p.id, text: `${p.name}${p.default ? " (default)" : ""}` })));
      prof.value = current.profileId || "";
      selects[route] = { loc, prof };
      return h("tr", {}, h("td", { text: label }), h("td", {}, loc), h("td", {}, prof));
    });
    const save = h("button", { class: "btn btn-primary", type: "button", text: "Save locations", onclick: async () => {
      const routes = {};
      for (const [route, { loc, prof }] of Object.entries(selects)) if (loc.value) routes[route] = { locationId: loc.value, profileId: prof.value || null };
      try { await api("/fulfillment/locations", { method: "PUT", body: JSON.stringify({ routes, suppliers: data.config.suppliers || {} }) }); toast("Fulfillment locations saved."); }
      catch (error) { toast(error.message, true); }
    } });
    const apps = (data.locations || []).filter((l) => l.app);
    const locationsCard = h("div", { class: "panel-card stack" }, h("h3", { text: "Fulfillment locations" }),
      h("p", { class: "hint", text: "Choose the Shopify location each provider's products are stocked at, and the shipping profile they belong to. New Studio drafts are assigned automatically when they're created. App-managed locations such as PrintKK can't be chosen." }),
      data.error ? h("p", { class: "warn", text: data.error }) : null,
      h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, h("tr", {}, ["Provider", "Shopify location", "Shipping profile"].map((t) => h("th", { text: t })))), h("tbody", {}, rows))),
      apps.length ? h("p", { class: "hint", text: `Not selectable (app-managed): ${apps.map((l) => `${l.name} (${l.app})`).join(", ")}.` }) : null,
      Object.keys(data.config.suppliers || {}).length ? h("p", { class: "hint", text: `Supplier-specific locations: ${Object.entries(data.config.suppliers).map(([id, v]) => `${id} → ${v.locationName}`).join(", ")}.` }) : null,
      save);

    const out = h("div", { class: "stack" });
    const preview = h("button", { class: "btn", type: "button", text: "Preview inventory changes (read-only)", onclick: async () => {
      fill(out, h("p", { class: "loading", text: "Reading each product's stock locations from Shopify…" }));
      try {
        const plan = await api("/fulfillment/inventory-plan");
        const actionable = plan.rows.filter((r) => !r.blocked.length && r.changes);
        const approve = h("button", { class: "btn btn-primary", type: "button", text: `Approve all ${actionable.length} product(s)`, disabled: !actionable.length || plan.missingPermissions.length > 0, onclick: async () => {
          if (!window.confirm(`Apply ${plan.changes} inventory and shipping-profile change(s) to ${actionable.length} Shopify product(s)?\n\nOnly stock locations and shipping profiles change. Nothing is published, priced or ordered.`)) return;
          approve.disabled = true;
          try { const r = await api("/fulfillment/inventory-plan", { method: "POST", body: JSON.stringify({ confirm: true, hash: plan.hash }) }); toast(`Updated ${r.results.filter((x) => x.changed).length} product(s).`); preview.click(); }
          catch (error) { toast(error.message, true); approve.disabled = false; }
        } });
        const describe = (v) => [v.activate.length ? `add ${v.activate.map((l) => l.name).join(", ")}` : null, v.deactivate.length ? `remove ${v.deactivate.map((l) => l.name).join(", ")}` : null, v.joinProfile ? "move to shipping profile" : null].filter(Boolean).join(" · ") || "no change";
        fill(out,
          plan.missingPermissions.length ? h("p", { class: "warn", text: `The Shopify app needs ${plan.missingPermissions.join(", ")} before these changes can be applied. The preview still works.` }) : null,
          h("p", { class: "hint", text: `${plan.rows.length} product(s) · ${plan.readyCount} already correct (ready to publish) · ${plan.changes} change(s) to approve.` }),
          h("div", { class: "table-wrap" }, h("table", {},
            h("thead", {}, h("tr", {}, ["Product", "Provider", "Stocked at now", "Target", "Changes", "Status"].map((t) => h("th", { text: t })))),
            h("tbody", {}, plan.rows.map((r) => h("tr", {},
              h("td", { text: `${r.code}${r.title ? ` · ${r.title}` : ""}` }),
              h("td", { text: r.route }),
              h("td", { text: [...new Set(r.variants.flatMap((v) => v.currently))].join(", ") || "none" }),
              h("td", { text: `${r.target || "not set"}${r.profile ? ` · ${r.profile}` : ""}` }),
              h("td", { text: r.variants.length ? [...new Set(r.variants.map(describe))].join("; ") : "—" }),
              h("td", {}, chip(r.ready ? "pass" : r.blocked.length ? "fail" : "warn", r.ready ? "ready" : r.blocked.length ? "blocked" : "needs approval"), r.blocked.length ? ` ${r.blocked.join(" ")}` : "", r.warnings ? ` ${r.warnings.join(" ")}` : "")))))),
          approve);
      } catch (error) { fill(out, h("p", { class: "warn", text: error.message })); }
    } });
    const inventoryCard = h("div", { class: "panel-card stack" }, h("h3", { text: "Inventory locations" }),
      h("p", { class: "hint", text: "Checks every Studio product against its provider's location and shipping profile, and lists exactly what would change. One approval applies them all. Physical stock is never removed automatically; untracked made-to-order items can move freely. A product is ready to publish only when this shows it as ready." }),
      preview, out);
    return [locationsCard, inventoryCard];
  }

  async function renderFulfillment() {
    const root = $("#fulfillment-root");
    fill(root, h("div", { class: "loading", text: "Loading…" }));
    let data;
    try { data = await api("/fulfillment/routes"); } catch (error) { fill(root, h("div", { class: "empty", text: error.message })); return; }
    const ROUTE_TO_FULFILLMENT = { yoycol: "print_on_demand", in_house: "in_house", local_delivery: "local_delivery", wholesale: "wholesale" };

    const routesTable = h("div", { class: "table-wrap" }, h("table", {},
      h("thead", {}, h("tr", {}, ["Product", "Route", ""].map((t) => h("th", { text: t })))),
      h("tbody", {}, data.products.map((p) => {
        const select = h("select", {}, Object.entries(data.routes).filter(([key]) => key !== "wholesale" || p.supplier_id !== "yoycol").map(([key, r]) => h("option", { value: key, text: r.label })));
        select.value = p.route;
        select.addEventListener("change", async () => {
          try { await api(`/customized/${p.id}/fulfillment`, { method: "PUT", body: JSON.stringify({ fulfillment: ROUTE_TO_FULFILLMENT[select.value] }) }); toast("Route saved. Update the Shopify draft to refresh it there."); }
          catch (error) { toast(error.message, true); }
        });
        return h("tr", {}, h("td", { text: `${p.code} ${p.name}` }), h("td", {}, select), h("td", { class: "small muted", text: data.routes[p.route]?.note || "" }));
      }))));

    // Local delivery: the Studio's copy of Shopify's settings, used to explain and test routing. Shopify decides at checkout.
    const ld = data.localDelivery || {};
    const ldEnabled = h("input", { type: "checkbox", checked: Boolean(ld.enabled) });
    const ldMode = h("select", {}, h("option", { value: "radius", text: "Distance (delivery radius)" }), h("option", { value: "zip", text: "ZIP codes" }));
    ldMode.value = ld.mode || "radius";
    const ldState = h("input", { type: "text", maxlength: "2", value: ld.homeState || "NY", style: "width:5em" });
    const ldNotes = h("input", { type: "text", maxlength: "300", value: ld.notes || "" });
    // Not saved yet: pre-fill the zones you described for Shop location so saving them is one click.
    const zonesStart = ld.stored && ld.zones?.length ? ld.zones : [{ name: "Zone 1", upToMiles: 6, fee: 5, minOrder: 20 }, { name: "Zone 2", upToMiles: 15, fee: 20, minOrder: 20 }];
    const zoneBody = h("tbody");
    const zoneInput = (value, attrs = {}) => h("input", { type: "number", min: "0", step: "0.01", value: String(value ?? ""), style: "width:7em", ...attrs });
    const addZoneRow = (zone = {}) => {
      const row = h("tr", {});
      const name = h("input", { type: "text", maxlength: "40", value: zone.name || `Zone ${zoneBody.children.length + 1}`, style: "width:8em" });
      const upTo = zoneInput(zone.upToMiles, { step: "0.1" });
      const fee = zoneInput(zone.fee);
      const min = zoneInput(zone.minOrder);
      const drop = h("button", { class: "btn", type: "button", text: "Delete zone", onclick: () => zoneBody.removeChild(row) });
      row.append(h("td", {}, name), h("td", {}, upTo), h("td", {}, fee), h("td", {}, min), h("td", {}, drop));
      row.read = () => ({ name: name.value, upToMiles: upTo.value, fee: fee.value, minOrder: min.value });
      zoneBody.append(row);
    };
    zonesStart.forEach(addZoneRow);
    const addZone = h("button", { class: "btn", type: "button", text: "Add zone", onclick: () => addZoneRow() });
    const ldZips = h("textarea", { rows: "3", placeholder: "ZIP codes you deliver to, e.g. 12345, 12346" });
    ldZips.value = (ld.zips || []).join(", ");
    const ldZipFee = zoneInput(ld.zipFee ?? 0);
    const ldZipMin = zoneInput(ld.zipMinOrder ?? 0);
    const radiusBox = h("div", { class: "stack" },
      h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, h("tr", {}, ["Zone", "Up to (miles)", "Delivery fee $", "Minimum order $", ""].map((t) => h("th", { text: t })))), zoneBody)),
      addZone,
      h("p", { class: "hint", text: "Each zone starts where the previous one ends (e.g. Zone 2 covers 6–15 miles). Distance-based delivery only reaches addresses in the same state as Shop location." }));
    const zipBox = h("div", { class: "form-grid" }, field("ZIP codes", ldZips), field("Delivery fee ($)", ldZipFee), field("Minimum order ($)", ldZipMin));
    const syncMode = () => { radiusBox.hidden = ldMode.value !== "radius"; zipBox.hidden = ldMode.value !== "zip"; };
    ldMode.addEventListener("change", syncMode);
    syncMode();
    const ldSave = h("button", { class: "btn btn-primary", type: "button", text: "Save local delivery", onclick: async () => {
      try {
        const body = { enabled: ldEnabled.checked, mode: ldMode.value, homeState: ldState.value, notes: ldNotes.value,
          zones: [...zoneBody.children].map((row) => row.read()), zips: ldZips.value, zipFee: ldZipFee.value, zipMinOrder: ldZipMin.value };
        const { localDelivery } = await api("/fulfillment/local-delivery", { method: "PUT", body: JSON.stringify(body) });
        toast(localDelivery.mode === "radius" ? `Saved ${localDelivery.zones.length} delivery zone(s).` : `Saved ${localDelivery.zips.length} ZIP codes.`);
      } catch (error) { toast(error.message, true); }
    } });

    const simLines = h("textarea", { rows: "4", placeholder: "One SKU per line, e.g.\nICP000002-WHITE-U\nICP000005-WHITE-20OZ" });
    const simMethod = h("select", {}, ["Free shipping", "Local delivery"].map((m) => h("option", { value: m, text: m })));
    const simZip = h("input", { type: "text", maxlength: "5", placeholder: "ZIP" });
    const simMiles = h("input", { type: "number", min: "0", step: "0.1", placeholder: "miles" });
    const simState = h("input", { type: "text", maxlength: "2", placeholder: "NY" });
    const simSubtotal = h("input", { type: "number", min: "0", step: "0.01", placeholder: "$" });
    const simOut = h("div", { class: "stack" });
    const simulate = h("button", { class: "btn btn-primary", type: "button", text: "Test routing", onclick: async () => {
      try {
        const lines = simLines.value.split(/\n+/).map((l) => l.trim()).filter(Boolean).map((line) => {
          const [sku, service] = line.split("@").map((x) => x.trim());
          return { sku, fulfillmentService: service || null };
        });
        const r = await api("/fulfillment/simulate", { method: "POST", body: JSON.stringify({ lines, shippingMethod: simMethod.value, zip: simZip.value, distanceMiles: simMiles.value, state: simState.value, subtotal: simSubtotal.value }) });
        const ldr = r.localDelivery;
        fill(simOut, r.warnings.map((w) => h("p", { class: "warn", text: w })),
          ldr ? h("p", { class: ldr.eligible ? "ok-note" : "hint", text: ldr.eligible ? `Local delivery available: ${ldr.zone ? `${ldr.zone} (${ldr.zoneLabel}), ` : ""}$${ldr.fee.toFixed(2)} fee${ldr.minOrder ? `, $${ldr.minOrder.toFixed(2)} minimum` : ""}.` : `Local delivery not offered for this cart.${ldr.shipping?.length ? ` Instead: ${ldr.shipping.join(" ")}` : ""}` }) : null,
          ldr ? h("p", { class: "hint", text: ldr.sourceOfTruth }) : null,
          h("ul", { class: "plain-list" }, r.lines.map((l) => h("li", { class: "small" }, chip(l.ok ? "pass" : "fail", l.route), ` ${l.sku || l.variantId}${l.code ? ` (${l.code})` : ""} · ${l.detail}`))));
      } catch (error) { toast(error.message, true); }
    } });

    const auditOut = h("div", { class: "stack" });
    const shipFrom = h("select", {}, h("option", { value: "", text: "Run the audit to choose a ship-from location" }));
    const planOut = h("div", { class: "stack" });
    const runAudit = h("button", { class: "btn", type: "button", text: "Run Shopify audit (read-only)", onclick: async () => {
      fill(auditOut, h("p", { class: "loading", text: "Checking Shopify…" }));
      try {
        const a = await api("/fulfillment/audit");
        if (a.locations?.ok) fill(shipFrom, h("option", { value: "", text: "Choose a ship-from location" }), a.locations.data.filter((l) => l.isActive && !l.isFulfillmentService).map((l) => h("option", { value: l.id, text: l.name })));
        if (a.locations?.ok && local.yoycolLocation && !shipFrom.value) { shipFrom.value = local.yoycolLocation; showPlan(); }
        fill(auditOut,
          a.scopes.missing.length ? h("p", { class: "warn", text: `The Shopify app needs these extra read permissions for a full audit: ${a.scopes.missing.join(", ")}. In the Shopify Dev Dashboard, open "Iconic Studio" → Versions → add the scopes, release, then approve the update in your store.` }) : null,
          a.issues.map((i) => h("p", { class: i.level === "error" ? "bad" : i.level === "warn" ? "warn" : "hint", text: i.message })),
          a.profiles?.ok ? h("div", {}, h("strong", { class: "small", text: "Shipping profiles" }), h("ul", { class: "plain-list" }, a.profiles.data.map((p) => h("li", { class: "small", text: `${p.name}${p.default ? " (default)" : ""} · ${p.productVariantsCount?.count ?? "?"} variants · ${p.activeMethodDefinitionsCount} rates` })))) : a.profiles ? h("p", { class: "warn", text: a.profiles.error }) : null,
          a.locations?.ok ? h("div", {}, h("strong", { class: "small", text: "Locations & fulfillment services" }), h("ul", { class: "plain-list" }, a.locations.data.map((l) => h("li", { class: "small", text: `${l.name}${l.isFulfillmentService ? ` · fulfillment service: ${l.fulfillmentService?.serviceName || "app"}` : ""}${l.isActive ? "" : " (inactive)"}` })))) : null,
          a.connection ? h("p", { class: "hint", text: `Connected to ${a.connection.store || "?"} (${a.connection.storeName || "?"}) as app "${a.connection.app || "?"}"${a.connection.appHandle ? ` (${a.connection.appHandle})` : ""} · API ${a.connection.apiVersion}${a.connection.configuredIsAlias ? ` · reached through ${a.connection.configuredStore}, an alias of the same store` : ""}` }) : null,
          h("div", {}, h("strong", { class: "small", text: "Permissions" }), h("ul", { class: "plain-list" },
            h("li", { class: "small", text: `Granted to this store's installation: ${a.scopes.granted.join(", ") || "none"}` }),
            h("li", { class: "small", text: `Carried by a freshly issued token: ${a.scopes.token?.join(", ") || "(Shopify didn't report scopes)"}` }),
            a.scopes.onlyInstalled?.length ? h("li", { class: "small", text: `Installed but not on the token: ${a.scopes.onlyInstalled.join(", ")}` }) : null,
            a.scopes.onlyInToken?.length ? h("li", { class: "small", text: `On the token but not installed: ${a.scopes.onlyInToken.join(", ")}` }) : null,
            a.scopes.locationTest ? h("li", { class: "small" }, chip(a.scopes.locationTest.ok ? "pass" : "warn"), ` Location access test: ${a.scopes.locationTest.message}`) : null)),
          a.products.length ? h("div", {}, h("strong", { class: "small", text: "Studio products in Shopify" }), h("ul", { class: "plain-list" }, a.products.map((p) => {
            const tagText = { tagged: `route ${p.route} (tagged)`, missing: `route ${p.route} expected · not tagged in Shopify`, mismatch: `tagged "${p.metafieldRoute}" · Studio expects ${p.route}`, unknown: `route ${p.route} expected · tag unknown (Shopify read failed)` }[p.tag] || `route ${p.route}`;
            const stock = p.locations ? `stocked at: ${p.locations.join(", ") || "none"}` : p.locationsError || "";
            return h("li", { class: "small" }, chip(p.ok ? "pass" : "warn"), ` ${p.code} · ${tagText} · ${p.status || "status unknown"}${stock ? ` · ${stock}` : ""}${p.channels ? ` · sales channels: ${p.channels.join(", ") || "none (not published)"}` : ""}${p.error ? ` · ${p.error}` : ""}`);
          }))) : null);
      } catch (error) { fill(auditOut, h("p", { class: "warn", text: error.message })); }
    } });
    const showPlan = async () => {
      try {
        const { plan } = await api(`/fulfillment/shipping-plan${shipFrom.value ? `?locationId=${encodeURIComponent(shipFrom.value)}` : ""}`);
        const apply = h("button", { class: "btn btn-primary", type: "button", text: "Create this shipping profile in Shopify", disabled: !shipFrom.value || !plan.variants });
        apply.addEventListener("click", async () => {
          if (!window.confirm(`Create the Shopify shipping profile "${plan.name}" with free US shipping for ${plan.variants} Studio product variant(s)?\n\nThis changes what customers pay at checkout for these products. Nothing is published.`)) return;
          try { const r = await api("/fulfillment/shipping-plan", { method: "POST", body: JSON.stringify({ confirm: true, locationId: shipFrom.value }) }); toast(`Created ${r.profile.name}.`); }
          catch (error) { toast(error.message, true); }
        });
        fill(planOut, h("ul", { class: "plain-list" },
          h("li", { class: "small", text: `Profile: ${plan.name}` }), h("li", { class: "small", text: `Products: ${plan.variants} Studio print-on-demand variant(s)` }),
          h("li", { class: "small", text: `Zone: ${plan.zone}` }), h("li", { class: "small", text: `Rate: ${plan.rate}` })),
        h("p", { class: "hint", text: plan.note }), apply);
      } catch (error) { fill(planOut, h("p", { class: "warn", text: error.message })); }
    };
    shipFrom.addEventListener("change", showPlan);

    fill(root, h("div", { class: "stack" },
      h("div", { class: "panel-card stack" }, h("h3", { text: "Fulfillment routes" }),
        h("p", { class: "hint", text: "Every Studio product is tagged in Shopify with its route. Yoycol products are fulfilled through your Yoycol API store only (you review and pay each Yoycol order); they are never routed to PrintKK. Nothing is ordered automatically." }),
        data.products.length ? routesTable : h("p", { class: "hint", text: "Products appear here once they have Shopify drafts." }),
        data.products.length ? h("button", { class: "btn", type: "button", text: "Tag Shopify drafts with their route", onclick: async () => {
          if (!window.confirm(`Write the fulfillment route to ${data.products.length} Shopify draft(s)?\n\nOnly a hidden Studio field is set; titles, prices, images and status are not changed.`)) return;
          try { const r = await api("/fulfillment/tag-drafts", { method: "POST", body: JSON.stringify({ confirm: true }) }); toast(`Tagged ${r.tagged.length} draft(s).`); }
          catch (error) { toast(error.message, true); }
        } }) : null),
      await locationCards(),
      h("div", { class: "panel-card stack" }, h("h3", { text: "Local delivery" }),
        h("p", { class: "hint", text: "Shopify decides who gets local delivery and what it costs, from Shopify admin → Settings → Shipping and delivery → Local delivery (there's no API for it, and the Studio never changes it). Keep this copy matching Shopify so the Studio can explain and test orders. Print-on-demand items never qualify, and a cart that mixes them with in-house items ships instead." }),
        ld.stored ? null : h("p", { class: "warn", text: "Not saved yet. The zones below are pre-filled from your Shopify settings: check them and press Save." }),
        h("label", { class: "field check-field" }, ldEnabled, h("span", { text: "I offer local delivery from Shop location" })),
        h("div", { class: "form-grid" }, field("Delivery by", ldMode), field("Shop location state", ldState), field("Notes", ldNotes)),
        radiusBox, zipBox,
        ldSave),
      h("div", { class: "panel-card stack" }, h("h3", { text: "Test order routing" }),
        h("p", { class: "hint", text: "Simulates where each line of an order would go. Add “@ PrintKK” after a SKU to test the PrintKK guard. No order is created." }),
        h("div", { class: "form-grid" }, field("Order lines", simLines), field("Shipping method", simMethod), field("Distance (miles)", simMiles), field("Customer state", simState), field("Order subtotal ($)", simSubtotal), field("Customer ZIP", simZip)), simulate, simOut),
      h("div", { class: "panel-card stack" }, h("h3", { text: "Shopify shipping check" }), runAudit, auditOut),
      h("div", { class: "panel-card stack" }, h("h3", { text: "Free-shipping profile for Studio products" }),
        h("p", { class: "hint", text: "Your prices include shipping, so Studio print-on-demand products should ship free. This creates a separate Shopify shipping profile just for them; your other products are untouched. It needs the Shopify shipping permission and your confirmation." }),
        field("Ship-from location", shipFrom), planOut)));
    showPlan();
  }

  S.registerView("placements", () => renderPlacements());
  S.registerView("quality", renderQuality);
  S.registerView("fulfillment", renderFulfillment);
  window.StudioAutomation = { qualityPanel, marketPanel, renderPlacements };
})();
