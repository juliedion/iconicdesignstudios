"use strict";

// Iconic Design Studios — private Studio dashboard (read-only Yoycol browser).
// All Yoycol data is rendered with textContent / attributes, never innerHTML.

const PAGE_SIZE = 48;
const SELECTIONS_KEY = "iconic.studio.selections.v1";
const VIEWS = {
  overview: { path: "/studio", title: "Overview" },
  launch: { path: "/studio/launch", title: "Launch readiness" },
  orders: { path: "/studio/orders", title: "Orders" },
  library: { path: "/studio/library", title: "Product Library" },
  suppliers: { path: "/studio/suppliers", title: "Suppliers" },
  mockups: { path: "/studio/mockups", title: "Mockup Generator" },
  personalization: { path: "/studio/personalization", title: "Personalization" },
  catalog: { path: "/studio/catalog", title: "Yoycol catalog" },
  selections: { path: "/studio/selections", title: "Selections" },
  designs: { path: "/studio/designs", title: "Design Studio" },
  customize: { path: "/studio/customize", title: "Product Customizer" },
  collections: { path: "/studio/collections", title: "Collections" },
  products: { path: "/studio/products", title: "Products" },
  workflows: { path: "/studio/workflows", title: "Workflows" },
  quality: { path: "/studio/quality", title: "Quality review" },
  placements: { path: "/studio/placements", title: "Placement library" },
  fulfillment: { path: "/studio/fulfillment", title: "Shipping & fulfillment" },
  settings: { path: "/studio/settings", title: "Settings" }
};
// Views implemented in other scripts register a show() handler here.
const VIEW_HANDLERS = {};

const state = {
  catalog: null,
  catalogLoading: null,
  view: "overview",
  filters: { q: "", group: "", sub: "", placements: new Set(), aop: false, sellable: true, selectedOnly: false },
  sort: "category",
  visible: PAGE_SIZE,
  selections: [],
  services: null,
  toastTimer: null,
  drawerProductId: null
};

const $ = (selector) => document.querySelector(selector);

// ---------- DOM helpers ----------
function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function svg(tag, attrs = {}) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

function safeImageUrl(url) {
  // Studio files stored locally are served from this site; everything else must be https.
  if (typeof url === "string" && /^\/api\/studio\/files\/studio\/[\w/.-]+$/.test(url)) return url;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed.href : "";
  } catch {
    return "";
  }
}

function img(url, alt) {
  const src = safeImageUrl(url);
  return src ? h("img", { src, alt, loading: "lazy", referrerpolicy: "no-referrer" }) : h("span", { class: "sr-only", text: alt });
}

function money(value, currency = "USD") {
  if (value === null || value === undefined || value === "" || !Number.isFinite(Number(value))) return "—";
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(Number(value));
  } catch {
    return `${Number(value).toFixed(2)} ${currency}`;
  }
}

function when(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

function toast(message, isError = false) {
  const node = $("#toast");
  node.textContent = message;
  node.classList.toggle("is-error", isError);
  node.classList.add("is-visible");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => node.classList.remove("is-visible"), 3200);
}

// ---------- API ----------
async function api(path, options = {}) {
  const response = await fetch(`/api/studio${path}`, {
    credentials: "same-origin",
    ...options,
    headers: { Accept: "application/json", ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) }
  });
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }
  if (response.status === 401 && path !== "/login") {
    showLogin();
    throw new Error("Please sign in again.");
  }
  if (!response.ok) throw Object.assign(new Error(payload.error || `Request failed (${response.status}).`), { status: response.status, conflict: payload.conflict || null });
  return payload;
}

// ---------- Selections (saved in the Studio database) ----------
function selectionFromRow(row) {
  return {
    id: row.external_id, supplierProductId: row.id, name: row.name, spuCode: row.product_code, image: row.image_url,
    group: row.category_group, subcategory: row.subcategory, allOverPrint: row.all_over_print, printAreas: row.print_areas || []
  };
}

function updateSelectionBadge() {
  $("#selection-count").textContent = String(state.selections.length);
}

async function loadSelections() {
  const { selections } = await api("/selections");
  state.selections = selections.map(selectionFromRow);
  updateSelectionBadge();
  // One-time import of selections saved in this browser before the database existed.
  let legacy = [];
  try { legacy = JSON.parse(localStorage.getItem(SELECTIONS_KEY) || "[]"); } catch { legacy = []; }
  const missing = (Array.isArray(legacy) ? legacy : []).map((item) => String(item?.id || "")).filter((id) => /^\d+$/.test(id) && !isSelected(id));
  if (missing.length) {
    const result = await api("/selections", { method: "POST", body: JSON.stringify({ productIds: missing }) });
    state.selections = result.selections.map(selectionFromRow);
    updateSelectionBadge();
    toast(`Moved ${missing.length} saved selection${missing.length === 1 ? "" : "s"} into the Studio database`);
  }
  localStorage.removeItem(SELECTIONS_KEY);
}

function isSelected(id) {
  return state.selections.some((item) => String(item.id) === String(id));
}

async function toggleSelection(product) {
  try {
    if (isSelected(product.id)) {
      const current = state.selections.find((item) => String(item.id) === String(product.id));
      const result = await api(`/selections/${current.supplierProductId}`, { method: "DELETE" });
      state.selections = result.selections.map(selectionFromRow);
      toast(`Removed ${product.name}`);
    } else {
      const result = await api("/selections", { method: "POST", body: JSON.stringify({ productId: String(product.id) }) });
      state.selections = result.selections.map(selectionFromRow);
      toast(`Selected ${product.name} for customization`);
    }
  } catch (error) {
    toast(error.message, true);
  }
  updateSelectionBadge();
  if (state.view === "catalog") renderGrid();
  if (state.view === "selections") renderSelections();
}

// ---------- Auth ----------
function showLogin(message = "") {
  $("#boot").hidden = true;
  $("#app-view").hidden = true;
  $("#login-view").hidden = false;
  closeDrawer();
  $("#login-error").textContent = message;
  setTimeout(() => $("#login-password").focus(), 0);
}

function showApp() {
  $("#boot").hidden = true;
  $("#login-view").hidden = true;
  $("#app-view").hidden = false;
  updateSelectionBadge();
  routeFromLocation();
}

async function handleLogin(event) {
  event.preventDefault();
  const button = $("#login-submit");
  const password = $("#login-password").value;
  if (!password) {
    $("#login-error").textContent = "Enter your password.";
    return;
  }
  button.disabled = true;
  $("#login-error").textContent = "";
  try {
    await api("/login", { method: "POST", body: JSON.stringify({ password }) });
    $("#login-password").value = "";
    try { await loadSelections(); } catch (error) { toast(error.message, true); }
    refreshServices();
    showApp();
  } catch (error) {
    $("#login-error").textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function handleLogout() {
  try {
    await api("/logout", { method: "POST" });
  } finally {
    state.catalog = null;
    showLogin("You've been signed out.");
  }
}

// ---------- Routing ----------
function routeFromLocation() {
  const path = location.pathname.replace(/\/+$/, "") || "/studio";
  const view = Object.keys(VIEWS).find((key) => VIEWS[key].path === path) || "overview";
  showView(view, false);
}

function showView(view, push = true) {
  state.view = view;
  if (push && location.pathname !== VIEWS[view].path) history.pushState({ view }, "", VIEWS[view].path);
  document.title = `${VIEWS[view].title} — Studio`;
  $("#view-title").textContent = VIEWS[view].title;
  for (const key of Object.keys(VIEWS)) $(`#view-${key}`).hidden = key !== view;
  document.querySelectorAll(".nav a").forEach((link) => {
    if (link.dataset.view === view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  if (view === "catalog") ensureCatalog();
  if (view === "selections") renderSelections();
  if (view === "overview") { renderCatalogFacts(); renderServices(); }
  VIEW_HANDLERS[view]?.();
}

async function refreshServices() {
  try {
    state.services = await api("/status");
  } catch (error) {
    state.services = { error: error.message };
  }
  renderServices();
  return state.services;
}

function renderServices() {
  const list = $("#service-list");
  if (!list) return;
  const s = state.services;
  if (!s) { list.replaceChildren(h("li", { class: "muted", text: "Checking…" })); return; }
  if (s.error) { list.replaceChildren(h("li", { class: "bad", text: s.error })); return; }
  const row = (label, ok, detail) => h("li", {}, h("span", { class: `dot ${ok ? "ok" : "off"}` }), h("strong", { text: label }), h("span", { class: "muted small", text: detail }));
  const usage = (s.usage || []).reduce((sum, item) => sum + Number(item.cost || 0), 0);
  list.replaceChildren(
    row("Database", true, s.database.kind === "neon" ? "Neon (production)" : "Local database on this computer"),
    row("File storage", s.storage.mode !== "none", s.storage.mode === "blob" ? "Vercel Blob" : s.storage.mode === "local" ? "Local files on this computer" : "Not connected"),
    row("Ideogram (AI artwork)", s.ideogram.configured, s.ideogram.configured ? "Connected — every generation asks first" : "Add IDEOGRAM_API_KEY"),
    row("Perplexity (research)", s.perplexity.configured, s.perplexity.configured ? "Connected" : "Add PERPLEXITY_API_KEY"),
    row("Yoycol designs & mockups", s.yoycol.templatesAllowed, s.yoycol.templatesAllowed ? "Allowed — each one still asks first" : "Off until you approve (Settings)"),
    h("li", { class: "muted small", text: `Spent this month on AI and research: ${money(usage)}` })
  );
}

// ---------- Overview ----------
function setPill(stateName, text) {
  const pill = $("#conn-pill");
  pill.dataset.state = stateName;
  pill.textContent = text;
}

async function testConnection() {
  const button = $("#test-connection");
  button.disabled = true;
  setPill("busy", "Yoycol: checking…");
  $("#conn-summary").textContent = "Contacting Yoycol with your signed API keys…";
  try {
    const result = await api("/yoycol/status");
    setPill("ok", "Yoycol: connected");
    $("#conn-summary").textContent = "Connected. Your API keys are working.";
    const facts = $("#conn-facts");
    facts.replaceChildren(
      h("dt", { text: "Response time" }), h("dd", { text: `${result.latencyMs} ms` }),
      h("dt", { text: "Checked" }), h("dd", { text: when(result.checkedAt) }),
      h("dt", { text: "Sample product" }), h("dd", { text: result.sampleProduct || "—" })
    );
    const list = $("#shipping-levels");
    list.replaceChildren(...(result.shippingLevels.length
      ? result.shippingLevels.map((level) => h("li", {}, h("strong", { text: level.name || level.code }), level.description ? h("div", { class: "muted small", text: level.description }) : null))
      : [h("li", { class: "muted", text: "No shipping levels returned." })]));
  } catch (error) {
    setPill("error", "Yoycol: error");
    $("#conn-summary").textContent = error.message;
    $("#conn-facts").replaceChildren();
  } finally {
    button.disabled = false;
  }
}

function renderCatalogFacts() {
  const facts = $("#catalog-facts");
  if (!state.catalog) {
    facts.replaceChildren(h("dt", { text: "Status" }), h("dd", { text: state.catalogLoading ? "Syncing…" : "Not synced yet" }));
    return;
  }
  const { total, facets, syncedAt } = state.catalog;
  facts.replaceChildren(
    h("dt", { text: "Products" }), h("dd", { text: total.toLocaleString() }),
    h("dt", { text: "Categories" }), h("dd", { text: String(facets.categories.length) }),
    h("dt", { text: "All-over print" }), h("dd", { text: String(facets.allOverPrint) }),
    h("dt", { text: "Last synced" }), h("dd", { text: when(syncedAt) })
  );
}

// ---------- Catalog ----------
async function ensureCatalog(refresh = false) {
  if (state.catalog && !refresh) {
    renderCatalog();
    return;
  }
  if (state.catalogLoading) return state.catalogLoading;
  const button = $("#sync-catalog");
  button.disabled = true;
  $("#sync-meta").textContent = "Syncing the full Yoycol catalog… this can take a minute.";
  $("#product-grid").replaceChildren(h("div", { class: "loading empty", text: "Loading Yoycol products…" }));
  $("#result-count").textContent = "";
  state.catalogLoading = api(`/yoycol/catalog${refresh ? "?refresh=1" : ""}`)
    .then((catalog) => {
      state.catalog = catalog;
      setPill("ok", "Yoycol: connected");
      if (refresh) toast(`Synced ${catalog.total.toLocaleString()} products`);
      renderCatalog();
    })
    .catch((error) => {
      $("#product-grid").replaceChildren(h("div", { class: "empty" }, h("p", { text: error.message }), h("button", { class: "btn", type: "button", onclick: () => ensureCatalog(true), text: "Try again" })));
      $("#sync-meta").textContent = "";
      setPill("error", "Yoycol: error");
    })
    .finally(() => {
      state.catalogLoading = null;
      button.disabled = false;
      renderCatalogFacts();
    });
  return state.catalogLoading;
}

function renderCatalog() {
  const { syncedAt, durationMs, cached } = state.catalog;
  $("#sync-meta").textContent = `Synced ${when(syncedAt)}${cached ? " (cached)" : durationMs ? ` in ${(durationMs / 1000).toFixed(1)}s` : ""}`;
  renderFilters();
  renderGrid();
}

function renderFilters() {
  const { facets, total } = state.catalog;
  const f = state.filters;
  const groupButton = (label, count, active, onclick, extra = "") =>
    h("button", { type: "button", class: `cat-btn ${extra}${active ? " is-active" : ""}`, "aria-pressed": active ? "true" : "false", onclick }, h("span", { text: label }), h("span", { class: "count", text: count.toLocaleString() }));

  const categories = [groupButton("All products", total, !f.group, () => setCategory("", ""), "group")];
  for (const category of facets.categories) {
    const groupActive = f.group === category.group && !f.sub;
    const wrap = h("div", { class: "cat-group" }, groupButton(category.group, category.count, groupActive, () => setCategory(category.group, ""), "group"));
    if (f.group === category.group && category.subcategories.length > 1) {
      wrap.append(h("div", { class: "cat-subs" }, category.subcategories.map((sub) =>
        groupButton(sub.name, sub.count, f.sub === sub.name, () => setCategory(category.group, sub.name)))));
    }
    categories.push(wrap);
  }
  $("#filter-categories").replaceChildren(...categories);

  $("#filter-placements").closest(".filter-block").hidden = !facets.placements.length;
  $("#filter-placements").replaceChildren(...facets.placements.slice(0, 14).map((placement) =>
    h("label", { class: "check" },
      h("input", { type: "checkbox", checked: f.placements.has(placement.name), onchange: (event) => {
        if (event.target.checked) f.placements.add(placement.name);
        else f.placements.delete(placement.name);
        resetAndRenderGrid();
      } }),
      h("span", { text: placement.name }),
      h("span", { class: "count", text: placement.count.toLocaleString() }))));
}

function setCategory(group, sub) {
  state.filters.group = group;
  state.filters.sub = sub;
  renderFilters();
  resetAndRenderGrid();
}

function resetAndRenderGrid() {
  state.visible = PAGE_SIZE;
  renderGrid();
}

function filteredProducts() {
  if (!state.catalog) return [];
  const f = state.filters;
  const terms = f.q.toLowerCase().split(/\s+/).filter(Boolean);
  const list = state.catalog.products.filter((product) => {
    if (f.group && product.group !== f.group) return false;
    if (f.sub && product.subcategory !== f.sub) return false;
    if (f.aop && !product.allOverPrint) return false;
    if (f.sellable && !product.sellable) return false;
    if (f.selectedOnly && !isSelected(product.id)) return false;
    if (f.placements.size && !product.placements.some((item) => f.placements.has(item.label))) return false;
    if (terms.length) {
      const haystack = `${product.name} ${product.spuCode} ${product.group} ${product.subcategory} ${product.placements.map((item) => item.label).join(" ")}`.toLowerCase();
      if (!terms.every((term) => haystack.includes(term))) return false;
    }
    return true;
  });
  const sorters = {
    category: (a, b) => a.group.localeCompare(b.group) || a.subcategory.localeCompare(b.subcategory) || a.name.localeCompare(b.name),
    name: (a, b) => a.name.localeCompare(b.name),
    newest: (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0),
    variants: (a, b) => (b.variantCount || 0) - (a.variantCount || 0)
  };
  return list.sort(sorters[state.sort] || sorters.category);
}

function productCard(product) {
  const chips = [];
  if (product.allOverPrint) chips.push(h("span", { class: "chip pink", text: "All-over print" }));
  if (product.variantCount) chips.push(h("span", { class: "chip", text: `${product.variantCount} ${product.variantCount === 1 ? "variant" : "variants"}` }));
  if (product.placements.length) chips.push(h("span", { class: "chip", text: `${product.placements.length} print ${product.placements.length === 1 ? "area" : "areas"}` }));
  if (!product.sellable) chips.push(h("span", { class: "chip off", text: "Not sellable" }));
  return h("button", { type: "button", class: "product", onclick: () => openProduct(product.id), "aria-label": `View ${product.name}` },
    isSelected(product.id) ? h("span", { class: "selected-flag", text: "Selected" }) : null,
    h("div", { class: "product-img" }, img(product.image, product.name)),
    h("div", { class: "product-body" },
      h("span", { class: "product-cat", text: product.subcategory === product.group ? product.group : `${product.group} · ${product.subcategory}` }),
      h("p", { class: "product-name", text: product.name }),
      h("div", { class: "product-meta" }, chips)));
}

function renderGrid() {
  if (!state.catalog) return;
  const products = filteredProducts();
  $("#result-count").textContent = `${products.length.toLocaleString()} of ${state.catalog.total.toLocaleString()} products`;
  const grid = $("#product-grid");
  if (!products.length) {
    grid.replaceChildren(h("div", { class: "empty", text: "No products match these filters." }));
    $("#load-more").hidden = true;
    return;
  }
  grid.replaceChildren(...products.slice(0, state.visible).map(productCard));
  $("#load-more").hidden = products.length <= state.visible;
  $("#load-more").textContent = `Show more (${(products.length - state.visible).toLocaleString()} left)`;
}

// ---------- Selections view ----------
function renderSelections() {
  const grid = $("#selection-grid");
  if (!state.selections.length) {
    grid.replaceChildren(h("div", { class: "empty" }, h("p", { text: "Nothing selected yet." }), h("a", { class: "btn", href: VIEWS.catalog.path, "data-view": "catalog", text: "Browse the catalog" })));
    return;
  }
  grid.replaceChildren(...state.selections.map((item) =>
    h("article", { class: "product" },
      h("div", { class: "product-img" }, img(item.image, item.name)),
      h("div", { class: "product-body" },
        h("span", { class: "product-cat", text: `${item.group || ""}${item.subcategory && item.subcategory !== item.group ? ` · ${item.subcategory}` : ""}` }),
        h("p", { class: "product-name", text: item.name }),
        h("span", { class: "muted small", text: `SPU ${item.spuCode || "—"}` }),
        h("div", { class: "row" },
          h("button", { class: "btn btn-primary", type: "button", onclick: () => { state.customizeProductId = item.supplierProductId; showView("customize"); }, text: "Customize" }),
          h("button", { class: "btn", type: "button", onclick: () => openProduct(item.id), text: "Details" }),
          h("button", { class: "link-btn", type: "button", onclick: () => toggleSelection(item), text: "Remove" }))))));
}

// Tables that turn into stacked cards on small screens label each cell with its column heading.
let labelQueued = false;
function labelStackedTables() {
  labelQueued = false;
  for (const table of document.querySelectorAll(".stack-mobile table, .stack-tablet table")) {
    const heads = [...table.querySelectorAll("thead th")].map((th) => th.textContent.trim());
    for (const row of table.querySelectorAll("tbody tr")) {
      [...row.children].forEach((cell, index) => { if (!cell.hasAttribute("data-label") && heads[index]) cell.setAttribute("data-label", heads[index]); });
    }
  }
}
new MutationObserver(() => { if (!labelQueued) { labelQueued = true; requestAnimationFrame(labelStackedTables); } }).observe(document.documentElement, { childList: true, subtree: true });

function setNavOpen(open) {
  $("#nav-toggle").setAttribute("aria-expanded", String(open));
  $(".sidebar").classList.toggle("is-open", open);
}

// ---------- Product drawer ----------
function openDrawer() {
  $("#overlay").hidden = false;
  $("#drawer").hidden = false;
  document.body.style.overflow = "hidden";
  $("#drawer-close").focus();
}

function closeDrawer() {
  $("#overlay").hidden = true;
  $("#drawer").hidden = true;
  document.body.style.overflow = "";
  state.drawerProductId = null;
}

async function openProduct(productId) {
  state.drawerProductId = productId;
  const known = state.catalog?.products.find((item) => String(item.id) === String(productId))
    || state.selections.find((item) => String(item.id) === String(productId));
  $("#drawer-eyebrow").textContent = known ? `${known.group || ""} · SPU ${known.spuCode || ""}` : "";
  $("#drawer-title").textContent = known?.name || "Product";
  $("#drawer-body").replaceChildren(h("div", { class: "loading", text: "Loading product details from Yoycol…" }));
  openDrawer();
  try {
    const detail = await api(`/yoycol/products/${encodeURIComponent(productId)}`);
    if (state.drawerProductId !== productId) return;
    renderProductDetail(detail);
  } catch (error) {
    if (state.drawerProductId !== productId) return;
    $("#drawer-body").replaceChildren(h("div", { class: "empty", text: error.message }));
  }
}

function renderProductDetail(detail) {
  const { product, variants, summary } = detail;
  $("#drawer-eyebrow").textContent = `${product.group}${product.subcategory !== product.group ? ` · ${product.subcategory}` : ""} · SPU ${product.spuCode}`;
  $("#drawer-title").textContent = product.name;

  const selectButton = h("button", { type: "button", class: `btn ${isSelected(product.id) ? "btn-navy" : "btn-primary"}` });
  const syncSelectButton = () => { selectButton.textContent = isSelected(product.id) ? "✓ Selected — click to remove" : "Select for customization"; selectButton.className = `btn ${isSelected(product.id) ? "btn-navy" : "btn-primary"}`; };
  selectButton.addEventListener("click", async () => {
    selectButton.disabled = true;
    await toggleSelection(product);
    selectButton.disabled = false;
    syncSelectButton();
  });
  syncSelectButton();

  const priceText = summary.minPrice === null ? "Price unavailable"
    : summary.minPrice === summary.maxPrice ? money(summary.minPrice, summary.currency)
    : `${money(summary.minPrice, summary.currency)} – ${money(summary.maxPrice, summary.currency)}`;

  const top = h("div", { class: "detail-top" },
    h("div", { class: "detail-img" }, img(product.image, product.name)),
    h("div", { class: "detail-summary" },
      h("div", { class: "price-big", text: priceText }),
      h("p", { class: "note", text: "Prices are Yoycol's “salesPrice” per variant. Confirm against your Yoycol dashboard that this is your cost before using it for pricing." }),
      h("dl", { class: "facts" },
        h("dt", { text: "Product ID" }), h("dd", { text: String(product.id) }),
        h("dt", { text: "Variants" }), h("dd", { text: `${summary.count} (${summary.sellable} sellable)` }),
        h("dt", { text: "Colors" }), h("dd", { text: String(summary.colors.length) }),
        h("dt", { text: "Sizes" }), h("dd", { text: summary.sizes.join(", ") || "—" }),
        h("dt", { text: "Print areas" }), h("dd", { text: product.placements.map((item) => item.label).join(", ") || "—" }),
        h("dt", { text: "Status" }), h("dd", { text: product.sellable ? "Sellable" : "Not sellable" })),
      selectButton));

  const panels = {
    variants: () => variantsPanel(variants, summary),
    areas: () => areasPanel(product),
    shipping: () => shippingPanel(variants),
    size: () => sizeGuidePanel(detail.sizeGuide),
    templates: () => templatesPanel(detail.templates)
  };
  const labels = { variants: "Variants & pricing", areas: "Print areas", shipping: "Shipping", size: "Size guide", templates: "Saved designs" };
  const panelHost = h("div", {});
  const tabs = h("div", { class: "tabs", role: "tablist" });
  const select = (key) => {
    tabs.querySelectorAll(".tab").forEach((tab) => tab.setAttribute("aria-selected", String(tab.dataset.key === key)));
    panelHost.replaceChildren(panels[key]());
  };
  for (const key of Object.keys(panels)) tabs.append(h("button", { type: "button", class: "tab", role: "tab", "data-key": key, onclick: () => select(key), text: labels[key] }));
  $("#drawer-body").replaceChildren(top, tabs, panelHost);
  select("variants");
}

function variantsPanel(variants, summary) {
  let activeColor = "";
  const tableBody = h("tbody", {});
  const renderRows = () => {
    const rows = variants.filter((variant) => !activeColor || variant.color === activeColor);
    tableBody.replaceChildren(...rows.map((variant) => h("tr", {},
      h("td", {}, h("span", { class: "swatch" }, h("i", { style: variant.colorRgb && /^#?[0-9a-f]{3,8}$/i.test(variant.colorRgb) ? `background:${variant.colorRgb.startsWith("#") ? "" : "#"}${variant.colorRgb}` : null }), variant.color || "—")),
      h("td", { text: variant.size || "—" }),
      h("td", { text: variant.skuCode }),
      h("td", { class: "num", text: money(variant.price, variant.currency) }),
      h("td", { class: "num", text: variant.weightKg ? `${variant.weightKg} kg` : "—" }),
      h("td", { text: variant.sellable ? "Sellable" : "Off" }))));
  };
  const swatches = h("div", { class: "swatches" });
  const renderSwatches = () => swatches.replaceChildren(
    h("button", { type: "button", class: `swatch${activeColor ? "" : " is-active"}`, onclick: () => { activeColor = ""; renderSwatches(); renderRows(); } }, "All colors"),
    ...summary.colors.map((color) => h("button", { type: "button", class: `swatch${activeColor === color.name ? " is-active" : ""}`, onclick: () => { activeColor = color.name; renderSwatches(); renderRows(); } },
      h("i", { style: color.rgb && /^#?[0-9a-f]{3,8}$/i.test(color.rgb) ? `background:${color.rgb.startsWith("#") ? "" : "#"}${color.rgb}` : null }), color.name)));
  renderSwatches();
  renderRows();
  if (!variants.length) return h("div", { class: "empty", text: "Yoycol returned no variants for this product." });
  return h("div", { class: "panel" }, swatches,
    h("div", { class: "table-wrap" }, h("table", {},
      h("thead", {}, h("tr", {}, ["Color", "Size", "SKU", "Price", "Weight", "Status"].map((label) => h("th", { text: label })))),
      tableBody)));
}

function areasPanel(product) {
  if (!product.placements.length) return h("div", { class: "empty", text: "No print areas listed for this product." });
  return h("div", { class: "panel" },
    h("p", { class: "muted", text: "Sizes are in Yoycol's design pixels. Yoycol reports the effective print DPI once artwork is placed; aim for 300 DPI." }),
    h("div", { class: "areas" }, product.placements.map((area) => {
      const width = area.canvasWidth || area.printAreaWidth || 100;
      const height = area.canvasHeight || area.printAreaHeight || 100;
      const drawing = svg("svg", { viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": `${area.label} print area diagram` });
      drawing.append(svg("rect", { x: 0, y: 0, width, height, fill: "#ECE6DF", rx: Math.max(width, height) * 0.02 }));
      if (area.printAreaWidth && area.printAreaHeight) {
        drawing.append(svg("rect", {
          x: area.printAreaLeft || 0, y: area.printAreaTop || 0, width: area.printAreaWidth, height: area.printAreaHeight,
          fill: "rgba(224,9,122,0.12)", stroke: "#E0097A", "stroke-width": Math.max(width, height) * 0.006, "stroke-dasharray": `${Math.max(width, height) * 0.02} ${Math.max(width, height) * 0.012}`
        }));
      }
      const ratio = area.printAreaWidth && area.printAreaHeight ? (area.printAreaWidth / area.printAreaHeight).toFixed(2) : "—";
      return h("div", { class: "area" },
        h("h4", { text: area.label }),
        drawing,
        h("dl", { class: "facts" },
          h("dt", { text: "Print area" }), h("dd", { text: area.printAreaWidth ? `${area.printAreaWidth} × ${area.printAreaHeight} px` : "—" }),
          h("dt", { text: "Position" }), h("dd", { text: `left ${area.printAreaLeft ?? 0}, top ${area.printAreaTop ?? 0}` }),
          h("dt", { text: "Canvas" }), h("dd", { text: area.canvasWidth ? `${area.canvasWidth} × ${area.canvasHeight} px` : "—" }),
          h("dt", { text: "Aspect ratio" }), h("dd", { text: ratio }),
          h("dt", { text: "Placement ID" }), h("dd", { text: area.placement })));
    })));
}

function shippingPanel(variants) {
  const sellable = variants.filter((variant) => variant.skuCode);
  if (!sellable.length) return h("div", { class: "empty", text: "No variants available for a shipping quote." });
  const selectNode = h("select", { "aria-label": "Variant for shipping quote" },
    sellable.map((variant) => h("option", { value: variant.skuCode, text: `${variant.color || "—"} / ${variant.size || "—"} (${variant.skuCode})` })));
  const results = h("div", { class: "panel" }, h("p", { class: "muted", text: "Choose a variant and get Yoycol's shipping rates by region." }));
  const button = h("button", { class: "btn btn-primary", type: "button", text: "Get shipping quotes" });
  button.addEventListener("click", async () => {
    button.disabled = true;
    results.replaceChildren(h("div", { class: "loading", text: "Fetching shipping quotes…" }));
    try {
      const quote = await api(`/yoycol/shipping?sku=${encodeURIComponent(selectNode.value)}`);
      if (!quote.regions.length) {
        results.replaceChildren(h("div", { class: "empty", text: "Yoycol returned no shipping quotes for this variant." }));
        return;
      }
      results.replaceChildren(...quote.regions.map((region) => h("details", { class: "region", open: region.primary || quote.regions.length === 1 },
        h("summary", { text: `${region.name || region.code}${region.primary ? " (primary)" : ""} — ${region.levels.length} ${region.levels.length === 1 ? "option" : "options"}` }),
        region.unavailable.length ? h("p", { class: "muted small", style: "margin:0 14px 10px", text: `Not available for this item: ${region.unavailable.join(", ")}` }) : null,
        !region.levels.length ? null : h("div", { class: "table-wrap" }, h("table", {},
          h("thead", {}, h("tr", {}, ["Service", "First item", "Each additional", "Received ≤10 days", "Received ≤30 days"].map((label) => h("th", { text: label })))),
          h("tbody", {}, region.levels.map((level) => h("tr", { title: level.description || "" },
            h("td", { text: level.name || level.code }),
            h("td", { class: "num", text: money(level.firstItem) }),
            h("td", { class: "num", text: money(level.additionalItem) }),
            h("td", { class: "num", text: level.receivedWithin10Days || "—" }),
            h("td", { class: "num", text: level.receivedWithin30Days || "—" })))))))));
    } catch (error) {
      results.replaceChildren(h("div", { class: "empty", text: error.message }));
    } finally {
      button.disabled = false;
    }
  });
  return h("div", { class: "panel" }, h("div", { class: "row" }, selectNode, button), results,
    h("p", { class: "muted small", text: "Quotes use Yoycol's current logistics rates in USD unless shown otherwise; they aren't locked until an order is paid." }));
}

function sizeGuidePanel(sizeGuide) {
  if (!sizeGuide) return h("div", { class: "empty", text: "Yoycol has no size guide for this product." });
  const parts = [];
  if (sizeGuide.image) parts.push(img(sizeGuide.image, "Size guide illustration"));
  const content = String(sizeGuide.content || "").trim();
  if (content) {
    if (/<[a-z][\s\S]*>/i.test(content)) {
      // Sandboxed (no scripts, no same-origin access) so Yoycol's HTML can't touch the dashboard.
      const frame = h("iframe", { class: "size-frame", sandbox: "", title: "Size guide", referrerpolicy: "no-referrer" });
      frame.srcdoc = `<!doctype html><meta charset="utf-8"><style>body{font:13px system-ui,sans-serif;color:#1E2A36;margin:12px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #E6DDD2;padding:6px 8px;text-align:left}img{max-width:100%}</style>${content}`;
      parts.push(frame);
    } else {
      let text = content;
      try { text = JSON.stringify(JSON.parse(content), null, 2); } catch { /* plain text */ }
      parts.push(h("pre", { class: "table-wrap", style: "padding:12px;white-space:pre-wrap", text }));
    }
  }
  return h("div", { class: "panel" }, parts);
}

function templatesPanel(templates) {
  if (!templates?.length) return h("div", { class: "empty", text: "No saved Yoycol designs use this product yet. Designs you create in a later phase will appear here." });
  return h("div", { class: "templates" }, templates.map((template) => h("div", { class: "template" },
    img(template.previewImage, template.name || template.designCode),
    h("strong", { text: template.name || "Untitled design" }),
    h("div", { class: "muted small", text: template.designCode }))));
}

// ---------- Events ----------
function bindEvents() {
  $("#login-form").addEventListener("submit", handleLogin);
  $("#logout").addEventListener("click", handleLogout);
  $("#test-connection").addEventListener("click", testConnection);
  $("#sync-catalog").addEventListener("click", () => ensureCatalog(true));
  $("#load-more").addEventListener("click", () => { state.visible += PAGE_SIZE; renderGrid(); });
  let searchTimer;
  $("#catalog-search").addEventListener("input", (event) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { state.filters.q = event.target.value; resetAndRenderGrid(); }, 150);
  });
  $("#catalog-sort").addEventListener("change", (event) => { state.sort = event.target.value; resetAndRenderGrid(); });
  $("#filter-aop").addEventListener("change", (event) => { state.filters.aop = event.target.checked; resetAndRenderGrid(); });
  $("#filter-sellable").addEventListener("change", (event) => { state.filters.sellable = event.target.checked; resetAndRenderGrid(); });
  $("#filter-selected").addEventListener("change", (event) => { state.filters.selectedOnly = event.target.checked; resetAndRenderGrid(); });
  $("#clear-filters").addEventListener("click", () => {
    Object.assign(state.filters, { q: "", group: "", sub: "", aop: false, sellable: true, selectedOnly: false });
    state.filters.placements.clear();
    $("#catalog-search").value = "";
    $("#filter-aop").checked = false;
    $("#filter-sellable").checked = true;
    $("#filter-selected").checked = false;
    if (state.catalog) { renderFilters(); resetAndRenderGrid(); }
  });
  document.addEventListener("click", (event) => {
    const link = event.target.closest("a[data-view]");
    if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    closeDrawer();
    setNavOpen(false);
    showView(link.dataset.view);
  });
  // Small screens: the sidebar collapses into a Menu button.
  $("#nav-toggle").addEventListener("click", () => setNavOpen($("#nav-toggle").getAttribute("aria-expanded") !== "true"));
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && $("#nav-toggle").getAttribute("aria-expanded") === "true") { setNavOpen(false); $("#nav-toggle").focus(); } });
  $("#drawer-close").addEventListener("click", closeDrawer);
  $("#overlay").addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !$("#drawer").hidden) closeDrawer(); });
  window.addEventListener("popstate", () => { if (!$("#app-view").hidden) routeFromLocation(); });
}

async function initialize() {
  bindEvents();
  try {
    const session = await api("/session");
    if (!session.configured.login) {
      showLogin();
      $("#login-note").textContent = "Studio login isn't set up yet. Add STUDIO_PASSWORD_HASH and STUDIO_SESSION_SECRET (run npm run studio:setup).";
      $("#login-submit").disabled = true;
      return;
    }
    if (session.authenticated) {
      try { await loadSelections(); } catch (error) { toast(error.message, true); }
      refreshServices();
      showApp();
      if (!session.configured.yoycol) {
        setPill("error", "Yoycol: keys missing");
        $("#conn-summary").textContent = "Add YOYCOL_ACCESS_KEY and YOYCOL_SECRET_KEY to the environment.";
      }
    } else {
      showLogin();
    }
  } catch (error) {
    showLogin(error.message);
  }
}

// Shared helpers for the Design Studio and Customizer scripts.
window.Studio = {
  api, h, svg, img, money, when, toast, state, showView, openProduct, refreshServices,
  // A view script can finish loading after the app already opened its view (cached scripts load in a different
  // order); render it right away in that case instead of leaving the view blank.
  registerView: (name, handler) => { VIEW_HANDLERS[name] = handler; if (state.view === name && !$("#app-view").hidden) handler(); },
  selections: () => state.selections,
  async uploadFile(blob, { kind, filename = "file", width, height, hasAlpha, meta } = {}) {
    const services = state.services?.storage ? state.services : await refreshServices();
    const mode = services?.storage?.mode;
    let reference;
    if (mode === "blob") {
      const ext = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/svg+xml": "svg", "application/pdf": "pdf" }[blob.type] || "png";
      const safeName = String(filename).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "file";
      const uploaded = await window.VercelBlob.uploadPresigned(`studio/${kind}/${safeName.replace(/\.[a-z0-9]+$/, "")}.${ext}`, blob, {
        access: "public", handleUploadUrl: "/api/studio/uploads/blob", multipart: blob.size > 8 * 1024 * 1024, contentType: blob.type
      });
      reference = { url: uploaded.url };
    } else if (mode === "local") {
      const response = await fetch(`/api/studio/uploads/local?kind=${encodeURIComponent(kind)}`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": blob.type }, body: blob });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Upload failed.");
      reference = { key: payload.key };
    } else {
      throw new Error("File storage isn't connected yet. Add Vercel Blob in Vercel → Storage.");
    }
    const { asset } = await api("/assets", { method: "POST", body: JSON.stringify({ kind, ...reference, width, height, hasAlpha, meta }) });
    return asset;
  }
};

initialize();
