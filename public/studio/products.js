"use strict";

// Product Builder: approval, mockup selection, pricing & profit, listing, Shopify drafts.

(function () {
  const S = window.Studio;
  const { h, api, toast, money } = S;
  const $ = (selector) => document.querySelector(selector);
  // replaceChildren() would print "null" for skipped optional sections; filter them out.
  const fill = (el, ...nodes) => el.replaceChildren(...nodes.flat().filter((n) => n !== null && n !== undefined && n !== false));
  const pct = (value) => (value === null || value === undefined ? "—" : `${(value * 100).toFixed(1)}%`);
  const STATUS = { draft: "Draft", print_files_ready: "Print files ready", mockup_requested: "Mockups requested", mockup_ready: "Mockups ready", mockup_failed: "Mockup failed", archived: "Archived" };

  function field(label, control, hint) {
    return h("label", { class: "field" }, h("span", { text: label }), control, hint ? h("small", { class: "hint", text: hint }) : null);
  }

  let productListMode = "active";
  let productListQuery = "";

  async function renderList(report = null) {
    const root = $("#products-root");
    fill(root, h("div", { class: "loading", text: "Loading products…" }));
    try {
      const archived = productListMode === "archived";
      const { products } = await api(archived ? "/customized?status=archived" : "/customized");
      const selected = new Set();
      const search = h("input", { type: "search", value: productListQuery, placeholder: "Search products by name or design", "aria-label": "Search products" });
      const grid = h("div", { class: "design-grid" });
      const count = h("span", { class: "muted small", "aria-live": "polite" });
      const all = h("button", { class: "btn", type: "button", text: "Select all shown" });
      const clear = h("button", { class: "btn", type: "button", text: "Clear selection" });
      const action = h("button", { class: "btn btn-primary", type: "button", disabled: true, text: archived ? "Restore selected" : "Remove selected" });
      const activeTab = h("button", { class: "btn", type: "button", "aria-pressed": String(!archived), text: "Active products", onclick: () => { productListMode = "active"; renderList(); } });
      const archiveTab = h("button", { class: "btn", type: "button", "aria-pressed": String(archived), text: "Archived products", onclick: () => { productListMode = "archived"; renderList(); } });
      const progress = h("div", { class: "stack", "aria-live": "polite", role: "status" });
      let busy = false;
      let visible = [];
      function sync() {
        count.textContent = `${selected.size} selected · ${visible.length} shown`;
        action.textContent = `${archived ? "Restore" : "Remove"} selected (${selected.size})`;
        action.disabled = busy || !selected.size;
        all.disabled = busy || !visible.length || visible.every(p => selected.has(p.id));
        clear.disabled = busy || !selected.size;
        grid.querySelectorAll("input[type=checkbox]").forEach(box => { box.disabled = busy; box.checked = selected.has(box.value); });
        grid.querySelectorAll("button").forEach(button => { button.disabled = busy; });
        search.disabled = activeTab.disabled = archiveTab.disabled = busy;
      }
      function draw() {
        const query = productListQuery.trim().toLowerCase();
        visible = products.filter(p => !query || [p.name, p.code, p.design_name, p.product_name].some(v => String(v || "").toLowerCase().includes(query)));
        for (const id of selected) if (!visible.some(p => p.id === id)) selected.delete(id);
        if (!visible.length) {
          grid.replaceChildren(h("div", { class: "empty", text: query ? "No products match your search." : archived ? "No archived products." : "No active customized products yet." }));
        } else {
          grid.replaceChildren(...visible.map(p => {
            const checkbox = h("input", { type: "checkbox", value: p.id, checked: selected.has(p.id), "aria-label": `Select ${p.name}` });
            checkbox.addEventListener("change", () => { if (checkbox.checked) selected.add(p.id); else selected.delete(p.id); sync(); });
            const body = [
              h("div", { class: "thumb" }, S.img(p.mockups?.find(m => /front/i.test(m.view_name || ""))?.url || p.mockups?.[0]?.url || p.product_image, p.name)),
              h("div", { class: "meta" }, h("span", { class: "product-cat", text: p.code }), h("span", { class: "name", text: p.name }),
                h("div", { class: "actions" }, h("span", { class: `status ${p.status}`, text: STATUS[p.status] || p.status }),
                  p.shopify_linked ? h("span", { class: "chip navy", text: "Shopify linked" }) : null))
            ];
            return h("div", { class: "panel-card stack", style: "padding:8px;gap:8px" },
              h("label", { class: "check", style: "display:flex;align-items:center;gap:8px" }, checkbox, "Select product"),
              archived ? h("div", { class: "design-card" }, ...body) : h("button", { type: "button", class: "design-card", "aria-label": `Preview ${p.name}`, onclick: () => renderDetail(p.id) }, ...body));
          }));
        }
        sync();
      }
      search.addEventListener("input", () => { productListQuery = search.value; draw(); });
      all.addEventListener("click", () => { visible.forEach(p => selected.add(p.id)); sync(); });
      clear.addEventListener("click", () => { selected.clear(); sync(); });
      action.addEventListener("click", async () => {
        if (busy || !selected.size) return;
        const targets = visible.filter(p => selected.has(p.id));
        const linked = targets.filter(p => p.shopify_linked).length;
        const verb = archived ? "Restore" : "Remove";
        const details = targets.slice(0, 12).map(p => `• ${p.name}`).join("\n") + (targets.length > 12 ? `\n… and ${targets.length - 12} more` : "");
        const consequence = archived
          ? "Restores products to Studio as unpublished drafts. Linked Shopify listings stay archived; nothing is republished."
          : `Moves these products to the Studio archive.${linked ? ` Also archives ${linked} linked Shopify listing(s), removing them from sale.` : ""} Original artwork, files and order history are retained. No permanent deletion.`;
        if (!window.confirm(`${verb} ${targets.length} selected product(s)?\n\n${details}\n\n${consequence}`)) return;
        busy = true;
        sync();
        let success = 0;
        const errors = [];
        for (const [i, p] of targets.entries()) {
          fill(progress, h("p", { class: "progress", text: `${verb} · ${i + 1} of ${targets.length}: ${p.name}` }));
          try {
            await api(`/customized/${p.id}/${archived ? "restore" : "archive"}`, { method: "POST", body: JSON.stringify({ confirm: true }) });
            success++;
          } catch (error) { errors.push(`${p.name}: ${error.message}`); }
        }
        toast(`${success} product(s) ${archived ? "restored" : "removed"}${errors.length ? `; ${errors.length} need attention` : ""}`, !!errors.length);
        await renderList({ text: `${success} of ${targets.length} product(s) ${archived ? "restored to Studio drafts" : "removed"}.`, errors });
      });
      fill(root, h("div", { class: "stack" },
        h("div", { class: "actions" }, activeTab, archiveTab),
        h("p", { class: "hint", text: archived ? "Restore products to Studio as drafts. Shopify listings will not be republished." : "Select the products you no longer want. Removing them archives the product and any linked Shopify listing, but keeps the original artwork." }),
        report?.text ? h("div", { class: "stack" }, h("p", { class: report.errors?.length ? "warn" : "ok-note", text: report.text }), report.errors?.length ? h("ul", { class: "plain-list" }, report.errors.map(message => h("li", { class: "warn", text: message }))) : null) : null,
        search, h("div", { class: "actions" }, all, clear, action, count), progress, grid,
        products.length === 500 ? h("p", { class: "hint", text: "Showing up to 500 products. Remove or restore these before loading more." }) : null));
      draw();
    } catch (error) {
      fill(root, h("div", { class: "empty", text: error.message }));
    }
  }

  async function renderDetail(id) {
    const root = $("#products-root");
    fill(root, h("div", { class: "loading", text: "Loading product, pricing and listing…" }));
    let product;
    try {
      product = (await api(`/customized/${id}`)).product;
    } catch (error) {
      fill(root, h("div", { class: "empty", text: error.message }));
      return;
    }
    const sections = {
      preview: h("div", { class: "panel-card stack" }, h("p", { class: "hint", text: "Loading finished-product preview…" })),
      mockups: h("div", { class: "panel-card stack" }, h("p", { class: "hint", text: "Loading…" })),
      pricing: h("div", { class: "panel-card stack" }, h("p", { class: "hint", text: "Loading pricing (fetching live shipping quotes)…" })),
      listing: h("div", { class: "panel-card stack" }, h("p", { class: "hint", text: "Loading listing…" })),
      shopify: h("div", { class: "panel-card stack" })
    };
    const approval = async (status) => {
      try {
        const failed = status === "approved" && product.quality_review?.status === "fail";
        if (failed && !window.confirm("This product failed its quality review. Approve it anyway?")) return;
        product = (await api(`/customized/${id}/approval`, { method: "POST", body: JSON.stringify({ status, override: failed }) })).product;
        toast(status === "approved" ? "Product approved" : "Product rejected");
        renderDetail(id);
      } catch (error) { toast(error.message, true); }
    };
    sections.approveButton = h("button", { class: "btn btn-primary", type: "button", disabled: true, onclick: () => approval("approved"), text: "Approve product" });
    fill(root, h("div", { class: "stack" },
      h("div", { class: "actions" }, h("button", { class: "btn", type: "button", onclick: renderList, text: "← All products" })),
      h("div", {}, h("p", { class: "eyebrow", text: `${product.code} · ${product.product_name}` }),
        h("h2", { style: "margin:0;font-family:var(--serif);font-weight:500;font-size:30px;color:var(--navy)", text: product.name }),
        h("div", { class: "actions", style: "margin-top:8px" },
          h("span", { class: `status ${product.status}`, text: STATUS[product.status] || product.status }),
          h("span", { class: `status ${product.approval_status === "approved" ? "approved" : product.approval_status === "rejected" ? "rejected" : "needs_review"}`, text: `Approval: ${product.approval_status}` }),
          h("button", { class: "btn", type: "button", onclick: () => { S.state.customizeCustomizedId = product.id; S.showView("customize"); }, text: "Edit design" }),
          h("button", { class: "btn btn-navy", type: "button", onclick: () => window.StudioPersonalization?.openProductSetup(product.id), text: "Add personalization" }))),
      sections.preview,
      h("div", { class: "actions" }, sections.approveButton, h("button", { class: "btn", type: "button", onclick: () => approval("rejected"), text: "Reject product" })),
      h("p", { class: "hint", text: "Select and save at least one finished mockup before approving. Approval does not publish." }),
      h("h3", { class: "eyebrow", text: "Quality review" }),
      window.StudioAutomation ? h("div", { class: "panel-card stack" }, window.StudioAutomation.qualityPanel(id, product.quality_review, { onChange: (r) => { product.quality_review = r; } })) : null,
      h("h3", { class: "eyebrow", text: "1. Listing images" }), sections.mockups,
      h("h3", { class: "eyebrow", text: "2. Pricing & profit" }), sections.pricing,
      window.StudioAutomation ? (() => {
        // Loads only when opened (it fetches live shipping quotes).
        const details = h("details", { class: "panel-card" }, h("summary", { text: "Market-based price recommendation" }));
        details.addEventListener("toggle", () => {
          if (details.open && !details.dataset.loaded) { details.dataset.loaded = "1"; details.append(window.StudioAutomation.marketPanel(product, { onApplied: () => loadPricing(id, sections.pricing) })); }
        });
        return details;
      })() : null,
      h("h3", { class: "eyebrow", text: "3. Shopify listing" }), sections.listing,
      h("h3", { class: "eyebrow", text: "4. Shopify draft" }), sections.shopify));
    sections.pricing.addEventListener("studio-pricing-saved", async () => {
      try {
        const data = await api(`/customized/${id}/listing`);
        renderFinishedPreview(product, sections.preview, data);
      sections.approveButton.disabled = !data.listing.images.length;
        renderShopify(id, product, sections, data);
      } catch (error) { toast(`Could not refresh preview: ${error.message}`, true); }
    });
    loadPricing(id, sections.pricing);
    loadListing(id, product, sections);
  }

  // ---------- Pricing ----------
  async function loadPricing(id, box, overrides = null) {
    try {
      const context = overrides
        ? await api(`/customized/${id}/pricing`, { method: "PUT", body: JSON.stringify(overrides) })
        : await api(`/customized/${id}/pricing`);
      renderPricing(id, box, context);
      if (overrides) box.dispatchEvent(new Event("studio-pricing-saved"));
    } catch (error) {
      fill(box, h("p", { class: "warn", text: error.message }));
    }
  }

  function renderPricing(id, box, context) {
    const s = context.settings;
    const productOverrides = context.source.product || {};
    const marginInput = h("input", { type: "number", min: "0", max: "90", step: "1", value: String(Math.round(s.targetMargin * 100)) });
    const shippingMode = h("select", {}, h("option", { value: "free", text: "Free shipping (you pay shipping)" }), h("option", { value: "customer_paid", text: "Customer pays shipping" }));
    shippingMode.value = s.shippingMode;
    const promo = h("input", { type: "number", min: "0", max: "90", step: "1", value: String(Math.round(s.promoPct * 100)) });
    const returns = h("input", { type: "number", min: "0", max: "50", step: "0.5", value: String(+(s.returnPct * 100).toFixed(1)) });
    const ads = h("input", { type: "number", min: "0", step: "0.25", value: String(s.adCostPerSale) });
    const priceInputs = new Map();
    const unverified = context.rows.some((row) => !row.costVerified);
    const changes = context.rows.filter((row) => row.priceChange);
    const rows = context.rows.map((row) => {
      const input = h("input", { type: "number", min: "0", step: "0.01", value: row.price ?? "", placeholder: row.suggested ?? "", style: "width:92px" });
      priceInputs.set(row.sku, input);
      const ev = row.evaluation;
      return h("tr", {},
        h("td", { text: [row.color, row.size].filter(Boolean).join(" / ") || row.sku }),
        h("td", { class: "num", title: row.costHow || "" }, money(row.cost), " ", row.costVerified ? h("span", { class: "status approved", text: "verified" }) : h("span", { class: "status needs_review", text: row.priceChange ? "price changed" : "unverified" })),
        h("td", { class: "num", text: row.shipping?.first !== null && row.shipping?.first !== undefined ? `${money(row.shipping.first)} / ${money(row.shipping.additional)}` : "—", title: row.shipping?.level || "" }),
        h("td", { class: "num", text: row.suggested ? money(row.suggested) : "—", title: row.suggestionError || "" }),
        h("td", {}, input),
        h("td", { class: "num", text: ev ? money(ev.profit) : "—" }),
        h("td", { class: "num" }, ev ? h("span", { class: `dpi ${ev.belowMinimum ? "poor" : ev.margin >= s.targetMargin - 0.005 ? "good" : "fair"}`, text: pct(ev.margin) }) : "—"),
        h("td", { class: "num", text: ev ? money(ev.additionalItem.profit) : "—" }));
    });
    const first = context.rows.find((row) => row.evaluation)?.evaluation;
    const collect = (usePrices = true) => ({
      overrides: {
        ...productOverrides,
        targetMargin: Number(marginInput.value) / 100,
        shippingMode: shippingMode.value,
        promoPct: Number(promo.value) / 100,
        returnPct: Number(returns.value) / 100,
        adCostPerSale: Number(ads.value)
      },
      prices: usePrices ? Object.fromEntries([...priceInputs.entries()].filter(([, input]) => input.value !== "").map(([sku, input]) => [sku, Number(input.value)])) : {}
    });
    const verifyBtn = h("button", { class: "btn", type: "button", text: "Confirm costs match my Yoycol account" });
    verifyBtn.addEventListener("click", async () => {
      const note = window.prompt("Confirm these Yoycol costs match what Yoycol charges you for this product (check a draft order or your Yoycol product page). Add a note:", "Checked against Yoycol account");
      if (note === null) return;
      try {
        await api(`/products/${context.product.id}/costs/verify`, { method: "POST", body: JSON.stringify({ confirm: true, note }) });
        toast("Costs marked as verified");
        loadPricing(id, box);
      } catch (error) { toast(error.message, true); }
    });
    fill(box, 
      changes.length ? h("p", { class: "warn", text: `Yoycol's price changed for ${changes.length} variant${changes.length === 1 ? "" : "s"} (e.g. ${money(changes[0].priceChange.from)} → ${money(changes[0].priceChange.to)}). Re-check your prices, then confirm the new cost.` }) : null,
      unverified && !changes.length ? h("p", { class: "warn", text: "Costs come from Yoycol's salesPrice and are NOT verified yet. Compare them with your Yoycol account before relying on these profit numbers." }) : null,
      !unverified ? h("p", { class: "ok-note", text: `Costs verified (${context.rows[0]?.costHow || "confirmed"}).${s.supplierExtraPerUnit || s.costBufferPct ? ` Includes ${money(s.supplierExtraPerUnit)} extra charges and a ${pct(s.costBufferPct)} buffer per unit.` : ""}` }) : null,
      h("p", { class: "hint", text: `Target margin source: ${context.source.product?.targetMargin !== undefined ? "this product" : context.source.category ? `category (${context.source.category.key})` : "global default"}. Shipping: ${context.rows[0]?.shipping?.level || s.shippingLevel} to ${s.shippingRegion}, from Yoycol's live quote. Payment fees: ${pct(s.paymentPct)} + ${money(s.paymentFixed)}.` }),
      h("div", { class: "form-grid" }, field("Target margin %", marginInput), field("Shipping", shippingMode), field("Average promo discount %", promo), field("Return allowance %", returns), field("Ad cost per sale $", ads)),
      h("div", { class: "table-wrap stack-mobile plain" }, h("table", {},
        h("thead", {}, h("tr", {}, ["Variant", "Cost", "Ship 1st / add'l", "Suggested", "Your price", "Profit", "Margin", "2nd item profit"].map((label) => h("th", { text: label })))),
        h("tbody", {}, rows))),
      first ? h("p", { class: "hint", text: `Example (first variant): revenue ${money(first.revenue)}${first.shippingCharged ? ` incl. ${money(first.shippingCharged)} shipping charge` : ""} − product ${money(first.costs.product)} − shipping ${money(first.costs.shipping)} − payment fees ${money(first.costs.paymentFees)} − returns ${money(first.costs.returnAllowance)} − ads ${money(first.costs.advertising)} = profit ${money(first.profit)}.` }) : null,
      h("div", { class: "actions" },
        h("button", { class: "btn", type: "button", onclick: () => loadPricing(id, box, collect(false)), text: "Recalculate" }),
        h("button", { class: "btn", type: "button", onclick: () => { for (const row of context.rows) if (row.suggested) priceInputs.get(row.sku).value = row.suggested; }, text: "Use suggested prices" }),
        h("button", { class: "btn btn-primary", type: "button", onclick: async () => { await loadPricing(id, box, collect(true)); toast("Pricing saved"); }, text: "Save pricing" }),
        unverified ? verifyBtn : null));
  }

  // ---------- Listing & mockups ----------
  async function loadListing(id, product, sections, body = null) {
    try {
      const data = body ? await api(`/customized/${id}/listing`, { method: "PUT", body: JSON.stringify(body) }) : await api(`/customized/${id}/listing`);
      renderFinishedPreview(product, sections.preview, data);
      sections.approveButton.disabled = !data.listing.images.length;
      renderMockups(id, product, sections, data);
      renderListing(id, product, sections, data);
      renderShopify(id, product, sections, data);
    } catch (error) {
      sections.approveButton.disabled = true;
      fill(sections.preview, h("p", { class: "warn", text: `Preview could not be loaded: ${error.message}` }));
      fill(sections.listing, h("p", { class: "warn", text: error.message }));
    }
  }

  // Review the finished mockups, not the unprinted supplier blank.
  function renderFinishedPreview(product, box, data) {
    const listing = data.listing;
    const selected = listing.images || [];
    const gallery = selected.length ? selected : (data.mockups || []).map(m => ({
      url: m.url, alt: m.view_name || listing.title, view: m.view_name, color: m.color
    }));
    const imagePanel = h("div", { class: "stack", style: "min-width:0" });
    const focal = h("div", { style: "min-height:160px;display:grid;place-items:center;background:#f7f5f2;border-radius:8px;overflow:hidden" });
    const caption = h("p", { class: "muted small", "aria-live": "polite" });
    const thumbs = h("div", { class: "actions", style: "flex-wrap:wrap;gap:8px" });
    const buttons = [];
    const show = (index) => {
      const image = gallery[index];
      if (!image) return;
      const picture = S.img(image.url, image.alt || listing.title);
      picture.style.cssText = "display:block;width:100%;max-height:540px;object-fit:contain";
      fill(focal, picture);
      caption.textContent = [image.view || image.alt, image.color].filter(Boolean).join(" · ");
      buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(i === index)));
    };
    gallery.forEach((image, index) => {
      const thumbnail = S.img(image.url, image.alt || "Product mockup");
      thumbnail.style.cssText = "width:72px;height:72px;object-fit:contain;display:block";
      const b = h("button", { type: "button", class: "btn", style: "padding:4px;min-width:82px", "aria-label": `Preview ${image.view || image.alt || "image"} ${index + 1}`, "aria-pressed": "false", onclick: () => show(index) }, thumbnail);
      buttons.push(b);
      thumbs.append(b);
    });
    if (gallery.length) { imagePanel.append(focal, caption, thumbs); show(0); }
    else imagePanel.append(h("div", { class: "empty" }, h("p", { text: "No finished mockup yet. Open the Customizer and create mockups to see the finished product before you approve it." })));
    const variants = listing.variants || [];
    const options = h("select", { "aria-label": "Preview variant" }, variants.map((v, i) => h("option", {
      value: String(i), text: v.optionValues.map(o => o.name).join(" / ") || "Default"
    })));
    const price = h("h3", { style: "font-size:24px;margin:0;color:var(--navy)" });
    const variantImageNote = h("p", { class: "hint", "aria-live": "polite" });
    const updateVariant = () => {
      const variant = variants[Number(options.value) || 0];
      price.textContent = variant?.price == null ? "Price not saved yet" : money(variant.price);
      const color = variant?.optionValues?.find(o => o.optionName === "Color")?.name;
      const match = gallery.findIndex(img => (variant?.imageUrl && img.url === variant.imageUrl) || (color && img.color && String(img.color).toLowerCase() === String(color).toLowerCase()));
      if (match >= 0) show(match);
      variantImageNote.textContent = color && match < 0 ? "No matching mockup for this color. The gallery shows other available views." : "";
    };
    options.addEventListener("change", updateVariant);
    updateVariant();
    fill(box, h("div", { class: "stack" },
      h("h3", { text: "Finished product preview" }),
      h("p", { class: "hint", text: selected.length ? "These are the saved listing images. Click a thumbnail to inspect each view. This is a private mockup preview, not a published storefront or a physical sample." : "These are available mockups; select and save the listing images below before creating a draft." }),
      h("div", { class: "split" }, imagePanel,
        h("div", { class: "stack" }, h("h2", { text: listing.title }), price,
          variants.length ? field("Choose a color / size to preview", options) : null, variantImageNote,
          h("p", { class: "hint", text: "Preview uses saved prices and listing details. Save changes below before approving." })))));
  }

  function renderMockups(id, product, sections, data) {
    const selected = new Set(data.selectedIds);
    if (!data.mockups.length) {
      fill(sections.mockups, h("p", { class: "hint", text: "No supplier mockups yet. Create Yoycol mockups from the Customizer first." }));
      return;
    }
    fill(sections.mockups, 
      h("p", { class: "hint", text: "Choose the images for the Shopify listing. Staged views are flagged: check them for props with brand names, logos or watermarks. The Studio can't read text in images, so look before including them." }),
      h("div", { class: "pick-grid" }, data.mockups.map((mockup) => {
        const box = h("input", { type: "checkbox", checked: selected.has(String(mockup.id)) });
        const label = h("label", { class: `pick${selected.has(String(mockup.id)) ? " is-checked" : ""}` }, box, S.img(mockup.url, mockup.view_name || "Mockup"),
          h("span", { text: mockup.view_name || "Mockup" }), ...mockup.flags.map((flag) => h("span", { class: "warn", style: "font-size:11px;padding:4px 6px", text: flag })));
        box.addEventListener("change", () => { if (box.checked) selected.add(String(mockup.id)); else selected.delete(String(mockup.id)); label.classList.toggle("is-checked", box.checked); });
        return label;
      })),
      h("button", { class: "btn btn-primary", type: "button", onclick: async () => { await loadListing(id, product, sections, { selectedMockupIds: [...selected] }); toast("Image selection saved"); }, text: "Save image selection" }));
  }

  function renderListing(id, product, sections, data) {
    const l = data.listing;
    const title = h("input", { type: "text", value: l.title, maxlength: "255" });
    const seoTitle = h("input", { type: "text", value: l.seoTitle, maxlength: "70" });
    const seoDesc = h("textarea", { maxlength: "320", style: "min-height:70px" });
    seoDesc.value = l.seoDescription;
    const tags = h("input", { type: "text", value: l.tags.join(", ") });
    const description = h("textarea", { style: "min-height:160px;font-family:ui-monospace,monospace;font-size:12px" });
    description.value = l.descriptionHtml;
    const preview = h("iframe", { class: "size-frame", sandbox: "", title: "Description preview", style: "min-height:240px" });
    const refreshPreview = () => { preview.srcdoc = `<!doctype html><meta charset="utf-8"><style>body{font:14px system-ui,sans-serif;color:#1E2A36;margin:14px;line-height:1.6}table{border-collapse:collapse}td,th{border:1px solid #E6DDD2;padding:5px 9px}</style>${description.value}`; };
    description.addEventListener("input", refreshPreview);
    refreshPreview();
    const counter = (input, max) => { const c = h("span", { class: "value" }); const upd = () => { c.textContent = `${input.value.length}/${max}`; }; input.addEventListener("input", upd); upd(); return c; };
    fill(sections.listing, 
      l.missing.length ? h("div", { class: "warn" }, h("strong", { text: "Not included (no supplier data): " }), l.missing.join(" · ")) : null,
      h("div", { class: "split" },
        h("div", { class: "stack" },
          field("Product title", title),
          h("label", { class: "field" }, h("span", {}, "SEO title · ", counter(seoTitle, 70)), seoTitle),
          h("label", { class: "field" }, h("span", {}, "Meta description · ", counter(seoDesc, 155)), seoDesc),
          field("Tags", tags),
          field("Description (HTML)", description),
          h("dl", { class: "facts" },
            h("dt", { text: "Product type" }), h("dd", { text: `${l.productType} (storefront category)` }),
            h("dt", { text: "Vendor" }), h("dd", { text: l.vendor }),
            h("dt", { text: "Collections" }), h("dd", { text: l.collections.join(", ") || "None" }),
            h("dt", { text: "Options" }), h("dd", { text: l.options.map((o) => `${o.name}: ${o.values.join(", ")}`).join(" · ") }),
            h("dt", { text: "Variants" }), h("dd", { text: l.variants.map((v) => `${v.sku} ${v.price !== null ? money(v.price) : "(no price)"}`).join(" · ") }),
            h("dt", { text: "Images" }), h("dd", { text: l.images.map((i) => i.alt).join(" · ") || "None selected" })),
          h("div", { class: "actions" },
            h("button", { class: "btn btn-primary", type: "button", onclick: async () => {
              await loadListing(id, product, sections, { overrides: { title: title.value.trim(), seoTitle: seoTitle.value.trim(), seoDescription: seoDesc.value.trim(), descriptionHtml: description.value, tags: tags.value.split(",").map((t) => t.trim()).filter(Boolean) } });
              toast("Listing saved");
            }, text: "Save listing" }),
            h("button", { class: "btn", type: "button", onclick: async () => { await loadListing(id, product, sections, { overrides: {} }); toast("Reset to generated listing"); }, text: "Reset to generated" }))),
        h("div", { class: "stack" }, h("span", { class: "hint", text: "Description preview" }), preview)));
  }

  function renderShopify(id, product, sections, data) {
    const services = S.state.services || {};
    const mapping = (data.mappings || []).find((m) => m.shopify_product_gid);
    const domain = services.shopify?.domain;
    const adminUrl = mapping && domain ? `https://${domain}/admin/products/${String(mapping.shopify_product_gid).split("/").pop()}` : null;
    const blockers = [];
    if (!services.shopify?.configured) blockers.push("Shopify Admin access isn't set up (Settings).");
    if (product.approval_status !== "approved") blockers.push("Approve the product.");
    if (data.listing.missingPrices.length) blockers.push("Set and save a price for every variant.");
    if (!data.listing.images.length) blockers.push("Select at least one image.");
    const button = h("button", { class: "btn btn-navy", type: "button", disabled: blockers.length > 0, text: mapping ? "Update Shopify draft" : "Create Shopify draft" });
    const out = h("div", { class: "stack" });
    const sync = async (overwrite) => {
      button.disabled = true;
      fill(out, h("p", { class: "progress", text: mapping ? "Updating Shopify draft…" : "Creating Shopify draft…" }));
      try {
        const result = await api(`/customized/${id}/shopify-draft`, { method: "POST", body: JSON.stringify({ confirm: true, ...(overwrite ? { overwrite: true } : {}) }) });
        fill(out, h("p", { class: "ok-note" }, `Shopify draft ${result.updated ? "updated" : "created"}: `, h("a", { href: result.adminUrl, target: "_blank", rel: "noopener", text: "open in Shopify admin ↗" })));
        loadListing(id, product, sections);
      } catch (error) {
        button.disabled = false;
        if (error.status !== 409 || !error.conflict) { fill(out, h("p", { class: "warn", text: error.message })); return; }
        // Edits made in Shopify since the last sync: show them, and only replace them on a separate, explicit click.
        const { changes, adminUrl: conflictUrl } = error.conflict;
        const replace = h("button", { class: "btn", type: "button", text: "Replace Shopify edits with the Studio listing" });
        replace.addEventListener("click", () => {
          if (window.confirm("Replace the edits made in Shopify with the Studio's listing?\n\nThe product stays a hidden draft. This can't be undone from the Studio.")) sync(true);
        });
        fill(out, h("div", { class: "stack" },
          h("p", { class: "warn", text: error.message }),
          changes.length ? h("ul", { class: "plain-list" }, changes.map((c) => h("li", { class: "small", text: `${c.label} in Shopify now: ${c.shopify || "(empty)"}` }))) : null,
          h("p", { class: "hint", text: "To keep the Shopify edits, copy them into the Studio listing above first, or leave this draft as it is." }),
          h("div", { class: "actions" }, conflictUrl ? h("a", { class: "btn", href: conflictUrl, target: "_blank", rel: "noopener", text: "Review in Shopify admin ↗" }) : null, replace)));
      }
    };
    button.addEventListener("click", () => {
      if (!window.confirm(`${mapping ? "Update" : "Create"} a DRAFT product in Shopify?\n\n${data.listing.title}\n${data.listing.variants.length} variant(s), ${data.listing.images.length} image(s)\n\nDrafts are hidden from customers. Nothing is published.${mapping ? "\n\nIf the draft was edited in Shopify, you'll see those edits first and nothing is replaced." : ""}`)) return;
      sync(false);
    });
    fill(sections.shopify, 
      h("p", { class: "hint", text: "Creates or updates a DRAFT product (hidden from customers) with the listing, variants, SKUs, prices, images and collection above. Publishing stays manual in Shopify." }),
      mapping ? h("p", { class: "ok-note" }, "Draft exists in Shopify. ", adminUrl ? h("a", { href: adminUrl, target: "_blank", rel: "noopener", text: "Open in Shopify admin ↗" }) : null) : null,
      blockers.length ? h("ul", { class: "plain-list" }, blockers.map((b) => h("li", { class: "warn", text: b }))) : null,
      button,
      mapping ? h("button", { class: "btn", type: "button", onclick: async () => {
        if (!window.confirm("Update only the \u201cCost per item\u201d on the existing Shopify draft? Verified costs only; the listing, images and status stay unchanged.")) return;
        try {
          const result = await api(`/customized/${id}/shopify-cost`, { method: "POST", body: JSON.stringify({ confirm: true }) });
          fill(out, h("p", { class: result.updated.length ? "ok-note" : "warn", text: result.updated.length
            ? `Shopify cost per item updated: ${result.updated.map((v) => `${v.sku} ${money(v.inventoryItem?.unitCost?.amount)}`).join(", ")}${result.skipped.length ? ` (${result.skipped.length} skipped: not verified)` : ""}.`
            : `Nothing updated: ${result.skipped.map((x) => x.reason).join("; ")}` }));
        } catch (error) { fill(out, h("p", { class: "warn", text: error.message })); }
      }, text: "Update Shopify cost per item" }) : null,
      out);
  }

  S.registerView("products", renderList);
  window.StudioProducts = { renderDetail };
})();
