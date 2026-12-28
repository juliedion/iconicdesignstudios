"use strict";

// Every browser script must parse. (Server tests don't load these files, so a syntax
// error here would otherwise only show up in production.)

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const files = ["public/app.js", ...fs.readdirSync(path.join(__dirname, "public/studio")).filter((f) => f.endsWith(".js")).map((f) => `public/studio/${f}`)];

for (const file of files) {
  test(`browser script parses: ${file}`, () => {
    assert.doesNotThrow(() => execFileSync(process.execPath, ["--check", path.join(__dirname, file)], { stdio: "pipe" }));
  });
}


test("shared product cards reserve a square image box and contain the full source photo", () => {
  const css = fs.readFileSync(path.join(__dirname, "public/styles.css"), "utf8");
  const app = fs.readFileSync(path.join(__dirname, "public/app.js"), "utf8");
  const home = fs.readFileSync(path.join(__dirname, "public/index.html"), "utf8");
  const wrapper = css.match(/\.product-image-wrap\s*\{([^}]+)\}/)[1];
  const image = css.match(/\.product-image\s*\{([^}]+)\}/)[1];
  assert.match(wrapper, /aspect-ratio:\s*1\s*\/\s*1/);
  assert.match(wrapper, /flex:\s*0 0 auto/);
  assert.match(image, /position:\s*absolute/);
  assert.match(image, /width:\s*100%/);
  assert.match(image, /height:\s*100%/);
  assert.match(image, /object-fit:\s*contain/);
  assert.match(app, /class="product-image"[^>]*width="600" height="600"/);
  assert.match(app, /featured\.map\(productCard\)/);
  assert.match(app, /products\.map\(productCard\)/);
  assert.match(home, /id="featured-grid"/);
  assert.match(home, /id="product-grid"/);
});
