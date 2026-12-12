"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { sanitizeConcept, parseConceptJson, trademarkHits } = require("./studio/concepts");
const { compatible } = require("./studio/workflow");
const { createServer } = require("./server");
const auth = require("./studio/auth");
const yoycol = require("./studio/yoycol");
const { getDatabase, closeAll } = require("./studio/db");
const { createRepo } = require("./studio/repo");

test.after(() => closeAll());

test("concepts are constrained to renderable specs and screened for trademarks and disallowed styles", () => {
  const ok = sanitizeConcept({ name: "Coastal Club", kind: "typography", palette: ["#1b3f66", "#e0097a"], bestFor: ["bags", "spaceships"], trademarkRisk: "low",
    typography: { layout: "badge", title: "Coastal Club", ringTop: "MADE BY THE SEA", titleFont: "Comic Sans", subFont: "Montserrat", color: "red" } }, 0);
  assert.equal(ok.concept.spec.titleFont, "Playfair Display");
  assert.equal(ok.concept.spec.color, "#1B3F66");
  assert.deepEqual(ok.concept.bestFor, ["bags"]);
  assert.equal(ok.concept.key, "1-coastal-club");

  const pattern = sanitizeConcept({ name: "Pin", kind: "pattern", pattern: { patternType: "pinstripe", params: { background: "#112233", line: "#FFFFFF", spacing: 9999, direction: "diagonal", evil: "<script>" } } }, 1);
  assert.deepEqual(pattern.concept.spec, { patternType: "pinstripe", params: { background: "#112233", line: "#FFFFFF", spacing: 160, direction: "diagonal" } });

  assert.match(sanitizeConcept({ name: "Eras Tour Mom", kind: "typography", typography: { title: "Eras Tour Mom" } }, 2).rejected, /trademark/i);
  assert.match(sanitizeConcept({ name: "Lake Life", kind: "typography", typography: { title: "Lake", titleFont: "Brush Script" } }, 3).rejected || "", /^$/);
  assert.match(sanitizeConcept({ name: "x", kind: "typography", typography: { title: "Hi", subtitle: "brush script swash" } }, 4).rejected, /disallowed style/);
  assert.match(sanitizeConcept({ name: "x", kind: "photo" }, 5).rejected, /Unsupported/);
  assert.match(sanitizeConcept({ name: "x", kind: "typography", trademarkRisk: "high", typography: { title: "Hi" } }, 6).rejected, /high trademark/);
  assert.equal(trademarkHits({ a: "Golden Retriever Mom" }), null);
  assert.equal(parseConceptJson('Here you go:\n```json\n[{"name":"A"}]\n```').length, 1);
  assert.equal(parseConceptJson("no json here").length, 0);
});

test("product compatibility follows concept bestFor and print areas", () => {
  const bag = { category_group: "Accessories", subcategory: "Bags & totes", print_areas: [{}] };
  const shirt = { category_group: "Apparel", subcategory: "T-shirts", print_areas: [{}] };
  assert.equal(compatible({ kind: "typography", bestFor: ["bags"] }, bag), true);
  assert.equal(compatible({ kind: "typography", bestFor: ["bags"] }, shirt), false);
  assert.equal(compatible({ kind: "pattern", bestFor: [] }, { ...shirt, print_areas: [], all_over_print: false }), false);
});

test("workflow: paid steps need confirmation; plan is duplicate-safe; items progress, price and get approved", async (context) => {
  const calls = [];
  const conceptJson = JSON.stringify([
    { name: "Lake Days Club", kind: "typography", palette: ["#1B3F66", "#E0097A"], bestFor: [], trademarkRisk: "low", typography: { layout: "editorial", title: "Lake Days", subtitle: "SOCIAL CLUB", titleFont: "Playfair Display", subFont: "Raleway" } },
    { name: "Dockside Stripe", kind: "pattern", palette: ["#1B3F66"], bestFor: [], trademarkRisk: "low", pattern: { patternType: "stripes", params: { colorA: "#1B3F66", colorB: "#FBF8F3" } } },
    { name: "Swiftie Lake", kind: "typography", trademarkRisk: "low", typography: { title: "Swiftie Lake" } }
  ]);
  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(url);
    calls.push(`${init.method || "GET"} ${parsed.host}${parsed.pathname}`);
    if (parsed.host === "api.perplexity.ai") {
      const prompt = JSON.parse(init.body).input[0].content;
      const text = /design concepts/.test(prompt) ? "```json\n" + conceptJson + "\n```" : "VERIFIED: lake life is trending.[1]";
      return Response.json({ output: [{ type: "search_results", results: [{ id: 1, url: "https://src.example", title: "Src" }] }, { type: "message", content: [{ type: "output_text", text }] }], usage: { cost: { total_cost: 0.004 } } });
    }
    if (parsed.host === "www.yoycol.com") {
      const route = parsed.pathname.replace(yoycol.API_PREFIX, "");
      const ok = (data) => Response.json({ code: "100000", data });
      if (route === "/shipping/sku_quotes") return ok([{ regionCode: "US", primaryRegion: true, levels: [{ levelName: "Standard Shipping", firstPrice: 6.5, additionalPrice: 3 }] }]);
      return Response.json({ code: "320001", msg: "not found" });
    }
    throw new Error(`Unexpected fetch ${url}`);
  };
  const env = {
    STUDIO_PASSWORD_HASH: auth.hashPassword("pw-123456789012"), STUDIO_SESSION_SECRET: crypto.randomBytes(32).toString("base64url"),
    YOYCOL_ACCESS_KEY: "a", YOYCOL_SECRET_KEY: "b", PERPLEXITY_API_KEY: "pplx-test",
    STUDIO_DB_MEMORY: "1", STUDIO_DB_INSTANCE: crypto.randomUUID(), STUDIO_FILES_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "studio-w-"))
  };
  const repo = createRepo(await getDatabase(env));
  const products = [];
  for (const [id, name, group, sub] of [[1, "Tote Bag", "Accessories", "Bags & totes"], [2, "Throw Pillow", "Home & living", "Pillows & cushions"], [3, "Classic Tee", "Apparel", "T-shirts"]]) {
    const p = await repo.upsertSupplierProduct("yoycol", { id, spuCode: `S${id}`, name, group, subcategory: sub, allOverPrint: true, placements: [{ placement: "Front", printAreaWidth: 1000, printAreaHeight: 1000 }] });
    await repo.upsertVariants(p.id, [{ id: id * 10, skuCode: `SKU-${id}`, color: "White", size: "U", price: 9, currency: "USD" }]);
    products.push(p);
  }
  const server = createServer({ env, fetchImpl });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${origin}/api/studio/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: "pw-123456789012" }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async (p, method = "GET", body) => {
    const r = await fetch(`${origin}/api/studio${p}`, { method, headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, ...(await r.json()) };
  };

  const categories = await call("/workflow/categories");
  assert.equal(Object.keys(categories.categories).length, 16);
  const { run } = await call("/workflows", "POST", { topic: "Lake life", category: "Outdoor & Adventure › Lake life", supplierProductIds: products.map((p) => p.id), mix: { typography: 2, pattern: 1, monogram: 0 } });
  assert.ok(run.collection_id);

  assert.equal((await call(`/workflows/${run.id}/research`, "POST", {})).status, 400);
  assert.equal(calls.filter((c) => c.includes("perplexity")).length, 0);
  const research = await call(`/workflows/${run.id}/research`, "POST", { confirm: true });
  assert.equal(research.report.sources[0].url, "https://src.example");
  const concepts = await call(`/workflows/${run.id}/concepts`, "POST", { confirm: true });
  assert.equal(concepts.run.concepts.length, 2);
  assert.match(concepts.rejected[0].reason, /trademark/i);

  const plan = await call(`/workflows/${run.id}/plan`, "POST", {});
  assert.equal(plan.created, 3);
  const replan = await call(`/workflows/${run.id}/plan`, "POST", {});
  assert.equal(replan.created, 0);
  assert.equal(replan.items.length, 3);

  // Simulate the browser runner for the tote: design + customized product + print files.
  const item = replan.items.find((i) => i.product_name === "Tote Bag");
  const design = await repo.createDesign({ name: "Lake Days Club", kind: "typography", spec: {} });
  const customized = await repo.createCustomized({ name: "Lake Days Tote", supplierProductId: products[0].id, designId: design.id });
  assert.equal((await call(`/workflows/${run.id}/items/${item.id}`, "PUT", { stage: "approved" })).status, 400);
  await call(`/workflows/${run.id}/items/${item.id}`, "PUT", { stage: "mockups", designId: design.id, customizedId: customized.id });

  const priced = await call(`/workflows/${run.id}/items/${item.id}/price`, "POST", {});
  assert.equal(priced.status, 200);
  assert.ok(priced.pricing.rows[0].price > 0);
  // Pricing runs the quality review; with no artwork placed it fails and blocks approval unless overridden.
  assert.equal(priced.review.status, "fail");
  const blocked = await call(`/workflows/${run.id}/items/${item.id}/approval`, "POST", { status: "approved" });
  assert.equal(blocked.status, 400);
  assert.match(blocked.error, /Quality review failed/);
  const approved = await call(`/workflows/${run.id}/items/${item.id}/approval`, "POST", { status: "approved", override: true });
  assert.equal(approved.item.stage, "approved");
  assert.equal((await repo.getCustomized(customized.id)).approval_status, "approved");

  // Yoycol duplicate guard: a product with mockups can't silently create another Yoycol design.
  await repo.updateCustomized(customized.id, { status: "mockup_ready" });
  await repo.setSetting("yoycol_templates_allowed", true);
  const dup = await call(`/customized/${customized.id}/yoycol-template`, "POST", { confirm: true });
  assert.equal(dup.status, 409);

  const status = await call("/status");
  const spent = status.usage.filter((u) => u.provider === "perplexity").reduce((sum, u) => sum + u.cost, 0);
  assert.ok(Math.abs(spent - 0.008) < 1e-9);
  assert.equal(calls.some((c) => /shopify|orders/.test(c)), false);
});
