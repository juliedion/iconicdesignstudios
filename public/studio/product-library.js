"use strict";

// Universal Product Library and Supplier Management.
// Every product source (Yoycol, other print-on-demand companies, wholesale, blanks, in-house, handmade, retail,
// digital) lives in one library and feeds the same pricing, quality review, workflow and Shopify DRAFT steps.
// Nothing here orders from suppliers, buys stock or publishes. Costs you enter are marked confirmed or estimated.

(function () {
  const S = window.Studio;
  const { h, api, toast, money } = S;
  const $ = (selector) => document.querySelector(selector);
  const fill = (node, ...kids) => { node.replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false)); return node; };
  const field = (label, control, hint) => h("label", { class: "field" }, h("span", { text: label }), control, hint ? h("small", { class: "hint", text: hint }) : null);
  const input = (value, attrs = {}) => h("input", { type: "text", value: value ?? "", ...attrs });
  const num = (value, attrs = {}) => h("input", { type: "number", step: "0.01", min: "0", value: value ?? "", ...attrs });
  const select = (options, value, attrs = {}) => { const el = h("select", attrs, options.map(([v, t]) => h("option", { value: v, text: t }))); el.value = value ?? ""; return el; };
  const textarea = (value, attrs = {}) => { const el = h("textarea", attrs); el.value = value ?? ""; return el; };
  const checkbox = (checked, attrs = {}) => h("input", { type: "checkbox", checked: Boolean(checked), ...attrs });
  const valueOf = (el) => (el.value.trim() === "" ? null : el.value.trim());
  const numberOf = (el) => (el.value.trim() === "" ? null : Number(el.value));
  // "12:9.50, 48:8.75" ↔ [{ minQty: 12, price: 9.5 }, …]
  const breaksText = (rows, key) => (rows || []).map((b) => `${b.minQty}:${b[key]}`).join(", ");
  const parseBreaks = (text, key) => String(text || "").split(/[,;\n]/).map((part) => part.split(":").map((x) => x.trim())).filter((p) => p.length === 2 && p[0] && p[1]).map(([q, v]) => ({ minQty: Number(q), [key]: Number(v.replace(/[$,]/g, "")) }));

  const local = { options: null, suppliers: [], tab: "products", filters: { q: "", source: "", supplier: "", inventory: "", archived: false }, selected: new Set(), page: 0, products: [], total: 0 };
  const PAGE = 60;
  const STOCK_SHORT = { buy_on_order: "Ordered as sold", made_to_order: "Made to order", print_on_demand: "Print on demand", digital: "Digital" };

  async function loadBase(force = false) {
    if (!local.options || force) {
      const [options, { suppliers }] = await Promise.all([local.options && !force ? local.options : api("/library/options"), api("/suppliers")]);
      local.options = options;
      local.suppliers = suppliers;
    }
  }
  const supplierOptions = (includeYoycol = false) => local.suppliers.filter((s) => (includeYoycol || s.id !== "yoycol") && s.active !== false).map((s) => [s.id, s.name]);
  const entries = (obj) => Object.entries(obj || {});

  function openDrawer(eyebrow, title, ...content) {
    $("#drawer-eyebrow").textContent = eyebrow;
    $("#drawer-title").textContent = title;
    fill($("#drawer-body"), ...content);
    $("#overlay").hidden = false;
    $("#drawer").hidden = false;
  }
  function closeDrawer() { $("#overlay").hidden = true; $("#drawer").hidden = true; }

  function tabs(names, current, onPick) {
    return h("div", { class: "tabs", role: "tablist" }, names.map(([key, label]) => h("button", { class: "tab", type: "button", role: "tab", "aria-selected": String(key === current), text: label, onclick: () => onPick(key) })));
  }

  function costChip(range) {
    if (!range || range.min === null) return h("span", { class: "chip off", text: "no cost" });
    const text = Number(range.min) === Number(range.max) ? money(range.min) : `${money(range.min)}–${money(range.max)}`;
    return h("span", {}, text, range.unverified ? h("span", { class: "chip", style: "margin-left:6px", text: "estimate" }) : null, Number(range.missing) ? h("span", { class: "chip off", style: "margin-left:6px", text: `${range.missing} uncosted` }) : null);
  }

  // ======================= Product Library =======================
  async function renderLibrary() {
    const root = $("#library-root");
    if (!root) return;
    fill(root, h("p", { class: "loading", text: "Loading the Product Library…" }));
    try { await loadBase(); } catch (error) { fill(root, h("p", { class: "warn", text: error.message })); return; }
    const panel = h("div");
    const show = (tab) => { local.tab = tab; renderLibraryTab(root, panel); };
    show(local.tab);
  }

  function renderLibraryTab(root, panel) {
    fill(root,
      tabs([["products", "Products"], ["import", "Import catalog"]], local.tab, (t) => { local.tab = t; renderLibraryTab(root, panel); }),
      panel);
    if (local.tab === "import") renderImport(panel);
    else renderProducts(panel);
  }

  async function renderProducts(panel) {
    const f = local.filters;
    const search = h("input", { type: "search", placeholder: "Search name, SKU or category…", value: f.q, "aria-label": "Search products" });
    const source = select([["", "All product types"], ...entries(local.options.sourceTypes)], f.source, { "aria-label": "Product type" });
    const supplier = select([["", "All suppliers"], ...supplierOptions(true)], f.supplier, { "aria-label": "Supplier" });
    const inventory = select([["", "Any inventory type"], ...entries(local.options.inventoryModes)], f.inventory, { "aria-label": "Inventory type" });
    const archived = checkbox(f.archived);
    const list = h("div", { class: "stack" });
    const bulk = h("div");
    const reload = async () => {
      fill(list, h("p", { class: "loading", text: "Loading…" }));
      const params = new URLSearchParams({ limit: String(PAGE), offset: String(local.page * PAGE) });
      if (f.q) params.set("q", f.q);
      if (f.source) params.set("source", f.source);
      if (f.supplier) params.set("supplier", f.supplier);
      if (f.inventory) params.set("inventory", f.inventory);
      if (f.archived) params.set("archived", "1");
      try {
        const data = await api(`/library/products?${params}`);
        local.products = data.products;
        local.total = data.total;
        drawList();
      } catch (error) { fill(list, h("p", { class: "warn", text: error.message })); }
    };
    let timer = null;
    search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { f.q = search.value.trim(); local.page = 0; reload(); }, 300); });
    for (const [el, key] of [[source, "source"], [supplier, "supplier"], [inventory, "inventory"]]) el.addEventListener("change", () => { f[key] = el.value; local.page = 0; reload(); });
    archived.addEventListener("change", () => { f.archived = archived.checked; local.selected.clear(); local.page = 0; reload(); });

    function drawBulk() {
      const n = local.selected.size;
      if (!n) { fill(bulk); return; }
      const ids = [...local.selected];
      fill(bulk, h("div", { class: "bulk-bar" },
        h("strong", { text: `${n} selected` }),
        f.archived
          ? h("button", { class: "btn", type: "button", text: "Restore", onclick: () => bulkAction({ action: "unarchive", ids }, reload) })
          : [
            h("button", { class: "btn", type: "button", text: "Edit fields…", onclick: () => bulkEdit(ids, reload) }),
            h("button", { class: "btn", type: "button", text: "Set cost…", onclick: () => bulkCost(ids, reload) }),
            h("button", { class: "btn btn-navy", type: "button", text: "Apply designs…", onclick: () => pickDesigns(ids) }),
            h("button", { class: "btn", type: "button", text: "Sell as is…", onclick: () => sellMany(ids) }),
            h("button", { class: "btn", type: "button", text: "Archive", onclick: () => { if (window.confirm(`Archive ${n} product(s)? Listings already made from them aren't changed.`)) bulkAction({ action: "archive", ids }, reload); } })
          ],
        h("button", { class: "link-btn", type: "button", text: "Clear", onclick: () => { local.selected.clear(); drawList(); } })));
    }

    function drawList() {
      drawBulk();
      if (!local.products.length) {
        fill(list, h("div", { class: "empty" },
          h("p", { text: f.q || f.source || f.supplier || f.inventory ? "No products match these filters." : f.archived ? "No archived products." : "Your Product Library is empty." }),
          h("p", { class: "small", text: "Add a product by hand, import a supplier catalog, or select Yoycol products in the Yoycol catalog (they appear here automatically)." })));
        return;
      }
      const all = checkbox(local.products.every((p) => local.selected.has(p.id)), { "aria-label": "Select all on this page" });
      all.addEventListener("change", () => { for (const p of local.products) all.checked ? local.selected.add(p.id) : local.selected.delete(p.id); drawList(); });
      const rows = local.products.map((p) => {
        const box = checkbox(local.selected.has(p.id), { "aria-label": `Select ${p.name}` });
        box.addEventListener("change", () => { box.checked ? local.selected.add(p.id) : local.selected.delete(p.id); drawBulk(); });
        const d = p.details || {};
        return h("tr", {},
          h("td", {}, box),
          h("td", { class: "lib-thumb" }, S.img(p.photo, p.name)),
          h("td", {}, h("button", { class: "link-btn lib-name", type: "button", text: p.name, onclick: () => openProduct(p.id) }),
            h("div", { class: "small muted", text: [d.internalSku || p.product_code, d.supplierSku ? `supplier ${d.supplierSku}` : null, [p.category_group, p.subcategory].filter(Boolean).join(" › ")].filter(Boolean).join(" · ") })),
          h("td", { "data-label": "Supplier" }, h("div", { text: p.supplier?.name || p.supplier_id }), h("div", { class: "small muted", text: local.options.sourceTypes[p.source_type] || "" })),
          h("td", { "data-label": "Variants", text: String(p.variant_count) }),
          h("td", { "data-label": "Unit cost" }, costChip(p.cost_range)),
          h("td", { "data-label": "Stock", text: d.inventoryMode === "stocked" ? `${p.on_hand ?? "—"} on hand` : STOCK_SHORT[d.inventoryMode] || "—" }),
          h("td", { "data-label": "Listings", text: String(p.listing_count || 0) }));
      });
      const pages = Math.ceil(local.total / PAGE);
      fill(list,
        h("div", { class: "table-wrap stack-mobile has-select" }, h("table", { class: "data-table lib-table" },
          h("thead", {}, h("tr", {}, h("th", {}, all), h("th", { text: "" }), h("th", { text: "Product" }), h("th", { text: "Supplier" }), h("th", { text: "Variants" }), h("th", { text: "Unit cost" }), h("th", { text: "Stock" }), h("th", { text: "Listings" }))),
          h("tbody", {}, rows))),
        pages > 1 ? h("div", { class: "actions" },
          h("button", { class: "btn", type: "button", text: "Previous", disabled: local.page === 0, onclick: () => { local.page--; reload(); } }),
          h("span", { class: "small muted", text: `Page ${local.page + 1} of ${pages} · ${local.total} products` }),
          h("button", { class: "btn", type: "button", text: "Next", disabled: local.page >= pages - 1, onclick: () => { local.page++; reload(); } })) : h("p", { class: "small muted", text: `${local.total} product${local.total === 1 ? "" : "s"}` }));
    }

    fill(panel,
      h("div", { class: "lib-toolbar" }, h("label", { class: "search" }, search), source, supplier, inventory,
        h("label", { class: "check" }, archived, " Archived"),
        h("button", { class: "btn btn-primary", type: "button", text: "New product", onclick: () => newProduct(reload) }),
        h("a", { class: "btn", href: "/studio/suppliers", "data-view": "suppliers", text: "Suppliers" })),
      bulk, list);
    reload();
  }

  async function bulkAction(body, reload) {
    try {
      const { changed } = await api("/library/products/bulk", { method: "POST", body: JSON.stringify(body) });
      toast(`${changed} product(s) updated.`);
      local.selected.clear();
      reload();
    } catch (error) { toast(error.message, true); }
  }

  function bulkEdit(ids, reload) {
    const o = local.options;
    const keep = [["", "— leave as is —"]];
    const category = input("", { placeholder: "leave as is" });
    const subcategory = input("", { placeholder: "leave as is" });
    const sourceType = select([...keep, ...entries(o.sourceTypes)], "");
    const inventoryMode = select([...keep, ...entries(o.inventoryModes)], "");
    const methods = entries(o.fulfillmentMethods).map(([k, t]) => [k, checkbox(false), t]);
    const setMethods = checkbox(false);
    const daysMin = num("", { step: "1" });
    const daysMax = num("", { step: "1" });
    const location = input("", { placeholder: "leave as is" });
    const personal = select([["", "— leave as is —"], ["yes", "Yes"], ["no", "No"]], "");
    const tags = input("", { placeholder: "comma separated" });
    const costInputs = entries(o.costParts).map(([k, label]) => [k, label, num(""), checkbox(false)]);
    const save = h("button", { class: "btn btn-primary", type: "button", text: `Update ${ids.length} product(s)` });
    save.addEventListener("click", async () => {
      const fields = {};
      if (valueOf(category) !== null) fields.category = category.value.trim();
      if (valueOf(subcategory) !== null) fields.subcategory = subcategory.value.trim();
      if (sourceType.value) fields.sourceType = sourceType.value;
      if (inventoryMode.value) fields.inventoryMode = inventoryMode.value;
      if (setMethods.checked) fields.fulfillmentMethods = methods.filter(([, box]) => box.checked).map(([k]) => k);
      if (valueOf(daysMin) !== null || valueOf(daysMax) !== null) fields.productionDays = { min: numberOf(daysMin), max: numberOf(daysMax) };
      if (valueOf(location) !== null) fields.fulfillmentLocation = location.value.trim();
      if (personal.value) fields.personalizable = personal.value === "yes";
      if (valueOf(tags) !== null) fields.addTags = tags.value.split(",").map((t) => t.trim()).filter(Boolean);
      const costs = {};
      for (const [k, , amount, confirmed] of costInputs) if (valueOf(amount) !== null) costs[k] = { amount: numberOf(amount), status: confirmed.checked ? "confirmed" : "estimate" };
      if (Object.keys(costs).length) fields.costs = costs;
      if (!Object.keys(fields).length) { toast("Change at least one field.", true); return; }
      closeDrawer();
      await bulkAction({ action: "set", ids, fields }, reload);
    });
    openDrawer(`${ids.length} products`, "Edit selected products",
      h("div", { class: "stack" },
        h("p", { class: "hint", text: "Only the fields you fill in change. Costs you enter are saved as estimates unless you tick Confirmed." }),
        h("div", { class: "form-grid" }, field("Category", category), field("Subcategory", subcategory), field("Product type", sourceType), field("Inventory", inventoryMode),
          field("Production days (min)", daysMin), field("Production days (max)", daysMax), field("Fulfillment location", location), field("Personalizable", personal), field("Add tags", tags)),
        h("div", { class: "panel-card stack" }, h("h3", { text: "Delivery" }), h("label", { class: "check" }, setMethods, " Replace delivery methods with:"),
          h("div", { class: "actions" }, methods.map(([, box, t]) => h("label", { class: "check" }, box, ` ${t}`)))),
        h("div", { class: "panel-card stack" }, h("h3", { text: "Per-unit costs" }),
          h("div", { class: "form-grid" }, costInputs.map(([, label, amount, confirmed]) => h("div", { class: "stack" }, field(label, amount), h("label", { class: "check small" }, confirmed, " Confirmed"))))),
        save));
  }

  function bulkCost(ids, reload) {
    const amount = num("");
    const confirmed = checkbox(false);
    openDrawer(`${ids.length} products`, "Set unit cost",
      h("div", { class: "stack" },
        h("p", { class: "hint", text: "Sets the same product cost on every variant of each selected product. Use it when a supplier charges one price for all colors and sizes." }),
        field("Unit cost (USD)", amount), h("label", { class: "check" }, confirmed, " Confirmed (from my supplier account, a quote or an invoice)"),
        h("button", { class: "btn btn-primary", type: "button", text: "Set cost", onclick: async () => {
          if (valueOf(amount) === null) { toast("Enter a cost.", true); return; }
          closeDrawer();
          await bulkAction({ action: "set_cost", ids, cost: { amount: numberOf(amount), status: confirmed.checked ? "confirmed" : "estimate" } }, reload);
        } })));
  }

  async function sellMany(ids) {
    if (!window.confirm(`Create ${ids.length} listing(s) that sell these products as they are (no artwork)?\n\nEach becomes a product in Products, using its photos. Pricing, review and approval come next; Shopify drafts only after you approve. Nothing is published.`)) return;
    let ok = 0;
    const problems = [];
    for (const id of ids) {
      try { await api(`/library/products/${id}/sell`, { method: "POST", body: "{}" }); ok++; }
      catch (error) { problems.push(`${local.products.find((p) => p.id === id)?.name || id}: ${error.message}`); }
    }
    toast(`${ok} listing(s) created${problems.length ? `; ${problems.length} skipped` : ""}.`, Boolean(problems.length && !ok));
    if (problems.length) window.alert(problems.join("\n"));
    local.selected.clear();
    if (ok) S.showView("products");
  }

  // ---------- new product ----------
  function newProduct(reload) {
    const o = local.options;
    const supplier = select(supplierOptions(), "in-house");
    const sourceType = select(entries(o.sourceTypes), "in_house");
    supplier.addEventListener("change", () => { const s = local.suppliers.find((x) => x.id === supplier.value); if (s) sourceType.value = o.kindToSource[s.kind] || sourceType.value; });
    const name = input("", { maxlength: "160", placeholder: "e.g. Heavyweight crewneck sweatshirt" });
    const category = input("", { placeholder: "e.g. Apparel" });
    const subcategory = input("", { placeholder: "e.g. Sweatshirts" });
    const colors = input("", { placeholder: "Black, White, Heather Grey (optional)" });
    const sizes = input("", { placeholder: "S, M, L, XL (optional)" });
    const sku = input("", { maxlength: "60", placeholder: "Your SKU (optional)" });
    const inventory = select([["", "Choose…"], ...entries(o.inventoryModes)], "");
    const create = h("button", { class: "btn btn-primary", type: "button", text: "Create product" });
    create.addEventListener("click", async () => {
      if (!name.value.trim()) { toast("Give the product a name.", true); return; }
      create.disabled = true;
      try {
        const { product } = await api("/library/products", { method: "POST", body: JSON.stringify({
          supplierId: supplier.value, name: name.value, category: category.value, subcategory: subcategory.value, sourceType: sourceType.value,
          colors: colors.value, sizes: sizes.value, details: { internalSku: sku.value || null, inventoryMode: inventory.value || null }
        }) });
        toast("Product created. Add its details, costs and photos next.");
        reload?.();
        openProduct(product.id);
      } catch (error) { toast(error.message, true); create.disabled = false; }
    });
    openDrawer("Product Library", "New product",
      h("div", { class: "stack" },
        h("p", { class: "hint", text: "Start with the basics; everything else (photos, costs, decoration, suppliers) is on the next screen. Yoycol products are added from the Yoycol catalog instead." }),
        h("div", { class: "form-grid" }, field("Name", name), field("Supplier", supplier), field("Product type", sourceType), field("Inventory", inventory),
          field("Category", category), field("Subcategory", subcategory), field("Colors", colors), field("Sizes", sizes), field("Internal SKU", sku)),
        h("p", { class: "small muted" }, "Don't see the supplier? ", h("a", { href: "/studio/suppliers", "data-view": "suppliers", text: "Add it in Suppliers" }), "."),
        create));
  }

  // ---------- product editor ----------
  async function openProduct(id, tab = "details") {
    openDrawer("Product Library", "Loading…", h("p", { class: "loading", text: "Loading product…" }));
    try {
      await loadBase();
      const { product } = await api(`/library/products/${id}`);
      drawProduct(product, tab);
    } catch (error) { fill($("#drawer-body"), h("p", { class: "warn", text: error.message })); }
  }

  function drawProduct(product, tab) {
    const yoycol = product.supplier_id === "yoycol";
    $("#drawer-eyebrow").textContent = `${product.supplier?.name || product.supplier_id} · ${local.options.sourceTypes[product.source_type] || "Product"}${product.archived_at ? " · archived" : ""}`;
    $("#drawer-title").textContent = product.name;
    const body = h("div");
    const names = [["details", "Details"], ["variants", "Variants & stock"], ...(yoycol ? [] : [["decoration", "Decoration & mockup"]]), ["costs", "Costs & profit"], ["suppliers", "Suppliers"], ["sell", "Sell"]];
    const refresh = async (next = tab) => { const { product: fresh } = await api(`/library/products/${product.id}`); drawProduct(fresh, next); };
    const missing = product.missing || { needs: [], estimates: [] };
    fill($("#drawer-body"),
      missing.needs.length ? h("details", { class: "lib-missing" }, h("summary", { text: `Missing ${missing.needs.length} item${missing.needs.length === 1 ? "" : "s"} before this can be priced and listed` }), h("ul", {}, missing.needs.map((n) => h("li", { class: "small", text: n })))) : h("p", { class: "ok-note", text: "All required details are filled in." }),
      missing.estimates.length ? h("p", { class: "hint", text: `Estimated (not confirmed): ${missing.estimates.join(", ")}.` }) : null,
      tabs(names, tab, (t) => drawProduct(product, t)),
      body);
    const panels = { details: detailsPanel, variants: variantsPanel, decoration: decorationPanel, costs: costsPanel, suppliers: offersPanel, sell: sellPanel };
    (panels[tab] || detailsPanel)(body, product, refresh);
  }

  async function saveProduct(product, payload, refresh, next) {
    try {
      await api(`/library/products/${product.id}`, { method: "PUT", body: JSON.stringify(payload) });
      toast("Saved.");
      await refresh(next);
      if (S.state.view === "library") renderLibrary();
    } catch (error) { toast(error.message, true); }
  }

  function detailsPanel(body, product, refresh) {
    const o = local.options;
    const d = product.details || {};
    const yoycol = product.supplier_id === "yoycol";
    const name = input(product.name, { maxlength: "160" });
    const supplier = select(supplierOptions(yoycol), product.supplier_id, { disabled: yoycol });
    const sourceType = select(entries(o.sourceTypes), product.source_type || "");
    const category = input(product.category_group);
    const subcategory = input(product.subcategory);
    const internalSku = input(d.internalSku, { maxlength: "60" });
    const supplierSku = input(d.supplierSku, { maxlength: "80" });
    const supplierUrl = input(d.supplierUrl, { placeholder: "https://" });
    const description = textarea(d.description, { maxlength: "5000", rows: "5" });
    const materials = input(d.materials, { maxlength: "500" });
    const care = textarea(d.care, { maxlength: "1000", rows: "2" });
    const dims = d.dimensions || {};
    const [len, wid, hei] = ["length", "width", "height"].map((k) => num(dims[k]));
    const dimUnit = select([["in", "in"], ["cm", "cm"]], dims.unit || "in");
    const weight = num(d.weight?.value, { step: "0.001" });
    const weightUnit = select([["oz", "oz"], ["lb", "lb"], ["g", "g"], ["kg", "kg"]], d.weight?.unit || "oz");
    const inventory = select([["", "Choose…"], ...entries(o.inventoryModes)], d.inventoryMode || "");
    const methods = entries(o.fulfillmentMethods).map(([k, t]) => [k, checkbox((d.fulfillmentMethods || []).includes(k)), t]);
    const location = input(d.fulfillmentLocation, { maxlength: "120", placeholder: "e.g. Studio, or the supplier's warehouse" });
    const daysMin = num(d.productionDays?.min, { step: "1" });
    const daysMax = num(d.productionDays?.max, { step: "1" });
    const minOrder = num(d.minOrder, { step: "1" });
    const retail = num(d.retailPrice);
    const wholesale = num(d.wholesalePrice);
    const sellBreaks = input(breaksText(d.sellBreaks, "price"), { placeholder: "12:24.95, 48:21.95" });
    const p = d.personalization || {};
    const personal = checkbox(p.eligible);
    const personalFields = input((p.fields || []).map((f) => `${f.label}:${f.maxLength}`).join(", "), { placeholder: "Name:12, Date:10" });
    const personalFee = num(p.fee);
    const tags = input((d.tags || []).join(", "));
    const notes = textarea(d.notes, { rows: "2", maxlength: "2000" });
    const photos = (d.photos || []).map((x) => ({ ...x }));
    const photoBox = h("div", { class: "lib-photos" });
    const drawPhotos = () => fill(photoBox, photos.map((ph, i) => h("figure", {}, S.img(ph.url, `Photo ${i + 1}`),
      h("figcaption", {}, ph.assetId ? h("span", { class: "chip", text: "in Studio" }) : h("span", { class: "chip", text: "link" }),
        h("button", { class: "link-btn", type: "button", text: "Remove", onclick: () => { photos.splice(i, 1); drawPhotos(); } })))),
    photos.length ? null : h("p", { class: "small muted", text: "No photos yet." }));
    drawPhotos();
    const photoUrl = input("", { placeholder: "https://… image link" });
    const photoFile = h("input", { type: "file", accept: "image/png,image/jpeg,image/webp" });
    photoFile.addEventListener("change", async () => {
      const file = photoFile.files[0];
      if (!file) return;
      try {
        const asset = await S.uploadFile(file, { kind: "upload", filename: file.name, meta: { productPhoto: true, supplierProductId: product.id } });
        photos.push({ url: asset.url, assetId: asset.id });
        drawPhotos();
        toast("Photo uploaded: save to keep it.");
      } catch (error) { toast(error.message, true); }
      photoFile.value = "";
    });
    const copyBtn = h("button", { class: "btn", type: "button", text: "Copy linked photos into Studio storage", disabled: !photos.some((x) => !x.assetId) });
    copyBtn.addEventListener("click", async () => {
      copyBtn.disabled = true;
      try {
        const result = await api(`/library/products/${product.id}/copy-photos`, { method: "POST", body: "{}" });
        toast(result.failed.length ? `${result.failed.length} photo(s) couldn't be copied: ${result.failed[0].reason}` : "Photos copied.", Boolean(result.failed.length));
        await refresh("details");
      } catch (error) { toast(error.message, true); copyBtn.disabled = false; }
    });

    const save = h("button", { class: "btn btn-primary", type: "button", text: "Save details" });
    save.addEventListener("click", () => {
      const details = {
        internalSku: valueOf(internalSku), supplierSku: valueOf(supplierSku), supplierUrl: valueOf(supplierUrl), description: valueOf(description), materials: valueOf(materials), care: valueOf(care),
        dimensions: { length: numberOf(len), width: numberOf(wid), height: numberOf(hei), unit: dimUnit.value }, weight: valueOf(weight) === null ? null : { value: numberOf(weight), unit: weightUnit.value },
        inventoryMode: inventory.value || null, fulfillmentMethods: methods.filter(([, box]) => box.checked).map(([k]) => k), fulfillmentLocation: valueOf(location),
        productionDays: { min: numberOf(daysMin), max: numberOf(daysMax) }, minOrder: numberOf(minOrder), retailPrice: numberOf(retail), wholesalePrice: numberOf(wholesale),
        sellBreaks: parseBreaks(sellBreaks.value, "price"),
        personalization: { eligible: personal.checked, fields: personalFields.value.split(",").map((x) => x.split(":")).filter((x) => x[0].trim()).map(([label, max]) => ({ label: label.trim(), maxLength: Number(max) || 20 })), fee: numberOf(personalFee) },
        tags: tags.value.split(",").map((t) => t.trim()).filter(Boolean), notes: valueOf(notes), photos
      };
      saveProduct(product, { name: name.value, supplierId: yoycol ? undefined : supplier.value, sourceType: sourceType.value, category: category.value, subcategory: subcategory.value, details }, refresh, "details");
    });
    const archive = h("button", { class: "btn", type: "button", text: product.archived_at ? "Restore from archive" : "Archive", onclick: () => {
      if (!product.archived_at && !window.confirm("Archive this product? It leaves the library list; listings already made from it aren't changed.")) return;
      saveProduct(product, { archived: !product.archived_at }, refresh, "details");
    } });
    const duplicate = yoycol ? null : h("button", { class: "btn", type: "button", text: "Duplicate", onclick: async () => {
      try { const { product: copy } = await api(`/library/products/${product.id}/duplicate`, { method: "POST", body: "{}" }); toast("Duplicated."); openProduct(copy.id); if (S.state.view === "library") renderLibrary(); }
      catch (error) { toast(error.message, true); }
    } });

    fill(body, h("div", { class: "stack" },
      h("div", { class: "form-grid" }, field("Name", name), field("Supplier", supplier), field("Product type", sourceType), field("Category", category), field("Subcategory", subcategory),
        field("Internal SKU", internalSku), field("Supplier SKU", supplierSku), field("Supplier product page", supplierUrl)),
      field("Description", description, "Shown in the listing. Only facts you can stand behind."),
      h("div", { class: "form-grid" }, field("Materials", materials), field("Care instructions", care)),
      h("div", { class: "panel-card stack" }, h("h3", { text: "Photos" }), photoBox,
        h("div", { class: "actions" }, h("label", { class: "field" }, h("span", { text: "Add a link" }), h("div", { class: "actions" }, photoUrl, h("button", { class: "btn", type: "button", text: "Add", onclick: () => { if (!valueOf(photoUrl)) return; photos.push({ url: photoUrl.value.trim() }); photoUrl.value = ""; drawPhotos(); } }))),
          field("Or upload", photoFile)),
        h("p", { class: "hint", text: "Supplier photo links work in listings; copy them into Studio storage to use them for Studio mockup previews." }), copyBtn),
      h("div", { class: "panel-card stack" }, h("h3", { text: "Size & shipping" }),
        h("div", { class: "form-grid" }, field("Length", len), field("Width", wid), field("Height", hei), field("Unit", dimUnit), field("Weight", weight), field("Weight unit", weightUnit))),
      h("div", { class: "panel-card stack" }, h("h3", { text: "Inventory & fulfillment" }),
        h("div", { class: "form-grid" }, field("Inventory", inventory, "Supplier stock never counts as yours: only “In stock” uses your on-hand quantities."),
          field("Fulfillment location", location), field("Production days (min)", daysMin), field("Production days (max)", daysMax), field("Minimum order quantity", minOrder)),
        h("div", { class: "actions" }, h("span", { class: "small muted", text: "Delivered by:" }), methods.map(([, box, t]) => h("label", { class: "check" }, box, ` ${t}`))),
        h("p", { class: "hint", text: "Delivery choices set how an order is routed. The Studio never places a supplier order: that stays with you." })),
      h("div", { class: "panel-card stack" }, h("h3", { text: "Prices" }),
        h("div", { class: "form-grid" }, field("Retail price", retail, "Leave blank to use the suggested price."), field("Wholesale price", wholesale, "For your own wholesale customers; not sent to Shopify."),
          field("Quantity pricing (qty:price)", sellBreaks, "For quotes and bulk orders; Shopify drafts use the retail price."))),
      h("div", { class: "panel-card stack" }, h("h3", { text: "Personalization" }),
        h("label", { class: "check" }, personal, " Customers can personalize this product"),
        h("div", { class: "form-grid" }, field("Fields (label:max characters)", personalFields), field("Personalization fee", personalFee)),
        h("p", { class: "hint", text: "Saved with the product and added to the listing as a tag. The customer-facing personalization form on the storefront is a separate, later feature." })),
      h("div", { class: "form-grid" }, field("Tags", tags), field("Private notes", notes)),
      h("div", { class: "actions" }, save, duplicate, archive)));
  }

  function variantsPanel(body, product, refresh) {
    const yoycol = product.supplier_id === "yoycol";
    const stocked = product.details?.inventoryMode === "stocked";
    const rows = (product.variants || []).filter((v) => v.available !== false).map((v) => ({
      sku: v.sku, color: v.color || "", size: v.size || "", cost: v.base_cost ?? "", confirmed: Boolean(v.cost_verified), onHand: v.on_hand ?? "", supplierStock: v.supplier_stock ?? null, available: true
    }));
    const table = h("div", { class: "table-wrap" });
    const draw = () => fill(table, h("table", { class: "data-table" },
      h("thead", {}, h("tr", {}, ["SKU", "Color", "Size", "Unit cost", "Confirmed", stocked ? "On hand (yours)" : null, "Supplier stock", yoycol ? null : ""].filter((x) => x !== null).map((t) => h("th", { text: t })))),
      h("tbody", {}, rows.map((r, i) => {
        const cell = (key, attrs = {}) => { const el = (key === "cost" || key === "onHand" ? num : input)(r[key], { disabled: yoycol, "aria-label": `${key} ${r.sku}`, ...attrs }); el.addEventListener("input", () => { r[key] = el.value; }); return el; };
        const conf = checkbox(r.confirmed, { disabled: yoycol, "aria-label": `Cost confirmed for ${r.sku}` });
        conf.addEventListener("change", () => { r.confirmed = conf.checked; });
        return h("tr", {},
          h("td", {}, cell("sku")), h("td", {}, cell("color")), h("td", {}, cell("size")), h("td", {}, cell("cost")), h("td", {}, conf),
          stocked ? h("td", {}, cell("onHand", { step: "1" })) : null,
          h("td", { class: "small muted", text: r.supplierStock === null ? "—" : `${r.supplierStock} (theirs)` }),
          yoycol ? null : h("td", {}, h("button", { class: "link-btn", type: "button", text: "Remove", onclick: () => { rows.splice(i, 1); draw(); } })));
      }))));
    draw();
    if (yoycol) {
      fill(body, h("div", { class: "stack" }, h("p", { class: "hint", text: "Yoycol variants and costs come from Yoycol. Confirm costs on the product's Pricing step." }), table));
      return;
    }
    const colors = input("", { placeholder: "Black, White, Navy" });
    const sizes = input("", { placeholder: "S, M, L, XL, 2XL" });
    const genCost = num("");
    const generate = h("button", { class: "btn", type: "button", text: "Add every color × size", onclick: () => {
      const cs = colors.value.split(",").map((x) => x.trim()).filter(Boolean);
      const ss = sizes.value.split(",").map((x) => x.trim()).filter(Boolean);
      const base = product.details?.internalSku || product.details?.supplierSku || `LIB${product.id}`;
      for (const c of cs.length ? cs : [""]) for (const s of ss.length ? ss : [""]) {
        const sku = [base, c, s].filter(Boolean).join("-").toUpperCase().replace(/[^A-Z0-9-]+/g, "");
        if (!rows.some((r) => r.sku === sku)) rows.push({ sku, color: c, size: s, cost: genCost.value, confirmed: false, onHand: "", supplierStock: null, available: true });
      }
      draw();
    } });
    const save = h("button", { class: "btn btn-primary", type: "button", text: "Save variants" });
    save.addEventListener("click", async () => {
      try {
        await api(`/library/products/${product.id}/variants`, { method: "PUT", body: JSON.stringify({ replace: true, variants: rows.map((r) => ({
          sku: r.sku, color: r.color || null, size: r.size || null, available: true, onHand: r.onHand === "" ? null : Number(r.onHand),
          cost: r.cost === "" || r.cost === null ? null : { amount: Number(r.cost), status: r.confirmed ? "confirmed" : "estimate" }
        })) }) });
        toast("Variants saved.");
        await refresh("variants");
      } catch (error) { toast(error.message, true); }
    });
    fill(body, h("div", { class: "stack" },
      h("p", { class: "hint", text: "Each color/size is a variant with its own cost. Tick Confirmed only for costs from your supplier account, a quote or an invoice; anything else is treated as an estimate and is never sent to Shopify as your cost." }),
      table,
      h("div", { class: "actions" }, h("button", { class: "btn", type: "button", text: "Add a variant", onclick: () => { rows.push({ sku: "", color: "", size: "", cost: "", confirmed: false, onHand: "", supplierStock: null, available: true }); draw(); } })),
      h("div", { class: "panel-card stack" }, h("h3", { text: "Generate variants" }), h("div", { class: "form-grid" }, field("Colors", colors), field("Sizes", sizes), field("Cost for new variants (optional)", genCost)), generate),
      h("p", { class: "small muted", text: "Removing a variant hides it from new listings; listings already made keep it." }),
      save));
  }

  function decorationPanel(body, product, refresh) {
    const o = local.options;
    const d = product.details || {};
    const areas = (d.areas || []).map((a) => ({ ...a }));
    const decorations = new Map((d.decorations || []).map((x) => [x.method, { ...x, areas: [...x.areas] }]));
    const zones = { ...(d.mockup?.zones || {}) };
    const photos = (d.photos || []).map((p) => p.url);
    let mockPhoto = d.mockup?.photo || photos[0] || "";
    let activeArea = areas[0]?.key || null;
    const areaBox = h("div", { class: "stack" });
    const methodBox = h("div", { class: "stack" });
    const mockBox = h("div", { class: "stack" });
    const slug = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const drawAreas = () => {
      fill(areaBox, areas.length ? h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
        h("thead", {}, h("tr", {}, ["Area", "Width (in)", "Height (in)", ""].map((t) => h("th", { text: t })))),
        h("tbody", {}, areas.map((a, i) => {
          const label = input(a.label, { "aria-label": "Area name" });
          label.addEventListener("change", () => { const old = a.key; a.label = label.value.trim(); a.key = slug(a.label) || old; for (const m of decorations.values()) m.areas = m.areas.map((k) => (k === old ? a.key : k)); if (zones[old]) { zones[a.key] = zones[old]; if (old !== a.key) delete zones[old]; } drawMethods(); drawMock(); });
          const w = num(a.widthIn, { "aria-label": "Width in inches" });
          const ht = num(a.heightIn, { "aria-label": "Height in inches" });
          w.addEventListener("change", () => { a.widthIn = Number(w.value); });
          ht.addEventListener("change", () => { a.heightIn = Number(ht.value); });
          return h("tr", {}, h("td", {}, label), h("td", {}, w), h("td", {}, ht), h("td", {}, h("button", { class: "link-btn", type: "button", text: "Remove", onclick: () => { areas.splice(i, 1); drawAreas(); drawMethods(); drawMock(); } })));
        })))) : h("p", { class: "small muted", text: "No print areas yet. Add each place a design can go, with its maximum size." }),
      h("div", { class: "actions" }, h("button", { class: "btn", type: "button", text: "Add an area", onclick: () => {
        const label = ["Front", "Back", "Left chest", "Sleeve", "Wrap"].find((n) => !areas.some((a) => a.label === n)) || `Area ${areas.length + 1}`;
        areas.push({ key: slug(label), label, widthIn: 10, heightIn: 12 });
        activeArea = activeArea || slug(label);
        drawAreas(); drawMethods(); drawMock();
      } })));
    };
    const drawMethods = () => fill(methodBox, entries(o.decorationMethods).map(([key, label]) => {
      const on = decorations.has(key);
      const box = checkbox(on, { "aria-label": label });
      box.addEventListener("change", () => { if (box.checked) decorations.set(key, { method: key, cost: null, setupFee: null, areas: key === "none" ? [] : areas.map((a) => a.key), notes: null }); else decorations.delete(key); drawMethods(); });
      if (!on || key === "none") return h("label", { class: "check" }, box, ` ${label}`, key === "none" && on ? h("span", { class: "small muted", text: " (sold without decoration)" }) : null);
      const m = decorations.get(key);
      const cost = num(m.cost?.amount);
      const confirmed = checkbox(m.cost?.status === "confirmed");
      const setup = num(m.setupFee?.amount);
      const note = input(m.notes, { placeholder: "e.g. max 12 colors, 1 placement" });
      const sync = () => { m.cost = valueOf(cost) === null ? null : { amount: numberOf(cost), status: confirmed.checked ? "confirmed" : "estimate" }; m.setupFee = valueOf(setup) === null ? null : { amount: numberOf(setup), status: confirmed.checked ? "confirmed" : "estimate" }; m.notes = valueOf(note); };
      for (const el of [cost, confirmed, setup, note]) el.addEventListener("change", sync);
      return h("div", { class: "panel-card stack lib-method" },
        h("label", { class: "check" }, box, h("strong", { text: ` ${label}` })),
        h("div", { class: "form-grid" }, field("Cost per unit", cost), field("Setup fee (per order)", setup), field("Notes", note)),
        h("label", { class: "check small" }, confirmed, " Costs confirmed"),
        h("div", { class: "actions" }, h("span", { class: "small muted", text: "Can print on:" }), areas.length ? areas.map((a) => {
          const ab = checkbox(m.areas.includes(a.key));
          ab.addEventListener("change", () => { m.areas = ab.checked ? [...new Set([...m.areas, a.key])] : m.areas.filter((k) => k !== a.key); });
          return h("label", { class: "check" }, ab, ` ${a.label}`);
        }) : h("span", { class: "small muted", text: "add print areas above" })));
    }));
    // Mockup area: drag on the product photo to mark where each print area sits (used for Studio previews).
    const drawMock = () => {
      if (!photos.length) { fill(mockBox, h("p", { class: "small muted", text: "Add a product photo on the Details tab to mark mockup areas." })); return; }
      const photoPick = select(photos.map((u, i) => [u, `Photo ${i + 1}`]), mockPhoto);
      photoPick.addEventListener("change", () => { mockPhoto = photoPick.value; drawMock(); });
      const areaPick = select(areas.map((a) => [a.key, a.label]), activeArea || "");
      areaPick.addEventListener("change", () => { activeArea = areaPick.value; drawMock(); });
      const stage = h("div", { class: "mock-stage" }, S.img(mockPhoto, "Product photo for the mockup"));
      for (const a of areas) {
        const z = zones[a.key];
        if (!z) continue;
        stage.append(h("div", { class: `mock-zone${a.key === activeArea ? " is-active" : ""}`, style: `left:${z.x * 100}%;top:${z.y * 100}%;width:${z.w * 100}%;height:${z.h * 100}%`, text: a.label }));
      }
      let start = null;
      let ghost = null;
      const pos = (e) => { const r = stage.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) }; };
      stage.addEventListener("pointerdown", (e) => { if (!activeArea) return; e.preventDefault(); stage.setPointerCapture(e.pointerId); start = pos(e); ghost = h("div", { class: "mock-zone is-active" }); stage.append(ghost); });
      stage.addEventListener("pointermove", (e) => { if (!start) return; const p = pos(e); Object.assign(ghost.style, { left: `${Math.min(p.x, start.x) * 100}%`, top: `${Math.min(p.y, start.y) * 100}%`, width: `${Math.abs(p.x - start.x) * 100}%`, height: `${Math.abs(p.y - start.y) * 100}%` }); });
      stage.addEventListener("pointerup", (e) => { if (!start) return; const p = pos(e); const z = { x: Math.min(p.x, start.x), y: Math.min(p.y, start.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) }; start = null; if (z.w > 0.02 && z.h > 0.02) zones[activeArea] = z; drawMock(); });
      fill(mockBox,
        h("div", { class: "form-grid" }, field("Photo", photoPick), areas.length ? field("Area to mark", areaPick) : null),
        areas.length ? h("p", { class: "hint", text: "Drag a box on the photo where the selected area's design should appear. Studio previews draw the print file into that box (flat, no folds or perspective)." }) : h("p", { class: "small muted", text: "Add print areas first." }),
        stage,
        photos.some((u) => /^https:\/\//.test(u) && !/blob\.vercel-storage\.com/.test(u)) ? h("p", { class: "hint", text: "Linked supplier photos may block previews: use “Copy linked photos into Studio storage” on the Details tab." }) : null);
    };
    drawAreas(); drawMethods(); drawMock();
    const save = h("button", { class: "btn btn-primary", type: "button", text: "Save decoration" });
    save.addEventListener("click", () => {
      if (areas.some((a) => !(a.widthIn > 0 && a.heightIn > 0))) { toast("Every print area needs a width and height.", true); return; }
      saveProduct(product, { details: { areas, decorations: [...decorations.values()], mockup: { photo: mockPhoto || null, zones } } }, refresh, "decoration");
    });
    fill(body, h("div", { class: "stack" },
      h("div", { class: "panel-card stack" }, h("h3", { text: "Print areas" }), areaBox),
      h("div", { class: "panel-card stack" }, h("h3", { text: "Decoration methods" }), h("p", { class: "hint", text: "Tick each method you can use on this product, with its cost and the areas it can print on. A product can have several; each listing picks one." }), methodBox),
      h("div", { class: "panel-card stack" }, h("h3", { text: "Mockup area" }), mockBox),
      save));
  }

  function costsPanel(body, product, refresh) {
    const o = local.options;
    const d = product.details || {};
    const parts = entries(o.costParts).map(([key, label]) => {
      const c = d.costs?.[key];
      return { key, label, amount: num(c?.amount), confirmed: checkbox(c?.status === "confirmed") };
    });
    const save = h("button", { class: "btn btn-primary", type: "button", text: "Save costs", onclick: () => {
      const costs = Object.fromEntries(parts.filter((p) => valueOf(p.amount) !== null).map((p) => [p.key, { amount: numberOf(p.amount), status: p.confirmed.checked ? "confirmed" : "estimate" }]));
      saveProduct(product, { details: { costs } }, refresh, "costs");
    } });
    const methods = (d.decorations || []).map((x) => [x.method, o.decorationMethods[x.method]]);
    const decoration = select([["", methods.length ? "Choose a decoration…" : "No decoration methods set"], ...methods], methods[0]?.[0] || "");
    const price = num("", { placeholder: "suggested" });
    const out = h("div");
    const calc = h("button", { class: "btn btn-navy", type: "button", text: "Estimate profit" });
    calc.addEventListener("click", async () => {
      try {
        const r = await api(`/library/products/${product.id}/profit`, { method: "POST", body: JSON.stringify({ decoration: decoration.value || null, price: numberOf(price) }) });
        const pct = (v) => (v === null || v === undefined ? "—" : `${Math.round(v * 1000) / 10}%`);
        fill(out, h("div", { class: "stack" },
          h("p", { class: "small muted", text: `Target margin ${pct(r.settings.targetMargin)} · minimum ${pct(r.settings.minMargin)} · card fees ${pct(r.settings.paymentPct)} + ${money(r.settings.paymentFixed)} · returns ${pct(r.settings.returnPct)}. Change these in Settings → Pricing.` }),
          r.addOns.parts.length ? h("p", { class: "small", text: `Added per unit: ${r.addOns.parts.map((p) => `${p.label} ${p.amount === null ? "missing" : money(p.amount)}${p.status === "estimate" ? " (estimate)" : ""}`).join(" · ")}` }) : null,
          h("p", { class: "small", text: `Customer shipping: ${r.shipping.amount === null ? "missing" : money(r.shipping.amount)}${r.shipping.status === "estimate" ? " (estimate)" : ""}` }),
          h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
            h("thead", {}, h("tr", {}, ["Variant", "Product cost", "Add-ons", "Suggested", "Price", "Profit", "Margin", ""].map((t) => h("th", { text: t })))),
            h("tbody", {}, r.rows.map((row) => h("tr", {},
              h("td", { text: [row.color, row.size].filter(Boolean).join(" / ") || row.sku }),
              h("td", {}, money(row.baseCost), row.baseCost !== null && !row.costConfirmed ? h("span", { class: "chip", style: "margin-left:4px", text: "estimate" }) : null),
              h("td", { text: money(row.addOns) }), h("td", { text: money(row.suggested) }), h("td", { text: money(row.price) }),
              h("td", { class: row.evaluation?.profit < 0 ? "bad" : "", text: row.evaluation ? money(row.evaluation.profit) : "—" }),
              h("td", { class: row.evaluation?.belowMinimum ? "bad" : "", text: row.evaluation ? pct(row.evaluation.margin) : "—" }),
              h("td", { class: "small muted", text: row.blocked ? `Needs: ${row.blocked.join(", ")}` : "" }))))))));
      } catch (error) { fill(out, h("p", { class: "warn", text: error.message })); }
    });
    fill(body, h("div", { class: "stack" },
      h("div", { class: "panel-card stack" }, h("h3", { text: "Per-unit costs" }),
        h("p", { class: "hint", text: "The product cost itself is on Variants & stock; decoration costs are on Decoration. Leave a cost blank if it doesn't apply. Customer shipping is what you expect to pay to ship one order." }),
        h("div", { class: "form-grid" }, parts.map((p) => h("div", { class: "stack" }, field(p.label, p.amount), h("label", { class: "check small" }, p.confirmed, " Confirmed")))), save),
      h("div", { class: "panel-card stack" }, h("h3", { text: "Profit before you approve" }),
        h("p", { class: "hint", text: "Uses the Studio's pricing engine: product cost + decoration + materials + labor + packaging + supplier shipping, customer shipping, card fees, return allowance and your target margin. Prices are rounded to your price ending." }),
        h("div", { class: "form-grid" }, field("Decoration", decoration), field("Price to test (blank = suggested)", price)), calc, out)));
  }

  function offersPanel(body, product, refresh) {
    const offers = product.offers || [];
    const qty = num(1, { step: "1", min: "1" });
    const compareOut = h("div");
    const form = h("div");
    const editOffer = (offer = null) => {
      const supplier = select(supplierOptions(true), offer?.supplier_id || "");
      const sku = input(offer?.supplier_sku);
      const link = input(offer?.url, { placeholder: "https://" });
      const unit = num(offer?.unit_cost);
      const verified = checkbox(offer?.cost_verified);
      const breaks = input(breaksText(offer?.price_breaks, "unitCost"), { placeholder: "12:9.50, 72:8.25" });
      const moq = num(offer?.min_order, { step: "1" });
      const dmin = num(offer?.production_days?.min, { step: "1" });
      const dmax = num(offer?.production_days?.max, { step: "1" });
      const ship = num(offer?.shipping_cost);
      const notes = input(offer?.notes);
      fill(form, h("div", { class: "panel-card stack" }, h("h3", { text: offer ? "Edit supplier offer" : "Add a supplier for this product" }),
        h("div", { class: "form-grid" }, field("Supplier", supplier), field("Their SKU", sku), field("Product page", link), field("Unit cost", unit), field("Quantity pricing (qty:cost)", breaks),
          field("Minimum order", moq), field("Production days (min)", dmin), field("Production days (max)", dmax), field("Shipping cost per order", ship), field("Notes", notes)),
        h("label", { class: "check" }, verified, " Cost confirmed (from my account, a quote or an invoice)"),
        h("div", { class: "actions" },
          h("button", { class: "btn btn-primary", type: "button", text: "Save", onclick: async () => {
            try {
              await api(`/library/products/${product.id}/offers${offer ? `/${offer.id}` : ""}`, { method: offer ? "PUT" : "POST", body: JSON.stringify({
                supplierId: supplier.value, supplierSku: valueOf(sku), url: valueOf(link), unitCost: numberOf(unit), costVerified: verified.checked, priceBreaks: parseBreaks(breaks.value, "unitCost"),
                minOrder: numberOf(moq), productionDays: { min: numberOf(dmin), max: numberOf(dmax) }, shippingCost: numberOf(ship), notes: valueOf(notes)
              }) });
              toast("Supplier offer saved.");
              await refresh("suppliers");
            } catch (error) { toast(error.message, true); }
          } }),
          h("button", { class: "link-btn", type: "button", text: "Cancel", onclick: () => fill(form) }))));
    };
    const compare = async () => {
      try {
        const r = await api(`/library/products/${product.id}/compare?qty=${Math.max(1, numberOf(qty) || 1)}`);
        fill(compareOut, h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
          h("thead", {}, h("tr", {}, ["Supplier", "Unit cost", "Shipping / unit", "Landed / unit", "Minimum", "Production"].map((t) => h("th", { text: t })))),
          h("tbody", {}, r.rows.map((row) => h("tr", { class: row.cheapest ? "is-best" : "" },
            h("td", {}, row.supplierName, row.cheapest ? h("span", { class: "chip pink", style: "margin-left:6px", text: "lowest" }) : null),
            h("td", {}, money(row.unitCost), row.unitCost !== null && !row.verified ? h("span", { class: "chip", style: "margin-left:4px", text: "estimate" }) : null),
            h("td", { text: row.shippingUnknown ? "unknown" : money(row.shippingPerUnit) }),
            h("td", { text: row.landed === null ? "no cost" : money(row.landed) }),
            h("td", { class: row.belowMinimum ? "bad" : "", text: row.minOrder ? `${row.minOrder}${row.belowMinimum ? " (above this qty)" : ""}` : "—" }),
            h("td", { text: row.productionDays?.max ? `${row.productionDays.min}–${row.productionDays.max} days` : "—" })))))));
      } catch (error) { fill(compareOut, h("p", { class: "warn", text: error.message })); }
    };
    fill(body, h("div", { class: "stack" },
      h("p", { class: "hint", text: "Record every supplier that can provide this product to compare costs. “Use this supplier” makes it the product's source (and copies its unit cost to every variant). Nothing is ordered." }),
      offers.length ? h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
        h("thead", {}, h("tr", {}, ["Supplier", "SKU", "Unit cost", "Minimum", "Production", "", ""].map((t) => h("th", { text: t })))),
        h("tbody", {}, offers.map((o) => h("tr", {},
          h("td", {}, o.supplier_name, o.supplier_id === product.supplier_id ? h("span", { class: "chip navy", style: "margin-left:6px", text: "current" }) : null, o.url ? h("div", {}, h("a", { class: "small", href: o.url, target: "_blank", rel: "noopener noreferrer", text: "product page ↗" })) : null),
          h("td", { text: o.supplier_sku || "—" }),
          h("td", {}, money(o.unit_cost), o.unit_cost !== null && !o.cost_verified ? h("span", { class: "chip", style: "margin-left:4px", text: "estimate" }) : null, (o.price_breaks || []).length ? h("div", { class: "small muted", text: o.price_breaks.map((b) => `${b.minQty}+: ${money(b.unitCost)}`).join(" · ") }) : null),
          h("td", { text: o.min_order ? String(o.min_order) : "—" }),
          h("td", { text: o.production_days?.max ? `${o.production_days.min}–${o.production_days.max} days` : "—" }),
          h("td", {}, h("button", { class: "link-btn", type: "button", text: "Edit", onclick: () => editOffer(o) }), " ",
            h("button", { class: "link-btn", type: "button", text: "Remove", onclick: async () => { if (!window.confirm(`Remove ${o.supplier_name} from this product?`)) return; try { await api(`/library/products/${product.id}/offers/${o.id}`, { method: "DELETE" }); await refresh("suppliers"); } catch (error) { toast(error.message, true); } } })),
          h("td", {}, o.supplier_id === product.supplier_id || product.supplier_id === "yoycol" || o.supplier_id === "yoycol" ? null : h("button", { class: "btn", type: "button", text: "Use this supplier", onclick: async () => {
            if (!window.confirm(`Make ${o.supplier_name} this product's supplier?${o.unit_cost !== null ? `\n\nEvery variant's cost becomes ${money(o.unit_cost)}${o.cost_verified ? "" : " (estimate)"}.` : ""}\n\nNo order is placed.`)) return;
            try { await api(`/library/products/${product.id}/offers/${o.id}/use`, { method: "POST", body: JSON.stringify({ confirm: true }) }); toast("Supplier switched."); await refresh("suppliers"); } catch (error) { toast(error.message, true); }
          } }))))))) : h("p", { class: "small muted", text: "No supplier offers recorded yet." }),
      h("div", { class: "actions" }, h("button", { class: "btn", type: "button", text: "Add a supplier offer", onclick: () => editOffer() })),
      form,
      offers.length > 0 ? h("div", { class: "panel-card stack" }, h("h3", { text: "Compare suppliers" }), h("div", { class: "actions" }, field("Quantity", qty), h("button", { class: "btn btn-navy", type: "button", text: "Compare", onclick: compare })), compareOut) : null));
  }

  function sellPanel(body, product) {
    const variants = (product.variants || []).filter((v) => v.available !== false);
    const colors = [...new Set(variants.map((v) => v.color).filter(Boolean))];
    const sizes = [...new Set(variants.map((v) => v.size).filter(Boolean))];
    const picks = (values, label) => {
      const boxes = values.map((v) => [v, checkbox(true)]);
      return { boxes, el: values.length > 1 ? h("div", { class: "actions" }, h("span", { class: "small muted", text: `${label}:` }), boxes.map(([v, b]) => h("label", { class: "check" }, b, ` ${v}`))) : null };
    };
    const filterOf = (c, s) => {
      const out = {};
      const cc = c.boxes.filter(([, b]) => b.checked).map(([v]) => v);
      const ss = s.boxes.filter(([, b]) => b.checked).map(([v]) => v);
      if (c.boxes.length && cc.length < c.boxes.length) out.colors = cc;
      if (s.boxes.length && ss.length < s.boxes.length) out.sizes = ss;
      return out;
    };
    const yoycol = product.supplier_id === "yoycol";
    const d = product.details || {};
    // Sell as is
    const asIsColors = picks(colors, "Colors");
    const asIsSizes = picks(sizes, "Sizes");
    const listingName = input(product.name, { maxlength: "160" });
    const localBox = checkbox(false);
    const sellBtn = h("button", { class: "btn btn-primary", type: "button", text: "Create listing (no artwork)" });
    sellBtn.addEventListener("click", async () => {
      sellBtn.disabled = true;
      try {
        await api(`/library/products/${product.id}/sell`, { method: "POST", body: JSON.stringify({ name: listingName.value, variantFilter: filterOf(asIsColors, asIsSizes), localDelivery: localBox.checked }) });
        toast("Listing created: price, review and approve it in Products.");
        closeDrawer();
        S.showView("products");
      } catch (error) { toast(error.message, true); sellBtn.disabled = false; }
    });
    // Apply designs
    const methods = (d.decorations || []).filter((x) => x.method !== "none" && x.areas.length);
    const decoration = select(methods.map((x) => [x.method, local.options.decorationMethods[x.method]]), methods[0]?.method || "");
    const dColors = picks(colors, "Colors");
    const dSizes = picks(sizes, "Sizes");
    fill(body, h("div", { class: "stack" },
      h("div", { class: "panel-card stack" }, h("h3", { text: "Apply designs" }),
        yoycol || methods.length
          ? h("div", { class: "stack" },
            h("p", { class: "hint", text: "Pick approved designs from the Design Library. Each design becomes its own product with the colors and sizes you choose, then goes through print files, mockups, pricing, quality review and your approval before any Shopify draft." }),
            yoycol ? null : field("Decoration method", decoration), dColors.el, dSizes.el,
            h("button", { class: "btn btn-navy", type: "button", text: "Choose designs…", onclick: () => pickDesigns([product.id], { [product.id]: { decoration: yoycol ? null : decoration.value, variantFilter: filterOf(dColors, dSizes) } }) }))
          : h("p", { class: "small muted", text: "Set up a decoration method with print areas (Decoration & mockup tab) to apply designs." })),
      yoycol ? null : h("div", { class: "panel-card stack" }, h("h3", { text: "Sell as is" }),
        h("p", { class: "hint", text: "For finished, handmade or retail products that don't need artwork. The listing uses the product photos; pricing, review and approval work the same way." }),
        field("Listing name", listingName), asIsColors.el, asIsSizes.el,
        (d.fulfillmentMethods || []).includes("local_delivery") ? h("label", { class: "check" }, localBox, " Fulfill as local delivery") : null,
        sellBtn)));
  }

  // Approved designs → Apply to products (compatibility check → workflow), from the library side.
  async function pickDesigns(productIds, productOptions = null) {
    openDrawer(`${productIds.length} product${productIds.length === 1 ? "" : "s"}`, "Choose designs", h("p", { class: "loading", text: "Loading approved designs…" }));
    try {
      const search = h("input", { type: "search", placeholder: "Search designs, tags, themes…", "aria-label": "Search designs" });
      const chosen = new Set();
      const grid = h("div", { class: "pick-grid" });
      const count = h("strong", { text: "0 selected" });
      const load = async () => {
        const params = new URLSearchParams({ status: "approved", limit: "300" });
        if (search.value.trim()) params.set("q", search.value.trim());
        const { designs } = await api(`/designs?${params}`);
        fill(grid, designs.length ? designs.map((dsg) => {
          const box = checkbox(chosen.has(dsg.id));
          const label = h("label", { class: `pick${box.checked ? " is-checked" : ""}` }, box, dsg.image_url ? S.img(dsg.image_url, dsg.name) : h("span", { class: "pick-ph", "aria-hidden": "true", text: dsg.kind }), h("span", { text: `${dsg.code} ${dsg.name}` }));
          box.addEventListener("change", () => { box.checked ? chosen.add(dsg.id) : chosen.delete(dsg.id); label.classList.toggle("is-checked", box.checked); count.textContent = `${chosen.size} selected`; });
          return label;
        }) : h("p", { class: "small muted", text: "No approved designs match. Approve designs in the Design Library first." }));
      };
      let timer = null;
      search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(load, 300); });
      const all = h("button", { class: "link-btn", type: "button", text: "Select all shown", onclick: () => { grid.querySelectorAll("input[type=checkbox]").forEach((b) => { if (!b.checked) { b.checked = true; b.dispatchEvent(new Event("change")); } }); } });
      const next = h("button", { class: "btn btn-primary", type: "button", text: "Check compatibility…", onclick: () => {
        if (!chosen.size) { toast("Choose at least one design.", true); return; }
        window.StudioDesigns.applyToProducts([...chosen], { productIds, productOptions });
      } });
      fill($("#drawer-body"), h("div", { class: "stack" }, h("div", { class: "actions" }, search, count, all), grid, next));
      await load();
    } catch (error) { fill($("#drawer-body"), h("p", { class: "warn", text: error.message })); }
  }

  // ---------- catalog import ----------
  async function renderImport(panel) {
    const o = local.options;
    const supplier = select([["", "Choose the supplier…"], ...supplierOptions()], "");
    const file = h("input", { type: "file", accept: ".csv,.tsv,.txt,.xlsx" });
    const category = input("", { placeholder: "used when the file has none" });
    const subcategory = input("", { placeholder: "used when the file has none" });
    const sourceType = select([["", "From the supplier's kind"], ...entries(o.sourceTypes)], "");
    const inventory = select([["", "Set later"], ...entries(o.inventoryModes)], "");
    const costStatus = select([["estimate", "Estimates (check later)"], ["confirmed", "Confirmed (my account prices)"]], "estimate");
    const updateExisting = checkbox(true);
    const out = h("div", { class: "stack" });
    const state = { rows: [], headers: [], mapping: {}, preview: null, selected: new Set() };
    const FIELD_LABEL = { name: "Product name", supplierSku: "Supplier SKU / style", variantSku: "Variant SKU", color: "Color", size: "Size", unitCost: "Unit cost", retailPrice: "Retail price", category: "Category", subcategory: "Subcategory", brand: "Brand", description: "Description", materials: "Materials", imageUrl: "Image URL", weightOz: "Weight (oz)", minOrder: "Minimum order", supplierStock: "Supplier stock", productUrl: "Product URL", care: "Care" };
    const defaults = () => ({ category: valueOf(category), subcategory: valueOf(subcategory), sourceType: sourceType.value || null, inventoryMode: inventory.value || null, costStatus: costStatus.value });

    // Rows projected to mapped columns and split into ~1.5 MB chunks, keeping each product's rows together.
    function chunks() {
      const cols = [...new Set(Object.values(state.mapping))];
      const keyCol = state.mapping.supplierSku || state.mapping.name;
      const groups = new Map();
      state.rows.forEach((row, i) => {
        const slim = { __line: i + 2 };
        for (const c of cols) if (row[c] !== undefined && row[c] !== "") slim[c] = row[c];
        const key = String(row[keyCol] || `row${i}`).toLowerCase();
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(slim);
      });
      const out = [];
      let current = [];
      let size = 0;
      for (const rows of groups.values()) {
        const bytes = JSON.stringify(rows).length;
        if (current.length && size + bytes > 1500000) { out.push(current); current = []; size = 0; }
        current.push(...rows);
        size += bytes;
      }
      if (current.length) out.push(current);
      return out;
    }

    async function preview() {
      if (!supplier.value) { toast("Choose the supplier first.", true); return; }
      fill(out, h("p", { class: "loading", text: "Checking the file…" }));
      try {
        const merged = { products: [], errors: [], totals: { rows: state.rows.length, products: 0, variants: 0, updates: 0 } };
        for (const part of chunks()) {
          const r = await api("/library/import", { method: "POST", body: JSON.stringify({ supplierId: supplier.value, rows: part, mapping: state.mapping, defaults: defaults() }) });
          merged.products.push(...r.products);
          merged.errors.push(...r.errors);
          for (const k of ["products", "variants", "updates"]) merged.totals[k] += r.totals[k];
        }
        state.preview = merged;
        state.selected = new Set(merged.products.map((p) => p.key));
        drawPreview();
      } catch (error) { fill(out, h("p", { class: "warn", text: error.message })); }
    }

    function drawMapping() {
      const selects = Object.keys(FIELD_LABEL).map((key) => {
        const s = select([["", "— not in file —"], ...state.headers.map((x) => [x, x])], state.mapping[key] || "");
        s.addEventListener("change", () => { if (s.value) state.mapping[key] = s.value; else delete state.mapping[key]; });
        return field(FIELD_LABEL[key], s);
      });
      return h("div", { class: "panel-card stack" }, h("h3", { text: "Column mapping" }),
        h("p", { class: "hint", text: `${state.rows.length} rows read. Columns were matched automatically; adjust any that are wrong. Rows with the same supplier SKU (or name) become one product with variants.` }),
        h("div", { class: "form-grid" }, selects),
        h("button", { class: "btn btn-navy", type: "button", text: "Preview import", onclick: preview }));
    }

    function drawPreview() {
      const p = state.preview;
      const shown = p.products.slice(0, 300);
      const all = checkbox(true, { "aria-label": "Select all" });
      const commit = h("button", { class: "btn btn-primary", type: "button" });
      const label = () => { commit.textContent = `Import ${state.selected.size} selected product${state.selected.size === 1 ? "" : "s"}`; commit.disabled = !state.selected.size; };
      all.addEventListener("change", () => { state.selected = all.checked ? new Set(p.products.map((x) => x.key)) : new Set(); drawPreview(); });
      label();
      commit.addEventListener("click", async () => {
        if (!window.confirm(`Import ${state.selected.size} product(s) into the Product Library?\n\nCosts are saved as ${costStatus.value === "confirmed" ? "confirmed" : "estimates"}. Nothing is ordered or published.`)) return;
        commit.disabled = true;
        const result = { created: 0, updated: 0, skipped: 0 };
        try {
          for (const part of chunks()) {
            const r = await api("/library/import", { method: "POST", body: JSON.stringify({ supplierId: supplier.value, rows: part, mapping: state.mapping, defaults: defaults(), commit: true, selected: [...state.selected], updateExisting: updateExisting.checked }) });
            result.created += r.created.length; result.updated += r.updated.length; result.skipped += r.skipped.length;
          }
          fill(out, h("p", { class: "ok-note", text: `Imported: ${result.created} new, ${result.updated} updated${result.skipped ? `, ${result.skipped} skipped (already in the library)` : ""}.` }),
            h("button", { class: "btn", type: "button", text: "Open the Product Library", onclick: () => { local.tab = "products"; renderLibrary(); } }));
          local.options = null;
        } catch (error) { toast(error.message, true); commit.disabled = false; }
      });
      fill(out, drawMapping(), h("div", { class: "panel-card stack" }, h("h3", { text: "Preview" }),
        h("p", { class: "small", text: `${p.totals.products} products · ${p.totals.variants} variants · ${p.totals.updates} already in your library (matched by supplier SKU or name).` }),
        p.errors.length ? h("details", { open: p.errors.length < 10 }, h("summary", { class: "bad", text: `${p.errors.length} row problem${p.errors.length === 1 ? "" : "s"}` }), h("ul", {}, p.errors.slice(0, 200).map((e) => h("li", { class: "small", text: `Row ${e.line}: ${e.message}` })))) : h("p", { class: "ok-note", text: "No row errors." }),
        h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
          h("thead", {}, h("tr", {}, h("th", {}, all), ...["Product", "Action", "Variants", "Cost", "Notes"].map((t) => h("th", { text: t })))),
          h("tbody", {}, shown.map((x) => {
            const box = checkbox(state.selected.has(x.key), { "aria-label": `Import ${x.name}` });
            box.addEventListener("change", () => { box.checked ? state.selected.add(x.key) : state.selected.delete(x.key); label(); });
            const costs = x.variants.map((v) => v.cost?.amount).filter((c) => c !== undefined && c !== null);
            return h("tr", {}, h("td", {}, box),
              h("td", {}, h("div", { text: x.name }), h("div", { class: "small muted", text: [x.supplierSku, x.category, x.subcategory].filter(Boolean).join(" · ") })),
              h("td", {}, h("span", { class: `chip${x.action === "update" ? " navy" : ""}`, text: x.action === "update" ? "update existing" : "new" })),
              h("td", { text: String(x.variantCount) }),
              h("td", { text: costs.length ? (Math.min(...costs) === Math.max(...costs) ? money(costs[0]) : `${money(Math.min(...costs))}–${money(Math.max(...costs))}`) : "—" }),
              h("td", { class: "small muted", text: x.warnings.join(" ") }));
          })))),
        p.products.length > shown.length ? h("p", { class: "small muted", text: `Showing the first ${shown.length} of ${p.products.length}; “select all” includes every product.` }) : null,
        h("label", { class: "check" }, updateExisting, " Update products already in the library (by supplier SKU)"),
        commit));
    }

    file.addEventListener("change", async () => {
      const f = file.files[0];
      if (!f) return;
      if (!supplier.value) { toast("Choose the supplier first.", true); file.value = ""; return; }
      fill(out, h("p", { class: "loading", text: `Reading ${f.name}…` }));
      try {
        state.rows = await window.StudioLibrary.readSheet(f);
        if (!state.rows.length) throw new Error("No rows found. The first row must be column headings.");
        if (state.rows.length > 20000) { state.rows = state.rows.slice(0, 20000); toast("Only the first 20,000 rows are read; split larger catalogs.", true); }
        const r = await api("/library/import", { method: "POST", body: JSON.stringify({ supplierId: supplier.value, rows: state.rows.slice(0, 50), mappingOnly: true }) });
        state.headers = r.headers;
        state.mapping = r.mapping;
        fill(out, drawMapping());
      } catch (error) { fill(out, h("p", { class: "warn", text: error.message })); }
    });

    fill(panel, h("div", { class: "stack" },
      h("p", { class: "hint", text: "Import a supplier's catalog (CSV or Excel), such as Glass America, S&S Activewear, SanMar or any promotional supplier export. You preview everything and pick which products to import; existing products are updated by supplier SKU instead of duplicated." }),
      h("div", { class: "form-grid" }, field("Supplier", supplier), field("Catalog file", file), field("Default category", category), field("Default subcategory", subcategory),
        field("Product type", sourceType), field("Inventory type", inventory), field("Costs in this file are", costStatus)),
      h("p", { class: "small" }, h("a", { href: "/api/studio/library/import/template", download: "product-import-template.csv", text: "Download the import template" }), " · Supplier missing? ", h("a", { href: "/studio/suppliers", "data-view": "suppliers", text: "Add it in Suppliers" })),
      h("p", { class: "small muted", text: "Supplier APIs (S&S, SanMar and others) can be added later as connectors; for now, export their catalog file from your account. API keys are never stored in the Studio's database." }),
      out));
  }

  // ======================= Suppliers =======================
  async function renderSuppliers() {
    const root = $("#suppliers-root");
    if (!root) return;
    fill(root, h("p", { class: "loading", text: "Loading suppliers…" }));
    try { await loadBase(true); } catch (error) { fill(root, h("p", { class: "warn", text: error.message })); return; }
    const o = local.options;
    const cards = local.suppliers.map((s) => h("article", { class: `panel-card stack supplier-card${s.active === false ? " is-inactive" : ""}` },
      h("div", { class: "actions" }, h("h3", { text: s.name, style: "margin:0" }), h("span", { class: "chip", text: o.supplierKinds[s.kind] || s.kind }), s.active === false ? h("span", { class: "chip off", text: "inactive" }) : null),
      h("p", { class: "small muted", text: `${o.integrations[s.integration] || s.integration} · ${s.product_count} product${s.product_count === 1 ? "" : "s"}${s.offer_count ? ` · offers on ${s.offer_count}` : ""}` }),
      s.terms?.minOrder || s.terms?.productionDays?.max ? h("p", { class: "small", text: [s.terms.minOrder ? `Minimum order ${s.terms.minOrder}` : null, s.terms.productionDays?.max ? `${s.terms.productionDays.min}–${s.terms.productionDays.max} production days` : null].filter(Boolean).join(" · ") }) : null,
      h("div", { class: "actions" },
        h("button", { class: "btn", type: "button", text: "Edit", onclick: () => editSupplier(s) }),
        h("button", { class: "btn", type: "button", text: "Products", onclick: () => { local.filters = { q: "", source: "", supplier: s.id, inventory: "", archived: false }; local.tab = "products"; local.page = 0; S.showView("library"); } }),
        s.website ? h("a", { class: "small", href: s.website, target: "_blank", rel: "noopener noreferrer", text: "Website ↗" }) : null)));
    fill(root, h("div", { class: "stack" },
      h("div", { class: "actions" }, h("button", { class: "btn btn-primary", type: "button", text: "Add a supplier", onclick: () => editSupplier(null) }),
        h("a", { class: "btn", href: "/studio/library", "data-view": "library", text: "Product Library" })),
      h("p", { class: "hint", text: "Every place products come from: print-on-demand companies, wholesale and promotional suppliers, blank apparel, your own shop. Contact details and account numbers stay private in the Studio; they're never shown on the storefront, and passwords or API keys are never stored here." }),
      h("div", { class: "supplier-grid" }, cards)));
  }

  function editSupplier(s) {
    const o = local.options;
    const yoycol = s?.id === "yoycol";
    const name = input(s?.name, { maxlength: "120" });
    const kind = select(entries(o.supplierKinds), s?.kind || "wholesale", { disabled: yoycol });
    const integration = select(entries(o.integrations).filter(([k]) => k !== "api" || yoycol), s?.integration || "catalog_file", { disabled: yoycol });
    const website = input(s?.website, { placeholder: "https://" });
    const c = s?.contact || {};
    const contactName = input(c.name);
    const email = input(c.email, { type: "email" });
    const phone = input(c.phone);
    const repNotes = input(c.repNotes, { placeholder: "e.g. rep's hours, preferred contact" });
    const account = input(s?.account_ref, { placeholder: "customer or account number only" });
    const t = s?.terms || {};
    const minOrder = num(t.minOrder, { step: "1" });
    const minValue = num(t.minOrderValue);
    const dmin = num(t.productionDays?.min, { step: "1" });
    const dmax = num(t.productionDays?.max, { step: "1" });
    const freeOver = num(t.freeShippingOver);
    const shipNotes = input(t.shippingNotes, { placeholder: "e.g. flat $8.95 per box, ships from TX" });
    const payTerms = input(t.paymentTerms, { placeholder: "e.g. card at order, net 30" });
    const notes = textarea(s?.notes, { rows: "3", maxlength: "2000" });
    const active = checkbox(s ? s.active !== false : true);
    const save = h("button", { class: "btn btn-primary", type: "button", text: s ? "Save supplier" : "Add supplier" });
    save.addEventListener("click", async () => {
      const payload = {
        name: name.value, kind: kind.value, integration: integration.value, website: valueOf(website), accountRef: valueOf(account), notes: valueOf(notes), active: active.checked,
        contact: { name: valueOf(contactName), email: valueOf(email), phone: valueOf(phone), repNotes: valueOf(repNotes) },
        terms: { minOrder: numberOf(minOrder), minOrderValue: numberOf(minValue), productionDays: { min: numberOf(dmin), max: numberOf(dmax) }, freeShippingOver: numberOf(freeOver), shippingNotes: valueOf(shipNotes), paymentTerms: valueOf(payTerms) }
      };
      try {
        await api(s ? `/suppliers/${s.id}` : "/suppliers", { method: s ? "PUT" : "POST", body: JSON.stringify(payload) });
        toast(s ? "Supplier saved." : "Supplier added.");
        closeDrawer();
        renderSuppliers();
      } catch (error) { toast(error.message, true); }
    });
    openDrawer("Suppliers", s ? s.name : "Add a supplier", h("div", { class: "stack" },
      h("div", { class: "form-grid" }, field("Name", name), field("Kind", kind), field("Connection", integration), field("Website", website)),
      h("div", { class: "panel-card stack" }, h("h3", { text: "Contact & account" }),
        h("div", { class: "form-grid" }, field("Contact name", contactName), field("Email", email), field("Phone", phone), field("Account reference", account, "Never a password or API key."), field("Notes for contacting", repNotes))),
      h("div", { class: "panel-card stack" }, h("h3", { text: "Terms" }),
        h("p", { class: "hint", text: "Only what the supplier has told you; leave anything you don't know blank." }),
        h("div", { class: "form-grid" }, field("Minimum order (units)", minOrder), field("Minimum order ($)", minValue), field("Production days (min)", dmin), field("Production days (max)", dmax),
          field("Free shipping over ($)", freeOver), field("Shipping", shipNotes), field("Payment terms", payTerms))),
      field("Private notes", notes),
      h("label", { class: "check" }, active, " Active"),
      save));
  }

  // ---------- Studio preview mockups (used by workflows; the Mockup Generator is Phase 3) ----------
  // Draws each print file into its zone (fractions of the photo), contained and centered.
  async function composeMockup(photoUrl, layers) {
    const T = window.StudioTools;
    const photo = await T.loadImage(photoUrl).catch(() => { throw new Error("The product photo couldn't be loaded for a preview. Copy linked photos into Studio storage (Product Library → Details)."); });
    const scale = Math.min(1, 1600 / Math.max(photo.naturalWidth || photo.width, photo.naturalHeight || photo.height));
    const W = Math.round((photo.naturalWidth || photo.width) * scale);
    const H = Math.round((photo.naturalHeight || photo.height) * scale);
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(photo, 0, 0, W, H);
    for (const layer of layers) {
      const art = await T.loadImage(layer.url);
      const zw = layer.zone.w * W;
      const zh = layer.zone.h * H;
      const k = Math.min(zw / art.width, zh / art.height);
      const dw = art.width * k;
      const dh = art.height * k;
      ctx.drawImage(art, layer.zone.x * W + (zw - dw) / 2, layer.zone.y * H + (zh - dh) / 2, dw, dh);
    }
    try { ctx.getImageData(0, 0, 1, 1); } catch { throw new Error("The product photo is on another site that blocks previews. Copy linked photos into Studio storage (Product Library → Details)."); }
    return canvas;
  }

  S.registerView("library", renderLibrary);
  S.registerView("suppliers", renderSuppliers);
  window.StudioProductLibrary = { openProduct, composeMockup, pickDesigns, renderLibrary, renderSuppliers };
})();
