"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const loc = require("./studio/fulfillment-locations");

const SHOP = { id: "gid://shopify/Location/1", name: "Shop location" };
const YOY = { id: "gid://shopify/Location/2", name: "Yoycol — Print on Demand" };
const PKK = { id: "gid://shopify/Location/3", name: "PrintKK" };
const FREE = { id: "gid://shopify/DeliveryProfile/9", name: "Iconic Design Studios · Free shipping (print on demand)" };
const GENERAL = { id: "gid://shopify/DeliveryProfile/1", name: "General profile" };

function memoryRepo() {
  const settings = new Map();
  return { getSetting: async (k, f) => (settings.has(k) ? settings.get(k) : f), setSetting: async (k, v) => { settings.set(k, v); } };
}

// Shopify mock holding per-inventory-item location levels and per-variant profiles.
function shop(products) {
  const mutations = [];
  const fetchImpl = async (url, init = {}) => {
    if (String(url).endsWith("/admin/oauth/access_token")) return Response.json({ access_token: "shpat_t", scope: "write_inventory,read_locations,write_shipping,write_products", expires_in: 86399 });
    const { query, variables } = JSON.parse(init.body);
    if (/locations\(first: 50\)/.test(query)) return Response.json({ data: {
      locations: { nodes: [SHOP, YOY].map((l) => ({ ...l, isActive: true, fulfillsOnlineOrders: true, isFulfillmentService: false, fulfillmentService: null })).concat([{ ...PKK, isActive: true, fulfillsOnlineOrders: true, isFulfillmentService: true, fulfillmentService: { serviceName: "PrintKK" } }]) },
      deliveryProfiles: { nodes: [{ ...GENERAL, default: true }, { ...FREE, default: false }] } } });
    if (/inventoryBulkToggleActivation/.test(query)) {
      mutations.push({ type: "toggle", ...variables });
      for (const p of Object.values(products)) for (const v of p.variants) if (v.item === variables.id) {
        for (const u of variables.updates) {
          if (u.activate && !v.levels.some((l) => l.loc.id === u.locationId)) v.levels.push({ loc: [SHOP, YOY, PKK].find((l) => l.id === u.locationId), qty: 0 });
          if (!u.activate) v.levels = v.levels.filter((l) => l.loc.id !== u.locationId);
        }
      }
      return Response.json({ data: { inventoryBulkToggleActivation: { userErrors: [] } } });
    }
    if (/deliveryProfileUpdate/.test(query)) {
      mutations.push({ type: "profile", ...variables });
      for (const p of Object.values(products)) for (const v of p.variants) if (variables.profile.variantsToAssociate.includes(v.id)) v.profile = FREE;
      return Response.json({ data: { deliveryProfileUpdate: { profile: { id: variables.id }, userErrors: [] } } });
    }
    if (/inventoryLevels/.test(query)) {
      const p = products[variables.id];
      if (!p) return Response.json({ data: { product: null } });
      return Response.json({ data: { product: { id: variables.id, title: p.title, status: p.status, variants: { nodes: p.variants.map((v) => ({ id: v.id, sku: v.sku, deliveryProfile: v.profile,
        inventoryItem: { id: v.item, tracked: Boolean(v.tracked), inventoryLevels: { nodes: v.levels.map((l) => ({ location: { ...l.loc, isFulfillmentService: l.loc.id === PKK.id }, quantities: [{ name: "available", quantity: l.qty }] })) } } })) } } } });
    }
    throw new Error(`unexpected ${query.slice(0, 60)}`);
  };
  return { fetchImpl, mutations };
}

const env = { SHOPIFY_STORE_DOMAIN: "loc-test.myshopify.com", SHOPIFY_ADMIN_CLIENT_ID: "c", SHOPIFY_ADMIN_CLIENT_SECRET: "s" };
const draft = (n, extra = {}) => ({ title: `Draft ${n}`, status: "DRAFT", variants: [{ id: `gid://shopify/ProductVariant/${n}`, sku: `ICP00000${n}-WHITE-U`, item: `gid://shopify/InventoryItem/${n}`, profile: GENERAL, levels: [{ loc: SHOP, qty: 0 }] }], ...extra });
const studio = [1, 2, 3, 4, 5, 6].map((n) => ({ code: `ICP-00000${n}`, supplier_id: "yoycol", productGid: `gid://shopify/Product/${n}` }));

async function configured(fetchImpl) {
  const repo = memoryRepo();
  await loc.saveConfig(env, fetchImpl, repo, { routes: { yoycol: { locationId: YOY.id, profileId: FREE.id }, in_house: { locationId: SHOP.id } } });
  return repo;
}

test("bulk preview lists all six Yoycol drafts; one approval moves them and changes nothing else", async () => {
  const products = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`gid://shopify/Product/${n}`, draft(n)]));
  const { fetchImpl, mutations } = shop(products);
  const repo = await configured(fetchImpl);
  const plan = await loc.inventoryPlan(env, fetchImpl, repo, studio);
  assert.equal(plan.rows.length, 6);
  assert.equal(plan.changes, 18, "per product: add Yoycol location, remove Shop location, join free profile");
  assert.equal(plan.rows.every((r) => !r.ready && !r.blocked.length), true);
  assert.equal(mutations.length, 0, "preview changes nothing");
  await assert.rejects(loc.applyInventoryPlan(env, fetchImpl, repo, studio, "wrong-hash"), /Preview again/);
  const { results } = await loc.applyInventoryPlan(env, fetchImpl, repo, studio, plan.hash);
  assert.equal(results.filter((r) => r.changed).length, 6);
  assert.equal(mutations.filter((m) => m.type === "profile").length, 1, "all variants join the profile in one call");
  const after = await loc.inventoryPlan(env, fetchImpl, repo, studio);
  assert.equal(after.readyCount, 6);
  assert.deepEqual(products["gid://shopify/Product/1"].variants[0].levels.map((l) => l.loc.name), ["Yoycol — Print on Demand"]);
  assert.equal(Object.values(products).every((p) => p.status === "DRAFT"), true, "nothing is published");
});

test("physical stock is never removed automatically; PrintKK stock is always removed", async () => {
  const products = {
    "gid://shopify/Product/1": draft(1, { variants: [{ id: "v1", sku: "A", item: "i1", tracked: true, profile: GENERAL, levels: [{ loc: SHOP, qty: 4 }] }] }),
    "gid://shopify/Product/2": draft(2, { variants: [{ id: "v2", sku: "B", item: "i2", profile: GENERAL, levels: [{ loc: PKK, qty: 0 }] }] })
  };
  const { fetchImpl } = shop(products);
  const repo = await configured(fetchImpl);
  const plan = await loc.inventoryPlan(env, fetchImpl, repo, studio.slice(0, 2));
  assert.match(plan.rows[0].blocked[0], /4 on hand at Shop location/);
  assert.deepEqual(plan.rows[1].variants[0].deactivate.map((l) => l.name), ["PrintKK"]);
  assert.ok(plan.rows[1].warnings[0].includes("PrintKK"));
});

test("in-house products target Shop location and keep their own profile; unset providers are flagged", async () => {
  const products = { "gid://shopify/Product/7": draft(7) };
  const { fetchImpl } = shop(products);
  const repo = await configured(fetchImpl);
  const inHouse = { code: "IH-1", supplier_id: "in-house", fulfillment: "in_house", productGid: "gid://shopify/Product/7" };
  const plan = await loc.inventoryPlan(env, fetchImpl, repo, [inHouse]);
  assert.equal(plan.rows[0].target, "Shop location");
  assert.equal(plan.rows[0].ready, true, "already at Shop location, no profile set for in-house");
  const wholesale = await loc.inventoryPlan(env, fetchImpl, repo, [{ code: "W-1", supplier_id: "glass-america", productGid: "gid://shopify/Product/7" }]);
  assert.match(wholesale.rows[0].blocked[0], /No Shopify location is set for Wholesale/);
});

test("supplier-specific locations override the route, and app locations can't be chosen", async () => {
  const { fetchImpl } = shop({});
  const repo = memoryRepo();
  await assert.rejects(loc.saveConfig(env, fetchImpl, repo, { routes: { yoycol: { locationId: PKK.id } } }), /managed by the PrintKK app/);
  const config = await loc.saveConfig(env, fetchImpl, repo, { routes: { wholesale: { locationId: SHOP.id } }, suppliers: { "glass-america": { locationId: YOY.id } } });
  assert.equal(loc.targetFor(config, { supplier_id: "glass-america" }).locationName, YOY.name);
  assert.equal(loc.targetFor(config, { supplier_id: "other-wholesaler", fulfillment: "wholesale" }).locationName, SHOP.name);
});

test("new Yoycol drafts are assigned automatically; without a configured location they're left alone with a note", async () => {
  const products = { "gid://shopify/Product/8": draft(8) };
  const { fetchImpl, mutations } = shop(products);
  const none = await loc.assignNewDraft(env, fetchImpl, memoryRepo(), { code: "ICP-000008", supplier_id: "yoycol", productGid: "gid://shopify/Product/8" });
  assert.equal(none.ok, false);
  assert.match(none.note, /No Shopify location is set/);
  assert.equal(mutations.length, 0);
  const repo = await configured(fetchImpl);
  const done = await loc.assignNewDraft(env, fetchImpl, repo, { code: "ICP-000008", supplier_id: "yoycol", productGid: "gid://shopify/Product/8" });
  assert.equal(done.ok, true);
  assert.deepEqual(products["gid://shopify/Product/8"].variants[0].levels.map((l) => l.loc.name), ["Yoycol — Print on Demand"]);
  assert.equal(products["gid://shopify/Product/8"].variants[0].profile, FREE);
});
