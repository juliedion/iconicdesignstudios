"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { describeProduct, structuredProduct, renderProductPage } = require("./discovery");
const product = {
  handle: "navy-tote", title: "Navy & Cream Tote", description: "A <tote> & gift.",
  productType: "Handbags", featuredImage: {url: "https://cdn.shopify.com/tote.jpg", altText:"Navy tote"},
  variants: {nodes: [
    {title:"S", availableForSale:true, price:{amount:"34.95",currencyCode:"USD"},selectedOptions:[{name:"Size",value:"S"},{name:"Personalization",value:"Standard"}]},
    {title:"M", availableForSale:false, price:{amount:"39.95",currencyCode:"USD"},selectedOptions:[{name:"Size",value:"M"}]},
    {title:"Custom",availableForSale:true,price:{amount:"99.95",currencyCode:"USD"},selectedOptions:[{name:"Personalization",value:"Premium"}]}
  ]}
};
test("discovery uses only standard purchasable variants and verified prices", () => {
  const item = describeProduct(product,true);
  assert.equal(item.variants.length,2);
  assert.equal(item.personalizationOptions,true);
  assert.equal(item.variants[0].purchasable,true);
  assert.equal(item.variants[1].purchasable,false);
  const data=structuredProduct(item);
  assert.equal(data.offers.lowPrice,"34.95");
  assert.equal(data.offers.highPrice,"39.95");
  assert.equal(data.offers.availability,"https://schema.org/InStock");
});
test("browse-only catalog is never advertised as a purchasing offer", () => {
  const item=describeProduct(product,false);
  assert.ok(item.variants.every((v)=>!v.purchasable));
  assert.equal(structuredProduct(item).offers,undefined);
});
test("raw HTML includes safe product schema, canonical and no-JS details", () => {
  const shell='<html><head><title>Home</title><meta name="description" content="old" /></head><body><main></main></body></html>';
  const bad={...product,title:'Tote </script><script>alert(1)</script>'};
  const html=renderProductPage(shell,bad,true);
  assert.ok(html.includes('rel="canonical" href="https://www.iconicdesignshoppe.com/products/navy-tote"'));
  assert.ok(html.includes("<noscript>"));
  assert.ok(!html.includes("<script>alert(1)</script>"));
  const json=JSON.parse(html.match(/data-ld="product">([\s\S]+?)<\/script>/)[1]);
  assert.equal(json.name,bad.title);
  assert.ok(html.includes("A &lt;tote&gt; &amp; gift."));
});
