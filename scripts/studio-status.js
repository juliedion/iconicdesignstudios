#!/usr/bin/env node
// Read-only snapshot of the PRODUCTION Studio, Shopify and storefront state, as Markdown.
// Usage: npm run studio:status   (needs STUDIO_SESSION_SECRET in the local .env)
//
// Only GET requests are made. The output contains counts, titles and statuses only:
// no credentials, tokens, customer names, emails or addresses. Safe to paste into the
// private ops repo's status document or an issue comment.
"use strict";

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const { createSessionToken } = require("../studio/auth");

const BASE = process.env.STUDIO_BASE_URL || "https://www.iconicdesignstudios.com";
const ROOT = path.join(__dirname, "..");

function loadSecret() {
  if (process.env.STUDIO_SESSION_SECRET) return process.env.STUDIO_SESSION_SECRET;
  const file = path.join(ROOT, ".env");
  if (!fs.existsSync(file)) return null;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const match = line.match(/^\s*STUDIO_SESSION_SECRET\s*=\s*(.*)\s*$/);
    if (match) return match[1].replace(/^["']|["']$/g, "");
  }
  return null;
}

async function main() {
  const secret = loadSecret();
  if (!secret) { console.error("STUDIO_SESSION_SECRET is not set (local .env)."); process.exit(1); }
  const cookie = `studio_session=${createSessionToken(secret)}`;
  const get = async (route) => {
    try {
      const response = await fetch(`${BASE}/api/studio/${route}`, { headers: { cookie } });
      if (!response.ok) return { error: `HTTP ${response.status}` };
      return await response.json();
    } catch (error) {
      return { error: error.message };
    }
  };

  // One request at a time: gentle on the serverless database.
  const routes = ["session", "launch", "customized?limit=200", "shopify/collections", "storefront",
    "orders/setup", "personalization/overview", "personalization/templates", "suppliers"];
  const results = [];
  for (const route of routes) results.push(await get(route));
  const [session, launch, products, collections, storefront, orderSetup, personalization, templates, suppliers] = results;
  if (!session.authenticated) { console.error("Could not sign in to the production Studio (session secret differs from production?)."); process.exit(1); }

  let git = "";
  try { git = execSync("git log --oneline -8 origin/main", { cwd: ROOT, encoding: "utf8" }).trim(); } catch { git = "(git log unavailable)"; }

  const out = [];
  const line = (s = "") => out.push(s);
  line(`# Production snapshot: ${new Date().toISOString()}`);
  line(`Source: ${BASE} (read-only).`);
  line();

  line("## Storefront");
  line(storefront.error ? `- Unavailable: ${storefront.error}` : `- Public: **${storefront.storefront?.public ? "YES" : "no (private preview)"}**`);
  line();

  line("## Launch readiness");
  if (launch.error) line(`- Unavailable: ${launch.error}`);
  else {
    const c = launch.counts || {};
    line(`- ${c.completed} completed, ${c.pending} pending, ${c.deferred} deferred, ${c.blocked} blocked`);
    for (const t of launch.tasks || []) if (t.status !== "completed") line(`- [${t.status}] ${t.title}${t.blocker ? " (launch blocker)" : ""}`);
  }
  line();

  line("## Catalog");
  if (products.error) line(`- Studio products unavailable: ${products.error}`);
  else {
    const list = products.products || [];
    const byStatus = {};
    for (const p of list) byStatus[p.status] = (byStatus[p.status] || 0) + 1;
    line(`- Studio products: ${list.length} (${Object.entries(byStatus).map(([k, v]) => `${v} ${k}`).join(", ") || "none"})`);
  }
  const launchProducts = (launch.tasks || []).find((t) => t.id === "products-published");
  if (launchProducts) line(`- Shopify: ${launchProducts.detail.split(".")[0]}.`);
  if (!collections.error) for (const c of collections.collections || []) line(`- Shopify collection "${c.title}": ${c.products ?? "?"} products`);
  line();

  line("## Suppliers");
  if (!suppliers.error) for (const s of suppliers.suppliers || []) line(`- ${s.name} (${s.kind}): ${s.product_count} products${s.active ? "" : ", inactive"}`);
  line();

  line("## Personalization");
  if (personalization.error) line(`- Unavailable: ${personalization.error}`);
  else {
    line(`- Enabled for customers: ${personalization.settings?.enabled ? "yes" : "no"}`);
    line(`- Templates: ${(templates.templates || []).length}`);
  }
  line();

  line("## Orders integration");
  if (!orderSetup.error) {
    for (const c of orderSetup.checks || []) line(`- ${c.ok === true ? "OK" : c.ok === false ? "PROBLEM" : "PENDING"}: ${c.label}`);
    if (orderSetup.lastSync?.at) line(`- Last sync: ${orderSetup.lastSync.at}`);
  }
  line();

  line("## Latest commits (origin/main, what Vercel deploys)");
  line("```");
  line(git);
  line("```");
  console.log(out.join("\n"));
}

main().catch((error) => { console.error(error.message); process.exit(1); });
