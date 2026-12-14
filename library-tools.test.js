"use strict";

// Runs the browser's ZIP / spreadsheet helpers (public/studio/library-tools.js) in Node.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const zlib = require("node:zlib");

const window = {};
vm.runInNewContext(fs.readFileSync(`${__dirname}/public/studio/library-tools.js`, "utf8"), { window, Blob, File, Response, TextDecoder, DecompressionStream, DataView, Uint8Array, Map, Set, Number, String, Object, Array, Math, Error, Promise });
const L = window.StudioLibrary;
// Values made inside the vm context have their own Array/Object, so compare plain copies.
const plain = (value) => JSON.parse(JSON.stringify(value));

const crc32 = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };

// Minimal ZIP writer: stored and deflated entries.
function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content, deflate] of files) {
    const data = Buffer.from(content);
    const body = deflate ? zlib.deflateRawSync(data) : data;
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(crc32(data), 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(crc32(data), 16); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, body);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test("ZIPs expand into images (deflated or stored) and spreadsheets; junk is skipped", async () => {
  const png = Buffer.from("89504e470d0a1a0a00000000", "hex");
  const csv = "File Name,Name,Tags,Source,License,Themes\nanchor.png,Anchor,\"coastal, navy\",licensed,Coastal Bundle,Coastal\nmissing.png,Missing,,,,\n";
  const zip = makeZip([["Coastal/Anchors/anchor.png", png, true], ["Coastal/shell.PNG", png, false], ["__MACOSX/._anchor.png", "x", false], ["readme.txt", "hi", true], ["Coastal/manifest.csv", csv, true]]);
  const { images, sheets, skipped } = await L.expand([new File([zip], "bundle.zip"), new File([png], "loose.webp")]);
  assert.deepEqual(plain(images.map((i) => i.path)), ["bundle/Coastal/Anchors/anchor.png", "bundle/Coastal/shell.PNG", "loose.webp"]);
  assert.deepEqual(plain(skipped), ["readme.txt"]);
  const first = await images[0].load();
  assert.equal(first.type, "image/png");
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), png, "deflated entry restored exactly");
  assert.deepEqual(Buffer.from(await (await images[1].load()).arrayBuffer()), png, "stored entry");
  assert.deepEqual(plain(L.folderTags(images[0].path)), ["bundle", "coastal", "anchors"]);

  const rows = await L.readSheet(sheets[0]);
  assert.equal(rows[0].file_name, "anchor.png");
  const { unmatchedRows } = L.matchRows(images, rows);
  assert.equal(images[0].row.name, "Anchor");
  assert.deepEqual(plain(unmatchedRows.map((r) => r.file_name)), ["missing.png"]);
  const fields = L.rowFields(images[0].row);
  assert.deepEqual(plain(fields.tags), ["coastal", "navy"]);
  assert.equal(fields.license, "Coastal Bundle");
  assert.deepEqual(plain(fields.attributes.themes), ["Coastal"]);
});

test("spreadsheets: semicolon CSVs, quoted fields and code-only rows for updating existing designs", async () => {
  const rows = await L.readSheet(new File(["﻿code;name;tags\nIDS-000001;\"Harbor; House\";a|b\n"], "update.csv"));
  assert.deepEqual(plain(rows), [{ code: "IDS-000001", name: "Harbor; House", tags: "a|b" }]);
  const { codeRows } = L.matchRows([], rows);
  assert.equal(codeRows.length, 1);
  assert.match(L.templateCsv(), /^file,name,tags,source,license,collection,themes,recipients,interests,occasions/);
});

test("spreadsheet pattern rows: Pattern maker types and repeat artwork with settings", () => {
  assert.deepEqual(plain(L.parseSettings("background=#FFFFFF; size=22; intensity=0.5; doubleLine=yes")), { background: "#FFFFFF", size: 22, intensity: 0.5, doubleLine: true });
  assert.deepEqual(plain(L.parseSettings('{"layout":"brick","spacing":150}')), { layout: "brick", spacing: 150 });
  assert.deepEqual(plain(L.parseSettings("")), {});
  assert.throws(() => L.parseSettings("{not json"), /valid JSON/);
  const gingham = L.patternFields({ name: "Navy Gingham", pattern: "Gingham", pattern_settings: "color=#1B3F66", tags: "gingham, for-pillow", collection: "The Iconic Collection" });
  assert.equal(gingham.patternType, "gingham");
  assert.deepEqual(plain(gingham.params), { color: "#1B3F66" });
  assert.deepEqual(plain(gingham.tags), ["gingham", "for-pillow"]);
  assert.equal(gingham.collection, "The Iconic Collection");
  const toss = L.patternFields({ name: "Bow Toss", pattern: "repeat", motif: "Bow motif.png", pattern_settings: "layout=half-drop; motifSize=88; transparent=no" });
  assert.equal(toss.patternType, "motif");
  assert.equal(toss.motif, "Bow motif.png");
  assert.equal(toss.params.transparent, false);
  assert.equal(L.patternFields({ file: "art.png", pattern: "gingham" }), null, "a row with a file is artwork, not a pattern");
  assert.equal(L.patternFields({ name: "Plain" }), null);
});

test("planned pairings: for- tags map designs to one chosen product per type", () => {
  assert.deepEqual(plain(L.plannedKeys(["bow", "for-tote", "FOR-Mug", "for-", "for-tote"])), ["tote", "mug"]);
  const products = [
    { supplierProductId: 1, name: "All-Over Print Hoodie" }, { supplierProductId: 2, name: "Unisex Crewneck Sweatshirt" },
    { supplierProductId: 3, name: "Square Throw Pillow" }, { supplierProductId: 4, name: "Flannel Fleece Throw Blanket" },
    { supplierProductId: 5, name: "Travel Mug" }, { supplierProductId: 6, name: "Ceramic Mug 11oz" }, { supplierProductId: 7, name: "Canvas Tote Bag" }
  ];
  assert.equal(L.guessProduct("sweatshirt", products), 2, "hoodie is not a sweatshirt match");
  assert.equal(L.guessProduct("hoodie", products), 1);
  assert.equal(L.guessProduct("blanket", products), 4);
  assert.equal(L.guessProduct("pillow", products), 3);
  assert.equal(L.guessProduct("mug", products), 6, "travel mug skipped");
  assert.equal(L.guessProduct("tote", products), 7);
  assert.equal(L.guessProduct("phone", products), null);
  const pairs = [{ designId: "a", productId: 7 }, { designId: "a", productId: 6 }, { designId: "b", productId: 6 }, { designId: "b", productId: 3 }];
  const kept = L.plannedPairs(pairs, { a: ["for-tote"], b: ["for-mug", "for-pillow"] }, { tote: 7, mug: 6, pillow: null });
  assert.deepEqual(plain(kept), [{ designId: "a", productId: 7 }, { designId: "b", productId: 6 }]);
});
