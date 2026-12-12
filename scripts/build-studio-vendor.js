"use strict";

// Bundles Vercel Blob's browser upload helper into a local file (no CDN, CSP-safe).
// Run after upgrading @vercel/blob: node scripts/build-studio-vendor.js

const path = require("node:path");
const esbuild = require("esbuild");

esbuild.buildSync({
  stdin: { contents: 'export { upload, uploadPresigned } from "@vercel/blob/client";', resolveDir: path.join(__dirname, ".."), loader: "js" },
  bundle: true,
  minify: true,
  format: "iife",
  globalName: "VercelBlob",
  platform: "browser",
  target: ["chrome110", "safari16", "firefox110"],
  legalComments: "eof",
  outfile: path.join(__dirname, "..", "public", "studio", "vendor", "blob-upload.js")
});
console.log("Built public/studio/vendor/blob-upload.js");
