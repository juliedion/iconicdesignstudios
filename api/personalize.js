"use strict";

// Storefront personalization API. vercel.json rewrites /api/personalize/:path* here as ?path=...
const { handlePersonalizePublic } = require("../studio/personalization-api");

module.exports = async function personalizeHandler(request, response) {
  const url = new URL(request.url || "/api/personalize", `https://${request.headers.host || "localhost"}`);
  const sub = String(url.searchParams.get("path") || "").replace(/^\/+/, "");
  if (!/^[A-Za-z0-9/_-]*$/.test(sub)) {
    response.writeHead(400, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: "Invalid path." }));
    return;
  }
  url.searchParams.delete("path");
  url.pathname = sub ? `/api/personalize/${sub}` : "/api/personalize";
  await handlePersonalizePublic(request, response, url, process.env, fetch);
};
