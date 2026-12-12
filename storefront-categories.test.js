"use strict";

// Runs the storefront's own category rules (public/app.js) against products as the Studio creates them.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { storefrontType } = require("./studio/listing");

const source = fs.readFileSync(`${__dirname}/public/app.js`, "utf8");
const start = source.indexOf("const CATEGORIES = [");
const end = source.indexOf("function getCategory(");
const context = {};
vm.runInNewContext(`${source.slice(start, end)}\nthis.findCategory = findCategory;`, context);
const slugFor = (product) => context.findCategory(product)?.slug || null;

test("Studio products land in the right storefront category", () => {
  const drafts = [
    { title: "Shoreline Society All-over print mug", productType: storefrontType("Mugs & cups", "Drinkware"), collections: [{ title: "Coastal Club Test Batch", handle: "coastal-club-test-batch" }] },
    { title: "Sea Glass Gingham Tumbler 20oz", productType: storefrontType("Tumblers", "Drinkware"), collections: [] },
    { title: "Shoreline Society PU Cosmetic Bag", productType: storefrontType("Bags & totes", "Accessories"), collections: [] },
    { title: "Tide & Terrace Women's Tote Bag", productType: storefrontType("Bags & totes", "Accessories"), collections: [{ title: "Home page", handle: "frontpage" }] },
    { title: "Classic Tee", productType: storefrontType("T-shirts", "Apparel"), collections: [] }
  ];
  assert.deepEqual(drafts.map(slugFor), ["glassware", "tumblers", "handbags", "handbags", "shirts"]);
});

test("product type wins over a misleading collection name", () => {
  assert.equal(slugFor({ title: "Gingham Tumbler", productType: "Tumblers", collections: [{ title: "Leather & Lace Gifts", handle: "leather-lace-gifts" }] }), "tumblers");
  // Products without a product type still fall back to collections, then title.
  assert.equal(slugFor({ title: "Hoop earrings", productType: "", collections: [{ title: "Clay Jewelry", handle: "clay-jewelry" }] }), "jewelry");
  assert.equal(slugFor({ title: "Walnut charcuterie board", productType: "", collections: [] }), "cutting-boards");
});
