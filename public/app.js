const remoteCartKey = "iconic-design-studios-shopify-cart";
const SITE_ORIGIN = "https://www.iconicdesignstudios.com";

// One HTML file serves every route, so each page's canonical URL is set here, always on the www domain.
function syncCanonicalUrl() {
  let link = document.querySelector('link[rel="canonical"]');
  if (!link) {
    link = document.createElement("link");
    link.rel = "canonical";
    document.head.append(link);
  }
  link.href = SITE_ORIGIN + location.pathname;
}
for (const method of ["pushState", "replaceState"]) {
  const original = history[method].bind(history);
  history[method] = (...args) => {
    original(...args);
    syncCanonicalUrl();
  };
}
window.addEventListener("popstate", syncCanonicalUrl);
syncCanonicalUrl();
let isShopifyConfigured = false;
const state = {
  products: [],
  collections: [],
  category: "All",
  search: "",
  style: "all",
  sort: "featured",
  cart: [],
  shopifyCartId: sessionStorage.getItem(remoteCartKey) || "",
  activeProduct: null,
  listPath: "/",
  toastTimer: null
};

const elements = {
  grid: document.querySelector("#product-grid"),
  resultCount: document.querySelector("#result-count"),
  emptyState: document.querySelector("#empty-state"),
  search: document.querySelector("#search-input"),
  sort: document.querySelector("#sort-select"),
  categoryList: document.querySelector("#category-list"),
  styleList: document.querySelector("#style-list"),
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
// pattern matches its product type (the Studio sets this to the category name), then its
// Shopify collections, then its title.
const CATEGORIES = [
  { slug: "shirts", name: "Shirts", note: "Tees & hoodies", image: "/images/shirts.jpg", alt: "Pink crewneck sweatshirt", intro: "Soft tees, cozy hoodies and crewnecks, printed with designs from our studio and made to order in your size.", pattern: /\b(t-?shirts?|shirts?|tees?|tanks?|hoodies?|sweatshirts?|crewnecks?|apparel)\b/ },
  { slug: "signs", name: "Signs", note: "Home & events", image: "/images/signs.jpg", alt: "White welcome sign on a wooden wall", intro: "Welcome signs, home decor and event signs, personalized with your names, dates and words.", pattern: /\b(signs?|signage|plaques?|wall (art|decor))\b/ },
  { slug: "home-living", name: "Home & Living", note: "Pillows & throws", image: "/images/home-living.jpg", alt: "Blush throw pillow with tassels and a navy woven throw on a sofa", intro: "Throw pillows, blankets and pieces for home, made to order and ready to personalize.", pattern: /\b(home (&|and) living|home goods|home textiles?|pillows?|pillowcases?|pillow covers?|cushions?|blankets?|throws?|candles?|coasters?|doormats?|door mats?|placemats?|table runners?|ornaments?|tea towels?|kitchen towels?|towels?)\b/ },
  { slug: "tumblers", name: "Tumblers", note: "Sip in style", image: "/images/tumblers.jpg", alt: "Pink tumbler with sliced oranges", intro: "Tumblers made to carry everywhere, finished with your name, monogram or a favorite design.", pattern: /\btumblers?\b/ },
  { slug: "jewelry", name: "Jewelry", note: "Clay & rhinestones", image: "/images/jewelry.jpg", alt: "Colorful handmade earrings on display", intro: "Handmade clay pieces and rhinestone sparkle, made in small batches.", pattern: /\b(jewelry|jewellery|earrings?|necklaces?|bracelets?|pendants?|clay|rhinestones?)\b/ },
  { slug: "handbags", name: "Handbags", note: "Totes & purses", image: "/images/handbags.jpg", alt: "Blush pink top-handle purse", intro: "Totes and purses for every day, ready to personalize.", pattern: /\b(handbags?|purses?|bags?|totes?|clutch(es)?|crossbody|wristlets?)\b/ },
  { slug: "glassware", name: "Glassware", note: "Cups & glasses", image: "/images/glassware.jpg", alt: "Glass of rosé wine", intro: "Glasses and cups for celebrations, gifts and everyday sipping, customized just for you.", pattern: /\b(glassware|glass(es)?|wine glass|can glass|libbey)\b/ },
  { slug: "leather", name: "Leather", note: "Handcrafted", image: "/images/leather.jpg", alt: "Leather card wallet and keychain", intro: "Handcrafted leather goods, made to be used and personalized to keep.", pattern: /\bleather\b/ },
  { slug: "cutting-boards", name: "Cutting boards", note: "For the kitchen", image: "/images/cutting-boards.jpg", alt: "Wooden cutting boards with lemons", intro: "Cutting and serving boards for the kitchen, engraved to make a gift they'll keep.", pattern: /\b(cutting[- ]boards?|charcuterie( boards?)?|serving boards?)\b/ },
  { slug: "planners", name: "Planners & notepads", note: "Paper goods", image: "/images/planners.jpg", alt: "Open pink planner on a desk", intro: "Planners and notepads that make getting organized a little prettier.", pattern: /\b(planners?|notepads?|note ?pads?|notebooks?|journals?|stationery)\b/ }
];

// Garment styles within Shirts. Checked in order, so "hoodie tee" counts as a hoodie.
const SHIRT_STYLES = [
  { slug: "hoodies", name: "Hoodies", pattern: /\b(hoodies?|hooded)\b/ },
  { slug: "crewnecks", name: "Crewnecks", pattern: /\b(crew ?necks?|sweatshirts?)\b/ },
  { slug: "tanks", name: "Tanks", pattern: /\b(tanks?|tank tops?)\b/ },
  { slug: "tees", name: "Tees", pattern: /\b(t-?shirts?|tees?|shirts?)\b/ }
];

function getShirtStyle(product) {
  const text = `${product.productType || ""} ${product.title || ""}`.toLowerCase();
  return SHIRT_STYLES.find((style) => style.pattern.test(text))?.slug || "";
}

const ALL_COLLECTION = { slug: "all", name: "Shop all", note: "Everything we make", image: "/images/personalized.jpg", alt: "Pink notebook with an inspiring quote", intro: "Every shirt, tumbler, sign and gift in the studio, all made to order and ready to personalize." };

function collectionPath(slug) {
  return `/collections/${slug}`;
}

// Returns the collection for a /collections/:slug URL, or null on the homepage.
function getRouteCollection() {
  const match = location.pathname.match(/^\/collections\/([^/]+)\/?$/);
  if (!match) return null;
  const slug = match[1].toLowerCase();
  if (slug === "all") return ALL_COLLECTION;
  return CATEGORIES.find((category) => category.slug === slug) || ALL_COLLECTION;
}

function matchCategory(text = "") {
  const normalized = text.toLowerCase();
  return CATEGORIES.find((category) => category.pattern.test(normalized)) || null;
}

function findCategory(product) {
  const collectionText = (product.collections || []).map((collection) => `${collection.title} ${collection.handle.replace(/-/g, " ")}`).join(" | ");
  return matchCategory(product.productType) || matchCategory(collectionText) || matchCategory(product.title);
}

function getCategory(product) {
  return product.category || "";
}

function normalizeShopifyProduct(product) {
  const collections = (product.collections?.nodes || []).map((collection) => ({
    title: collection.title,
    handle: collection.handle
  }));
  // Personalized products carry a "Personalization" option whose non-Standard values are price levels used only
  // by the customizer; the plain option list shows the Standard variants without that option.
  const allVariants = (product.variants?.nodes || []).map((variant) => ({
    id: variant.id,
    title: variant.title,
    available: variant.availableForSale,
    price: Number(variant.price.amount),
    currency: variant.price.currencyCode,
    options: (variant.selectedOptions || []).filter((option) => option.name !== "Personalization").map((option) => `${option.name}: ${option.value}`).join(" / "),
    personalizationLevel: (variant.selectedOptions || []).find((option) => option.name === "Personalization")?.value || null,
    image: variant.image?.url || product.featuredImage?.url || ""
  }));
  const variants = allVariants.filter((variant) => !variant.personalizationLevel || variant.personalizationLevel === "Standard");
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
    shirtStyle: category?.slug === "shirts" ? getShirtStyle({ productType: product.productType, title: product.title }) : "",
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
    quantity: line.quantity,
    ...personalizationInfo(line.attributes)
  }));
  state.remoteSubtotal = cart.cost.subtotalAmount;
  renderCart();
}

// Personalized lines: show the summary; their quantity is fixed by the personalization (change it by personalizing again).
function personalizationInfo(attributes = []) {
  const get = (key) => attributes?.find((attribute) => attribute.key === key)?.value || "";
  if (get("_Personalization fee for")) return { personalized: true, fixedQuantity: true, summary: "One-time setup fee" };
  if (!get("_Personalization ID")) return {};
  return { personalized: true, fixedQuantity: true, summary: get("Personalization"), bulk: Boolean(get("_Bulk ID")) };
}

function getVisibleProducts() {
  const term = state.search.toLowerCase().trim();
  const products = state.products.filter((product) => {
    const matchesCategory = state.category === "All"
      || state.category === "all"
      || product.categorySlug === state.category;
    const matchesStyle = state.category !== "shirts" || state.style === "all" || product.shirtStyle === state.style;
    const matchesSearch = !term || `${product.title} ${product.description} ${getCategory(product)}`.toLowerCase().includes(term);
    return matchesCategory && matchesStyle && matchesSearch;
  });
  if (state.sort === "price-low") products.sort((a, b) => a.price - b.price);
  if (state.sort === "price-high") products.sort((a, b) => b.price - a.price);
  if (state.sort === "name") products.sort((a, b) => a.title.localeCompare(b.title));
  return products;
}

function renderCategoryButtons() {
  const active = state.category === "All" ? "all" : state.category;
  const categories = [{ name: "All goods", slug: "all" }, ...CATEGORIES];
  elements.categoryList.innerHTML = categories.map((category) => `
    <a class="category-button${category.slug === active ? " is-active" : ""}" href="${collectionPath(category.slug)}"${category.slug === active ? ' aria-current="page"' : ""}>${escapeHTML(category.name)}</a>`).join("");
}

function renderStyleButtons() {
  if (state.category !== "shirts") return;
  elements.styleList.hidden = false;
  const displayOrder = ["tees", "hoodies", "crewnecks", "tanks"];
  const styles = [{ slug: "all", name: "All styles" }, ...displayOrder.map((slug) => SHIRT_STYLES.find((style) => style.slug === slug))];
  elements.styleList.innerHTML = styles.map((style) => `
    <button class="style-button${style.slug === state.style ? " is-active" : ""}" type="button" data-style="${style.slug}" aria-pressed="${style.slug === state.style}">${escapeHTML(style.name)}</button>`).join("");
}

function chooseStyle(slug) {
  state.style = SHIRT_STYLES.some((style) => style.slug === slug) ? slug : "all";
  const url = new URL(location.href);
  if (state.style === "all") url.searchParams.delete("style");
  else url.searchParams.set("style", state.style);
  state.listPath = `${url.pathname}${url.search}`;
  if (!location.pathname.startsWith("/products/")) history.replaceState(history.state, "", state.listPath);
  renderStyleButtons();
  renderProducts();
}

function renderCollectionPage() {
  const collection = getRouteCollection();
  document.body.classList.toggle("is-collection", Boolean(collection));
  if (!collection) {
    state.category = "All";
    state.listPath = "/";
    return;
  }
  if (location.pathname !== collectionPath(collection.slug)) history.replaceState({}, "", collectionPath(collection.slug) + location.search);
  state.category = collection.slug;
  state.listPath = collectionPath(collection.slug);
  document.body.classList.add(`collection-${collection.slug}`);
  if (collection.slug === "shirts") {
    const requested = new URLSearchParams(location.search).get("style");
    state.style = SHIRT_STYLES.some((style) => style.slug === requested) ? requested : "all";
    if (state.style !== "all") state.listPath += `?style=${state.style}`;
  }
  document.title = `${collection.name} — Iconic Design Studios`;
  document.querySelector("#collection-crumb").textContent = collection.name;
  document.querySelector("#collection-note").textContent = collection.note;
  document.querySelector("#collection-title").textContent = collection.name;
  document.querySelector("#collection-intro").textContent = collection.intro;
  const image = document.querySelector("#collection-image");
  image.src = collection.image;
  image.alt = collection.alt;
  document.querySelector("#shop-script").textContent = "the collection";
  document.querySelector("#shop-title").textContent = collection.slug === "all" ? "Everything" : `All ${collection.name.toLowerCase()}`;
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
  document.querySelector("#dialog-add").hidden = false;
  elements.dialog.showModal();
  attachPersonalization(product);
}

// Personalization (off for customers until approved): the script is only loaded when the server says it's on,
// or for the signed-in owner's preview. Otherwise the product dialog is exactly as before.
let personalizationStatus = null;
async function attachPersonalization(product) {
  const mount = document.querySelector("#personalize-mount");
  mount.replaceChildren();
  try {
    personalizationStatus ||= fetch("/api/personalize/status", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : { enabled: false })).catch(() => ({ enabled: false }));
    if (!(await personalizationStatus).enabled) return;
    if (!window.IconicPersonalize) {
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "/personalize.js?v=2";
        script.onload = resolve;
        script.onerror = reject;
        document.head.append(script);
      });
    }
    if (state.activeProduct?.id !== product.id) return;
    await window.IconicPersonalize.attach(product, {
      mount,
      setPlainAddVisible: (visible) => { document.querySelector("#dialog-add").hidden = !visible; },
      beforeOpen: () => elements.dialog.close(),
      addLines: async (lines) => {
        const result = await apiRequest("/api/cart", { method: "POST", body: JSON.stringify({ cartId: state.shopifyCartId || null, lines }) });
        applyRemoteCart(result.cart);
      },
      toast: showToast
    });
  } catch {
    mount.replaceChildren();
  }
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
    history.replaceState({}, "", state.listPath);
    return;
  }
  const product = state.products.find((item) => getProductHandle(item) === handle);
  if (!product) {
    history.replaceState({}, "", state.listPath);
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
        <p>${escapeHTML(String(item.variant || "One size").replace(/ \/ Personalized[^/]*$| \/ Standard$/, ""))}</p>
        ${item.personalized ? `<p class="cart-personalization">${escapeHTML(item.summary)}</p>` : ""}
        ${item.fixedQuantity ? `<p class="cart-fixed-qty">Qty ${item.quantity}</p>` : `<div class="quantity-control" aria-label="Quantity controls">
          <button type="button" data-quantity="-1" data-index="${index}" aria-label="Decrease quantity">−</button>
          <span>${item.quantity}</span>
          <button type="button" data-quantity="1" data-index="${index}" aria-label="Increase quantity">+</button>
        </div>`}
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

function bindEvents() {
  elements.search.addEventListener("input", (event) => { state.search = event.target.value; renderProducts(); });
  elements.sort.addEventListener("change", (event) => { state.sort = event.target.value; renderProducts(); });
  elements.styleList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-style]");
    if (button) chooseStyle(button.dataset.style);
  });
  elements.grid.addEventListener("click", (event) => {
    const button = event.target.closest("[data-open-product]");
    if (button) openProduct(button.dataset.openProduct);
  });
  document.querySelector("#reset-filters").addEventListener("click", () => {
    state.search = "";
    elements.search.value = "";
    if (state.category === "All" || state.category === "all") renderProducts();
    else location.assign(collectionPath("all"));
  });
  document.querySelector("#dialog-add").addEventListener("click", addToCart);
  document.querySelector("#variant-select").addEventListener("change", showSelectedVariant);
  document.querySelector("#close-product").addEventListener("click", () => elements.dialog.close());
  elements.dialog.addEventListener("close", () => {
    if (location.pathname.startsWith("/products/")) history.replaceState({}, "", state.listPath);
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
  renderCollectionPage();
  renderCategoryButtons();
  renderStyleButtons();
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