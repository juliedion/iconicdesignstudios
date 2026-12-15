"use strict";

// Clean official product photos from Yoycol: one artwork-free design per product, imported as blank preview photos.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createServer } = require("./server");
const auth = require("./studio/auth");
const { getDatabase } = require("./studio/db");
const { createRepo } = require("./studio/repo");
const M = require("./studio/mockups");

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const PNG2 = Buffer.concat([PNG, Buffer.from([0])]);

test("blank mockup images: one per color and view, https only", () => {
  const images = M.blankMockupImages({ variants: [
    { color: "Natural", attributes: [{ valueText: "Natural", valueRgb: "EDE3CF" }], mockupImage: [{ url: "https://cdn.yoycol.example/n-front.png", directionName: "Front" }, { url: "https://cdn.yoycol.example/n-back.png", directionName: "Back" }] },
    { color: "Natural", size: "L", mockupImage: [{ url: "https://cdn.yoycol.example/n-front.png", directionName: "Front" }] },
    { color: "Black", mockupImage: [{ url: "http://insecure.example/b.png", directionName: "Front" }] }
  ] });
  assert.deepEqual(images.map((i) => [i.color, i.view, i.colorHex]), [["Natural", "front", "#EDE3CF"], ["Natural", "back", "#EDE3CF"]]);
});

test("blank photos: confirmed once, never an order, imported as clean preview photos", async (context) => {
  const calls = [];
  let taskPolls = 0;
  const ok = (data) => new Response(JSON.stringify({ code: "100000", msg: "ok", data }), { headers: { "content-type": "application/json" } });
  const fetchImpl = async (input, init = {}) => {
    const u = new URL(String(input));
    calls.push({ method: init.method || "GET", path: u.pathname, body: init.body ? JSON.parse(init.body) : undefined });
    if (u.hostname === "cdn.yoycol.example") return new Response(u.pathname.includes("back") ? PNG2 : PNG, { headers: { "content-type": "image/png" } });
    if (u.pathname.endsWith("/product_templates") && init.method === "POST") return ok({ taskId: 777 });
    if (u.pathname.endsWith("/product_templates/tasks/query")) return ok([taskPolls++ === 0 ? { taskId: 777, status: "PROCESSING" } : { taskId: 777, status: "SUCCESS", designCode: "D-BLANK" }]);
    if (u.pathname.endsWith("/product_templates") && (init.method || "GET") === "GET") return ok({ records: [{ id: 9001, designCode: "D-BLANK" }] });
    if (u.pathname.endsWith("/product_templates/9001")) return ok({ id: 9001, variants: [
      { skuCode: "T-NAT", color: "Natural", attributes: [{ valueText: "Natural", valueRgb: "#EDE3CF" }], mockupImage: [{ url: "https://cdn.yoycol.example/front.png", direction: 1, directionName: "Front" }, { url: "https://cdn.yoycol.example/back.png", direction: 2, directionName: "Back" }] }
    ] });
    throw new Error(`Unexpected request ${u}`);
  };
  const env = {
    STUDIO_PASSWORD_HASH: auth.hashPassword("pw-123456789012"), STUDIO_SESSION_SECRET: crypto.randomBytes(32).toString("base64url"),
    STUDIO_DB_MEMORY: "1", STUDIO_DB_INSTANCE: crypto.randomUUID(), STUDIO_FILES_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "studio-blank-")),
    YOYCOL_ACCESS_KEY: "a", YOYCOL_SECRET_KEY: "b"
  };
  const repo = createRepo(await getDatabase(env));
  const tote = await repo.upsertSupplierProduct("yoycol", { id: 601, spuCode: "TOTE01", name: "Canvas Tote Bag", group: "Bags", subcategory: "Totes", image: "https://cdn.yoycol.example/promo.png", placements: [] });
  const before = JSON.stringify(await repo.getSupplierProduct(tote.id));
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

  assert.equal((await call("/mockups/blank-photos", "POST", { supplierProductId: tote.id })).status, 400, "needs explicit confirmation");
  assert.equal(calls.length, 0, "nothing sent to Yoycol without confirmation");

  const started = await call("/mockups/blank-photos", "POST", { supplierProductId: tote.id, confirm: true });
  assert.equal(started.status, 202);
  assert.equal(started.blank.status, "processing");
  const creates = calls.filter((c) => c.method === "POST" && c.path.endsWith("/product_templates"));
  assert.equal(creates.length, 1);
  assert.deepEqual(creates[0].body, { spuCode: "TOTE01", placements: [] }, "artwork-free design");

  const again = await call("/mockups/blank-photos", "POST", { supplierProductId: tote.id, confirm: true });
  assert.equal(again.existing, true, "never a second design for the same product");
  assert.equal(calls.filter((c) => c.method === "POST" && c.path.endsWith("/product_templates")).length, 1);

  assert.equal((await call("/mockups/blank-photos/refresh", "POST", { supplierProductId: tote.id })).pending, true, "still processing");
  const done = await call("/mockups/blank-photos/refresh", "POST", { supplierProductId: tote.id });
  assert.equal(done.blank.status, "success");
  assert.equal(done.imported, 2);
  const { assets } = await call(`/mockups/assets?product=${tote.id}&base=1`);
  assert.equal(assets.length, 2);
  for (const a of assets) {
    assert.deepEqual(a.tags, ["live-preview", "blank", "yoycol-official"]);
    assert.equal(a.license.source, "supplier");
    assert.equal(a.color, "Natural");
  }
  assert.deepEqual(assets.map((a) => a.view).sort(), ["back", "front"]);
  const twice = await call("/mockups/blank-photos/refresh", "POST", { supplierProductId: tote.id });
  assert.equal(twice.imported, 0, "photos are stored once");

  assert.ok(!calls.some((c) => /orders|self_store/.test(c.path)), "no order or store endpoint is ever called");
  assert.equal(JSON.stringify(await repo.getSupplierProduct(tote.id)), before, "the product record is untouched");

});
