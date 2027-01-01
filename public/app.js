const remoteCartKey = "iconic-design-studios-shopify-cart";
const SITE_ORIGIN = "https://www.iconicdesignshoppe.com";
const SITE_NAME = "Iconic Design Shoppe";
const CONTACT_EMAIL = "julie@iconicdesignstudios.com";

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
// "open": everyone can shop. "preview": only the signed-in owner sees the shop (public purchasing is off).
// "closed": shoppers see an opening-soon page; the server refuses catalog and cart requests.
// "catalog": the public can browse, but cannot add items to a cart or check out.
let shopMode = "closed";
const canPurchase = () => shopMode === "open" || shopMode === "preview";
const state = {
  products: [],
  collections: [],
  lists: [],
  list: null,
  type: "all",
  interest: "all",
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
  interestControl: document.querySelector("#interest-control"),
  interestSelect: document.querySelector("#interest-select"),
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
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(Number(amount) || 0);
}

// Shop categories, in display order. A product is placed in the first category whose
// pattern matches its product type (the Studio sets this to the category name), then its
// Shopify collections, then its title. Categories without products are hidden everywhere.
const CATEGORIES = [
  { slug: "shirts", name: "Shirts", note: "Tees & hoodies", image: "/images/shirts.jpg", alt: "Pink crewneck sweatshirt", intro: "Soft tees, cozy hoodies and crewnecks, printed with designs from our studio and made to order in your size.", pattern: /\b(t-?shirts?|shirts?|tees?|tanks?|hoodies?|sweatshirts?|crewnecks?|apparel)\b/ },
  { slug: "signs", name: "Signs", note: "Home & events", image: "/images/signs.jpg", alt: "White welcome sign on a wooden wall", intro: "Welcome signs, home decor and event signs, personalized with your names, dates and words.", pattern: /\b(signs?|signage|plaques?|wall (art|decor))\b/ },
  { slug: "home-living", name: "Home & Living", note: "Pillow covers", image: "/images/home-living.jpg", alt: "Blush throw pillow with tassels and a navy woven throw on a sofa", intro: "Pillow covers and pieces for home in our favorite preppy patterns, made to order.", pattern: /\b(home (&|and) living|home goods|home textiles?|pillows?|pillowcases?|pillow covers?|cushions?|blankets?|throws?|candles?|coasters?|doormats?|door mats?|placemats?|table runners?|ornaments?|tea towels?|kitchen towels?|towels?)\b/ },
  { slug: "tumblers", name: "Tumblers", note: "Sip in style", image: "/images/tumblers.jpg", alt: "Pink tumbler with sliced oranges", intro: "20 oz tumblers made to carry everywhere, printed with designs from our studio.", pattern: /\btumblers?\b/ },
  { slug: "jewelry", name: "Jewelry", note: "Clay & rhinestones", image: "/images/jewelry.jpg", alt: "Colorful handmade earrings on display", intro: "Handmade clay pieces and rhinestone sparkle, made in small batches.", pattern: /\b(jewelry|jewellery|earrings?|necklaces?|bracelets?|pendants?|clay|rhinestones?)\b/ },
  { slug: "handbags", name: "Bags", note: "Totes & cosmetic bags", image: "/images/handbags.jpg", alt: "Blush pink top-handle purse", intro: "Totes and cosmetic bags for every day and every getaway, printed edge to edge and made to order.", pattern: /\b(handbags?|purses?|bags?|totes?|clutch(es)?|crossbody|wristlets?)\b/ },
  { slug: "glassware", name: "Mugs & glassware", note: "Mugs & cups", image: "/images/glassware.jpg", alt: "Glass of rosé wine", intro: "Mugs and cups for slow mornings, thoughtful gifts and everyday sipping, printed edge to edge.", pattern: /\b(glassware|glass(es)?|wine glass|can glass|libbey)\b/ },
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

const ALL_COLLECTION = { slug: "all", name: "Shop all", note: "Everything we make", image: "/images/handbags.jpg", alt: "", intro: "Every tote, tumbler, mug and pillow cover in the studio, designed by us and made to order." };

function collectionPath(slug) {
  return `/collections/${slug}`;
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

// Shop by interest: the motif in a design's name. A product can belong to several.
const INTERESTS = [
  { slug: "tennis", name: "Tennis & racquet club", note: "Game, set, match", intro: "Racquet club designs for the court, the clubhouse and everywhere in between.", pattern: /\b(racquets?|tennis)\b/ },
  { slug: "equestrian", name: "Equestrian", note: "Lucky horseshoes", intro: "Horseshoes and a little good luck for riders, barn friends and derby fans.", pattern: /\b(horseshoes?|equestrian|derby)\b/ },
  { slug: "bows", name: "Bows & ribbons", note: "Tied with a bow", intro: "Grosgrain bows and gingham ribbons, the sweetest finishing touch.", pattern: /\b(bows?|grosgrain|ribbons?)\b/ },
  { slug: "citrus", name: "Lemons & citrus", note: "Fresh picked", intro: "Sunny lemon branches and citrus tosses that brighten every day.", pattern: /\b(lemons?|citrus)\b/ },
  { slug: "preppy-patterns", name: "Preppy patterns", note: "Gingham to tartan", intro: "Pinstripes, gingham, cabana stripes, tartan and argyle: the classics, in our palette.", pattern: /\b(pinstripes?|gingham|cabana|stripes?|tartan|argyle|plaid|seersucker)\b/ },
  { slug: "crests", name: "Crests & club seals", note: "Signature Iconic", intro: "Our signature crest and club seal, for everyone who belongs to the club.", pattern: /\b(crests?|seals?)\b/ },
  { slug: "travel", name: "Travel", note: "Bon voyage", intro: "Pieces packed and ready for the next getaway.", pattern: /\b(voyage|travel)\b/ }
];

// Gift guide: who it's for, from the kind of piece (or its interests).
const RECIPIENTS = [
  { slug: "gifts-for-the-hostess", name: "For the hostess", note: "Thank-you gifts", intro: "Pillow covers and mugs that say thank you for having us.", pattern: /\b(pillows?|pillowcases?|pillow covers?|mugs?)\b/ },
  { slug: "gifts-for-the-traveler", name: "For the traveler", note: "Packed & ready", intro: "Totes, cosmetic bags and tumblers that travel well.", pattern: /\b(totes?|cosmetic bags?|tumblers?)\b/ },
  { slug: "gifts-for-the-coffee-lover", name: "For the coffee lover", note: "Morning rituals", intro: "Mugs and tumblers for the first cup of the day and the last.", pattern: /\b(mugs?|tumblers?)\b/ },
  { slug: "gifts-for-the-sporting-set", name: "For the sporting set", note: "Court & paddock", intro: "Tennis and equestrian designs for the sporty one.", interests: ["tennis", "equestrian"] }
];

// The homepage's featured pieces, in this order, then the rest of the collection.
const FEATURED = [/iconic crest tote/i, /club seal .*tumbler/i, /racquet club tote/i, /made to be remembered/i, /lemon branch tote/i, /grosgrain bow tote/i, /signature pinstripe/i, /heritage tartan/i];

// Shopify collections that are for running the shop, never for shoppers.
const INTERNAL_COLLECTION = /\b(internal|test|frontpage|home page)\b/i;

// Shopify's image CDN resizes on request: ask for the size each spot actually shows.
function sized(url, width) {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    if (!/(^|\.)cdn\.shopify\.com$|\.myshopify\.com$/.test(parsed.hostname)) return url;
    parsed.searchParams.set("width", String(width));
    return parsed.toString();
  } catch {
    return url;
  }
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
  const image = product.featuredImage?.url || product.images?.nodes?.[0]?.url || featuredVariant?.image || "";
  const images = [];
  for (const node of [product.featuredImage, ...(product.images?.nodes || [])]) {
    if (node?.url && !images.some((item) => item.url === node.url)) images.push({ url: node.url, alt: node.altText || product.title });
  }
  const text = `${product.title} ${product.productType || ""}`.toLowerCase();
  return {
    id: product.id,
    handle: product.handle,
    title: product.title,
    description: product.description,
    descriptionHtml: product.descriptionHtml || "",
    // Older Shopify listings may still contain the previous brand in their SEO fields.
    seoTitle: (product.seo?.title || "").replace(/\bIconic Design Studios?\b/gi, SITE_NAME),
    seoDescription: (product.seo?.description || "").replace(/\bIconic Design Studios?\b/gi, SITE_NAME),
    category: category?.name || collections[0]?.title || product.productType || "",
    categorySlug: category?.slug || "",
    shirtStyle: category?.slug === "shirts" ? getShirtStyle({ productType: product.productType, title: product.title }) : "",
    interests: INTERESTS.filter((interest) => interest.pattern.test(product.title.toLowerCase())).map((interest) => interest.slug),
    giftText: text,
    collections,
    productType: product.productType,
    image,
    images: images.length ? images : image ? [{ url: image, alt: product.title }] : [],
    alt: product.featuredImage?.altText || product.title,
    price: minPrice ? Number(minPrice.amount) : featuredVariant?.price || 0,
    maxPrice: maxPrice ? Number(maxPrice.amount) : featuredVariant?.price || 0,
    currency: minPrice?.currencyCode || featuredVariant?.currency || "USD",
    badge: product.availableForSale === false ? "Sold out" : "",
    variants,
    available: product.availableForSale
  };
}

function featuredRank(product) {
  const index = FEATURED.findIndex((pattern) => pattern.test(product.title));
  return index < 0 ? FEATURED.length : index;
}

// Every shoppable list (product type, Shopify collection, interest, gift guide), keeping only lists with products.
function buildLists() {
  const products = state.products;
  const lists = [];
  for (const category of CATEGORIES) {
    lists.push({ kind: "category", ...category, match: (product) => product.categorySlug === category.slug });
  }
  for (const collection of state.collections) {
    if (INTERNAL_COLLECTION.test(collection.title) || INTERNAL_COLLECTION.test(collection.handle.replace(/-/g, " "))) continue;
    lists.push({
      kind: "collection", slug: collection.handle, name: collection.title, note: "The collection",
      intro: collection.description || `Every piece in ${collection.title}, designed in our studio and made to order.`,
      match: (product) => product.collections.some((item) => item.handle === collection.handle)
    });
  }
  for (const interest of INTERESTS) lists.push({ kind: "interest", ...interest, match: (product) => product.interests.includes(interest.slug) });
  for (const recipient of RECIPIENTS) {
    lists.push({
      kind: "recipient", ...recipient,
      match: recipient.interests ? (product) => product.interests.some((slug) => recipient.interests.includes(slug)) : (product) => recipient.pattern.test(product.giftText)
    });
  }
  return lists
    .map((list) => {
      const members = products.filter(list.match).sort((a, b) => featuredRank(a) - featuredRank(b));
      const lead = members[0];
      return { ...list, count: members.length, image: lead ? lead.image : list.image, alt: lead ? lead.alt : list.alt || "" };
    })
    .filter((list) => list.count > 0);
}

function listsOf(kind) {
  return state.lists.filter((list) => list.kind === kind);
}

function routeSlug() {
  const match = location.pathname.match(/^\/collections\/([^/]+)\/?$/);
  return match ? decodeURIComponent(match[1]).toLowerCase() : null;
}

// The list a /collections/:slug URL names: a product type, Shopify collection, interest or gift guide.
// Everyday names for the product-type lists: /collections/bags shows (and becomes) /collections/handbags.
const SLUG_ALIASES = { bags: "handbags", totes: "handbags", "tote-bags": "handbags", "cosmetic-bags": "handbags", mugs: "glassware", "coffee-mugs": "glassware", pillows: "home-living", "pillow-covers": "home-living", home: "home-living" };

function findList(slug) {
  if (!slug) return null;
  if (slug === "all") return { kind: "all", ...ALL_COLLECTION, count: state.products.length, image: state.products[0]?.image || ALL_COLLECTION.image, alt: state.products[0]?.alt || "" };
  const loaded = state.lists.find((list) => list.slug === slug);
  if (loaded) return loaded;
  const known = CATEGORIES.find((item) => item.slug === slug) || INTERESTS.find((item) => item.slug === slug) || RECIPIENTS.find((item) => item.slug === slug);
  return known ? { kind: "empty", ...known, count: 0 } : null;
}

async function apiRequest(endpoint, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  let response;
  try {
    response = await fetch(endpoint, { credentials: "same-origin", ...options, headers });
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
  let closed = false;

  do {
    const parameters = new URLSearchParams();
    if (productCursor) parameters.set("productCursor", productCursor);
    if (collectionCursor) parameters.set("collectionCursor", collectionCursor);
    const catalog = await apiRequest(`/api/catalog?${parameters}`);
    if (catalog.closed) closed = true;
    catalog.products.nodes.forEach((product) => products.set(product.id, product));
    catalog.collections.nodes.forEach((collection) => collections.set(collection.handle, collection));
    productCursor = catalog.products.pageInfo.hasNextPage ? catalog.products.pageInfo.endCursor : null;
    collectionCursor = catalog.collections.pageInfo.hasNextPage ? catalog.collections.pageInfo.endCursor : null;
    pageCount += 1;
    if (pageCount > 100) throw new Error("Catalog pagination exceeded the safety limit.");
  } while (productCursor || collectionCursor);

  return { closed, products: [...products.values()], collections: [...collections.values()] };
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

function listProducts() {
  const list = state.list;
  return list && list.kind !== "all" ? state.products.filter((product) => (list.match ? list.match(product) : false)) : state.products;
}

function getVisibleProducts() {
  const term = state.search.toLowerCase().trim();
  const interestNames = new Map(INTERESTS.map((interest) => [interest.slug, interest.name]));
  const products = listProducts().filter((product) => {
    const matchesType = state.type === "all" || product.categorySlug === state.type;
    const matchesInterest = state.interest === "all" || product.interests.includes(state.interest);
    const matchesStyle = state.list?.slug !== "shirts" || state.style === "all" || product.shirtStyle === state.style;
    const haystack = `${product.title} ${product.description} ${getCategory(product)} ${product.productType || ""} ${product.interests.map((slug) => interestNames.get(slug)).join(" ")} ${product.collections.map((item) => item.title).join(" ")}`.toLowerCase();
    return matchesType && matchesInterest && matchesStyle && (!term || haystack.includes(term));
  });
  if (state.sort === "featured") products.sort((a, b) => featuredRank(a) - featuredRank(b));
  if (state.sort === "price-low") products.sort((a, b) => a.price - b.price);
  if (state.sort === "price-high") products.sort((a, b) => b.price - a.price);
  if (state.sort === "name") products.sort((a, b) => a.title.localeCompare(b.title));
  return products;
}

function setFilterParam(name, value) {
  const url = new URL(location.href);
  if (!value || value === "all") url.searchParams.delete(name);
  else url.searchParams.set(name, value);
  state.listPath = `${url.pathname}${url.search}`;
  if (!location.pathname.startsWith("/products/")) history.replaceState(history.state, "", state.listPath);
}

// Product-type chips and the interest menu show only choices that have products in the current list.
function renderFilters() {
  const inList = listProducts();
  const types = CATEGORIES.filter((category) => inList.some((product) => product.categorySlug === category.slug));
  if (!types.some((type) => type.slug === state.type)) state.type = "all";
  elements.categoryList.hidden = types.length < 2;
  elements.categoryList.innerHTML = [{ slug: "all", name: "All" }, ...types].map((type) => `
    <button class="category-button${type.slug === state.type ? " is-active" : ""}" type="button" data-type="${escapeHTML(type.slug)}" aria-pressed="${type.slug === state.type}">${escapeHTML(type.name)}</button>`).join("");
  const interests = INTERESTS.filter((interest) => inList.some((product) => product.interests.includes(interest.slug)));
  if (!interests.some((interest) => interest.slug === state.interest)) state.interest = "all";
  elements.interestControl.hidden = interests.length < 2 || state.list?.kind === "interest";
  elements.interestSelect.innerHTML = [{ slug: "all", name: "All interests" }, ...interests].map((interest) => `<option value="${escapeHTML(interest.slug)}"${interest.slug === state.interest ? " selected" : ""}>${escapeHTML(interest.name)}</option>`).join("");
}

function renderStyleButtons() {
  if (state.list?.slug !== "shirts") return;
  elements.styleList.hidden = false;
  const displayOrder = ["tees", "hoodies", "crewnecks", "tanks"];
  const styles = [{ slug: "all", name: "All styles" }, ...displayOrder.map((slug) => SHIRT_STYLES.find((style) => style.slug === slug))];
  elements.styleList.innerHTML = styles.map((style) => `
    <button class="style-button${style.slug === state.style ? " is-active" : ""}" type="button" data-style="${style.slug}" aria-pressed="${style.slug === state.style}">${escapeHTML(style.name)}</button>`).join("");
}

function chooseStyle(slug) {
  state.style = SHIRT_STYLES.some((style) => style.slug === slug) ? slug : "all";
  setFilterParam("style", state.style);
  renderStyleButtons();
  renderProducts();
}

function setMeta(name, content, attribute = "name") {
  let tag = document.querySelector(`meta[${attribute}="${name}"]`);
  if (!tag) {
    tag = document.createElement("meta");
    tag.setAttribute(attribute, name);
    document.head.append(tag);
  }
  tag.setAttribute("content", content);
}

const HOME_META = {
  title: document.title,
  description: document.querySelector('meta[name="description"]')?.getAttribute("content") || ""
};

function setPageMeta({ title, description, image }) {
  document.title = title;
  setMeta("description", description);
  setMeta("og:title", title, "property");
  setMeta("og:description", description, "property");
  setMeta("twitter:title", title);
  setMeta("twitter:description", description);
  if (image) {
    setMeta("og:image", image, "property");
    setMeta("twitter:image", image);
  }
}

function setStructuredData(id, data) {
  document.querySelector(`script[data-ld="${id}"]`)?.remove();
  if (!data) return;
  const script = document.createElement("script");
  script.type = "application/ld+json";
  script.dataset.ld = id;
  script.textContent = JSON.stringify(data).replace(/</g, "\\u003c");
  document.head.append(script);
}

function listMeta(list) {
  return {
    title: list.slug === "all" ? `Shop all — ${SITE_NAME}` : `${list.name} — ${SITE_NAME}`,
    description: `${list.intro} Made to order with free standard US shipping.`.slice(0, 300),
    image: list.image && list.image.startsWith("http") ? sized(list.image, 1200) : null
  };
}

// The collection-page header (hero, breadcrumb, title) for the current /collections/:slug URL.
function renderCollectionPage() {
  const requested = routeSlug();
  const slug = SLUG_ALIASES[requested] || requested;
  if (slug !== requested) history.replaceState(history.state, "", `${collectionPath(slug)}${location.search}`);
  const list = findList(slug);
  document.body.classList.toggle("is-collection", Boolean(slug));
  for (const name of [...document.body.classList]) if (name.startsWith("collection-")) document.body.classList.remove(name);
  if (!slug) {
    state.list = null;
    state.listPath = "/";
    setPageMeta({ title: HOME_META.title, description: HOME_META.description, image: `${SITE_ORIGIN}/og-image.png?v=shoppe` });
    return;
  }
  const shown = list || findList("all");
  state.list = shown;
  const params = new URLSearchParams(location.search);
  state.type = params.get("type") || "all";
  state.interest = params.get("interest") || "all";
  state.listPath = `${collectionPath(slug)}${location.search}`;
  document.body.classList.add(`collection-${shown.slug}`);
  if (shown.slug === "shirts") {
    const requested = params.get("style");
    state.style = SHIRT_STYLES.some((style) => style.slug === requested) ? requested : "all";
  }
  const kindLabel = { category: "Shop", collection: "Collections", interest: "Shop by interest", recipient: "Gift guide" }[shown.kind] || "Shop";
  document.querySelector("#collection-crumb-kind").textContent = kindLabel;
  document.querySelector("#collection-crumb").textContent = shown.name;
  document.querySelector("#collection-note").textContent = shown.note || "";
  document.querySelector("#collection-title").textContent = shown.name;
  document.querySelector("#collection-intro").textContent = shown.intro || "";
  const image = document.querySelector("#collection-image");
  image.src = shown.image && shown.image.startsWith("http") ? sized(shown.image, 900) : shown.image || ALL_COLLECTION.image;
  image.alt = shown.alt || "";
  document.querySelector("#shop-script").textContent = shown.kind === "recipient" ? "gift ideas" : "the edit";
  document.querySelector("#shop-title").textContent = shown.slug === "all" ? "Everything" : shown.name;
  setPageMeta(listMeta(shown));
  // An unknown or empty list isn't worth indexing; only decide once the catalog has loaded.
  if (document.body.classList.contains("shop-ready") && (!list || !list.count)) setMeta("robots", "noindex");
  else document.querySelector('meta[name="robots"]')?.remove();
}

function productCard(product, index = 0) {
  const priceText = product.maxPrice > product.price ? `From ${formatPrice(product.price, product.currency)}` : formatPrice(product.price, product.currency);
  const options = product.variants.length > 1 ? `${product.variants.length} options` : "Made to order";
  return `
    <article class="product-card" style="animation-delay:${Math.min(index * 45, 270)}ms">
      <a class="product-image-wrap" href="${escapeHTML(productPath(product))}" data-open-product="${escapeHTML(product.id)}" aria-label="${escapeHTML(product.title)}, ${escapeHTML(priceText)}">
        ${product.badge ? `<span class="product-badge">${escapeHTML(product.badge)}</span>` : ""}
        <img class="product-image" src="${escapeHTML(sized(product.image, 600))}" alt="${escapeHTML(product.alt || product.title)}" loading="lazy" decoding="async" width="600" height="600" />
      </a>
      <div class="product-info">
        <h3 class="product-title"><a href="${escapeHTML(productPath(product))}" data-open-product="${escapeHTML(product.id)}">${escapeHTML(product.title)}</a></h3>
        <p class="product-price">${escapeHTML(priceText)}</p>
        <p class="product-meta">${escapeHTML(getCategory(product))} · ${escapeHTML(options)}</p>
      </div>
    </article>`;
}

function renderProducts() {
  renderFilters();
  const products = getVisibleProducts();
  elements.resultCount.textContent = `${products.length} ${products.length === 1 ? "piece" : "pieces"}`;
  elements.emptyState.hidden = products.length > 0;
  elements.grid.hidden = products.length === 0;
  elements.grid.innerHTML = products.map(productCard).join("");
}

// ---------- Navigation & homepage merchandising ----------
function navLinks(lists) {
  return lists.map((list) => `<li><a href="${collectionPath(list.slug)}">${escapeHTML(list.name)}</a></li>`).join("");
}

function renderNav() {
  const menu = document.querySelector("#shop-menu");
  const panel = document.querySelector("#shop-menu-panel");
  const categories = listsOf("category");
  const collections = listsOf("collection");
  const interests = listsOf("interest");
  const recipients = listsOf("recipient");
  const columns = [
    ["Shop by product", `<li><a href="/collections/all">Shop all</a></li>${navLinks(categories)}`],
    collections.length ? ["Collections", navLinks(collections)] : null,
    interests.length ? ["Shop by interest", navLinks(interests)] : null,
    recipients.length ? ["Gift guide", navLinks(recipients)] : null
  ].filter(Boolean);
  panel.innerHTML = columns.map(([title, links], index) => `
    <div class="nav-column"><p class="nav-heading" id="nav-heading-${index}">${escapeHTML(title)}</p><ul aria-labelledby="nav-heading-${index}">${links}</ul></div>`).join("");
  menu.hidden = false;
  const lead = collections[0];
  const collectionLink = document.querySelector("#nav-collection");
  if (lead) {
    collectionLink.href = collectionPath(lead.slug);
    collectionLink.textContent = lead.name;
  }
  collectionLink.hidden = !lead;
  document.querySelector("#nav-gifts").hidden = !recipients.length;
  const footerShop = document.querySelector("#footer-shop");
  if (footerShop) footerShop.hidden = false;
}

function renderHome() {
  const collection = listsOf("collection")[0];
  const products = [...state.products].sort((a, b) => featuredRank(a) - featuredRank(b));
  const featured = (collection ? products.filter(collection.match) : products).slice(0, 4);
  document.querySelector("#featured-grid").innerHTML = featured.map(productCard).join("");
  const featuredLink = document.querySelector("#featured-link");
  featuredLink.href = collectionPath(collection ? collection.slug : "all");
  featuredLink.textContent = collection ? `Shop ${collection.name}` : "Shop all";
  document.querySelector("#featured-script").textContent = collection ? collection.name.toLowerCase() : "just in";

  const looks = ["look-navy", "look-blush", "look-powder", "look-sand", "look-pink"];
  document.querySelector("#category-cards").innerHTML = listsOf("category").map((list, index) => `
    <a class="category-card ${looks[index % looks.length]}" href="${collectionPath(list.slug)}"><img src="${escapeHTML(sized(list.image, 500))}" alt="" loading="lazy" decoding="async" /><span class="card-body"><span class="card-note">${escapeHTML(list.note)} · ${list.count} ${list.count === 1 ? "piece" : "pieces"}</span><span class="card-foot"><span class="card-name">${escapeHTML(list.name)}</span><span aria-hidden="true">→</span></span></span></a>`).join("");

  document.querySelector("#interest-links").innerHTML = listsOf("interest").map((list) => `
    <li><a class="interest-chip" href="${collectionPath(list.slug)}">${escapeHTML(list.name)} <span class="interest-count">${list.count}</span></a></li>`).join("");

  document.querySelector("#gift-cards").innerHTML = listsOf("recipient").map((list) => `
    <a class="gift-card" href="${collectionPath(list.slug)}"><img src="${escapeHTML(sized(list.image, 500))}" alt="" loading="lazy" decoding="async" /><span class="gift-body"><span class="script">${escapeHTML(list.note.toLowerCase())}</span><span class="gift-name">${escapeHTML(list.name)}</span><span class="gift-count">${list.count} ${list.count === 1 ? "piece" : "pieces"} →</span></span></a>`).join("");

  // The hero shows three featured pieces instead of stock photos.
  const heroImages = document.querySelectorAll("[data-hero-image]");
  products.slice(0, heroImages.length).forEach((product, index) => {
    heroImages[index].src = sized(product.image, index === 0 ? 900 : 500);
    heroImages[index].alt = product.title;
  });
}

function getProductHandle(product) {
  if (product.handle) return product.handle;
  const titleSlug = String(product.title || "").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return titleSlug || product.id;
}

function productPath(product) {
  return `/products/${encodeURIComponent(getProductHandle(product))}`;
}

function showDialogImage(index) {
  const product = state.activeProduct;
  const image = product?.images[index];
  if (!image) return;
  const main = document.querySelector("#dialog-image");
  main.src = sized(image.url, 1000);
  main.alt = image.alt || product.title;
  document.querySelectorAll("#dialog-thumbs [data-image]").forEach((button) => {
    const active = Number(button.dataset.image) === index;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}

function productStructuredData(product) {
  const data = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.title,
    description: product.description || product.seoDescription || "",
    image: product.images.slice(0, 5).map((image) => image.url),
    brand: { "@type": "Brand", name: SITE_NAME },
    url: SITE_ORIGIN + productPath(product)
  };
  if (product.productType) data.category = product.productType;
  // Match server-rendered discovery markup; private preview and catalog-only mode are not public purchasing offers.
  if (shopMode === "open" && product.variants.length && product.variants.every((variant) => Number.isFinite(variant.price) && variant.currency === product.variants[0].currency)) {
    data.offers = {
      "@type": "AggregateOffer",
      url: data.url,
      priceCurrency: product.variants[0].currency,
      lowPrice: Math.min(...product.variants.map((variant) => variant.price)).toFixed(2),
      highPrice: Math.max(...product.variants.map((variant) => variant.price)).toFixed(2),
      offerCount: product.variants.length,
      availability: product.variants.some((variant) => variant.available) ? "https://schema.org/InStock" : "https://schema.org/OutOfStock"
    };
  }
  return data;
}

function openProduct(productId, updateHistory = true) {
  const product = state.products.find((item) => item.id === productId);
  if (!product) return;
  state.activeProduct = product;
  if (updateHistory && location.pathname !== productPath(product)) {
    history.pushState({ productId }, "", productPath(product));
  }
  document.querySelector("#dialog-thumbs").innerHTML = product.images.length > 1 ? product.images.map((image, index) => `
    <button class="dialog-thumb" type="button" data-image="${index}" aria-label="Show image ${index + 1} of ${product.images.length}" aria-pressed="false"><img src="${escapeHTML(sized(image.url, 160))}" alt="" loading="lazy" decoding="async" /></button>`).join("") : "";
  showDialogImage(0);
  document.querySelector("#dialog-category").textContent = getCategory(product);
  document.querySelector("#dialog-title").textContent = product.title;
  document.querySelector("#dialog-price").textContent = product.maxPrice > product.price
    ? `From ${formatPrice(product.price, product.currency)}`
    : formatPrice(product.price, product.currency);
  const description = document.querySelector("#dialog-description");
  // The server strips anything executable from Shopify's description HTML before it gets here.
  if (product.descriptionHtml) description.innerHTML = product.descriptionHtml;
  else description.textContent = product.description || "Made to order and ready to make your own.";
  // Supplier size charts write 12*12 and 1~3cm; show them as 12 × 12 and 1–3 cm.
  const walker = document.createTreeWalker(description, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    node.nodeValue = node.nodeValue.replace(/(\d)\s*\*\s*(\d)/g, "$1 × $2").replace(/(\d)\s*~\s*(\d)\s*cm\b/gi, "$1–$2 cm");
  }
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
  document.querySelector("#dialog-add").hidden = !canPurchase();
  document.querySelector("#catalog-note").hidden = canPurchase();
  setPageMeta({
    title: product.seoTitle || `${product.title} — ${SITE_NAME}`,
    description: (product.seoDescription || product.description || "").slice(0, 300),
    image: sized(product.image, 1200)
  });
  setStructuredData("product", productStructuredData(product));
  if (!elements.dialog.open) elements.dialog.showModal();
  if (canPurchase()) attachPersonalization(product);
}

// Personalization (off for customers until approved): the script is only loaded when the server says it's on,
// or for the signed-in owner's preview. Otherwise the product dialog is exactly as before.
let personalizationStatus = null;
function getPersonalizationStatus() {
  personalizationStatus ||= fetch("/api/personalize/status", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : { enabled: false })).catch(() => ({ enabled: false }));
  return personalizationStatus;
}

async function attachPersonalization(product) {
  const mount = document.querySelector("#personalize-mount");
  mount.replaceChildren();
  try {
    if (!(await getPersonalizationStatus()).enabled) return;
    if (!window.IconicPersonalize) {
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "/personalize.js?v=15";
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
  if (variant.image) {
    const index = product.images.findIndex((image) => image.url === variant.image);
    if (index >= 0) showDialogImage(index);
    else document.querySelector("#dialog-image").src = sized(variant.image, 1000);
  }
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
      <img src="${escapeHTML(sized(item.image, 200))}" alt="${escapeHTML(item.title)}" />
      <div class="cart-line-info">
        <h3>${escapeHTML(item.title)}</h3>
        <p>${escapeHTML(String(item.variant || "One size").replace(/ \/ Personalized[^/]*$| \/ Standard$/, "").replace(/^Default Title$/, "One size"))}</p>
        ${item.personalized ? `<p class="cart-personalization">${escapeHTML(item.summary)}</p>` : ""}
        ${item.fixedQuantity ? `<p class="cart-fixed-qty">Qty ${item.quantity}</p>` : `<div class="quantity-control" role="group" aria-label="Quantity of ${escapeHTML(item.title)}">
          <button type="button" data-quantity="-1" data-index="${index}" aria-label="Decrease quantity">−</button>
          <span aria-live="polite">${item.quantity}</span>
          <button type="button" data-quantity="1" data-index="${index}" aria-label="Increase quantity">+</button>
        </div>`}
      </div>
      <div class="cart-line-end"><strong>${formatPrice(item.price * item.quantity, item.currency)}</strong><button class="remove-line" type="button" data-remove="${index}">Remove<span class="sr-only"> ${escapeHTML(item.title)}</span></button></div>
    </article>`).join("");
  const currency = state.cart[0]?.currency || state.remoteSubtotal?.currencyCode || "USD";
  const subtotal = state.remoteSubtotal ? Number(state.remoteSubtotal.amount) : state.cart.reduce((total, item) => total + item.price * item.quantity, 0);
  document.querySelector("#cart-subtotal").textContent = formatPrice(subtotal, currency);
  elements.checkoutNote.textContent = shopMode === "preview" ? "Private preview: checkout is for your test orders only." : "Secure checkout powered by Shopify.";
}

function setCartOpen(open) {
  if (open && !canPurchase()) return;
  elements.overlay.hidden = !open;
  elements.drawer.classList.toggle("is-open", open);
  elements.overlay.classList.toggle("is-visible", open);
  elements.drawer.setAttribute("aria-hidden", String(!open));
  elements.drawer.inert = !open;
  document.body.classList.toggle("drawer-open", open);
  if (open) document.querySelector("#close-cart").focus();
  else if (document.activeElement && elements.drawer.contains(document.activeElement)) document.querySelector("#open-cart").focus();
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("is-visible");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => elements.toast.classList.remove("is-visible"), 2400);
}

async function addToCart() {
  if (!canPurchase()) return;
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
  if (!isShopifyConfigured || !canPurchase()) {
    showToast("Checkout opens soon.");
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

function closeShopMenu() {
  const menu = document.querySelector("#shop-menu");
  if (menu?.open) menu.open = false;
}

function bindEvents() {
  elements.search.addEventListener("input", (event) => { state.search = event.target.value; renderProducts(); });
  elements.search.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      document.querySelector("#shop").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
  });
  elements.sort.addEventListener("change", (event) => { state.sort = event.target.value; renderProducts(); });
  elements.interestSelect.addEventListener("change", (event) => { state.interest = event.target.value; setFilterParam("interest", state.interest); renderProducts(); });
  elements.categoryList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-type]");
    if (!button) return;
    state.type = button.dataset.type;
    setFilterParam("type", state.type);
    renderProducts();
  });
  elements.styleList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-style]");
    if (button) chooseStyle(button.dataset.style);
  });
  document.addEventListener("click", (event) => {
    const link = event.target.closest("[data-open-product]");
    if (link && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.button === 0) {
      event.preventDefault();
      openProduct(link.dataset.openProduct);
    }
    const menu = document.querySelector("#shop-menu");
    if (menu?.open && !menu.contains(event.target)) closeShopMenu();
  });
  document.querySelector("#shop-menu-panel").addEventListener("click", (event) => { if (event.target.closest("a")) closeShopMenu(); });
  document.querySelector("#dialog-thumbs").addEventListener("click", (event) => {
    const button = event.target.closest("[data-image]");
    if (button) showDialogImage(Number(button.dataset.image));
  });
  document.querySelector("#reset-filters").addEventListener("click", () => {
    state.search = "";
    elements.search.value = "";
    state.type = "all";
    state.interest = "all";
    setFilterParam("type", "all");
    setFilterParam("interest", "all");
    renderProducts();
  });
  document.querySelector("#dialog-add").addEventListener("click", addToCart);
  document.querySelector("#variant-select").addEventListener("change", showSelectedVariant);
  document.querySelector("#close-product").addEventListener("click", () => elements.dialog.close());
  elements.dialog.addEventListener("close", () => {
    setStructuredData("product", null);
    if (location.pathname.startsWith("/products/")) history.replaceState({}, "", state.listPath);
    if (state.list) setPageMeta(listMeta(state.list));
    else setPageMeta({ title: HOME_META.title, description: HOME_META.description, image: `${SITE_ORIGIN}/og-image.png?v=shoppe` });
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
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (document.querySelector("#shop-menu")?.open) {
      closeShopMenu();
      document.querySelector("#shop-menu summary").focus();
    }
    setCartOpen(false);
  });
  window.addEventListener("popstate", () => {
    if (!location.pathname.startsWith("/products/") && routeSlug() !== (state.list?.slug || null)) {
      renderCollectionPage();
      renderProducts();
    }
    syncProductRoute();
  });
}

function showCatalogMessage(message) {
  elements.resultCount.textContent = "";
  elements.emptyState.hidden = true;
  elements.grid.hidden = false;
  elements.grid.innerHTML = `<p class="loading-state">${escapeHTML(message)}</p>`;
}

// Custom orders go to the quote form when it's switched on, otherwise to email.
async function linkCustomOrders() {
  try {
    if ((await getPersonalizationStatus()).quotes) {
      document.querySelectorAll("[data-custom-order]").forEach((link) => { link.href = "/quote"; });
    }
  } catch {
    // Email stays the way in.
  }
}

function applyShopMode(mode) {
  shopMode = mode;
  document.body.classList.toggle("shop-closed", mode === "closed");
  document.body.classList.toggle("shop-preview", mode === "preview");
  document.body.classList.toggle("shop-catalog", mode === "catalog");
  document.querySelector("#catalog-banner").hidden = mode !== "catalog";
  document.querySelector("#open-cart").hidden = !canPurchase();
  document.querySelector("#preview-banner").hidden = mode !== "preview";
}

async function initialize() {
  document.querySelector("#year").textContent = new Date().getFullYear();
  elements.drawer.inert = true;
  bindEvents();
  renderCollectionPage();
  renderStyleButtons();
  try {
    const status = await apiRequest("/api/status");
    isShopifyConfigured = Boolean(status.configured);
    applyShopMode(isShopifyConfigured ? status.shop || "closed" : "closed");
  } catch {
    isShopifyConfigured = false;
    applyShopMode("closed");
  }
  linkCustomOrders();
  if (shopMode === "closed") {
    if (location.pathname.startsWith("/products/") || location.pathname.startsWith("/collections/")) setMeta("robots", "noindex");
    return;
  }
  renderCart();
  elements.grid.innerHTML = '<p class="loading-state">A moment, finding the good stuff…</p>';
  try {
    const catalog = await loadShopifyCatalog();
    if (catalog.closed) {
      applyShopMode("closed");
      return;
    }
    state.collections = catalog.collections;
    state.products = catalog.products.map(normalizeShopifyProduct).filter((product) => product.image);
    state.lists = buildLists();
    if (canPurchase()) await loadShopifyCart();
  } catch (error) {
    console.error("Shopify catalog failed to load:", error);
    state.products = [];
    showCatalogMessage("We couldn't load the shop just now. Please refresh in a moment.");
    return;
  }
  document.body.classList.add("shop-ready");
  renderNav();
  renderHome();
  renderCollectionPage();
  renderStyleButtons();
  renderProducts();
  syncProductRoute();
}

initialize();
