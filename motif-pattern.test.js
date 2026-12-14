"use strict";

// Repeat-artwork geometry in the browser's pattern renderer (public/studio/design-tools.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const window = {};
vm.runInNewContext(fs.readFileSync(`${__dirname}/public/studio/design-tools.js`, "utf8"), { window, Math, Number, String, Object, Array, JSON, encodeURIComponent });
const T = window.StudioTools;
const plain = (value) => JSON.parse(JSON.stringify(value));

test("repeat layouts: straight, staggered and half-drop tiles", () => {
  assert.deepEqual(plain(T.motifLayout({ layout: "grid", spacing: 120 })), { layout: "grid", width: 120, height: 120, points: [[0.5, 0.5, 1]] });
  const brick = T.motifLayout({ layout: "brick", spacing: 120 });
  assert.equal(brick.width, 120);
  assert.equal(brick.height, 240, "staggered: two rows, the second shifted half a step");
  assert.deepEqual(plain(brick.points.map(([x]) => x)), [0.5, 0]);
  const drop = T.motifLayout({ layout: "half-drop", spacing: 120 });
  assert.equal(drop.width, 240);
  assert.equal(drop.height, 120, "half-drop: two columns, the second dropped half a step");
  assert.deepEqual(plain(drop.points.map(([, y]) => y)), [0.5, 0]);
  assert.equal(T.motifLayout({ layout: "nonsense" }).layout, "half-drop");
  assert.equal(T.motifLayout({ spacing: 1 }).width, 24, "spacing is clamped");
  assert.equal(T.MOTIF_LAYOUTS.brick, "Staggered (brick)");
});

test("repeat artwork defaults: half-drop on a solid background", () => {
  assert.equal(T.MOTIF_DEFAULTS.layout, "half-drop");
  assert.equal(T.MOTIF_DEFAULTS.transparent, false);
});
