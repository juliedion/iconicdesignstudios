"use strict";

// Launch readiness: one list of everything between today and opening the store, with each task's status worked
// out from live data where the Studio can see it (Shopify permissions, locations, shipping profile, inventory,
// local delivery, policies, product status) and from the owner's own check-offs where it can't. Read-only toward
// Shopify. Statuses: completed, pending, deferred (on purpose, for later) and blocked (waiting on something else).

const shopify = require("./shopify-admin");
const diagnostics = require("./shopify-diagnostics");
const locations = require("./fulfillment-locations");
const localDelivery = require("./local-delivery");
const storePolicies = require("./policies");

const MANUAL_SETTING = "launch_manual";
const STATUSES = ["completed", "pending", "deferred", "blocked"];
const DEV_DASHBOARD = "https://dev.shopify.com/dashboard";

function adminBase(store) {
  const handle = String(store || "").replace(/\.myshopify\.com$/i, "");
  return handle ? `https://admin.shopify.com/store/${handle}` : "https://admin.shopify.com";
}

function describeDelivery(config) {
  if (!config.enabled) return "Saved: local delivery is off.";
  if (config.mode === "zip") return `Saved: ${config.zips.length} ZIP code(s), $${config.zipFee} fee.`;
  return `Saved: ${localDelivery.describeZones(config).map((z) => `${z.label} $${z.fee} (min $${z.minOrder})`).join(", ")}.`;
}

const settled = async (promise) => { try { return { ok: true, value: await promise }; } catch (error) { return { ok: false, error: error.message }; } };

async function getManual(repo) {
  return { ...(await repo.getSetting(MANUAL_SETTING, {})) };
}

// The owner marks a manual task done (or not), or changes a deferred task's status.
async function setManual(repo, id, status, ids) {
  if (!ids.includes(id)) throw Object.assign(new Error("Unknown or automatic task."), { status: 400 });
  if (status !== null && !STATUSES.includes(status)) throw Object.assign(new Error("Unknown status."), { status: 400 });
  const manual = await getManual(repo);
  if (status === null) delete manual[id];
  else manual[id] = { status, at: new Date().toISOString() };
  await repo.setSetting(MANUAL_SETTING, manual);
  return manual;
}

async function readiness(env, fetchImpl, repo, { studioProducts = [] } = {}) {
  const [diag, config, ldStored, policies, manual] = await Promise.all([
    diagnostics.diagnostics(env, fetchImpl, repo).catch((error) => ({ connected: false, error: error.message, missing: [] })),
    locations.getConfig(repo),
    repo.getSetting(localDelivery.SETTING, null),
    settled(storePolicies.overview(env, fetchImpl, repo)),
    getManual(repo)
  ]);
  const admin = adminBase(diag.store || env.SHOPIFY_STORE_DOMAIN);
  const link = (path, label = "Open in Shopify") => ({ href: `${admin}${path}`, label, external: true });
  const studio = (path, label) => ({ href: path, label, external: false });
  const missing = diag.missing || [];
  const connected = Boolean(diag.connected);

  let productStatus = null;
  if (connected) {
    const counted = await settled(shopify.graphql(env, fetchImpl, `query {
      active: productsCount(query: "status:active") { count }
      draft: productsCount(query: "status:draft") { count }
    }`));
    if (counted.ok) productStatus = { active: counted.value.active?.count ?? 0, draft: counted.value.draft?.count ?? 0 };
  }

  let inventory = null;
  const yoycol = config.routes?.yoycol;
  if (connected && yoycol?.locationId && studioProducts.length && !missing.includes("read_inventory")) {
    const plan = await settled(locations.inventoryPlan(env, fetchImpl, repo, studioProducts));
    if (plan.ok) inventory = { changes: plan.value.changes, products: plan.value.rows.length, ready: plan.value.readyCount };
  }

  const tasks = [];
  // auto: computed from live data. manual: the owner checks it off. Both can carry a link.
  const add = (task) => tasks.push({ manual: false, ...task });
  const addManual = (task, fallback = "pending") => tasks.push({ ...task, manual: true, status: manual[task.id]?.status || fallback, updatedAt: manual[task.id]?.at || null });

  // ---- Shopify connection ----
  add({ id: "app-connection", group: "Shopify connection", title: "Studio connected to Shopify",
    status: connected ? "completed" : "blocked",
    detail: connected ? `${diag.storeName || "Store"} (${diag.store}) through ${diag.app || "the Studio app"}.` : (diag.error || "Not connected."),
    link: studio("/studio/settings", "Connection diagnostics") });
  add({ id: "app-permissions", group: "Shopify connection", title: "App permissions",
    status: !connected ? "blocked" : missing.length ? "pending" : "completed",
    detail: !connected ? "Waiting on the connection." : missing.length
      ? `Still missing (checked against what Shopify actually granted, so nothing already granted is requested again): ${missing.join(", ")}. Add them in one app version, release it, approve it on the store, then press Refresh connection in Settings.`
      : "Every permission the Studio uses is granted.",
    link: missing.length ? { href: DEV_DASHBOARD, label: "Open Dev Dashboard", external: true } : studio("/studio/settings", "Diagnostics") });

  // ---- Store details & branding ----
  const nameOk = diag.storeName === "Iconic Design Studios";
  add({ id: "store-name", group: "Store details & branding", title: "Store name is Iconic Design Studios",
    status: !connected ? "blocked" : nameOk ? "completed" : "pending",
    detail: !connected ? "Waiting on the connection." : nameOk ? "Shopify store name matches." : `Shopify shows "${diag.storeName || "unknown"}". Change it in Settings → General.`,
    link: link("/settings/general") });
  addManual({ id: "store-contact", group: "Store details & branding", title: "Store and sender email set to julie@iconicdesignstudios.com",
    detail: "Settings → General → Store contact details. Shopify asks for an address here; it's used for Shopify's records and some customer emails, so consider a PO box or mailbox service instead of your home.",
    link: link("/settings/general") });
  addManual({ id: "checkout-branding", group: "Store details & branding", title: "Checkout logo and colors",
    detail: "Settings → Checkout → Customize: upload the navy wordmark and set navy #1B3F66 and pink #E0097A. Logo files: /brand/iconic-design-studios-wordmark-navy.png and -white.png on the storefront.",
    link: link("/settings/checkout") });
  addManual({ id: "email-templates", group: "Store details & branding", title: "Customer email templates branded",
    detail: "Settings → Notifications → Customize email templates: add the logo and accent color. Templates stay Shopify's; no wording changes are needed.",
    link: link("/settings/notifications") });

  // ---- Policies ----
  if (!policies.ok) {
    add({ id: "policies", group: "Policies", title: "Store policies", status: "blocked", detail: policies.error, link: studio("/studio/settings", "Store policies") });
  } else {
    const o = policies.value;
    const noAccess = o.missingPermissions.length > 0;
    for (const policy of o.policies) {
      const status = policy.status === "sent" ? "completed" : noAccess && policy.status === "approved" ? "blocked" : "pending";
      add({ id: `policy-${policy.type.toLowerCase()}`, group: "Policies", title: policy.title, status,
        detail: policy.status === "sent" ? "Approved and live in Shopify (shown on the storefront and at checkout)."
          : policy.status === "approved" ? (noAccess ? `Approved. Sending needs ${o.missingPermissions.join(" and ")}.` : "Approved. Send it to Shopify from Settings → Store policies.")
            : "Draft: review, edit and approve it in Settings → Store policies.",
        link: studio("/studio/settings", "Review policy") });
    }
    addManual({ id: "privacy-additions", group: "Policies", title: "Privacy policy additions reviewed and added",
      detail: o.privacy.additions.status === "approved"
        ? "Approved in the Studio. Paste them at the end of the privacy policy in Shopify (Settings → Policies), then mark this done."
        : "Review and approve the proposed additions in Settings → Store policies first.",
      link: link("/settings/legal") }, o.privacy.additions.includedInShopify ? "completed" : "pending");
  }
  addManual({ id: "return-rules", group: "Policies", title: "Return rules match the refund policy",
    detail: "Settings → Policies → Return rules: 30-day window for in-stock items, customer pays return shipping, and mark personalized and made-to-order products final sale. There's no API for return rules.",
    link: link("/settings/legal") });

  // ---- Shipping & fulfillment ----
  add({ id: "yoycol-location", group: "Shipping & fulfillment", title: "Yoycol fulfillment location set",
    status: yoycol?.locationId ? "completed" : "pending",
    detail: yoycol?.locationId ? `Yoycol products use ${yoycol.locationName}.` : "Create the \"Yoycol — Print on Demand\" location in Shopify (Settings → Locations), then choose it in Shipping & fulfillment → Fulfillment locations.",
    link: yoycol?.locationId ? studio("/studio/fulfillment", "Fulfillment locations") : link("/settings/locations") });
  add({ id: "free-shipping-profile", group: "Shipping & fulfillment", title: "Free-shipping profile for print-on-demand products",
    status: yoycol?.profileId ? "completed" : yoycol?.locationId ? "pending" : "blocked",
    detail: yoycol?.profileId ? `Using "${yoycol.profileName}".` : yoycol?.locationId ? "Preview and approve it in Shipping & fulfillment." : "Waiting on the Yoycol location.",
    link: studio("/studio/fulfillment", "Shipping & fulfillment") });
  add({ id: "inventory-locations", group: "Shipping & fulfillment", title: "Products stocked at their provider's location",
    status: !yoycol?.locationId ? "blocked" : missing.includes("write_inventory") ? "blocked" : inventory ? (inventory.changes ? "pending" : "completed") : "pending",
    detail: !yoycol?.locationId ? "Waiting on the Yoycol location." : missing.includes("write_inventory") ? "Needs write_inventory."
      : inventory ? (inventory.changes ? `${inventory.changes} change(s) waiting for your approval across ${inventory.products} product(s).` : `All ${inventory.products} product(s) are at the right location.`)
        : "Open the inventory preview in Shipping & fulfillment.",
    link: studio("/studio/fulfillment", "Inventory preview") });
  add({ id: "local-delivery", group: "Shipping & fulfillment", title: "Local delivery zones recorded in the Studio",
    status: ldStored ? "completed" : "pending",
    detail: ldStored ? describeDelivery(localDelivery.normalize(ldStored)) : "Check the pre-filled zones and press Save in Shipping & fulfillment → Local delivery. (Shopify stays the source of truth.)",
    link: studio("/studio/fulfillment", "Local delivery") });
  addManual({ id: "in-house-rates", group: "Shipping & fulfillment", title: "In-house shipping rates set",
    detail: "Settings → Shipping and delivery → the in-house profile (Shop location): add the rates you want to charge. The Studio never changes rates.",
    link: link("/settings/shipping") });

  // ---- Payments & checkout ----
  addManual({ id: "payments", group: "Payments & checkout", title: "Shopify Payments approved",
    detail: "Under review by Shopify. The Studio doesn't touch payment settings. Mark this done once Shopify approves it.",
    link: link("/settings/payments") }, "blocked");
  addManual({ id: "checkout-settings", group: "Payments & checkout", title: "Checkout settings reviewed",
    detail: "Settings → Checkout: customer contact method, required fields (phone optional), tipping off, marketing opt-in as you prefer, and policy links shown (Shopify adds them automatically once policies exist).",
    link: link("/settings/checkout") });
  addManual({ id: "test-order", group: "Payments & checkout", title: "Test order placed and refunded",
    detail: "After payments are approved: place one test order with your approval, check emails, routing and the policy links, then refund it. Nothing is ordered automatically.",
    link: link("/orders") }, manual.payments?.status === "completed" ? "pending" : "blocked");

  // ---- Storefront ----
  add({ id: "storefront-policies", group: "Storefront", title: "Policy pages on the storefront",
    status: policies.ok && policies.value.policies.some((p) => p.status === "sent") ? "completed" : "pending",
    detail: "Footer links go to /policies/…, which show Shopify's live policy text. They fill in as policies are sent.",
    link: { href: "/policies", label: "View policies", external: true } });
  add({ id: "storefront-categories", group: "Storefront", title: "Shop categories include Home & Living", status: "completed",
    detail: "Pillows, throws, blankets and other home goods appear under Home & Living.", link: { href: "/collections/home-living", label: "View category", external: true } });
  add({ id: "products-published", group: "Storefront", title: "Products reviewed and published",
    status: productStatus ? (productStatus.active ? "completed" : "pending") : "pending",
    detail: productStatus ? `${productStatus.active} active, ${productStatus.draft} draft. The Studio never publishes: you publish each product yourself when it's ready.` : "Product counts unavailable.",
    link: link("/products?status=draft", "Drafts in Shopify") });

  // ---- Deferred on purpose ----
  addManual({ id: "business-registration", group: "Deferred", title: "Business registration (LLC or DBA)",
    detail: "Deferred. Not needed to use the Studio; policies work without it. When you register, add the legal name in Settings → Store policies.",
    link: null }, "deferred");
  addManual({ id: "ein", group: "Deferred", title: "EIN", detail: "Deferred.", link: null }, "deferred");
  addManual({ id: "sales-tax", group: "Deferred", title: "Sales tax registration and collection",
    detail: "Deferred. When ready, register with your state and turn on collection in Settings → Taxes and duties.",
    link: link("/settings/taxes") }, "deferred");
  addManual({ id: "extra-carriers", group: "Deferred", title: "Additional shipping carriers", detail: "Deferred.", link: link("/settings/shipping") }, "deferred");

  const counts = Object.fromEntries(STATUSES.map((s) => [s, tasks.filter((t) => t.status === s).length]));
  return { checkedAt: new Date().toISOString(), store: diag.store || null, admin, counts, tasks, manualIds: tasks.filter((t) => t.manual).map((t) => t.id) };
}

const MANUAL_IDS = ["store-contact", "checkout-branding", "email-templates", "privacy-additions", "return-rules", "in-house-rates", "payments", "checkout-settings", "test-order", "business-registration", "ein", "sales-tax", "extra-carriers"];

module.exports = { readiness, setManual, MANUAL_IDS, MANUAL_SETTING, STATUSES, adminBase };
