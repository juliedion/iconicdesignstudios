"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

// Every Studio page path must be rewritten to the Studio app on Vercel, or a direct visit/refresh returns 404.
test("every Studio view has a Vercel rewrite", () => {
  const source = fs.readFileSync("public/studio/studio.js", "utf8");
  const views = source.slice(source.indexOf("const VIEWS = {"), source.indexOf("};", source.indexOf("const VIEWS = {")));
  const paths = [...views.matchAll(/path: "([^"]+)"/g)].map((m) => m[1]);
  assert.ok(paths.length > 10);
  const rewrites = new Set(JSON.parse(fs.readFileSync("vercel.json", "utf8")).rewrites.filter((r) => r.destination === "/studio/index.html").map((r) => r.source));
  for (const p of paths) assert.ok(rewrites.has(p), `vercel.json is missing a rewrite for ${p}`);
});
