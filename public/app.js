const remoteCartKey = "iconic-design-shop-shopify-cart";
let isShopifyConfigured = false;
const state = {
  products: [],
  collections: [],
  category: "All",
  search: "",
  sort: "featured",
  cart: [],
  shopifyCartId: sessionStorage.getItem(remoteCartKey) || "",
  activeProduct: null,
  toastTimer: null
};

const elements = {
  grid: document.querySelector("#product-grid"),
  resultCount: document.querySelector("#result-count"),
  emptyState: document.querySelector("#empty-state"),
  search: document.querySelector("#search-input"),
  sort: document.querySelector("#sort-select"),
  categoryList: document.querySelector("#category-list"),
  cartCount: document.querySelector("#cart-count"),
  drawerCount: document.querySelector("#drawer-count"),
  drawer: document.querySelector("#cart-drawer"),
  overlay: document.querySelector("#overlay"),
  cartLines: document.querySelector("#cart-lines"),
  cartEmpty: document.querySelector("#cart-empty"),
  cartFooter: document.querySelector("#cart-footer"),
  subtotal: document.querySelector("#cart-subtotal"),
  checkoutNote: document.querySelector("#checkout-note"),
  dialog: document.querySelector("#product-dialog"),
  toast: document.querySelector("#toast")
};

function escapeHTML(value = "") {
  return String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

function formatPrice(amount, currency = "USD") {
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(Number(amount) || 0);
}

// Shop categories, in display order. A product is placed in the first category whose
// pattern matches its Shopify collections, then its product type, then its title.
const CATEGORIES = [
  { slug: "shirts", name: "Shirts", pattern: /\b(t-?shirts?|shirts?|tees?|tanks?|hoodies?|sweatshirts?|crewnecks?|apparel)\b/ },
  { slug: "signs", name: "Signs", pattern: /\b(signs?|signage|plaques?|wall (art|decor))\b/ },
  { slug: "tumblers", name: "Tumblers", pattern: /\btumblers?\b/ },
  { slug: "jewelry", name: "Jewelry", pattern: /\b(jewelry|jewellery|earrings?|necklaces?|bracelets?|pendants?|clay|rhinestones?)\b/ },
  { slug: "handbags", name: "Handbags", pattern: /\b(handbags?|purses?|bags?|totes?|clutch(es)?|crossbody|wristlets?)\b/ },
  { slug: "glassware", name: "Glassware", pattern: /\b(glassware|glass(es)?|wine glass|can glass|libbey)\b/ },
  { slug: "leather", name: "Leather", pattern: /\bleather\b/ },
  { slug: "cutting-boards", name: "Cutting boards", pattern: /\b(cutting[- ]boards?|charcuterie( boards?)?|serving boards?)\b/ },
  { slug: "planners", name: "Planners & notepads", pattern: /\b(planners?|notepads?|note ?pads?|notebooks?|journals?|stationery)\b/ }
];

function matchCategory(text = "") {
  const normalized = text.toLowerCase();
  return CATEGORIES.find((category) => category.pattern.test(normalized)) || null;
}

function findCategory(product) {
  const collectionText = (product.collections || []).map((collection) => `${collection.title} ${collection.handle.replace(/-/g, " ")}`).join(" | ");
  return matchCategory(collectionText) || matchCategory(product.productType) || matchCategory(product.title);
}

function getCategory(product) {
  return product.category || "";
}

function normalizeShopifyProduct(product) {
  const collections = (product.collections?.nodes || []).map((collection) => ({
    title: collection.title,
    handle: collection.handle
  }));
  const variants = (product.variants?.nodes || []).map((variant) => ({
    id: variant.id,
    title: variant.title,
    available: variant.availableForSale,
    price: Number(variant.price.amount),
    currency: variant.price.currencyCode,
    options: (variant.selectedOptions || []).map((option) => `${option.name}: ${option.value}`).join(" / "),
    image: variant.image?.url || product.featuredImage?.url || ""
  }));
  const featuredVariant = variants.find((variant) => variant.available) || variants[0];
  const category = findCategory({ collections, productType: product.productType, title: product.title });
  const minPrice = product.priceRange?.minVariantPrice;
  const maxPrice = product.priceRange?.maxVariantPrice;
  return {
    id: product.id,
    handle: product.handle,
    title: product.title,
    description: product.description,
    category: category?.name || collections[0]?.title || product.productType || "",
    categorySlug: category?.slug || "",
    collections,
    productType: product.productType,
    image: product.featuredImage?.url || product.images?.nodes?.[0]?.url || featuredVariant?.image || "",
    alt: product.featuredImage?.altText || product.title,
    price: minPrice ? Number(minPrice.amount) : featuredVariant?.price || 0,
    maxPrice: maxPrice ? Number(maxPrice.amount) : featuredVariant?.price || 0,
    currency: minPrice?.currencyCode || featuredVariant?.currency || "USD",
    badge: product.availableForSale === false ? "Sold out" : "",
    variants,
    available: product.availableForSale
  };
}

async function apiRequest(endpoint, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  let response;
  try {
    response = await fetch(endpoint, { ...options, headers });
  } catch {
    throw new Error("Store API is unavailable. Please try again.");
  }
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("Store API returned an unreadable response.");
  }
  if (!response.ok) throw new Error(result.error || `Store request failed (${response.status})`);
  return result;
}

async function loadShopifyCatalog() {
  const products = new Map();
  const collections = new Map();
  let productCursor = null;
  let collectionCursor = null;
  let pageCount = 0;

  do {
    const parameters = new URLSearchParams();
    if (productCursor) parameters.set("productCursor", productCursor);
    if (collectionCursor) parameters.set("collectionCursor", collectionCursor);
    const catalog = await apiRequest(`/api/catalog?${parameters}`);
    catalog.products.nodes.forEach((product) => products.set(product.id, product));
    catalog.collections.nodes.forEach((collection) => collections.set(collection.handle, collection));
    productCursor = catalog.products.pageInfo.hasNextPage ? catalog.products.pageInfo.endCursor : null;
    collectionCursor = catalog.collections.pageInfo.hasNextPage ? catalog.collections.pageInfo.endCursor : null;
    pageCount += 1;
    if (pageCount > 100) throw new Error("Catalog pagination exceeded the safety limit.");
  } while (productCursor || collectionCursor);

  return { products: [...products.values()], collections: [...collections.values()] };
}

async function loadShopifyCart() {
  if (!state.shopifyCartId) return;
  try {
    const result = await apiRequest(`/api/cart?id=${encodeURIComponent(state.shopifyCartId)}`);
    if (!result.cart) throw new Error("Cart not found");
    applyRemoteCart(result.cart);
  } catch {
    sessionStorage.removeItem(remoteCartKey);
    state.shopifyCartId = "";
    state.cart = [];
    state.remoteSubtotal = null;
    renderCart();
  }
}

function applyRemoteCart(cart) {
  state.shopifyCartId = cart.id;
  sessionStorage.setItem(remoteCartKey, cart.id);
  state.cart = (cart.lines?.nodes || []).map((line) => ({
    id: line.id,
    variantId: line.merchandise.id,
    title: line.merchandise.product.title,
    variant: line.merchandise.title,
    image: line.merchandise.product.featuredImage?.url || "",
    price: Number(line.merchandise.price.amount),
    currency: line.merchandise.price.currencyCode,
    quantity: line.quantity
  }));
  state.remoteSubtotal = cart.cost.subtotalAmount;
  renderCart();
}

function getVisibleProducts() {
  const term = state.search.toLowerCase().trim();
  const products = state.products.filter((product) => {
    const matchesCategory = state.category === "All"
      || product.categorySlug === state.category;
    const matchesSearch = !term || `${product.title} ${product.description} ${getCategory(product)}`.toLowerCase().includes(term);
    return matchesCategory && matchesSearch;
  });
  if (state.sort === "price-low") products.sort((a, b) => a.price - b.price);
  if (state.sort === "price-high") products.sort((a, b) => b.price - a.price);
  if (state.sort === "name") products.sort((a, b) => a.title.localeCompare(b.title));
  return products;
}

function renderCategoryButtons() {
  if (!isShopifyConfigured) return;
  const stocked = new Set(state.products.map((product) => product.categorySlug));
  const categories = [{ name: "All goods", slug: "All" }, ...CATEGORIES.filter((category) => stocked.has(category.slug))];
  elements.categoryList.innerHTML = categories.map((category) => `
    <button class="category-button${category.slug === state.category ? " is-active" : ""}" data-category="${escapeHTML(category.slug)}" type="button">${escapeHTML(category.name)}</button>`).join("");
}

function renderProducts() {
  const products = getVisibleProducts();
  elements.resultCount.textContent = `${products.length} ${products.length === 1 ? "piece" : "pieces"}`;
  elements.emptyState.hidden = products.length > 0;
  elements.grid.hidden = products.length === 0;
  elements.grid.innerHTML = products.map((product, index) => `
    <article class="product-card" style="animation-delay:${Math.min(index * 45, 270)}ms">
      <button class="product-image-wrap" type="button" data-open-product="${escapeHTML(product.id)}" aria-label="View ${escapeHTML(product.title)}">
        ${product.badge ? `<span class="product-badge">${escapeHTML(product.badge)}</span>` : ""}
        <img class="product-image" src="${escapeHTML(product.image)}" alt="${escapeHTML(product.alt || product.title)}" loading="lazy" />
      </button>
      <div class="product-info">
        <h3 class="product-title">${escapeHTML(product.title)}</h3>
        <p class="product-price">${formatPrice(product.price, product.currency)}</p>
        <p class="product-meta">${escapeHTML(getCategory(product))} · ${product.variants.length ? `${product.variants.length} options` : "Made to order"}</p>
        <button class="product-card-action" type="button" data-open-product="${escapeHTML(product.id)}">Choose options <span aria-hidden="true">↗</span></button>
      </div>
    </article>`).join("");
}

function getProductHandle(product) {
  if (product.handle) return product.handle;
  const titleSlug = String(product.title || "").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return titleSlug || product.id;
}

function productPath(product) {
  return `/products/${encodeURIComponent(getProductHandle(product))}`;
}

function openProduct(productId, updateHistory = true) {
  const product = state.products.find((item) => item.id === productId);
  if (!product) return;
  state.activeProduct = product;
  if (updateHistory && location.pathname !== productPath(product)) {
    history.pushState({ productId }, "", productPath(product));
  }
  document.querySelector("#dialog-image").src = product.image;
  document.querySelector("#dialog-image").alt = product.alt || product.title;
  document.querySelector("#dialog-category").textContent = getCategory(product);
  document.querySelector("#dialog-title").textContent = product.title;
  document.querySelector("#dialog-price").textContent = product.maxPrice > product.price
    ? `From ${formatPrice(product.price, product.currency)}`
    : formatPrice(product.price, product.currency);
  document.querySelector("#dialog-description").textContent = product.description || "Made to order and ready to make your own.";
  const select = document.querySelector("#variant-select");
  const options = product.variants;
  document.querySelector("#variant-label").hidden = options.length <= 1 && (!options[0] || options[0].title === "Default Title");
  select.hidden = options.length <= 1 && (!options[0] || options[0].title === "Default Title");
  select.innerHTML = options.map((variant, index) => {
    const label = variant.options || variant.title;
    return `<option value="${index}" ${variant.available === false ? "disabled" : ""}>${escapeHTML(label)}${variant.available === false ? " — Sold out" : ""}</option>`;
  }).join("");
  const firstAvailable = options.findIndex((variant) => variant.available !== false);
  if (firstAvailable >= 0) select.value = String(firstAvailable);
  if (options.length > 1) showSelectedVariant();
  document.querySelector("#dialog-add").disabled = product.available === false || firstAvailable < 0;
  elements.dialog.showModal();
}

function showSelectedVariant() {
  const product = state.activeProduct;
  const variant = product?.variants[Number(document.querySelector("#variant-select").value)];
  if (!variant) return;
  document.querySelector("#dialog-price").textContent = formatPrice(variant.price, variant.currency);
  if (variant.image) document.querySelector("#dialog-image").src = variant.image;
  document.querySelector("#dialog-add").disabled = variant.available === false;
}

function syncProductRoute() {
  const match = location.pathname.match(/^\/products\/([^/]+)\/?$/);
  if (!match) {
    if (elements.dialog.open) elements.dialog.close();
    return;
  }

  let handle;
  try {
    handle = decodeURIComponent(match[1]);
  } catch {
    history.replaceState({}, "", "/");
    return;
  }
  const product = state.products.find((item) => getProductHandle(item) === handle);
  if (!product) {
    history.replaceState({}, "", "/");
    return;
  }
  if (!elements.dialog.open || state.activeProduct?.id !== product.id) openProduct(product.id, false);
}

function renderCart() {
  const quantity = state.cart.reduce((total, item) => total + item.quantity, 0);
  elements.cartCount.textContent = quantity;
  elements.drawerCount.textContent = `(${quantity})`;
  elements.cartEmpty.classList.toggle("is-visible", state.cart.length === 0);
  elements.cartLines.hidden = state.cart.length === 0;
  elements.cartFooter.hidden = state.cart.length === 0;
  elements.cartLines.innerHTML = state.cart.map((item, index) => `
    <article class="cart-line">
      <img src="${escapeHTML(item.image)}" alt="${escapeHTML(item.title)}" />
      <div class="cart-line-info">
        <h3>${escapeHTML(item.title)}</h3>
        <p>${escapeHTML(item.variant || "One size")}</p>
        <div class="quantity-control" aria-label="Quantity controls">
          <button type="button" data-quantity="-1" data-index="${index}" aria-label="Decrease quantity">−</button>
          <span>${item.quantity}</span>
          <button type="button" data-quantity="1" data-index="${index}" aria-label="Increase quantity">+</button>
        </div>
      </div>
      <div class="cart-line-end"><strong>${formatPrice(item.price * item.quantity, item.currency)}</strong><button class="remove-line" type="button" data-remove="${index}">Remove</button></div>
    </article>`).join("");
  const currency = state.cart[0]?.currency || state.remoteSubtotal?.currencyCode || "USD";
  const subtotal = state.remoteSubtotal ? Number(state.remoteSubtotal.amount) : state.cart.reduce((total, item) => total + item.price * item.quantity, 0);
  document.querySelector("#cart-subtotal").textContent = formatPrice(subtotal, currency);
  elements.checkoutNote.textContent = "Secure checkout powered by Shopify.";
}

function setCartOpen(open) {
  elements.overlay.hidden = !open;
  elements.drawer.classList.toggle("is-open", open);
  elements.overlay.classList.toggle("is-visible", open);
  elements.drawer.setAttribute("aria-hidden", String(!open));
  document.body.classList.toggle("drawer-open", open);
  if (open) document.querySelector("#close-cart").focus();
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("is-visible");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => elements.toast.classList.remove("is-visible"), 2400);
}

async function addToCart() {
  const product = state.activeProduct;
  if (!product) return;
  const variant = product.variants[Number(document.querySelector("#variant-select").value)] || product.variants[0];
  if (!variant) return;
  const button = document.querySelector("#dialog-add");
  button.disabled = true;
  try {
    const result = await apiRequest("/api/cart", {
      method: "POST",
      body: JSON.stringify({
        cartId: state.shopifyCartId || null,
        lines: [{ merchandiseId: variant.id, quantity: 1 }]
      })
    });
    applyRemoteCart(result.cart);
    elements.dialog.close();
    showToast(`${product.title} added to your bag`);
  } catch (error) {
    showToast(error.message || "Couldn't add that item. Please try again.");
  } finally {
    button.disabled = false;
  }
}

async function updateRemoteLine(index, quantity, remove = false) {
  const line = state.cart[index];
  if (!line || !state.shopifyCartId) return;
  try {
    const result = remove || quantity < 1
      ? await apiRequest("/api/cart", { method: "DELETE", body: JSON.stringify({ cartId: state.shopifyCartId, lineIds: [line.id] }) })
      : await apiRequest("/api/cart", { method: "PATCH", body: JSON.stringify({ cartId: state.shopifyCartId, lines: [{ id: line.id, quantity }] }) });
    applyRemoteCart(result.cart);
  } catch (error) {
    showToast(error.message || "Couldn't update the bag.");
  }
}

async function changeQuantity(index, amount) {
  const item = state.cart[index];
  if (!item) return;
  const nextQuantity = item.quantity + amount;
  return updateRemoteLine(index, nextQuantity, nextQuantity < 1);
}

async function removeFromCart(index) {
  return updateRemoteLine(index, 0, true);
}

function checkout() {
  if (!isShopifyConfigured) {
    showToast("Checkout is temporarily unavailable. Please try again soon.");
    return;
  }
  if (!state.shopifyCartId) {
    showToast("Add an item before checking out.");
    return;
  }
  elements.checkoutNote.textContent = "Opening secure Shopify checkout…";
  apiRequest(`/api/cart?id=${encodeURIComponent(state.shopifyCartId)}`)
    .then(({ cart }) => { if (cart?.checkoutUrl) window.location.assign(cart.checkoutUrl); else throw new Error("Checkout link unavailable"); })
    .catch((error) => { elements.checkoutNote.textContent = error.message || "Checkout is temporarily unavailable."; });
}

function chooseCategory(category) {
  state.category = category;
  document.querySelectorAll(".category-button").forEach((button) => button.classList.toggle("is-active", button.dataset.category === category));
  renderProducts();
}

function bindEvents() {
  elements.search.addEventListener("input", (event) => { state.search = event.target.value; renderProducts(); });
  elements.sort.addEventListener("change", (event) => { state.sort = event.target.value; renderProducts(); });
  elements.categoryList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-category]");
    if (button) chooseCategory(button.dataset.category);
  });
  document.querySelectorAll("[data-nav-category]").forEach((link) => link.addEventListener("click", () => {
    if (!isShopifyConfigured) return;
    const requested = CATEGORIES.find((category) => category.slug === link.dataset.navCategory);
    chooseCategory(requested?.slug || "All");
  }));
  elements.grid.addEventListener("click", (event) => {
    const button = event.target.closest("[data-open-product]");
    if (button) openProduct(button.dataset.openProduct);
  });
  document.querySelector("#reset-filters").addEventListener("click", () => {
    state.search = "";
    elements.search.value = "";
    chooseCategory("All");
  });
  document.querySelector("#dialog-add").addEventListener("click", addToCart);
  document.querySelector("#variant-select").addEventListener("change", showSelectedVariant);
  document.querySelector("#close-product").addEventListener("click", () => elements.dialog.close());
  elements.dialog.addEventListener("close", () => {
    if (location.pathname.startsWith("/products/")) history.replaceState({}, "", "/");
  });
  elements.dialog.addEventListener("click", (event) => { if (event.target === elements.dialog) elements.dialog.close(); });
  document.querySelector("#open-cart").addEventListener("click", () => setCartOpen(true));
  document.querySelector("#close-cart").addEventListener("click", () => setCartOpen(false));
  document.querySelector("#continue-shopping").addEventListener("click", () => setCartOpen(false));
  elements.overlay.addEventListener("click", () => setCartOpen(false));
  elements.cartLines.addEventListener("click", (event) => {
    const quantityButton = event.target.closest("[data-quantity]");
    const removeButton = event.target.closest("[data-remove]");
    if (quantityButton) changeQuantity(Number(quantityButton.dataset.index), Number(quantityButton.dataset.quantity));
    if (removeButton) removeFromCart(Number(removeButton.dataset.remove));
  });
  document.querySelector("#checkout-button").addEventListener("click", checkout);
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") setCartOpen(false); });
  window.addEventListener("popstate", syncProductRoute);
}

function showCatalogMessage(message) {
  elements.resultCount.textContent = "";
  elements.emptyState.hidden = true;
  elements.grid.hidden = false;
  elements.grid.innerHTML = `<p class="loading-state">${escapeHTML(message)}</p>`;
}

async function initialize() {
  document.querySelector("#year").textContent = new Date().getFullYear();
  bindEvents();
  try {
    const status = await apiRequest("/api/status");
    isShopifyConfigured = Boolean(status.configured);
  } catch {
    isShopifyConfigured = false;
  }
  if (!isShopifyConfigured) {
    showCatalogMessage("The shop is getting restocked. Check back soon.");
    renderCart();
    return;
  }
  renderCart();
  elements.grid.innerHTML = '<p class="loading-state">A moment, finding the good stuff…</p>';
  try {
    const catalog = await loadShopifyCatalog();
    state.collections = catalog.collections;
    state.products = catalog.products.map(normalizeShopifyProduct).filter((product) => product.image);
    renderCategoryButtons();
    await loadShopifyCart();
  } catch (error) {
    console.error("Shopify catalog failed to load:", error);
    state.products = [];
    showCatalogMessage("We couldn't load the shop just now. Please refresh in a moment.");
    return;
  }
  renderProducts();
  syncProductRoute();
}

initialize();