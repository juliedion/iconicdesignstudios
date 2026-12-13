"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const ld = require("./studio/local-delivery");

// Mirrors Shop location's Shopify settings: 0–6 mi $5, 6–15 mi $20, $20 minimum each, NY only.
const config = ld.sanitize({ enabled: true, mode: "radius", homeState: "ny", zones: [
  { name: "Zone 2", upToMiles: 15, fee: 20, minOrder: 20 },
  { name: "Zone 1", upToMiles: 6, fee: 5, minOrder: 20 }
] });
const inHouse = { route: "in_house", code: "IH-1" };
const yoycol = { route: "yoycol", code: "ICP-000001" };

test("zones are stored nearest first, each starting where the previous ends", () => {
  assert.deepEqual(ld.describeZones(config).map((z) => z.label), ["Up to 6 mi", "6–15 mi"]);
  assert.equal(config.homeState, "NY");
});

test("in-house orders get the zone's fee once they meet its minimum", () => {
  const near = ld.evaluate(config, { lines: [inHouse], distanceMiles: 4, state: "NY", subtotal: 25 });
  assert.equal(near.eligible, true);
  assert.equal(near.zone, "Zone 1");
  assert.equal(near.fee, 5);
  const edge = ld.evaluate(config, { lines: [inHouse], distanceMiles: 6, state: "NY", subtotal: 25 });
  assert.equal(edge.zone, "Zone 1", "6 miles is still Zone 1 (up to 6)");
  const far = ld.evaluate(config, { lines: [inHouse], distanceMiles: 10, state: "NY", subtotal: 40 });
  assert.equal(far.zone, "Zone 2");
  assert.equal(far.fee, 20);
});

test("below the minimum, beyond 15 miles, or out of state: not offered", () => {
  assert.match(ld.evaluate(config, { lines: [inHouse], distanceMiles: 3, state: "NY", subtotal: 15 }).reasons.join(), /below the \$20\.00 minimum for Zone 1/);
  assert.match(ld.evaluate(config, { lines: [inHouse], distanceMiles: 16, state: "NY", subtotal: 50 }).reasons.join(), /beyond your farthest zone \(15 mi\)/);
  assert.match(ld.evaluate(config, { lines: [inHouse], distanceMiles: 5, state: "NJ", subtotal: 50 }).reasons.join(), /only reaches NY addresses/);
});

test("Yoycol items never qualify, alone or in a mixed cart, and the shipping split is explained", () => {
  const alone = ld.evaluate(config, { lines: [yoycol], distanceMiles: 2, state: "NY", subtotal: 40 });
  assert.equal(alone.eligible, false);
  const mixed = ld.evaluate(config, { lines: [inHouse, yoycol], distanceMiles: 2, state: "NY", subtotal: 60 });
  assert.equal(mixed.eligible, false);
  assert.match(mixed.reasons[0], /print on demand: ICP-000001/);
  assert.match(mixed.reasons[0], /whole order comes from one local-delivery location/);
  assert.deepEqual(mixed.shipping, ["1 print-on-demand item(s): free US shipping (Yoycol free-shipping profile).", "1 other item(s): your General profile shipping rate."]);
  const stockedLocally = ld.evaluate(config, { lines: [{ route: "local_delivery", code: "ICP-000010" }], distanceMiles: 2, state: "NY", subtotal: 30 });
  assert.equal(stockedLocally.eligible, true, "a Yoycol design you physically stock (local_delivery route) qualifies");
});

test("old ZIP-code settings still load; invalid zones are refused", () => {
  const legacy = ld.normalize({ enabled: true, zips: ["12345"], fee: 5, notes: "" });
  assert.equal(legacy.mode, "zip");
  assert.equal(legacy.zipFee, 5);
  assert.equal(ld.evaluate(legacy, { lines: [inHouse], zip: "12345", subtotal: 10 }).eligible, true);
  assert.throws(() => ld.sanitize({ enabled: true, mode: "radius", zones: [] }), /at least one delivery zone/);
  assert.throws(() => ld.sanitize({ enabled: true, mode: "radius", zones: [{ upToMiles: 6 }, { upToMiles: 6 }] }), /Two zones end at 6/);
  assert.equal(ld.normalize(null).mode, "radius");
});
