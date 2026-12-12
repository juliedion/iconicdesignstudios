"use strict";

// Private dashboard API. vercel.json rewrites /api/studio/:path* here as ?path=...
const { handleStudioRequest } = require("../studio/routes");

module.exports = async function studioHandler(request, response) {
  const url = new URL(request.url || "/api/studio", `https://${request.headers.host || "localhost"}`);
  await handleStudioRequest(request, response, url, process.env, fetch);
};
