"use strict";

// Personalization production checks (Studio → Settings → Production checks). Owner-run, each confirmed.
// Every step is labeled:
//   [Simulated]          built-in sample data, nothing is read from or written to Shopify or your database
//   [Studio data]        reads your Studio database only
//   [Live, read-only]    reads from Shopify or storage, changes nothing
//   [Live]               writes a temporary test item (storage file or Shopify draft order) and deletes it again
// Nothing here publishes, orders, buys, emails customers or changes prices.

const crypto = require("node:crypto");
const P = require("./personalization");
const CF = require("./customer-files");
const S = require("./personalization-service");
const storage = require("./storage");
const shopify = require("./shopify-admin");
const { redact } = require("./redact");

const TEST_DRAFT_TAG = "iconic-studio-selftest";
const TEST_DRAFT_TITLE = "Iconic Studio test: quote check (deleted automatically)";

async function step(steps, name, fn, { warnOnly = false } = {}) {
  const started = Date.now();
  try {
    const detail = await fn();
    steps.push({ name, ok: true, ms: Date.now() - started, detail: detail || "" });
    return true;
  } catch (error) {
    const detail = redact(`${error?.status ? `HTTP ${error.status} · ` : ""}${error?.message || error}`);
    steps.push({ name, ok: warnOnly, warning: warnOnly || undefined, ms: Date.now() - started, detail });
    return false;
  }
}
const finish = (steps, extra = {}) => {
  const failed = steps.find((s) => !s.ok);
  return { ok: !failed, failedStep: failed?.name || null, error: failed?.detail || null, ...extra, steps };
};
const scopeError = (error, scope) => (/access denied|scope|not approved|ACCESS_DENIED|unauthorized/i.test(String(error?.message)) ? new Error(`Shopify refused: the app doesn't have ${scope} yet.`) : error);

// ---------- 1. pricing ----------
async function pricingCheck({ env, fetchImpl, db, repo }) {
  const steps = [];
  await step(steps, "[Simulated] Server pricing rules", async () => {
    const t = P.cleanTemplate({ ...P.STARTERS.sports, pricing: { rules: [{ id: "text", kind: "text", amount: 8 }], tiers: [{ minQty: 20, percentOff: 25 }], proof: "optional" } });
    const v = P.validateSubmission(t, { name: "smith", number: "7" }, { method: "dtf", rightsConfirmed: true });
    const one = P.computeCharges(t, v.values, { method: "dtf", quantity: 1 }).perItem;
    const team = P.computeCharges(t, v.values, { method: "dtf", quantity: 25 }).perItem;
    const plan = P.planLevels(t, { baseOptions: [{ name: "Color" }, { name: "Size" }], baseVariantCount: 10, methods: ["dtf"] });
    if (one !== 8 || team !== 6 || plan.levels.map((l) => l.amount).join() !== "0,6,8" || !plan.ok) throw new Error(`unexpected: ${one}/${team}/${plan.levels.map((l) => l.amount)}`);
    return "1 item = +$8.00, 25 items = +$6.00 each, price levels Standard/+6/+8, Shopify limits respected";
  });
  const products = await db.query("SELECT customized_product_id, levels FROM personalization_products WHERE enabled = true");
  const live = [];
  await step(steps, "[Studio data] Enabled products: plans and variant mappings", async () => {
    if (!products.length) return "No products have personalization enabled yet (nothing to compare).";
    const problems = [];
    for (const pp of products) {
      const c = await repo.getCustomized(pp.customized_product_id);
      const ctx = await S.productPlan(db, repo, c);
      const label = c?.name || pp.customized_product_id;
      if (!ctx.plan?.ok) { problems.push(`${label}: ${ctx.plan?.problems?.[0] || "no ready template"}`); continue; }
      const saved = (pp.levels || []).map((l) => `${l.code}:${l.amount}`).join();
      const planned = ctx.plan.levels.map((l) => `${l.code}:${l.amount}`).join();
      if (saved !== planned) problems.push(`${label}: saved price levels differ from the template (open Products and save again)`);
      const map = await S.variantMap(db, c.id);
      if (!map.entries.length) { problems.push(`${label}: no Shopify draft yet`); continue; }
      const codes = ctx.plan.levels.length ? ctx.plan.levels.map((l) => l.code) : ["P0"];
      const missing = map.entries.filter((e) => codes.some((code) => !e.levels[code])).length;
      if (missing) problems.push(`${label}: ${missing} variant(s) missing price-level variants (update the Shopify draft)`);
      else live.push({ label, productGid: map.productGid, levels: ctx.plan.levels, map });
    }
    if (problems.length) throw new Error(problems.join(" · "));
    return `${products.length} product(s): plans OK and every variant has its price levels`;
  });
  await step(steps, "[Live, read-only] Shopify prices match base + personalization charge", async () => {
    if (!live.length) return "Nothing to compare yet (no enabled product with a Shopify draft).";
    if (!shopify.adminConfig(env).configured) throw new Error("Shopify Admin access isn't set up.");
    const out = [];
    for (const item of live.slice(0, 5)) {
      const data = await shopify.graphql(env, fetchImpl, `query($id: ID!) { product(id: $id) { status variants(first: 250) { nodes { id price inventoryItem { tracked } } } } }`, { id: item.productGid });
      const nodes = new Map((data.product?.variants?.nodes || []).map((v) => [v.id, v]));
      const wrong = [];
      for (const e of item.map.entries) {
        const base = nodes.get(e.levels.P0);
        if (!base) { wrong.push("Standard variant missing in Shopify"); continue; }
        for (const level of item.levels) {
          const v = nodes.get(e.levels[level.code]);
          if (!v) { wrong.push(`${level.label} variant missing`); continue; }
          if (Math.abs(Number(v.price) - (Number(base.price) + level.amount)) > 0.005) wrong.push(`${level.label}: $${v.price} instead of $${(Number(base.price) + level.amount).toFixed(2)}`);
          if (v.inventoryItem?.tracked) wrong.push(`${level.label}: stock is tracked on a price-level variant`);
        }
      }
      if (wrong.length) throw new Error(`${item.label} (${data.product?.status}): ${[...new Set(wrong)].slice(0, 4).join("; ")}`);
      out.push(`${item.label} (${data.product?.status?.toLowerCase()})`);
    }
    return `Prices correct and no separate stock counts: ${out.join(", ")}`;
  });
  return finish(steps);
}

// ---------- 2. encrypted file storage ----------
async function fileStorageCheck({ env, fetchImpl }) {
  const steps = [];
  const mode = storage.storageMode(env);
  const plain = crypto.randomBytes(2048);
  const fileKey = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const sealed = CF.encryptWith(fileKey, iv, plain);
  let saved = null;
  const id = crypto.randomUUID();
  await step(steps, "[Live, read-only] CUSTOMER_FILES_KEY", async () => {
    const status = CF.keyStatus(env);
    if (status === "missing") throw new Error("Not set: customer uploads stay off until it's added in Vercel (see the setup steps).");
    if (status === "invalid") throw new Error("Set, but it isn't 32 bytes of base64. Generate one with: openssl rand -base64 32");
    const wrapped = CF.wrapKey(env, fileKey, id);
    if (!CF.unwrapKey(env, wrapped, id).equals(fileKey)) throw new Error("key wrap round trip failed");
    return `${status === "configured" ? "configured" : "development key (local only)"} · key wrap and unwrap OK · the key itself is never shown`;
  });
  if (!steps.at(-1).ok) return finish(steps);
  await step(steps, "[Live] Upload encrypted test file to private storage", async () => {
    if (mode === "blob") {
      const result = await storage.blobSdk().put(`customer/studio/selftest-${id}.bin`, sealed, { access: "private", contentType: "application/octet-stream", addRandomSuffix: true, ...storage.blobOptions(env) });
      saved = { storage: "blob", url: result.url };
      if (!storage.isPrivateBlobUrl(result.url)) throw new Error("the store returned a public address");
      return `${sealed.length} encrypted bytes → private store (customer/studio/…)`;
    }
    if (mode === "local") { const r = S.saveLocalCiphertext(env, "studio", sealed); saved = { storage: "local", storage_key: r.key }; return "local disk (development)"; }
    throw new Error("File storage isn't connected.");
  });
  if (saved) {
    await step(steps, "[Live] Not readable without a signed link", async () => {
      if (saved.storage !== "blob") return "local disk: files are only served to the signed-in Studio";
      const res = await fetchImpl(saved.url, { cache: "no-store", signal: AbortSignal.timeout(15000) });
      if (res.ok) throw new Error(`the plain address returned HTTP ${res.status}: files would be readable by anyone with the link`);
      return `plain address refused (HTTP ${res.status})`;
    });
    await step(steps, "[Live] Read back and decrypt", async () => {
      const body = saved.storage === "blob"
        ? Buffer.from(await (await fetchImpl(await storage.signedReadUrl(env, saved.url, { ttlMs: 60000 }), { cache: "no-store", signal: AbortSignal.timeout(15000) })).arrayBuffer())
        : require("node:fs").readFileSync(S.localPath(env, saved.storage_key));
      if (body.includes(plain.subarray(0, 32))) throw new Error("stored bytes contain unencrypted content");
      if (!CF.decryptWith(fileKey, iv, body).equals(plain)) throw new Error("decrypted content differs");
      return "stored bytes are ciphertext only; decrypted content matches";
    });
    await step(steps, "[Live] Delete and confirm gone", async () => {
      await S.removeCiphertext(env, saved);
      if (saved.storage === "blob") {
        const still = await storage.blobSdk().head(saved.url, storage.blobOptions(env)).then(() => true, () => false);
        if (still) throw new Error("the store still lists the test file");
      }
      return "deleted";
    });
  }
  fileKey.fill(0);
  return finish(steps, { mode });
}

// ---------- 3. production files (rendered in the Studio browser, verified here) ----------
async function productionFilesCheck({ body }) {
  const steps = [];
  const area = { widthIn: Number(body?.widthIn) || 2, heightIn: Number(body?.heightIn) || 2 };
  const dpi = Number(body?.dpi) || 300;
  const png = Buffer.from(String(body?.png || ""), "base64");
  const pdf = Buffer.from(String(body?.pdf || ""), "base64");
  if (png.length > 8 * 1024 * 1024 || pdf.length > 8 * 1024 * 1024) throw Object.assign(new Error("Sample too large."), { status: 413 });
  await step(steps, "[Live, this browser] PNG at print size with DPI", async () => {
    const info = CF.inspect(png, { allowed: ["png"], area, minDpi: dpi });
    const want = Math.round(area.widthIn * dpi);
    if (info.width !== want) throw new Error(`${info.width} px wide; expected ${want}`);
    if (info.dpi !== dpi) throw new Error(`DPI tag is ${info.dpi ?? "missing"}; expected ${dpi}`);
    if (!info.hasAlpha) throw new Error("no transparency");
    return `${info.width}×${info.height} px · ${info.dpi} DPI · transparent background`;
  });
  await step(steps, "[Live, this browser] PDF at real size, print-ready", async () => {
    const info = CF.inspect(pdf, { allowed: ["pdf"], area, minDpi: dpi });
    const r = CF.pdfProduction(pdf, { area, minDpi: dpi });
    if (Math.abs(info.pageInches.w - area.widthIn) > 0.01 || Math.abs(info.pageInches.h - area.heightIn) > 0.01) throw new Error(`page is ${info.pageInches.w}×${info.pageInches.h} in`);
    if (!r.suitable) throw new Error(r.errors.join(" "));
    return `${info.pageInches.w}×${info.pageInches.h} in · 1 page · passes the print-readiness check`;
  });
  await step(steps, "[Simulated] Unsuitable customer PDFs are refused", async () => {
    const base = "%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /MediaBox [0 0 144 144] /Resources << /Font << /F1 5 0 R >> >> >> endobj\n5 0 obj << /Type /Font /Subtype /TrueType /BaseFont /Arial >> endobj\n";
    const fonts = CF.pdfProduction(Buffer.from(`${base}%%EOF`), { area });
    const lowRes = CF.pdfProduction(Buffer.from(`${base.replace(/\/Resources[^\n]*>> >> /, "")}6 0 obj << /Type /XObject /Subtype /Image /Width 120 /Height 120 >> endobj\n%%EOF`), { area, minDpi: 150 });
    if (fonts.suitable || lowRes.suitable) throw new Error("an unsuitable PDF was accepted");
    return "non-embedded fonts and low-resolution images are refused";
  });
  return finish(steps);
}

// ---------- 4. order validation ----------
// A stand-in database for the simulated check: the real checking code runs against sample orders and
// personalizations held in memory, and nothing is written (dry run).
function sampleStore() {
  const V = (n) => `gid://shopify/ProductVariant/9900${n}`;
  const template = { id: "00000000-0000-4000-8000-000000000001", name: "Sample", status: "ready", version: 1, fields: [{ id: "name", type: "custom_text", label: "Name", required: true }], areas: [], pricing: { rules: [], tiers: [], proof: "off" }, settings: {} };
  const ps = {
    "IDS-P-SAMPLEOK01": { id: "s1", ref: "IDS-P-SAMPLEOK01", status: "pending", expected_variant_gid: V(2), quantity: 1, pricing: {} },
    "IDS-P-SAMPLEOK02": { id: "s2", ref: "IDS-P-SAMPLEOK02", status: "pending", expected_variant_gid: V(2), quantity: 1, pricing: {} },
    "IDS-P-SAMPLEUSED": { id: "s3", ref: "IDS-P-SAMPLEUSED", status: "received", expected_variant_gid: V(2), quantity: 1, pricing: {}, order_gid: "gid://shopify/Order/1", order_name: "#S-1" },
    "IDS-P-SAMPLEBULK": { id: "s4", ref: "IDS-P-SAMPLEBULK", status: "pending", expected_variant_gid: V(3), quantity: 1, pricing: { tier: { minQty: 20, percentOff: 25 } }, bulk_id: "b1" }
  };
  const db = {
    async query(sql, params = []) {
      if (/FROM shopify_mappings/.test(sql)) return [{ shopify_variant_gid: V(1), customized_product_id: "c1", personalization_level: "P0" }, { shopify_variant_gid: V(2), customized_product_id: "c1", personalization_level: "P1" }, { shopify_variant_gid: V(3), customized_product_id: "c1", personalization_level: "P2" }];
      if (/FROM personalizations WHERE ref/.test(sql)) return ps[params[0]] ? [ps[params[0]]] : [];
      if (/FROM personalization_products/.test(sql)) return [{ enabled: true, template_id: template.id }];
      if (/FROM personalization_templates/.test(sql)) return [template];
      return [];
    }
  };
  const repo = { getSetting: async () => null, getCustomized: async () => ({ id: "c1", supplier_product_id: 1 }) };
  const line = (n, variant, ref, extra = []) => ({ id: `gid://shopify/LineItem/S${n}`, quantity: 1, variant: { id: V(variant) }, customAttributes: [...(ref ? [{ key: "_Personalization ID", value: ref }] : []), ...extra] });
  const orders = [
    { id: "gid://shopify/Order/S-OK", name: "#S-OK", lineItems: { nodes: [line(1, 2, "IDS-P-SAMPLEOK01")] } },
    { id: "gid://shopify/Order/S-PRICE", name: "#S-PRICE", lineItems: { nodes: [line(2, 1, "IDS-P-SAMPLEOK02")] } },
    { id: "gid://shopify/Order/S-NOREF", name: "#S-NOREF", lineItems: { nodes: [line(3, 2, null)] } },
    { id: "gid://shopify/Order/S-REQ", name: "#S-REQ", lineItems: { nodes: [line(4, 1, null)] } },
    { id: "gid://shopify/Order/S-UNKNOWN", name: "#S-UNKNOWN", lineItems: { nodes: [line(5, 2, "IDS-P-NOTREAL000")] } },
    { id: "gid://shopify/Order/S-REUSED", name: "#S-REUSED", lineItems: { nodes: [line(6, 2, "IDS-P-SAMPLEUSED")] } },
    { id: "gid://shopify/Order/S-BULK", name: "#S-BULK", lineItems: { nodes: [line(7, 3, "IDS-P-SAMPLEBULK", [{ key: "_Bulk ID", value: "b1" }])] } }
  ];
  return { db, repo, orders };
}
async function ordersCheck({ env, fetchImpl }) {
  const steps = [];
  await step(steps, "[Simulated] Order check holds every problem (dry run, sample data)", async () => {
    const { db, repo, orders } = sampleStore();
    const r = await S.checkOrders({ db, repo, orders, dryRun: true });
    const by = Object.fromEntries(r.planned.map((x) => [x.order, x.action]));
    const expect = { "#S-OK": "receive", "#S-PRICE": "hold", "#S-NOREF": "hold", "#S-REQ": "hold", "#S-UNKNOWN": "hold", "#S-REUSED": "hold", "#S-BULK": "hold" };
    const wrong = Object.entries(expect).filter(([k, v]) => by[k] !== v).map(([k, v]) => `${k}: expected ${v}, got ${by[k] || "nothing"}`);
    if (wrong.length) throw new Error(wrong.join("; "));
    return "correct order accepted; wrong price, missing/unknown/reused reference, missing required personalization and a partial team order are all held (blocked from production)";
  });
  await step(steps, "[Live, read-only] Shopify order access (read_orders)", async () => {
    if (!shopify.adminConfig(env).configured) throw new Error("Shopify Admin access isn't set up.");
    const data = await shopify.graphql(env, fetchImpl, S.ORDERS_QUERY, { q: "created_at:>=2000-01-01", after: null }).catch((e) => { throw scopeError(e, "read_orders"); });
    return `granted · ${data.orders.nodes.length} recent order(s) readable (order lines only; no customer names or emails are requested)`;
  });
  return finish(steps);
}

// ---------- 5. quote draft orders ----------
async function draftOrderCheck({ env, fetchImpl, live }) {
  const steps = [];
  const quote = { ref: "IDS-Q-SELFTEST00", kind: "team", quote: { note: "Production check", lines: [{ title: "Team hoodie", quantity: 25, unitPrice: 38.5 }, { title: "", quantity: 1, unitPrice: 5 }] } };
  await step(steps, "[Simulated] Draft order contents for a quote", async () => {
    const input = S.draftOrderInput(quote);
    const text = JSON.stringify(input);
    if (input.lineItems.length !== 1) throw new Error("invalid quote lines weren't dropped");
    if (input.lineItems[0].originalUnitPriceWithCurrency.amount !== "38.50") throw new Error("price formatting");
    if (/email|customerId|purchasingEntity|invoice/i.test(text)) throw new Error("the draft would include customer contact or invoice details");
    return "your unit prices, tagged with the quote reference; no customer, no email, no invoice";
  });
  if (!live) {
    steps.push({ name: "[Live] Create and delete a test draft order", ok: true, warning: true, detail: "Not run. Use “Test quote draft order in Shopify” to run it." });
    return finish(steps);
  }
  let id = null;
  await step(steps, "[Live] Create a test draft order", async () => {
    if (!shopify.adminConfig(env).configured) throw new Error("Shopify Admin access isn't set up.");
    const data = await shopify.graphql(env, fetchImpl, `mutation($input: DraftOrderInput!) { draftOrderCreate(input: $input) { draftOrder { id name status totalPriceSet { shopMoney { amount } } } userErrors { field message } } }`,
      { input: { note: "Iconic Studio production check. Deleted automatically.", tags: [TEST_DRAFT_TAG], lineItems: [{ title: TEST_DRAFT_TITLE, quantity: 1, originalUnitPriceWithCurrency: { amount: "1.00", currencyCode: "USD" }, requiresShipping: false, taxable: false }] } })
      .catch((e) => { throw scopeError(e, "write_draft_orders"); });
    if (data.draftOrderCreate.userErrors?.length) throw new Error(data.draftOrderCreate.userErrors[0].message);
    id = data.draftOrderCreate.draftOrder.id;
    return `${data.draftOrderCreate.draftOrder.name} created (draft, $1.00 test line, no customer, never invoiced)`;
  });
  if (id) {
    await step(steps, "[Live] Delete the test draft order", async () => {
      const data = await shopify.graphql(env, fetchImpl, `mutation($input: DraftOrderDeleteInput!) { draftOrderDelete(input: $input) { deletedId userErrors { message } } }`, { input: { id } });
      if (data.draftOrderDelete.userErrors?.length) throw new Error(data.draftOrderDelete.userErrors[0].message);
      return "deleted";
    });
    await step(steps, "[Live, read-only] Confirm it's gone", async () => {
      const data = await shopify.graphql(env, fetchImpl, `query($id: ID!) { draftOrder(id: $id) { id } }`, { id });
      if (data.draftOrder) throw new Error("Shopify still lists the test draft order: delete it in Shopify → Orders → Drafts");
      return "Shopify no longer lists it";
    });
  }
  return finish(steps);
}

async function handlePersonalizationChecks({ route, env, fetchImpl, db, repo, body }) {
  if (route === "/checks/personalization/pricing") return pricingCheck({ env, fetchImpl, db, repo });
  if (route === "/checks/personalization/files") return fileStorageCheck({ env, fetchImpl });
  if (route === "/checks/personalization/production-files") return productionFilesCheck({ body });
  if (route === "/checks/personalization/orders") return ordersCheck({ env, fetchImpl });
  if (route === "/checks/personalization/draft-order") return draftOrderCheck({ env, fetchImpl, live: false });
  if (route === "/checks/personalization/draft-order/live") return draftOrderCheck({ env, fetchImpl, live: true });
  return null;
}

module.exports = { handlePersonalizationChecks, pricingCheck, fileStorageCheck, productionFilesCheck, ordersCheck, draftOrderCheck, sampleStore };
