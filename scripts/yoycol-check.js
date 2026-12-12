"use strict";

// Read-only Yoycol connection check. Run: npm run yoycol:check
// Prints a summary only; never prints credentials. Makes no orders, designs or payments.

const { createYoycolClient, readCredentials } = require("../studio/yoycol");
const { getCatalog, summarizeVariants } = require("../studio/catalog");

async function main() {
  const credentials = readCredentials(process.env);
  if (!credentials) {
    console.error("YOYCOL_ACCESS_KEY and YOYCOL_SECRET_KEY are not set in .env (run npm run studio:setup).");
    process.exit(1);
  }
  const client = createYoycolClient(credentials);
  const step = (label) => process.stdout.write(`• ${label}… `);

  step("Signed request: shipping levels");
  const levels = await client.listShippingLevels();
  console.log(`OK (${levels.length} levels: ${levels.map((level) => level.enName || level.code).join(", ")})`);

  step("Keyword search: \"t shirt\"");
  const search = await client.listProducts({ page: 1, size: 5, query: "t shirt" });
  console.log(`OK (${search.records?.length ?? 0} results on page 1)`);

  step("Full catalog sync");
  const catalog = await getCatalog(client, { refresh: true });
  console.log(`OK (${catalog.products.length} products in ${(catalog.durationMs / 1000).toFixed(1)}s)`);
  for (const category of catalog.facets.categories) {
    console.log(`    ${category.group}: ${category.count}  (${category.subcategories.slice(0, 6).map((sub) => `${sub.name} ${sub.count}`).join(", ")})`);
  }
  console.log(`    All-over print: ${catalog.facets.allOverPrint}`);
  console.log(`    Print areas: ${catalog.facets.placements.slice(0, 8).map((p) => `${p.name} ${p.count}`).join(", ")}`);

  const sample = catalog.products.find((product) => product.sellable && /t-?shirt|tee/i.test(product.name)) || catalog.products[0];
  if (!sample) return;
  step(`Product detail: ${sample.name}`);
  const detail = await client.getProduct(sample.id);
  const summary = summarizeVariants(detail.variants || []);
  console.log(`OK (${summary.count} variants, ${summary.colors.length} colors, sizes ${summary.sizes.join("/")}, price ${summary.minPrice}–${summary.maxPrice} ${summary.currency})`);
  console.log(`    Print areas: ${(detail.product.placements || []).map((p) => `${p.placement} ${p.printAreaWidth}×${p.printAreaHeight}px`).join("; ")}`);

  const sku = detail.variants?.[0]?.skuCode;
  if (sku) {
    step(`Shipping quote: ${sku}`);
    const quotes = await client.getShippingQuotes(sku);
    const primary = quotes.find((region) => region.primaryRegion) || quotes[0];
    const cheapest = primary?.levels?.filter((level) => level.firstPrice !== null && level.firstPrice !== undefined).sort((a, b) => a.firstPrice - b.firstPrice)[0];
    console.log(`OK (${quotes.length} regions; ${primary?.regionName}: ${cheapest?.levelName} $${cheapest?.firstPrice} first item, $${cheapest?.additionalPrice} each additional)`);
  }

  step("Size guide");
  const guide = await client.getSizeGuide(sample.id).catch((error) => ({ error: error.message }));
  console.log(guide.error ? `unavailable (${guide.error})` : `OK (${guide.sizeGuide ? "content" : "no content"}${guide.sizeExplainImage ? " + image" : ""})`);

  step("Saved product templates");
  const templates = await client.listTemplates({ page: 1, size: 5 });
  console.log(`OK (${templates.records?.length ?? 0} on page 1)`);

  console.log("\nYoycol connection verified (read-only).");
}

main().catch((error) => {
  console.log("FAILED");
  console.error(`\n${error.message}${error.code ? ` [Yoycol code ${error.code}]` : ""}`);
  process.exit(1);
});
