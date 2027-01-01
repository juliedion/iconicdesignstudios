"use strict";

// Public discovery data only. Never use the Admin API or the signed-in owner's preview.
const ORIGIN = "https://www.iconicdesignshoppe.com";
const BRAND = "Iconic Design Shoppe";
const productUrl = (handle) => ORIGIN + "/products/" + encodeURIComponent(handle);
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const publicImage = (value) => {
  try { const url = new URL(value); return url.protocol === "https:" ? url.href : null; }
  catch { return null; }
};
function describeProduct(product, open) {
  const images = [...new Set([product.featuredImage, ...(product.images?.nodes || [])].map((image) => publicImage(image?.url)).filter(Boolean))];
  // Non-standard Personalization variants are price levels used by the customizer, not standalone items.
  const variants = (product.variants?.nodes || []).filter((variant) => {
    const level = variant.selectedOptions?.find((option) => option.name === "Personalization");
    return !level || level.value === "Standard";
  }).filter((variant) => variant.price && Number.isFinite(Number(variant.price.amount))).map((variant) => ({
    title: variant.title,
    price: variant.price.amount,
    currency: variant.price.currencyCode,
    purchasable: Boolean(open && variant.availableForSale),
    options: (variant.selectedOptions || []).filter((option) => option.name !== "Personalization")
  }));
  const personalizationOptions = (product.variants?.nodes || []).some((variant) => variant.selectedOptions?.some((option) => option.name === "Personalization" && option.value !== "Standard"));
  return {
    name: product.title, url: productUrl(product.handle), description: product.description || "",
    category: product.productType || "", images, variants, personalizationOptions,
    priceRange: product.priceRange || null, catalogOnly: !open
  };
}
function structuredProduct(item) {
  const result = {
    "@context": "https://schema.org", "@type": "Product",
    name: item.name, description: item.description, url: item.url,
    image: item.images, brand: { "@type": "Brand", name: BRAND }
  };
  if (item.category) result.category = item.category;
  // A catalog-only item is not an offer to purchase. Use verified standard variant prices only.
  if (!item.catalogOnly && item.variants.length && item.variants.every((v) => v.currency === item.variants[0].currency)) {
    result.offers = {
      "@type": "AggregateOffer", url: item.url,
      priceCurrency: item.variants[0].currency,
      lowPrice: Math.min(...item.variants.map((v) => Number(v.price))).toFixed(2),
      highPrice: Math.max(...item.variants.map((v) => Number(v.price))).toFixed(2),
      offerCount: item.variants.length,
      availability: item.variants.some((v) => v.purchasable) ? "https://schema.org/InStock" : "https://schema.org/OutOfStock"
    };
  }
  return result;
}
function renderProductPage(shell, product, open) {
  const item = describeProduct(product, open);
  const oldBrand = /\bIconic Design Studios?\b/gi;
  const title = (product.seo?.title || item.name + " — " + BRAND).replace(oldBrand, BRAND);
  const description = (product.seo?.description || item.description).replace(oldBrand, BRAND).slice(0, 300);
  let html = shell.replace(/<title>[^<]*<\/title>/, () => "<title>" + escapeHtml(title) + "</title>");
  const setMeta = (key, value) => {
    if (!value) return;
    const pattern = new RegExp('(<meta (?:name|property)="' + key + '" content=")[^"]*(" ?/?>)');
    html = html.replace(pattern, (_, start, end) => start + escapeHtml(value) + end);
  };
  setMeta("description", description);
  setMeta("og:type", "product");
  setMeta("og:title", title);
  setMeta("og:description", description);
  setMeta("twitter:title", title);
  setMeta("twitter:description", description);
  setMeta("og:image", item.images[0]);
  if (item.images[0]) {
    html = html.replace(/<meta property="og:image:(?:width|height)"[^>]*>\s*/g, "");
    setMeta("og:image:alt", product.featuredImage?.altText || item.name);
  }
  setMeta("twitter:image", item.images[0]);
  const data = JSON.stringify(structuredProduct(item)).replace(/</g, "\\u003c");
  html = html.replace("</head>", () => '<link rel="canonical" href="' + escapeHtml(item.url) + '">\n<script type="application/ld+json" data-ld="product">' + data + "</script>\n</head>");
  const list = item.variants.map((variant) => "<li>" + escapeHtml(variant.options.map((o) => o.name + ": " + o.value).join(", ") || variant.title) + " — " + escapeHtml(variant.currency + " " + variant.price) + (open ? (variant.purchasable ? "" : " (unavailable)") : " (catalog only)") + "</li>").join("");
  const fallback = '<noscript><section aria-label="Product details"><h1>' + escapeHtml(item.name) + '</h1>' +
    (item.images[0] ? '<img src="' + escapeHtml(item.images[0]) + '" alt="' + escapeHtml(product.featuredImage?.altText || item.name) + '" width="400">' : "") +
    '<p>' + escapeHtml(item.description) + '</p><ul>' + list + '</ul>' +
    (item.personalizationOptions ? '<p>Personalization options may be available; use the product customizer to confirm choices and pricing.</p>' : "") +
    '<p>' + (open ? "Enable JavaScript to select options and complete checkout." : "Online ordering is not currently available.") + '</p><a href="/collections/all">Browse the collection</a></section></noscript>';
  return html.replace("<body>", () => "<body>" + fallback);
}
module.exports = { describeProduct, structuredProduct, renderProductPage };
