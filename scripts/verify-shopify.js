"use strict";

// Checks the live Shopify connection through the same proxy the website uses.
// Usage: npm run verify            (reads .env)
//        npm run verify -- <productId> [<productId> ...]
// Product IDs may be numeric (10663279952154) or gid://shopify/Product/... form.

const { createServer } = require("../server");

const DEFAULT_PRODUCT_IDS = ["10663279952154"]; // Born to Sparkle – Premium Hoodie

const toGid = (id) => (String(id).startsWith("gid://") ? String(id) : `gid://shopify/Product/${id}`);
let failures = 0;
const pass = (message) => console.log(`  ✓ ${message}`);
const fail = (message) => { failures += 1; console.log(`  ✗ ${message}`); };
const check = (condition, ok, bad) => (condition ? pass(ok) : fail(bad || ok));

async function main() {
  const productIds = (process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_PRODUCT_IDS).map(toGid);
  const server = createServer({ env: process.env });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const api = async (path, options) => {
    const response = await fetch(`${origin}${path}`, { headers: { "Content-Type": "application/json" }, ...options });
    const body = await response.json();
    if (!response.ok) throw new Error(`${path} → ${response.status}: ${body.error}`);
    return body;
  };

  try {
    console.log("Configuration");
    const status = await api("/api/status");
    if (!status.configured) throw new Error("Shopify is not configured: set SHOPIFY_STORE_DOMAIN and a Storefront token in .env");
    pass("Shopify domain and Storefront token are set");

    console.log("Catalog");
    const products = [];
    const collections = [];
    let productCursor = null;
    let collectionCursor = null;
    do {
      const params = new URLSearchParams();
      if (productCursor) params.set("productCursor", productCursor);
      if (collectionCursor) params.set("collectionCursor", collectionCursor);
      const page = await api(`/api/catalog?${params}`);
      products.push(...page.products.nodes);
      collections.push(...page.collections.nodes);
      productCursor = page.products.pageInfo.hasNextPage ? page.products.pageInfo.endCursor : null;
      collectionCursor = page.collections.pageInfo.hasNextPage ? page.collections.pageInfo.endCursor : null;
    } while (productCursor || collectionCursor);
    check(products.length > 0, `${products.length} published product(s) retrieved`, "No products are visible to the Storefront API (check sales channel publishing)");
    console.log(`  · ${collections.length} collection(s): ${collections.map((c) => c.title).join(", ") || "none"}`);
    const noImage = products.filter((p) => !p.featuredImage?.url && !p.images?.nodes?.length);
    if (noImage.length) fail(`${noImage.length} product(s) have no image and will be hidden on the site: ${noImage.map((p) => p.title).join(", ")}`);
    for (const product of products) console.log(`  · ${product.title}${product.availableForSale ? "" : " (sold out)"}`);

    for (const gid of productIds) {
      const product = products.find((item) => item.id === gid);
      console.log(`Product ${gid}`);
      if (!product) {
        fail("Not returned by the Storefront API. Publish it to the sales channel that owns your Storefront token (Headless / custom app), and make sure its status is Active.");
        continue;
      }
      console.log(`  · ${product.title}`);
      check(Boolean(product.featuredImage?.url), `Image: ${product.images?.nodes?.length || 1} image(s)`, "No featured image");
      check(Boolean(product.description?.trim()), "Description present", "Description is empty");
      const min = product.priceRange?.minVariantPrice;
      check(min && Number(min.amount) > 0, `Price: ${min?.amount} ${min?.currencyCode}`, "Price missing or zero");
      check(product.collections.nodes.length > 0, `Collections: ${product.collections.nodes.map((c) => c.title).join(", ")}`, "Not in any collection (it will only appear under \"All goods\")");
      const variants = product.variants.nodes;
      const sizes = [...new Set(variants.flatMap((v) => v.selectedOptions.filter((o) => /size/i.test(o.name)).map((o) => o.value)))];
      check(sizes.length > 0, `Sizes: ${sizes.join(", ")}`, "No Size option found on variants");
      const available = variants.filter((v) => v.availableForSale);
      check(available.length > 0, `Availability: ${available.length}/${variants.length} variant(s) available for sale`, "No variant is available for sale (check inventory tracking / continue selling when out of stock)");

      if (available.length) {
        const created = await api("/api/cart", { method: "POST", body: JSON.stringify({ lines: [{ merchandiseId: available[0].id, quantity: 1 }] }) });
        check(created.cart?.lines?.nodes?.length === 1, `Cart created with ${available[0].title}`);
        check(/^https:\/\//.test(created.cart?.checkoutUrl || ""), `Checkout URL: ${created.cart?.checkoutUrl}`, "No checkout URL returned");
      }
    }
  } catch (error) {
    fail(error.message);
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} problem(s) found.` : "\nAll checks passed.");
  process.exitCode = failures ? 1 : 0;
}

main();
