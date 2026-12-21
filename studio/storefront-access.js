"use strict";

// Public purchasing switch for the storefront.
//   closed (the default)  everyone else sees an "opening soon" shop: no products, no bag, and every cart request is refused.
//   catalog              everyone can browse, but only the owner can use the cart.
//   preview               the signed-in Studio owner sees the full shop, bag and checkout (a private test storefront).
//   open                  everyone can browse and buy. Only the owner can switch this on, from the Studio Launch page.
// Anything that goes wrong reading the switch keeps the shop closed.

const auth = require("./auth");

const SETTING = "storefront";
const CACHE_MS = 10 * 1000;
let cached = null; // { key, value, at }

async function readPublic(env) {
  const override = String(env.STOREFRONT_PUBLIC || "").trim().toLowerCase();
  if (override === "closed") return "closed"; // emergency stop, wins over the Studio switch
  if (override === "open") return "open";    // local development and tests only
  if (override === "catalog") return "catalog"; // explicit read-only catalog override
  const { databaseUrl, getDatabase } = require("./db");
  const key = databaseUrl(env);
  if (!key) return "closed";
  if (cached && cached.key === key && Date.now() - cached.at < CACHE_MS) return cached.value;
  try {
    const { createRepo } = require("./repo");
    const saved = await createRepo(await getDatabase(env)).getSetting(SETTING, null);
    const value = saved?.public === true ? "open" : saved?.catalogPublic === true ? "catalog" : "closed";
    cached = { key, value, at: Date.now() };
    return value;
  } catch {
    return "closed";
  }
}

async function access(request, env) {
  const owner = auth.isAuthenticated(request, env);
  const publicMode = await readPublic(env);
  const open = publicMode === "open";
  const catalogPublic = publicMode === "catalog" || open;
  return { open, owner, allowed: open || owner, catalogPublic, mode: open ? "open" : owner ? "preview" : publicMode };
}

async function settings(repo) {
  const saved = await repo.getSetting(SETTING, null);
  return { public: saved?.public === true, catalogPublic: saved?.catalogPublic === true, changedAt: saved?.changedAt || null };
}

async function setPublic(repo, value, confirm, catalogPublic = false) {
  if (typeof value !== "boolean") throw Object.assign(new Error("Say whether the shop is open (true) or private (false)."), { status: 400 });
  if (value && confirm !== true) throw Object.assign(new Error("Confirm opening the shop to public purchasing."), { status: 400 });
  if (typeof catalogPublic !== "boolean" || (value && catalogPublic)) throw Object.assign(new Error("Choose one storefront mode."), { status: 400 });
  const next = { public: value, catalogPublic, changedAt: new Date().toISOString() };
  await repo.setSetting(SETTING, next);
  await repo.logApproval("setting", "storefront", value ? "open_to_public" : catalogPublic ? "public_catalog" : "private_preview", "approved", null, next);
  cached = null;
  return next;
}

function resetCache() { cached = null; }

module.exports = { access, settings, setPublic, resetCache, SETTING };
