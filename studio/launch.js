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

// Launch blockers: these must be done (or confirmed not applicable) before opening, so they can't be deferred.
// Everything else is "after launch": useful, but the store can open without it.
const BLOCKER_IDS = [
  "app-connection", "store-contact",
  "policy-refund_policy", "policy-shipping_policy", "policy-terms_of_service", "policy-contact_information", "privacy-policy", "privacy-additions",
  "yoycol-location", "free-shipping-profile", "inventory-locations",
  "payments", "checkout-settings", "test-order", "business-registration", "sales-tax",
  "catalog-pricing", "catalog-collections", "catalog-drafts", "products-published"
];
// Launch catalog size is a merchandising goal, not a technical blocker: a minimum of 25 approved products, aiming
// for 50–100. Whatever is approved must still be priced, in a collection and synced as a draft (those are blockers).
const CATALOG_MINIMUM = 25;
const CATALOG_TARGET = [50, 100];
const MANUAL_IDS = ["store-contact", "checkout-branding", "email-templates", "privacy-additions", "return-rules", "in-house-rates", "payments", "checkout-settings", "test-order", "business-registration", "ein", "sales-tax", "extra-carriers"];
// Automatic tasks keep their live status, but any that isn't a blocker can be deferred (and undeferred).
const AUTO_IDS = ["privacy-policy", "catalog-products", "catalog-pricing", "catalog-collections", "catalog-drafts", "app-connection", "app-permissions", "store-name", "policies", "policy-refund_policy", "policy-shipping_policy", "policy-terms_of_service", "policy-contact_information",
  "yoycol-location", "free-shipping-profile", "inventory-locations", "local-delivery", "storefront-policies", "storefront-categories", "products-published"];

const fail = (message) => Object.assign(new Error(message), { status: 400 });

// The owner marks a manual task's status, or defers / undefers any task that isn't a launch blocker.
async function setManual(repo, id, status) {
  const isManual = MANUAL_IDS.includes(id);
  if (!isManual && !AUTO_IDS.includes(id)) throw fail("Unknown task.");
  if (status !== null && !STATUSES.includes(status)) throw fail("Unknown status.");
  if (status === "deferred" && BLOCKER_IDS.includes(id)) throw fail("This is a launch blocker, so it can't be deferred. Mark it done if it doesn't apply to you.");
  if (!isManual && status !== null && status !== "deferred") throw fail("This task updates automatically: it can only be deferred or undeferred.");
  const manual = await getManual(repo);
  if (status === null) delete manual[id];
  else manual[id] = { status, at: new Date().toISOString() };
  await repo.setSetting(MANUAL_SETTING, manual);
  return manual;
}

// Launch catalog counts from the Studio database (non-archived products). Read-only.
async function catalogCounts(db) {
  const [row] = await db.query(`SELECT
      count(*)::int AS built,
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM mockups m WHERE m.customized_product_id = cp.id))::int AS with_mockups,
      count(*) FILTER (WHERE cp.approval_status = 'pending')::int AS awaiting_approval,
      count(*) FILTER (WHERE cp.approval_status = 'pending' AND cp.quality_review->>'status' = 'fail')::int AS failed_review,
      count(*) FILTER (WHERE cp.approval_status = 'approved')::int AS approved,
      count(*) FILTER (WHERE cp.approval_status = 'approved' AND (cp.pricing->'prices' IS NULL OR cp.pricing->'prices' = '{}'::jsonb))::int AS unpriced,
      count(*) FILTER (WHERE cp.approval_status = 'approved' AND EXISTS (SELECT 1 FROM workflow_items wi WHERE wi.customized_id = cp.id AND wi.error LIKE 'Below minimum margin%'))::int AS below_margin,
      count(*) FILTER (WHERE cp.approval_status = 'approved' AND cp.collection_id IS NULL)::int AS no_collection,
      count(*) FILTER (WHERE cp.approval_status = 'approved' AND EXISTS (SELECT 1 FROM shopify_mappings sm WHERE sm.customized_product_id = cp.id AND sm.shopify_product_gid IS NOT NULL))::int AS synced,
      count(DISTINCT cp.collection_id) FILTER (WHERE cp.approval_status = 'approved')::int AS collections
    FROM customized_products cp WHERE cp.status <> 'archived'`, []);
  return row;
}

// Which policies the shop actually publishes, read through the Storefront API, so a policy that's live counts
// even when the Studio's Admin app can't read legal policies. Contact information isn't exposed there.
async function livePolicies(env, fetchImpl) {
  const domain = String(env.SHOPIFY_STORE_DOMAIN || "").trim().replace(/^https?:\/\//i, "").replace(/\/$/, "");
  const privateToken = String(env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN || "").trim();
  const publicToken = String(env.SHOPIFY_STOREFRONT_ACCESS_TOKEN || "").trim();
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(domain) || !(privateToken || publicToken)) return null;
  const version = /^\d{4}-\d{2}$/.test(String(env.SHOPIFY_API_VERSION || "")) ? env.SHOPIFY_API_VERSION : "2026-10";
  const response = await fetchImpl(`https://${domain}/api/${version}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [privateToken ? "Shopify-Storefront-Private-Token" : "X-Shopify-Storefront-Access-Token"]: privateToken || publicToken },
    body: JSON.stringify({ query: "query { shop { privacyPolicy { id } refundPolicy { id } shippingPolicy { id } termsOfService { id } } }" }),
    signal: AbortSignal.timeout(10000)
  });
  const shop = (await response.json())?.data?.shop;
  if (!shop) return null;
  return { PRIVACY_POLICY: Boolean(shop.privacyPolicy), REFUND_POLICY: Boolean(shop.refundPolicy), SHIPPING_POLICY: Boolean(shop.shippingPolicy), TERMS_OF_SERVICE: Boolean(shop.termsOfService) };
}

async function readiness(env, fetchImpl, repo, { studioProducts = [], catalog = null } = {}) {
  const [diag, config, ldStored, policies, manual, liveRead] = await Promise.all([
    diagnostics.diagnostics(env, fetchImpl, repo).catch((error) => ({ connected: false, error: error.message, missing: [] })),
    locations.getConfig(repo),
    repo.getSetting(localDelivery.SETTING, null),
    settled(storePolicies.overview(env, fetchImpl, repo)),
    getManual(repo),
    settled(livePolicies(env, fetchImpl))
  ]);
  const live = liveRead.ok && liveRead.value ? liveRead.value : {};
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
  const blocker = (id) => BLOCKER_IDS.includes(id);
  // A non-blocker you deferred shows as deferred until it's actually done.
  const add = (task) => {
    const deferred = !blocker(task.id) && manual[task.id]?.status === "deferred" && task.status !== "completed";
    tasks.push({ manual: false, blocker: blocker(task.id), deferrable: !blocker(task.id), ...task, status: deferred ? "deferred" : task.status, deferredByYou: deferred });
  };
  const addManual = (task, fallback = "pending") => {
    let status = manual[task.id]?.status || fallback;
    if (blocker(task.id) && status === "deferred") status = fallback === "deferred" ? "pending" : fallback;
    tasks.push({ ...task, manual: true, blocker: blocker(task.id), deferrable: !blocker(task.id), status, updatedAt: manual[task.id]?.at || null });
  };

  // ---- Launch catalog (counted from the Studio; nothing here writes to Shopify) ----
  const c = catalog;
  const none = "Catalog counts unavailable.";
  const products = studio("/studio/workflows", "Bulk Merchandise Builder");
  add({ id: "catalog-products", group: "Launch catalog", title: `Launch catalog: ${CATALOG_MINIMUM} products minimum, ${CATALOG_TARGET[0]}–${CATALOG_TARGET[1]} target`,
    status: !c ? "pending" : c.approved >= CATALOG_MINIMUM ? "completed" : "pending",
    detail: !c ? none : `${c.approved} approved of ${c.built} built${c.approved >= CATALOG_MINIMUM && c.approved < CATALOG_TARGET[0] ? ` (minimum reached; ${CATALOG_TARGET[0] - c.approved} more to the ${CATALOG_TARGET[0]}–${CATALOG_TARGET[1]} target)` : ""}. ${c.with_mockups} have mockups; ${c.awaiting_approval} await your review${c.failed_review ? ` (${c.failed_review} failed quality review)` : ""}. A merchandising goal, not a technical requirement: you decide when the catalog is ready.`,
    link: products });
  add({ id: "catalog-pricing", group: "Launch catalog", title: "Every approved product priced at or above your minimum margin",
    status: !c ? "pending" : c.approved && !c.unpriced && !c.below_margin ? "completed" : "pending",
    detail: !c ? none : !c.approved ? "Waiting on approved products." : c.unpriced || c.below_margin
      ? `${c.unpriced} without prices, ${c.below_margin} below your minimum margin. Use Price products / Re-price in the workflow, or the product's Pricing section.`
      : `All ${c.approved} approved products are priced above your minimum margin.`,
    link: products });
  add({ id: "catalog-collections", group: "Launch catalog", title: "Every approved product is in a collection",
    status: !c ? "pending" : c.approved && !c.no_collection ? "completed" : "pending",
    detail: !c ? none : !c.approved ? "Waiting on approved products." : c.no_collection
      ? `${c.no_collection} approved product(s) have no collection. Assign one in the product's details, then update its draft.`
      : `${c.approved} approved products across ${c.collections} collection(s). The Shopify collections are created with the drafts.`,
    link: studio("/studio/collections", "Collections") });
  add({ id: "catalog-drafts", group: "Launch catalog", title: "Approved products synced to Shopify as drafts",
    status: !c ? "pending" : c.approved && c.synced >= c.approved ? "completed" : "pending",
    detail: !c ? none : !c.approved ? "Waiting on approved products." : c.synced >= c.approved
      ? `All ${c.approved} approved products are hidden drafts in Shopify, ready for your review.`
      : `${c.approved - c.synced} approved product(s) aren't in Shopify yet. Use Create Shopify drafts in the workflow (drafts stay hidden).`,
    link: products });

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
      const isLive = policy.status === "sent" || (policy.status === "approved" && live[policy.type] === true);
      const status = isLive ? "completed" : noAccess && policy.status === "approved" ? "blocked" : "pending";
      add({ id: `policy-${policy.type.toLowerCase()}`, group: "Policies", title: policy.title, status,
        detail: isLive ? "Approved and live in Shopify (shown on the storefront and at checkout)."
          : policy.status === "approved" ? (noAccess ? `Approved. Sending needs ${o.missingPermissions.join(" and ")}.` : "Approved. Send it to Shopify from Settings → Store policies.")
            : "Draft: review, edit and approve it in Settings → Store policies.",
        link: studio("/studio/settings", "Review policy") });
    }
    add({ id: "privacy-policy", group: "Policies", title: "Privacy policy in Shopify",
      status: o.privacy.exists || live.PRIVACY_POLICY ? "completed" : "pending",
      detail: o.privacy.exists || live.PRIVACY_POLICY ? "Shopify's privacy policy is in place (Shopify manages its text)." : "Create it in Shopify → Settings → Policies (Shopify's automated privacy policy). It's legally required before you collect customer data.",
      link: link("/settings/legal") });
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
    detail: "Only needed if you launch with in-house products. Settings → Shipping and delivery → the in-house profile (Shop location): add the rates you want to charge. The Studio never changes rates.",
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
    status: (policies.ok && policies.value.policies.some((p) => p.status === "sent")) || Object.values(live).some(Boolean) ? "completed" : "pending",
    detail: "Footer links go to /policies/…, which show Shopify's live policy text. They fill in as policies are sent.",
    link: { href: "/policies", label: "View policies", external: true } });
  add({ id: "storefront-categories", group: "Storefront", title: "Shop categories include Home & Living", status: "completed",
    detail: "Pillows, throws, blankets and other home goods appear under Home & Living.", link: { href: "/collections/home-living", label: "View category", external: true } });
  add({ id: "products-published", group: "Storefront", title: "Products reviewed and published",
    status: productStatus ? (productStatus.active ? "completed" : "pending") : "pending",
    detail: productStatus ? `${productStatus.active} active, ${productStatus.draft} draft. The Studio never publishes: when you approve the launch, select the reviewed drafts in Shopify → Products, set them Active, and make sure they and their collections are on the sales channel the storefront uses.` : "Product counts unavailable.",
    link: link("/products?status=draft", "Drafts in Shopify") });

  // ---- Registrations & tax (general guidance, not legal or tax advice) ----
  addManual({ id: "business-registration", group: "Registrations & tax", title: "Business name registration (assumed name / DBA), if it applies",
    detail: "In New York, someone selling under a name other than their own legal name generally files an assumed name certificate (DBA) with their county clerk. An LLC is optional and not needed for the Studio. If this doesn't apply to you, mark it done. Confirm with your county clerk or an accountant.",
    link: null });
  addManual({ id: "sales-tax", group: "Registrations & tax", title: "Sales tax registration (Certificate of Authority)",
    detail: "New York generally requires a Certificate of Authority before you make taxable sales (the state asks for the application at least 20 days before you start). Then turn on tax collection in Shopify → Settings → Taxes and duties. Confirm with the NYS Department of Taxation or an accountant.",
    link: link("/settings/taxes") });
  addManual({ id: "ein", group: "Later", title: "EIN",
    detail: "Optional for a sole proprietor without employees. Needed later if you hire, form a multi-member LLC, or your bank asks for one.", link: null }, "deferred");
  addManual({ id: "extra-carriers", group: "Later", title: "Additional shipping carriers", detail: "Deferred.", link: link("/settings/shipping") }, "deferred");

  const counts = Object.fromEntries(STATUSES.map((s) => [s, tasks.filter((t) => t.status === s).length]));
  const blockersLeft = tasks.filter((t) => t.blocker && t.status !== "completed").map((t) => ({ id: t.id, title: t.title, status: t.status }));
  return { checkedAt: new Date().toISOString(), store: diag.store || null, admin, counts, blockersLeft, tasks };
}


module.exports = { catalogCounts, CATALOG_MINIMUM, CATALOG_TARGET, readiness, setManual, MANUAL_IDS, AUTO_IDS, BLOCKER_IDS, MANUAL_SETTING, STATUSES, adminBase };
