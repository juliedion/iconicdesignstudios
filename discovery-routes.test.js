"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("./server");
const product={handle:"navy-tote",title:"Navy Tote",description:"A navy bag",productType:"Handbags",featuredImage:{url:"https://cdn.shopify.com/tote.jpg"},variants:{nodes:[{title:"Default Title",availableForSale:true,selectedOptions:[],price:{amount:"34.95",currencyCode:"USD"}}]}};
async function withServer(mode, fn) {
  let calls=0;
  const server=createServer({env:{STOREFRONT_PUBLIC:mode,SHOPIFY_STORE_DOMAIN:"test.myshopify.com",SHOPIFY_STOREFRONT_PRIVATE_TOKEN:"test"},fetchImpl:async (_url,options)=>{
    calls++;
    const {query}=JSON.parse(options.body);
    const data=query.includes("DiscoveryProduct")?{product}:{products:{nodes:[product],pageInfo:{hasNextPage:false}},collections:{nodes:[],pageInfo:{hasNextPage:false}}};
    return {ok:true,json:async()=>({data})};
  }});
  await new Promise((resolve)=>server.listen(0,"127.0.0.1",resolve));
  try { await fn("http://127.0.0.1:"+server.address().port,()=>calls); }
  finally { await new Promise((resolve)=>server.close(resolve)); }
}
test("closed storefront has no product data in discovery routes",()=>withServer("closed",async (origin,calls)=>{
  const page=await fetch(origin+"/products/navy-tote");
  assert.equal(page.status,200);
  assert.equal(page.headers.get("x-robots-tag"),"noindex, nofollow");
  assert.ok(!(await page.text()).includes("Navy Tote"));
  const feed=await fetch(origin+"/product-feed.json");
  assert.equal(feed.status,404);
  assert.equal(calls(),0);
}));
test("public catalog page and feed respect catalog-only mode",()=>withServer("catalog",async(origin)=>{
  const page=await fetch(origin+"/products/navy-tote");
  assert.equal(page.status,200);
  const html=await page.text();
  assert.ok(html.includes("Navy Tote"));
  assert.ok(!html.includes('"@type":"AggregateOffer"'));
  const feed=await (await fetch(origin+"/product-feed.json")).json();
  assert.equal(feed.catalogOnly,true);
  assert.equal(feed.products[0].variants[0].purchasable,false);
}));
test("open storefront includes live offer and public feed",()=>withServer("open",async(origin)=>{
  const page=await fetch(origin+"/products/navy-tote");
  assert.equal(page.status,200);
  assert.ok((await page.text()).includes('"@type":"AggregateOffer"'));
  const feed=await (await fetch(origin+"/product-feed.json")).json();
  assert.equal(feed.products[0].variants[0].purchasable,true);
}));
