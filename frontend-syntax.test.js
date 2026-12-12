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
