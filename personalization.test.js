"use strict";

// Phase 4 — Customer Personalization Engine.
// Rules, file safety and encryption, then the five required scenarios end to end against an in-memory database:
//   1. sweatshirt with name & jersey number   2. monogrammed tumbler   3. photo mug
//   4. business-logo tote                     5. team order of 25 names & numbers (spreadsheet)
// Plus cart-line protection, order checks (holds), proofs, quotes → draft orders (mocked Shopify), retention.

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { createServer } = require("./server");
const auth = require("./studio/auth");
const { getDatabase } = require("./studio/db");
const { createRepo } = require("./studio/repo");
const P = require("./studio/personalization");
const CF = require("./studio/customer-files");
const S = require("./studio/personalization-service");

test("photo perspective validates convex geometry, maps exact corners and supports the expanded fonts", () => {
  const vm=require("node:vm"), context={window:{}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,"public/personalize.js"),"utf8"),context);
  const {validPhotoQuad,perspectiveMatrix}=context.window.IconicPersonalize;
  const q=[{x:.12,y:.19},{x:.74,y:.10},{x:.82,y:.65},{x:.21,y:.80}];
  assert.equal(validPhotoQuad(q),true);
  const matrix=perspectiveMatrix(q,800,600,360,240);
  const project=(x,y)=>{const w=matrix[3]*x+matrix[7]*y+1;return [(matrix[0]*x+matrix[4]*y+matrix[12])/w,(matrix[1]*x+matrix[5]*y+matrix[13])/w];};
  [[0,0],[360,0],[360,240],[0,240]].forEach(([x,y],i)=>{const p=project(x,y);assert.ok(Math.abs(p[0]-q[i].x*800)<1e-7);assert.ok(Math.abs(p[1]-q[i].y*600)<1e-7);});
  const crossed=[q[0],q[2],q[1],q[3]];
  assert.equal(validPhotoQuad(crossed),false);
  assert.equal(perspectiveMatrix(crossed,800,600,360,240),null);
  assert.throws(()=>P.cleanTemplate({name:"Invalid corners",areas:[{photoQuad:crossed}]}),/convex/);
  assert.throws(()=>P.cleanTemplate({name:"Off photo",areas:[{photoQuad:[...q.slice(0,3),{x:-.1,y:.8}]}]}),/inside/);
  const t=P.cleanTemplate({name:"Perspective",areas:[{photoQuad:q,photoMockupId:"42",defaults:{font:"Libre Caslon Display"}}]});
  assert.deepEqual(t.areas[0].photoQuad,q);
  assert.equal(t.areas[0].photoMockupId,"42");
  assert.equal(t.areas[0].defaults.font,"Libre Caslon Display");
  assert.ok(P.FONTS.length>=50);
});

test("photo reset and linked dimensions respect original artwork proportions", () => {
  const vm=require("node:vm"), context={window:{}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,"public/personalize.js"),"utf8"),context);
  const {fitPhotoQuad,resizePhotoQuad,linkedPrintSize,validPhotoQuad}=context.window.IconicPersonalize;
  const q=[{x:.2,y:.2},{x:.7,y:.15},{x:.77,y:.7},{x:.25,y:.8}];
  const bounds=q=>({w:Math.max(...q.map(p=>p.x))-Math.min(...q.map(p=>p.x)),h:Math.max(...q.map(p=>p.y))-Math.min(...q.map(p=>p.y))});
  const near=(a,b)=>Math.abs(a-b)<1e-8;
  const fit=fitPhotoQuad(q,1000,500,200,400), f=bounds(fit), initial=bounds(q);
  assert.equal(validPhotoQuad(fit),true);
  assert.ok(near(f.w*1000/(f.h*500),.5),"portrait artwork is not distorted by landscape photo coordinates");
  const lockedW=bounds(resizePhotoQuad(q,"w",.3,true));
  assert.ok(near(lockedW.w,.3)&&near(lockedW.w/lockedW.h,initial.w/initial.h));
  const lockedH=bounds(resizePhotoQuad(q,"h",.3,true));
  assert.ok(near(lockedH.h,.3)&&near(lockedH.w/lockedH.h,initial.w/initial.h));
  const unlocked=bounds(resizePhotoQuad(q,"w",.3,false));
  assert.ok(near(unlocked.w,.3)&&near(unlocked.h,initial.h));
  const move=bounds(resizePhotoQuad(q,"x",.9,true));
  assert.ok(near(move.w,initial.w)&&near(move.h,initial.h));
  const size=(...args)=>JSON.stringify(linkedPrintSize(...args));
  assert.equal(size(3,2,"w",6,true),JSON.stringify({w:6,h:4}));
  assert.equal(size(3,2,"h",4,true),JSON.stringify({w:6,h:4}));
  assert.equal(size(2,4,"w",60,true),JSON.stringify({w:30,h:60}));
  assert.equal(size(3,2,"h",4,false),JSON.stringify({w:3,h:4}));
});

// ---------- helpers ----------
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
// A real (tiny-content) PNG of any pixel size; RGBA with transparent pixels when alpha is true.
function makePng(width, height, { alpha = false, dpi = null } = {}) {
  const channels = alpha ? 4 : 3;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = alpha ? 6 : 2;
  const raw = Buffer.alloc((width * channels + 1) * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const o = y * (width * channels + 1) + 1 + x * channels;
    raw[o] = 27; raw[o + 1] = 63; raw[o + 2] = 102;
    if (alpha) raw[o + 3] = x < width / 2 ? 0 : 255;
  }
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr)];
  if (dpi) { const p = Buffer.alloc(9); p.writeUInt32BE(Math.round(dpi / 0.0254), 0); p.writeUInt32BE(Math.round(dpi / 0.0254), 4); p[8] = 1; parts.push(chunk("pHYs", p)); }
  parts.push(chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
}
function seal(plain) {
  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  return { sealed: CF.encryptWith(key, iv, plain), key: key.toString("base64"), iv: iv.toString("base64") };
}

// ---------- rules ----------
test("personalization rules: templates, validation, charges, price levels and capability", () => {
  assert.equal(Object.keys(P.STARTERS).length, 14, "14 starter categories");
  assert.equal(Object.keys(P.FIELD_TYPES).length, 20);
  for (const key of Object.keys(P.STARTERS)) assert.ok(P.starter(key).fields.length, key);

  const sports = P.cleanTemplate({ ...P.STARTERS.sports, pricing: { rules: [{ id: "text", kind: "text", amount: 8 }], tiers: [{ minQty: 20, percentOff: 25 }], proof: "optional" } });
  assert.equal(sports.areas[0].layout, "jersey");
  const ok = P.validateSubmission(sports, { name: "smith", number: "23" }, { method: "dtf", rightsConfirmed: true });
  assert.equal(ok.ok, true);
  assert.equal(ok.values.name, "SMITH", "uppercase fields are normalized on the server");
  const bad = P.validateSubmission(sports, { name: "SMITH", number: "123" }, { method: "dtf", rightsConfirmed: true });
  assert.equal(bad.ok, false, "jersey numbers stay within 0–99");
  assert.equal(P.validateSubmission(sports, { name: "<script>", number: "5" }, { method: "dtf", rightsConfirmed: true }).ok, false, "unprintable characters are refused");
  assert.equal(P.validateSubmission(sports, { name: "SMITH" }, { method: "dtf", rightsConfirmed: true }).ok, false, "required number");

  const one = P.computeCharges(sports, ok.values, { method: "dtf", quantity: 1 });
  assert.equal(one.perItem, 8);
  const many = P.computeCharges(sports, ok.values, { method: "dtf", quantity: 25 });
  assert.equal(many.perItem, 6, "25% off personalization at 20+");
  assert.equal(many.tier.minQty, 20);

  const plan = P.planLevels(sports, { baseOptions: [{ name: "Color" }, { name: "Size" }], baseVariantCount: 20, methods: ["dtf"] });
  assert.deepEqual(plan.levels.map((l) => l.amount), [0, 6, 8], "Standard + one level per possible price (including the tier price)");
  assert.equal(plan.variantCount, 60);
  assert.equal(plan.ok, true);
  const tooMany = P.planLevels(sports, { baseOptions: [{ name: "Color" }, { name: "Size" }, { name: "Material" }], baseVariantCount: 20 });
  assert.equal(tooMany.ok, false, "a fourth option is refused (Shopify allows 3)");
  assert.equal(P.planLevels(sports, { baseOptions: [{ name: "Color" }], baseVariantCount: 1000 }).ok, false, "over 2048 variants is refused");
  const free = P.planLevels(P.starter("monogram"), { baseVariantCount: 4 });
  assert.equal(free.paid, false);
  assert.equal(free.levels.length, 0, "free personalization adds no variants");

  const monogram = P.starter("monogram");
  const engraved = P.validateSubmission(monogram, { initials: "ahm", color: "#E0097A" }, { method: "laser_engraving", rightsConfirmed: true });
  assert.equal(engraved.values.initials, "AHM");
  assert.ok(engraved.warnings.some((w) => /no ink colors/.test(w.message)), "engraving warns that color comes from the material");
  assert.equal(P.validateSubmission(monogram, { initials: "A1M" }, { method: "laser_engraving", rightsConfirmed: true }).ok, false, "monograms are letters only");

  const photo = P.starter("photo");
  const blocked = P.validateSubmission(photo, { photo: "f" }, { method: "embroidery", rightsConfirmed: true, files: { photo: { id: "f", format: "jpg", checks: { errors: [], warnings: [] } } } });
  assert.equal(blocked.ok, false, "photos can't be embroidered");
  const noRights = P.validateSubmission(photo, { photo: "f" }, { method: "sublimation", rightsConfirmed: false, files: { photo: { id: "f", format: "jpg", checks: { errors: [], warnings: [] } } } });
  assert.equal(noRights.ok, false, "uploads need the ownership confirmation");

  assert.equal(P.routeCapability("yoycol").status, "unverified", "Yoycol personalization is never assumed");
  assert.equal(P.routeCapability("in_house").status, "supported");
  assert.match(P.newRef("P"), /^IDS-P-[2-9A-HJ-NP-Z]{10}$/);

  const { rows, unmatched } = P.bulkRows(sports, "Name on back,Number,Size,Qty,Shoe size\nSmith,1,M,1,9\n\"O'Neil, Jr\",2,L,2,10\n");
  assert.equal(rows.length, 2);
  assert.equal(rows[1].values.name, "O'Neil, Jr", "quoted CSV cells keep commas");
  assert.equal(rows[1].quantity, 2);
  assert.deepEqual(unmatched, ["Shoe size"]);
  const colored = P.bulkRows(sports, "Name on back,Number,Color,Text color\nSmith,1,Navy,White\n");
  assert.equal(colored.rows[0].color, "Navy", "Color is the product color");
  assert.equal(colored.rows[0].values.color, "#FFFFFF", "Text color maps the label to its value");
});

test("customer files: inspection, DPI, unsafe SVG/PDF and key wrapping", () => {
  const area = { widthIn: 10, heightIn: 8 };
  const sharp = CF.inspect(makePng(3000, 2400), { area, minDpi: 150 });
  assert.equal(sharp.format, "png");
  assert.equal(sharp.effectiveDpi, 300, "3000 px across 10 in = 300 DPI");
  const tall = CF.inspect(makePng(1000, 2400), { area, minDpi: 150 });
  assert.equal(tall.effectiveDpi, 300, "fit inside: the tall side limits the size (2400 px / 8 in)");
  const soft = CF.inspect(makePng(1200, 900), { area, minDpi: 150 });
  assert.equal(soft.effectiveDpi, 120);
  assert.ok(soft.checks.warnings.some((w) => /120 DPI/.test(w)));
  assert.ok(CF.inspect(makePng(400, 300), { area, minDpi: 150 }).checks.errors.some((e) => /blurry/.test(e)), "very low resolution is an error");
  const logo = CF.inspect(makePng(800, 800), { needsTransparency: true });
  assert.ok(logo.checks.warnings.some((w) => /transparent/i.test(w)), "a logo without transparency is flagged");
  assert.equal(CF.inspect(makePng(800, 800, { alpha: true }), { needsTransparency: true }).hasAlpha, true);

  const evil = [
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><rect onload="x()"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div/></foreignObject></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/x.png"/></svg>',
    '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg"><text>&x;</text></svg>'
  ];
  for (const svg of evil) assert.throws(() => CF.inspect(Buffer.from(svg)), /SVG|script|external|isn't allowed|can't/i, svg);
  assert.equal(CF.inspect(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4in" height="2in" viewBox="0 0 400 200"><path d="M0 0h10v10z"/></svg>')).format, "svg");
  assert.throws(() => CF.inspect(Buffer.from("%PDF-1.7\n1 0 obj << /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >> endobj\n%%EOF")), /PDF/);
  assert.throws(() => CF.inspect(Buffer.from("%PDF-1.7\n1 0 obj << /EmbeddedFiles 2 0 R >> endobj\n%%EOF")), /PDF/);
  assert.throws(() => CF.inspect(Buffer.from("MZ\x90\x00 not an image")), /isn't supported/);
  assert.throws(() => CF.inspect(makePng(10, 10), { allowed: ["svg", "pdf"] }), /PNG files aren't accepted/);

  const env = { CUSTOMER_FILES_KEY: crypto.randomBytes(32).toString("base64") };
  assert.equal(CF.keyStatus(env), "configured");
  assert.equal(CF.keyStatus({ VERCEL: "1" }), "missing");
  assert.throws(() => CF.masterKey({ VERCEL: "1" }), /CUSTOMER_FILES_KEY/, "production never runs without the key");
  assert.equal(CF.keyStatus({ CUSTOMER_FILES_KEY: "c2hvcnQ=" }), "invalid");
  const fileKey = crypto.randomBytes(32);
  const wrapped = CF.wrapKey(env, fileKey, "file-1");
  assert.ok(!wrapped.includes(env.CUSTOMER_FILES_KEY) && !wrapped.includes(fileKey.toString("base64")), "neither key appears in what's stored");
  assert.deepEqual(CF.unwrapKey(env, wrapped, "file-1"), fileKey);
  assert.throws(() => CF.unwrapKey(env, wrapped, "file-2"), "a wrapped key only opens its own file");
  assert.throws(() => CF.unwrapKey({ CUSTOMER_FILES_KEY: crypto.randomBytes(32).toString("base64") }, wrapped, "file-1"), "a different master key can't open it");
  const { sealed, key, iv } = seal(Buffer.from("hello"));
  assert.equal(CF.decryptWith(Buffer.from(key, "base64"), Buffer.from(iv, "base64"), sealed).toString(), "hello");
  sealed[0] ^= 1;
  assert.throws(() => CF.decryptWith(Buffer.from(key, "base64"), Buffer.from(iv, "base64"), sealed), /damaged/, "tampered ciphertext is rejected");
});

test("price levels become Personalization variants without multiplying inventory", () => {
  const listing = {
    options: [{ name: "Color", values: ["Navy"] }, { name: "Size", values: ["S", "M"] }],
    variants: [{ sku: "A-S", price: 40, optionValues: [{ optionName: "Color", name: "Navy" }, { optionName: "Size", name: "S" }] }, { sku: "A-M", price: 40, optionValues: [{ optionName: "Color", name: "Navy" }, { optionName: "Size", name: "M" }] }]
  };
  const levels = [{ index: 0, amount: 0, label: "Standard", code: "P0" }, { index: 1, amount: 8, label: P.levelLabel(8), code: "P1" }];
  const out = S.applyLevels(listing, levels);
  assert.equal(out.options.at(-1).name, "Personalization");
  assert.equal(out.variants.length, 4);
  assert.deepEqual(out.variants.map((v) => v.sku), ["A-S", "A-M", "A-S-P1", "A-M-P1"], "Standard variants keep their SKUs and come first");
  assert.equal(out.variants[2].price, 48);
  assert.ok(out.variants.every((v) => v.inventoryTracked === false), "made to order: no stock is tracked or multiplied");
  assert.equal(S.applyLevels(listing, []), listing, "free personalization leaves the listing unchanged");
});

// ---------- end to end ----------
test("Phase 4 end to end: five scenarios, cart protection, order checks, proofs, quotes and retention", async (context) => {
  const graph = [];
  let draftCount = 0;
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.pathname === "/admin/oauth/access_token") return Response.json({ access_token: "shpat_test", scope: "read_orders,write_draft_orders", expires_in: 86399 });
    if (u.pathname.endsWith("/graphql.json")) {
      const body = JSON.parse(init.body);
      graph.push(body);
      if (/draftOrders\(/.test(body.query)) return Response.json({ data: { draftOrders: { nodes: [] } } });
      if (/draftOrderCreate/.test(body.query)) { draftCount += 1; return Response.json({ data: { draftOrderCreate: { draftOrder: { id: `gid://shopify/DraftOrder/${900 + draftCount}`, name: `#D${draftCount}`, status: "OPEN" }, userErrors: [] } } }); }
      if (/draftOrderUpdate/.test(body.query)) return Response.json({ data: { draftOrderUpdate: { draftOrder: { id: body.variables.id, name: "#D1", status: "OPEN" }, userErrors: [] } } });
      throw new Error(`Unexpected GraphQL ${body.query.slice(0, 60)}`);
    }
    throw new Error(`Unexpected fetch ${url}`);
  };
  const env = {
    STUDIO_PASSWORD_HASH: auth.hashPassword("pw-123456789012"), STUDIO_SESSION_SECRET: crypto.randomBytes(32).toString("base64url"),
    STUDIO_DB_MEMORY: "1", STUDIO_DB_INSTANCE: crypto.randomUUID(), STUDIO_FILES_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "studio-pz-")),
    CUSTOMER_FILES_KEY: crypto.randomBytes(32).toString("base64"),
    SHOPIFY_STORE_DOMAIN: "iconic-test.myshopify.com", SHOPIFY_ADMIN_CLIENT_ID: "cid", SHOPIFY_ADMIN_CLIENT_SECRET: "csecret"
  };
  const db = await getDatabase(env);
  const repo = createRepo(db);
  const server = createServer({ env, fetchImpl });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${origin}/api/studio/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: "pw-123456789012" }) });
  const owner = login.headers.get("set-cookie").split(";")[0];
  const studio = async (route, options = {}) => {
    const res = await fetch(`${origin}/api/studio${route}`, { ...options, headers: { Cookie: owner, Origin: origin, ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) } });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error || res.status), { status: res.status, data });
    return data;
  };
  // A shopper: their own anonymous session cookie, never signed in.
  const shopper = () => {
    let cookie = "";
    return async (route, options = {}) => {
      const res = await fetch(`${origin}/api/personalize${route}`, { ...options, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(options.body && !(options.body instanceof Buffer) ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) } });
      const set = res.headers.get("set-cookie");
      if (set) cookie = set.split(";")[0];
      const data = await res.json();
      return { status: res.status, data, cookie: () => cookie };
    };
  };
  const anon = shopper();

  // Off for customers by default: nothing answers except status (and quotes stay off too).
  assert.deepEqual((await anon("/status")).data.enabled, false);
  assert.equal((await anon("/product?id=gid://shopify/Product/1")).status, 404);
  assert.equal((await anon("/price", { method: "POST", body: "{}" })).status, 404);
  assert.equal((await anon("/quote", { method: "POST", body: JSON.stringify({ name: "A", email: "a@b.co", quantity: 5 }) })).status, 404);

  // ---- products: in-house, with colors and sizes, as created by the Product Customizer ----
  async function product({ name, sku, colors, sizes, decoration, starter, rules, tiers = [], proof = "optional", shopifyId }) {
    const sp = await repo.upsertSupplierProduct("in-house", { id: sku, name, group: "Apparel", subcategory: name, placements: [] });
    const variants = [];
    for (const color of colors) for (const size of sizes) variants.push({ id: `${sku}-${color}-${size}`, skuCode: `${sku}-${color}-${size}`, color, size, price: 10 });
    await repo.upsertVariants(sp.id, variants);
    const customized = await repo.createCustomized({ name, supplierProductId: sp.id, fulfillment: "in_house", decoration });
    const { template } = await studio("/personalization/templates", { method: "POST", body: JSON.stringify({ starter }) });
    const t = (await studio(`/personalization/templates/${template.id}`, { method: "PUT", body: JSON.stringify({ status: "ready", pricing: { rules, tiers, proof } }) })).template;
    await studio(`/personalization/products/${customized.id}`, { method: "PUT", body: JSON.stringify({ templateId: t.id }) });
    const enabled = await studio(`/personalization/products/${customized.id}`, { method: "PUT", body: JSON.stringify({ enabled: true }) });
    assert.equal(enabled.enabled, true, name);
    // What the Shopify draft step records: one Shopify variant per supplier variant and price level.
    const svs = await repo.listVariantsWithCosts(sp.id);
    const levels = enabled.plan.levels.length ? enabled.plan.levels : [{ code: "P0" }];
    const productGid = `gid://shopify/Product/${shopifyId}`;
    const gids = {};
    let n = 0;
    for (const level of levels) for (const sv of svs) {
      n += 1;
      const gid = `gid://shopify/ProductVariant/${shopifyId}${String(n).padStart(3, "0")}`;
      await db.query("INSERT INTO shopify_mappings (customized_product_id, shopify_product_gid, shopify_variant_gid, supplier_variant_id, fulfillment, sync_status, personalization_level) VALUES ($1, $2, $3, $4, 'in_house', 'draft_created', $5)",
        [customized.id, productGid, gid, sv.id, level.code]);
      gids[`${sv.color}/${sv.size}/${level.code}`] = gid;
    }
    return { customized, template: t, productGid, gids, levels: enabled.plan.levels };
  }

  const sweatshirt = await product({ name: "Crewneck sweatshirt", sku: "SW", colors: ["Navy", "Pink"], sizes: ["S", "M", "L"], decoration: "dtf", starter: "sports", rules: [{ id: "text", kind: "text", amount: 8 }], tiers: [{ minQty: 20, percentOff: 25 }], shopifyId: 101 });
  const tumbler = await product({ name: "Engraved tumbler", sku: "TB", colors: ["Black"], sizes: ["20oz"], decoration: "laser_engraving", starter: "monogram", rules: [{ id: "text", kind: "text", amount: 5 }], shopifyId: 102 });
  const mug = await product({ name: "Photo mug", sku: "MG", colors: ["White"], sizes: ["11oz"], decoration: "sublimation", starter: "photo", rules: [{ id: "photo", kind: "photo_upload", amount: 6 }], proof: "required", shopifyId: 103 });
  const tote = await product({ name: "Canvas tote", sku: "TT", colors: ["Natural"], sizes: ["One size"], decoration: "dtf", starter: "business", rules: [{ id: "logo", kind: "logo_upload", amount: 10 }], shopifyId: 104 });
  assert.deepEqual(sweatshirt.levels.map((l) => l.amount), [0, 6, 8]);
  assert.equal(Object.keys(sweatshirt.gids).length, 18, "6 variants × 3 levels");

  // Studio: the products list shows the plan; nothing changes in Shopify here.
  const { products } = await studio("/personalization/products");
  assert.equal(products.find((p) => p.id === sweatshirt.customized.id).plan.variantCount, 18);
  assert.equal(products.find((p) => p.id === sweatshirt.customized.id).capability.status, "supported");
  assert.ok(!graph.length, "no Shopify calls while setting up products");

  // Product-specific setup preserves existing base placements and blocks an unverified supplier at the API.
  const patterned = await repo.upsertSupplierProduct("yoycol", { id: "PZ-PATTERN", name: "Patterned tote", group: "Bags", placements: [{placement:"front",label:"Front",printAreaWidth:1200,printAreaHeight:1800}] });
  await repo.upsertVariants(patterned.id, [{ id:"pz-pat-1",skuCode:"PZ-PAT-1",color:"White",size:"One size",price:10 }]);
  const patternPlacement = [{placement:"front",mode:"pattern",pattern:{scale:1.2}}];
  const patternedDraft = await repo.createCustomized({name:"Patterned tote",supplierProductId:patterned.id,placements:patternPlacement});
  const setup = await studio(`/personalization/products/${patternedDraft.id}`);
  assert.equal(setup.product.name,"Patterned tote");
  assert.equal(setup.capability.status,"unverified");
  assert.equal(setup.enabled,false);
  assert.deepEqual(setup.product.mockups,[]);
  const quick = (await studio("/personalization/templates",{method:"POST",body:JSON.stringify({name:"Patterned tote — personalization",areas:[{id:"personalization",placement:"front",layout:"monogram",widthIn:3,heightIn:2,box:{x:.2,y:.3,w:.3,h:.2},photoQuad:[{x:.2,y:.3},{x:.5,y:.28},{x:.48,y:.5},{x:.22,y:.52}],photoMockupId:"42",defaults:{font:"Bodoni Moda",color:"#102941"}}],fields:[{id:"customer_value",type:"monogram",required:true,area:"personalization",maxLength:3}],pricing:{rules:[{id:"personalization",kind:"text",amount:5,basis:"per_item"}]}})})).template;
  await studio(`/personalization/templates/${quick.id}`,{method:"PUT",body:JSON.stringify({status:"ready"})});
  await studio(`/personalization/products/${patternedDraft.id}`,{method:"PUT",body:JSON.stringify({templateId:quick.id,enabled:false})});
  const afterSetup=await studio(`/personalization/products/${patternedDraft.id}`);
  assert.equal(afterSetup.template.id,quick.id);
  assert.equal(afterSetup.template.areas[0].defaults.font,"Bodoni Moda");
  assert.deepEqual(afterSetup.template.areas[0].box,{x:.2,y:.3,w:.3,h:.2});
  assert.deepEqual(afterSetup.template.areas[0].photoQuad,[{x:.2,y:.3},{x:.5,y:.28},{x:.48,y:.5},{x:.22,y:.52}]);
  assert.equal(afterSetup.template.areas[0].photoMockupId,"42");
  assert.equal(afterSetup.plan.levels.some(l=>l.amount===5),true);
  assert.deepEqual((await repo.getCustomized(patternedDraft.id)).placements,patternPlacement);
  await assert.rejects(studio(`/personalization/products/${patternedDraft.id}`,{method:"PUT",body:JSON.stringify({enabled:true})}),/Supplier personalization fulfillment is not verified/);
  assert.equal((await studio(`/personalization/products/${patternedDraft.id}`)).enabled,false);
  assert.ok(!graph.length,"saving personalization did not change Shopify");

  // Owner preview works while customers still see nothing.
  const ownerConfig = await fetch(`${origin}/api/personalize/product?id=${encodeURIComponent(sweatshirt.productGid)}`, { headers: { Cookie: owner } }).then((r) => r.json());
  assert.equal(ownerConfig.preview, true);
  assert.equal((await anon(`/product?id=${encodeURIComponent(sweatshirt.productGid)}`)).status, 404);

  // Switching on for customers needs explicit confirmation.
  await assert.rejects(studio("/personalization/settings", { method: "PUT", body: JSON.stringify({ enabled: true }) }), /Confirm/);
  await studio("/personalization/settings", { method: "PUT", body: JSON.stringify({ enabled: true, quotes: true, confirm: true }) });
  assert.equal((await anon("/status")).data.enabled, true);

  const config = (await anon(`/product?id=${encodeURIComponent(sweatshirt.productGid)}`)).data;
  assert.equal(config.variants.length, 6);
  assert.equal(config.methodLabel, "DTF");
  assert.ok(!JSON.stringify(config).includes("overrides"), "internal pricing details aren't sent to shoppers");

  // ---- 1. sweatshirt with name and jersey number ----
  const navyM = config.variants.find((v) => v.color === "Navy" && v.size === "M").base;
  let r = await anon("/price", { method: "POST", body: JSON.stringify({ productId: sweatshirt.productGid, variantId: navyM, values: { name: "hamilton", number: "23" }, quantity: 1 }) });
  assert.equal(r.data.ok, true);
  assert.equal(r.data.charges.perItem, 8);
  r = await anon("/", { method: "POST", body: JSON.stringify({ productId: sweatshirt.productGid, variantId: navyM, values: { name: "hamilton", number: "23", color: "#FFFFFF" }, quantity: 1, layout: { back: { x: 9, y: 0, scale: 1, rotation: 0 } } }) });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const sweat = r.data;
  assert.match(sweat.summary, /HAMILTON/);
  assert.equal(sweat.cartLines.length, 1);
  assert.equal(sweat.cartLines[0].merchandiseId, sweatshirt.gids["Navy/M/P2"], "the Navy / M “Personalized +$8.00” variant");
  const sweatRow = (await db.query("SELECT * FROM personalizations WHERE ref = $1", [sweat.ref]))[0];
  assert.equal(sweatRow.expected_variant_gid, sweat.cartLines[0].merchandiseId);
  assert.equal(Number(sweatRow.pricing.perItem), 8);
  assert.equal(sweatRow.layout?.back?.x ?? 0, 0, "layout from the browser is clamped (only uploads can be moved)");
  // A price that the browser makes up has no effect: the server prices it.
  r = await anon("/", { method: "POST", body: JSON.stringify({ productId: sweatshirt.productGid, variantId: sweatshirt.gids["Navy/M/P0"], values: { name: "X", number: "1" }, quantity: 1, price: 0, perItem: 0 }) });
  assert.equal(r.status, 201);
  assert.notEqual(r.data.cartLines[0].merchandiseId, sweatshirt.gids["Navy/M/P0"], "a personalized item can't be added at the Standard price");
  // Only the Standard (base) variant can be chosen; level variants are never accepted as the base.
  r = await anon("/price", { method: "POST", body: JSON.stringify({ productId: sweatshirt.productGid, variantId: sweatshirt.gids["Navy/M/P2"], values: { name: "X", number: "1" }, quantity: 1 }) });
  assert.equal(r.status, 400);

  // Cart lines are rebuilt by the server from the stored personalization (session-bound).
  const session = S.sha((await anon("/status")).cookie().split("=")[1]);
  const lines = await S.cartLinesForRequest(db, [{ merchandiseId: sweat.cartLines[0].merchandiseId, quantity: 99, personalization: sweat.ref }, { merchandiseId: "gid://shopify/ProductVariant/5", quantity: 2 }], session);
  assert.equal(lines[0].quantity, 1, "quantity comes from the personalization, not the browser");
  assert.ok(lines[0].attributes.some((a) => a.key === "_Personalization ID" && a.value === sweat.ref));
  assert.deepEqual(lines[1], { merchandiseId: "gid://shopify/ProductVariant/5", quantity: 2 }, "non-personalized lines pass through unchanged");
  await assert.rejects(S.cartLinesForRequest(db, [{ merchandiseId: sweatshirt.gids["Navy/M/P0"], quantity: 1, personalization: sweat.ref }], session), /doesn't match/);
  await assert.rejects(S.cartLinesForRequest(db, [{ merchandiseId: sweat.cartLines[0].merchandiseId, quantity: 1, personalization: sweat.ref }], S.sha("someone-else")), /expired/, "another shopper can't reuse a reference");

  // ---- 2. monogrammed tumbler (laser engraving) ----
  const tConfig = (await anon(`/product?id=${encodeURIComponent(tumbler.productGid)}`)).data;
  r = await anon("/", { method: "POST", body: JSON.stringify({ productId: tumbler.productGid, variantId: tConfig.variants[0].base, values: { initials: "ahm", font: "Cinzel", color: "#E0097A" }, quantity: 2 }) });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.match(r.data.summary, /AHM/);
  assert.ok(r.data.warnings.some((w) => /no ink colors/.test(w.message)), "engraving color warning is returned");
  assert.equal(r.data.cartLines[0].quantity, 2);
  const tumblerRef = r.data.ref;
  r = await anon("/", { method: "POST", body: JSON.stringify({ productId: tumbler.productGid, variantId: tConfig.variants[0].base, values: { initials: "A&M" }, quantity: 1 }) });
  assert.equal(r.status, 400);

  // ---- 3. photo mug (encrypted upload; proof required) ----
  const mugConfig = (await anon(`/product?id=${encodeURIComponent(mug.productGid)}`)).data;
  assert.equal(mugConfig.storage, "local");
  const upload = async (who, bytes, body) => {
    const { sealed, key, iv } = seal(bytes);
    const local = await who("/upload-local", { method: "POST", body: sealed, headers: { "Content-Type": "application/octet-stream" } });
    assert.equal(local.status, 200, JSON.stringify(local.data));
    const stored = fs.readFileSync(path.join(env.STUDIO_FILES_DIR, local.data.key));
    assert.ok(!stored.includes(bytes.subarray(0, 16)), "only ciphertext is stored");
    return who("/files", { method: "POST", body: JSON.stringify({ source: { localKey: local.data.key }, key, iv, ...body }) });
  };
  const photoPng = makePng(1800, 1500);
  r = await upload(anon, photoPng, { role: "original", productId: mug.productGid, fieldId: "photo", fileName: "family.png" });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const photoFile = r.data.file;
  assert.equal(photoFile.width, 1800);
  const fileRow = (await db.query("SELECT * FROM customer_files WHERE id = $1", [photoFile.id]))[0];
  assert.ok(fileRow.wrapped_key.startsWith("v1."), "the file key is stored wrapped with CUSTOMER_FILES_KEY");
  assert.ok(!fileRow.url, "no public URL for customer files");
  r = await anon("/", { method: "POST", body: JSON.stringify({ productId: mug.productGid, variantId: mugConfig.variants[0].base, values: { photo: photoFile.id, caption: "The Hamiltons" }, quantity: 1, rightsConfirmed: false }) });
  assert.equal(r.status, 400, "the ownership confirmation is required for uploads");
  r = await anon("/", { method: "POST", body: JSON.stringify({ productId: mug.productGid, variantId: mugConfig.variants[0].base, values: { photo: photoFile.id, caption: "The Hamiltons" }, quantity: 1, rightsConfirmed: true }) });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const mugRef = r.data.ref;
  const mugRow = (await db.query("SELECT * FROM personalizations WHERE ref = $1", [mugRef]))[0];
  assert.equal(mugRow.proof_required, true);
  assert.equal((await db.query("SELECT personalization_id FROM customer_files WHERE id = $1", [photoFile.id]))[0].personalization_id, mugRow.id);
  // Another shopper can't use someone else's upload.
  const other = shopper();
  await other("/status");
  r = await other("/", { method: "POST", body: JSON.stringify({ productId: mug.productGid, variantId: mugConfig.variants[0].base, values: { photo: photoFile.id }, quantity: 1, rightsConfirmed: true }) });
  assert.equal(r.status, 400, "uploads belong to the shopper who uploaded them");

  // ---- 4. business-logo tote ----
  const toteConfig = (await anon(`/product?id=${encodeURIComponent(tote.productGid)}`)).data;
  r = await upload(anon, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>steal()</script></svg>'), { role: "original", productId: tote.productGid, fieldId: "logo", fileName: "logo.svg" });
  assert.equal(r.status, 400, "a logo SVG with script is refused");
  assert.ok(!JSON.stringify(r.data).includes("steal"), "the rejected file's content isn't echoed");
  r = await upload(anon, makePng(2400, 1200, { alpha: true }), { role: "original", productId: tote.productGid, fieldId: "logo", fileName: "logo.png" });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const logoFile = r.data.file;
  r = await anon("/", { method: "POST", body: JSON.stringify({ productId: tote.productGid, variantId: toteConfig.variants[0].base, values: { logo: logoFile.id, tagline: "Since 1998" }, quantity: 12, rightsConfirmed: true }) });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.charges.perItem, 10);
  assert.equal(r.data.cartLines[0].quantity, 12);
  const toteRef = r.data.ref;

  // ---- 5. team order: 25 names and numbers from a spreadsheet ----
  const team = ["Name on back,Number,Size,Color"];
  for (let i = 1; i <= 25; i += 1) team.push(`Player${String.fromCharCode(64 + ((i - 1) % 26) + 1)},${i},${["S", "M", "L"][i % 3]},Navy`);
  const csv = team.join("\n");
  r = await anon("/bulk", { method: "POST", body: JSON.stringify({ productId: sweatshirt.productGid, csv }) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.preview, true);
  assert.equal(r.data.summary.rows, 25);
  assert.equal(r.data.summary.quantity, 25);
  assert.equal(r.data.summary.invalid, 0);
  assert.equal(r.data.summary.tier.percentOff, 25);
  assert.equal(r.data.rows[0].perItem, 6, "the 20+ tier price applies to every row");
  const badCsv = `${csv}\nToolong,150,M,Navy`;
  r = await anon("/bulk", { method: "POST", body: JSON.stringify({ productId: sweatshirt.productGid, csv: badCsv, confirm: true }) });
  assert.equal(r.data.preview, true, "a list with errors is never added to the bag");
  assert.equal(r.data.summary.invalid, 1);
  r = await anon("/bulk", { method: "POST", body: JSON.stringify({ productId: sweatshirt.productGid, csv, confirm: true }) });
  assert.equal(r.data.preview, false);
  assert.equal(r.data.cartLines.length, 25);
  assert.ok(r.data.cartLines.every((l) => l.attributes.some((a) => a.key === "_Bulk ID")));
  assert.ok(r.data.cartLines.every((l) => Object.entries(sweatshirt.gids).find(([, g]) => g === l.merchandiseId)[0].endsWith("/P1")), "every row uses the $6 tier level");
  const bulkLines = r.data.cartLines;

  // ---- orders: matched, held, and never-twice ----
  const variantOf = (ref) => db.query("SELECT expected_variant_gid FROM personalizations WHERE ref = $1", [ref]).then((x) => x[0].expected_variant_gid);
  const line = (ref, variant, quantity = 1, extra = []) => ({ id: `gid://shopify/LineItem/${crypto.randomInt(1e9)}`, quantity, variant: { id: variant }, customAttributes: [...(ref ? [{ key: "_Personalization ID", value: ref }] : []), ...extra] });
  const orders = [
    { id: "gid://shopify/Order/1", name: "#1001", lineItems: { nodes: [line(sweat.ref, await variantOf(sweat.ref)), line(tumblerRef, await variantOf(tumblerRef), 2)] } },
    { id: "gid://shopify/Order/2", name: "#1002", lineItems: { nodes: [line(mugRef, mug.gids["White/11oz/P0"])] } },
    { id: "gid://shopify/Order/3", name: "#1003", lineItems: { nodes: [line(null, tote.gids["Natural/One size/P1"], 1)] } },
    { id: "gid://shopify/Order/4", name: "#1004", lineItems: { nodes: bulkLines.slice(0, 10).map((l) => line(l.attributes.find((a) => a.key === "_Personalization ID").value, l.merchandiseId, 1, l.attributes.filter((a) => a.key === "_Bulk ID"))) } },
    { id: "gid://shopify/Order/5", name: "#1005", lineItems: { nodes: [line(sweat.ref, await variantOf(sweat.ref))] } },
    { id: "gid://shopify/Order/6", name: "#1006", lineItems: { nodes: [line(toteRef, await variantOf(toteRef), 12)] } },
    { id: "gid://shopify/Order/7", name: "#1007", lineItems: { nodes: [line(null, sweatshirt.gids["Pink/S/P0"], 1)] } },
    { id: "gid://shopify/Order/8", name: "#1008", lineItems: { nodes: [line("IDS-P-NOTAREALREF", sweatshirt.gids["Pink/S/P2"], 1)] } }
  ];
  const report = await S.checkOrders({ db, repo, orders });
  assert.equal(report.matched, 3, "sweatshirt, tumbler and tote match");
  const issues = report.issues.map((i) => `${i.order} ${i.message}`).join("\n");
  assert.match(issues, /#1002 Held .*different variant/, "a mug paid at the Standard price is held");
  assert.match(issues, /#1003 .*price was paid but the line has no personalization/, "a level variant without a reference is held");
  assert.match(issues, /#1007 .*requires personalization, but the order line has none/, "a product that requires personalization ordered without it is held");
  assert.match(issues, /#1008 Unknown personalization reference/);
  assert.match(issues, /#1004 Held .*bulk discount needs 20\+ items but the order has 10/, "a partial team order loses its tier and is held");
  assert.match(issues, /#1005 .*already used on order #1001/, "a reference can't be reused on another order");
  assert.equal((await db.query("SELECT status FROM personalizations WHERE ref = $1", [mugRef]))[0].status, "held");
  assert.equal((await db.query("SELECT retain_until FROM customer_files WHERE id = $1", [logoFile.id]))[0].retain_until, null, "ordered files are kept until the order is completed");
  // Problems without a valid personalization become HELD records in the order queue (blocked, not just flagged).
  const placeholders = await db.query("SELECT * FROM personalizations WHERE fulfillment->>'placeholder' = 'true' ORDER BY order_name");
  assert.deepEqual(placeholders.map((x) => x.order_name), ["#1003", "#1005", "#1007", "#1008"]);
  assert.ok(placeholders.every((x) => x.status === "held"));
  await assert.rejects(S.setStatus(db, placeholders[0], "received", "Called the customer"), /can't be produced/, "a line with no valid personalization can't be released to production");
  await assert.rejects(studio(`/personalization/items/${placeholders[0].id}/files`, { method: "POST", body: JSON.stringify({ role: "production" }) }), /nothing can be produced/);
  const again = await S.checkOrders({ db, repo, orders });
  assert.equal((await db.query("SELECT count(*)::int AS n FROM personalizations WHERE fulfillment->>'placeholder' = 'true'"))[0].n, 4, "re-checking doesn't duplicate holds");
  assert.equal(again.held, 0, "already-held lines aren't counted twice");
  const heldMug = (await db.query("SELECT * FROM personalizations WHERE ref = $1", [mugRef]))[0];
  await assert.rejects(S.setStatus(db, heldMug, "ready"), /Write how the problem was resolved/, "a hold can't be released without a note");
  await assert.rejects(studio(`/personalization/items/${heldMug.id}/proof`, { method: "POST", body: JSON.stringify({}) }), /can't be sent|held/);

  // ---- status workflow, production files and proofs (photo mug) ----
  const mugItem = (await studio(`/personalization/items?q=${mugRef}`)).items[0];
  assert.equal(mugItem.status, "held");
  await studio(`/personalization/items/${mugItem.id}/status`, { method: "POST", body: JSON.stringify({ status: "received", note: "Customer paid the difference" }) });
  const detail = await studio(`/personalization/items/${mugItem.id}`);
  assert.ok(detail.files.some((f) => f.role === "original"));
  assert.ok(!JSON.stringify(detail).includes("wrapped_key") && !JSON.stringify(detail).includes(env.CUSTOMER_FILES_KEY), "keys never appear in Studio listings");
  // Studio decrypts in the browser: the key endpoint gives a per-file key and a no-store raw link.
  const k = await studio(`/personalization/files/${photoFile.id}/key`);
  const raw = Buffer.from(await (await fetch(`${origin}${k.url}`, { headers: { Cookie: owner } })).arrayBuffer());
  assert.deepEqual(CF.decryptWith(Buffer.from(k.key, "base64"), Buffer.from(k.iv, "base64"), raw), photoPng);
  assert.equal((await fetch(`${origin}${k.url}`)).status, 401, "raw customer files need the Studio session");
  assert.equal((await fetch(`${origin}/api/studio/personalization/files/${photoFile.id}/key`)).status, 401);

  const current = (await db.query("SELECT * FROM personalizations WHERE ref = $1", [mugRef]))[0];
  if (current.status === "held") await S.setStatus(db, current, "received", "Reviewed");
  const mugP = (await db.query("SELECT * FROM personalizations WHERE ref = $1", [mugRef]))[0];
  await assert.rejects(S.setStatus(db, mugP, "in_production"), /Can't move|production files/);
  // Production file (made in the Studio browser; here a PNG at 300 DPI) — encrypted the same way.
  const prodPng = makePng(1050, 900, { alpha: true, dpi: 300 });
  const { sealed: ps, key: pk, iv: piv } = seal(prodPng);
  const localProd = await fetch(`${origin}/api/studio/personalization/upload-local`, { method: "POST", body: ps, headers: { Cookie: owner, Origin: origin, "Content-Type": "application/octet-stream" } }).then((x) => x.json());
  const prod = await studio(`/personalization/items/${mugP.id}/files`, { method: "POST", body: JSON.stringify({ role: "production", source: { localKey: localProd.key }, key: pk, iv: piv, fileName: `${mugRef}-front.png`, area: "front", dpi: 300, widthIn: 3.5, heightIn: 3 }) });
  assert.equal(prod.file.format, "png");
  const proofImg = makePng(600, 400);
  const { sealed: qs, key: qk, iv: qiv } = seal(proofImg);
  const localProof = await fetch(`${origin}/api/studio/personalization/upload-local`, { method: "POST", body: qs, headers: { Cookie: owner, Origin: origin, "Content-Type": "application/octet-stream" } }).then((x) => x.json());
  const proofFile = await studio(`/personalization/items/${mugP.id}/files`, { method: "POST", body: JSON.stringify({ role: "proof", source: { localKey: localProof.key }, key: qk, iv: qiv, fileName: "proof.png" }) });
  const proof = await studio(`/personalization/items/${mugP.id}/proof`, { method: "POST", body: JSON.stringify({ fileId: proofFile.file.id, note: "Here's your mug!" }) });
  assert.match(proof.link, /\/proof\/[A-Za-z0-9_-]{43}$/);
  const token = proof.link.split("/").pop();
  assert.equal((await db.query("SELECT count(*)::int AS n FROM personalization_proofs WHERE token_hash = $1", [token]))[0].n, 0, "only the token's hash is stored");
  const outbox = await studio("/personalization/outbox");
  assert.ok(outbox.messages.length && outbox.messages.every((m) => m.status === "not_sent"), "no customer emails are sent");
  // Ready is blocked until the customer approves.
  await assert.rejects(S.setStatus(db, (await db.query("SELECT * FROM personalizations WHERE ref = $1", [mugRef]))[0], "ready"), /approval|Can't move/);
  const page = await fetch(`${origin}/proof/${token}`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  const pv = await anon(`/proof/${token}`);
  assert.equal(pv.data.ref, mugRef);
  const img = await fetch(`${origin}/api/personalize/proof/${token}/image`);
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), proofImg, "the proof image is decrypted for the link holder only");
  assert.match(img.headers.get("content-security-policy"), /sandbox/);
  assert.equal((await anon(`/proof/${"x".repeat(43)}`)).status, 404);
  assert.equal((await anon(`/proof/${token}`, { method: "POST", body: JSON.stringify({ decision: "changes" }) })).status, 400, "changes need a comment");
  assert.equal((await anon(`/proof/${token}`, { method: "POST", body: JSON.stringify({ decision: "approve" }) })).data.status, "proof_approved");
  assert.equal((await anon(`/proof/${token}`, { method: "POST", body: JSON.stringify({ decision: "approve" }) })).status, 409, "a proof is answered once");
  let approved = (await db.query("SELECT * FROM personalizations WHERE ref = $1", [mugRef]))[0];
  approved = await S.setStatus(db, approved, "ready");
  approved = await S.setStatus(db, approved, "in_production");
  approved = await S.setStatus(db, approved, "completed");
  assert.equal(approved.status, "completed");

  // ---- quotes → one Shopify draft order (never an invoice) ----
  r = await anon("/quote", { method: "POST", body: JSON.stringify({ kind: "team", name: "Coach Lee", email: "coach@example.com", organization: "Falcons U12", quantity: 40, products: "Hoodies", personalization: "Names and numbers" }) });
  assert.equal(r.status, 201);
  const bot = await anon("/quote", { method: "POST", body: JSON.stringify({ kind: "team", name: "Bot", email: "bot@example.com", quantity: 1, website: "http://spam" }) });
  assert.equal(bot.status, 201, "bots get a normal-looking reply…");
  assert.equal((await db.query("SELECT count(*)::int AS n FROM quote_requests"))[0].n, 1, "…but nothing is saved");
  const quote = (await studio("/personalization/quotes")).quotes[0];
  await studio(`/personalization/quotes/${quote.id}`, { method: "PUT", body: JSON.stringify({ status: "quoted", quote: { lines: [{ title: "Team hoodie with name & number", quantity: 40, unitPrice: 38.5 }, { title: "Bad", quantity: 0, unitPrice: 1 }] } }) });
  await assert.rejects(studio(`/personalization/quotes/${quote.id}/draft-order`, { method: "POST", body: "{}" }), /Confirm/);
  const d1 = await studio(`/personalization/quotes/${quote.id}/draft-order`, { method: "POST", body: JSON.stringify({ confirm: true }) });
  assert.equal(d1.created, true);
  const d2 = await studio(`/personalization/quotes/${quote.id}/draft-order`, { method: "POST", body: JSON.stringify({ confirm: true }) });
  assert.equal(d2.created, false, "a second click updates the same draft");
  assert.equal(draftCount, 1, "exactly one draft order is created");
  const create = graph.find((g) => /draftOrderCreate/.test(g.query));
  assert.equal(create.variables.input.lineItems.length, 1, "invalid quote lines are dropped");
  assert.equal(create.variables.input.lineItems[0].originalUnitPriceWithCurrency.amount, "38.50");
  assert.ok(!JSON.stringify(create.variables).includes("coach@example.com"), "the customer's email isn't sent to Shopify (no automatic invoice)");
  assert.ok(!graph.some((g) => /draftOrderInvoiceSend|orderCreate|productPublish|publishablePublish/.test(g.query)), "no invoices, orders or publishing");

  // ---- retention: dry run, then confirmed deletion ----
  await db.query("UPDATE personalizations SET updated_at = now() - interval '400 days' WHERE ref = $1", [mugRef]);
  await db.query("UPDATE customer_files SET created_at = now() - interval '40 days' WHERE personalization_id IS NULL AND quote_id IS NULL");
  const dry = await studio("/personalization/retention");
  assert.ok(dry.files >= 3, "completed-order files and old unordered uploads are listed");
  await assert.rejects(studio("/personalization/retention", { method: "POST", body: "{}" }), /confirm/);
  const del = await studio("/personalization/retention", { method: "POST", body: JSON.stringify({ confirm: true }) });
  assert.equal(del.deleted, dry.files);
  assert.equal(fs.existsSync(path.join(env.STUDIO_FILES_DIR, fileRow.storage_key)), false, "ciphertext is removed from storage");
  assert.equal((await db.query("SELECT wrapped_key FROM customer_files WHERE id = $1", [photoFile.id]))[0].wrapped_key, "deleted", "the wrapped key is destroyed too");
  assert.ok((await db.query("SELECT deleted_at FROM customer_files WHERE id = $1", [logoFile.id]))[0].deleted_at === null, "files of open orders are kept");

  // Switching off hides everything again immediately.
  await studio("/personalization/settings", { method: "PUT", body: JSON.stringify({ enabled: false, quotes: false }) });
  assert.equal((await anon(`/product?id=${encodeURIComponent(sweatshirt.productGid)}`)).status, 404);
  assert.equal((await anon("/status")).data.quotes, false);
});

test("personalization typography persists and renders custom-font and premium monogram layouts",()=>{
  const vm=require("node:vm"),context={window:{}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,"public/personalize.js"),"utf8"),context);
  const R=context.window.IconicPersonalize;
  const area=P.cleanTemplate({name:"Custom monogram",areas:[{layout:"monogram",letterSpacing:.2,monogramStyle:"stacked",ornaments:{top:"swash",bottom:"double",left:"swirl",right:"flourish",size:1.2,weight:1.5}}]}).areas[0];
  assert.equal(area.letterSpacing,.2);assert.equal(area.monogramStyle,"stacked");assert.equal(area.ornaments.left,"swirl");
  const g=R.ornamentGeometry(area,300,200);assert.equal(g.items.length,4);assert.ok(g.width>0&&g.height>0);
  const calls=[],ctx={font:"700 100px Georgia",measureText(t){return {width:t.length*Number(this.font.match(/([0-9.]+)px/)?.[1]||100)*.6}},save(){},restore(){},translate(){},rotate(){},beginPath(){},closePath(){},fill(){calls.push({t:"path",x:0,y:0});},moveTo(){},lineTo(){},bezierCurveTo(){},ellipse(){},stroke(){},fillText(t,x,y){calls.push({t,x,y});}};
  assert.ok(R.trackedMetrics(ctx,"ABC",100,.2).width>R.trackedMetrics(ctx,"ABC",100,0).width);
  assert.ok(R.trackedMetrics(ctx,"ABC",100,-.1).width<R.trackedMetrics(ctx,"ABC",100,0).width);
  for(const [monogramStyle] of R.MONOGRAM_STYLES.slice(0,6)){calls.length=0;R.drawArtwork(ctx,{...area,monogramStyle},[{field:{type:"monogram"},value:"ERI"}],[],"Georgia","#123456","700",300,200);assert.ok(calls.length>0);assert.ok(calls.every(c=>Number.isFinite(c.x)&&Number.isFinite(c.y)));}
});

test("monogram styles produce distinct layouts, including shorter samples and legacy stack areas",()=>{
  const vm=require("node:vm"),context={window:{}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,"public/personalize.js"),"utf8"),context);
  const R=context.window.IconicPersonalize;
  function trace(area,letters){
    const calls=[],stack=[];
    const ctx={font:"",textAlign:"center",measureText(t){return {width:t.length*Number(this.font.match(/([0-9.]+)px/)?.[1]||100)*.6}},save(){stack.push({font:this.font,textAlign:this.textAlign});},restore(){Object.assign(this,stack.pop());},translate(...v){calls.push(["translate",...v]);},rotate(){},beginPath(){},closePath(){calls.push(["Z"]);},fill(rule){calls.push(["fill",rule]);},moveTo(...v){calls.push(["M",...v]);},lineTo(...v){calls.push(["L",...v]);},bezierCurveTo(...v){calls.push(["C",...v]);},ellipse(...v){calls.push(["frame",...v]);},stroke(){calls.push(["stroke",this.lineWidth]);},fillText(t,x,y){calls.push([t,x,y,this.font,this.textAlign]);}};
    R.drawArtwork(ctx,area,[{field:{type:"monogram"},value:letters}],[],"Georgia","#102941","700",300,200);
    return JSON.stringify(calls);
  }
  const visible=R.MONOGRAM_GROUPS.flatMap(g=>g[1]);
  const all=visible.map(monogramStyle=>trace({layout:"monogram",monogramStyle},"JDA"));
  assert.equal(new Set(all).size,visible.length);
  for(const [old] of R.MONOGRAM_STYLES){const canonical=R.premiumMonogramStyle(old);assert.ok(R.MONOGRAM_STYLES.some(([id])=>id===canonical),old);assert.equal(trace({layout:"monogram",monogramStyle:old},"JDA"),trace({layout:"monogram",monogramStyle:canonical},"JDA"));}
  assert.notEqual(trace({layout:"monogram",monogramStyle:"stacked"},"ER"),trace({layout:"monogram",monogramStyle:"straight"},"ER"));
  assert.notEqual(trace({layout:"monogram",monogramStyle:"diamond"},"ER"),trace({layout:"monogram",monogramStyle:"straight"},"ER"));
  assert.equal(trace({layout:"stack",monogramStyle:"stacked"},"ERI"),trace({layout:"monogram",monogramStyle:"stacked"},"ERI"));
});

test("Studio monogram style preview buttons update selected layout and saved state",async()=>{
 const vm=require("node:vm"),context={window:{},console};
 const all=[];
 function h(tag,attrs={},...children){
   const events={};const el={tag,attrs:{...attrs},children:children.flat().filter(Boolean),value:attrs.value||"",hidden:false,
   addEventListener(k,fn){events[k]=fn;},setAttribute(k,v){this.attrs[k]=v;},fire(k){events[k]?.();},
   getContext(){return {clearRect(){},drawImage(){}};}};
   all.push(el);return el;
 }
 context.window.Studio={h,api(){},toast(){},registerView(){}};
 const renderCalls=[];
 context.window.IconicPersonalize={MONOGRAM_STYLES:[["classic","Classic"],["straight","Straight"],["stacked","Stacked"],["diamond","Diamond"],["circle","Circle"],["oval","Oval"]],ORNAMENT_STYLES:[["none","None"]],async renderArea(t,a){renderCalls.push(a.monogramStyle);return{};}};
 const src=fs.readFileSync(path.join(__dirname,"public/studio/personalization.js"),"utf8").replace("window.StudioPersonalization = { render, openItem, openProductSetup };","window.StudioPersonalization = { typographyControls };");
 vm.runInNewContext(src,context);
 let selected;
 const controls=context.window.StudioPersonalization.typographyControls({},v=>{selected=v;},()=>true,()=>({font:"Georgia",sample:"ERI"}));
 await Promise.resolve();
 assert.equal(new Set(renderCalls).size,6);
 const circle=all.find(el=>el.tag==="button"&&el.attrs["aria-label"]==="Circle");
 circle.fire("click");
 assert.equal(selected.monogramStyle,"circle");
 assert.equal(controls.value().monogramStyle,"circle");
 assert.equal(circle.attrs["aria-pressed"],"true");
 const classic=all.find(el=>el.tag==="button"&&el.attrs["aria-label"]==="Classic");
 assert.equal(classic.attrs["aria-pressed"],"false");
 const dropdown=all.find(el=>el.tag==="select"&&el.attrs["aria-label"]==="Monogram style");
 dropdown.value="diamond";dropdown.fire("change");
 assert.equal(controls.value().monogramStyle,"diamond");
});

test("expanded monogram presets persist, and vector alphabet works for all A–Z",()=>{
  const vm=require("node:vm"),context={window:{}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,"public/personalize.js"),"utf8"),context);
  const R=context.window.IconicPersonalize;
  assert.equal(R.MONOGRAM_STYLES.length,77);
  for(const [monogramStyle] of R.MONOGRAM_STYLES){
    const area=P.cleanTemplate({name:"Monogram",areas:[{layout:"monogram",monogramStyle}]}).areas[0];
    assert.equal(area.monogramStyle,monogramStyle);
  }
  let strokes=0;
  const ctx={save(){},restore(){},translate(){},beginPath(){},closePath(){},fill(){strokes++;},moveTo(x,y){assert.ok(Number.isFinite(x)&&Number.isFinite(y));},lineTo(x,y){assert.ok(Number.isFinite(x)&&Number.isFinite(y));},bezierCurveTo(...coords){assert.ok(coords.every(Number.isFinite));},ellipse(...coords){assert.ok(coords.every(Number.isFinite));},stroke(){strokes++;},fillText(){throw Error("Expected vector glyph");}};
  for(const style of R.PREMIUM_MONOGRAMS)for(const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ"){
    strokes=0;R.drawArtwork(ctx,{layout:"monogram",monogramStyle:style},[{field:{type:"monogram"},value:letter}],[],"Georgia","#123456","700",300,200);assert.ok(strokes>0);
  }
});

test("font choices are grouped by type, alphabetized, and retain original option pricing",()=>{
 const vm=require("node:vm"),context={window:{}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,"public/personalize.js"),"utf8"),context);
 const R=context.window.IconicPersonalize,groups=R.groupFontOptions(P.FONTS);
 const fonts=groups.flatMap(g=>Array.from(g[1],o=>o.value));
 assert.equal(fonts.length,P.FONTS.length);assert.equal(new Set(fonts).size,P.FONTS.length);
 assert.ok(!groups.some(g=>g[0]==="Other fonts"));
 for(const [,items] of groups)assert.equal(Array.from(items,o=>o.value).join("|"),Array.from(items,o=>o.value).sort((a,b)=>a.localeCompare(b)).join("|"));
 assert.ok(groups.find(g=>g[0]==="Script & calligraphy")[1].some(o=>o.value==="Pinyon Script"));
 const priced=R.groupFontOptions([{value:"Great Vibes",label:"Formal",price:5}]);
 assert.equal(priced[0][1][0].label,"Formal");assert.equal(priced[0][1][0].price,5);
});

test("stacked monograms measure close columns for narrow and wide initials",()=>{
 const vm=require("node:vm"),context={window:{}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,"public/personalize.js"),"utf8"),context);
 const R=context.window.IconicPersonalize;
 const ctx={font:"",measureText(t){const size=Number(this.font.match(/([0-9.]+)px/)?.[1]||100),w=size*(t==="I"?.18:t==="W"?.85:.5);return {width:w,actualBoundingBoxLeft:w/2,actualBoundingBoxRight:w/2,actualBoundingBoxAscent:size*.35,actualBoundingBoxDescent:size*.35};}};
 for(const letters of ["IWI","WIW","ERI"]){
   const rows=R.stackedMonogramLayout(ctx,[...letters],"Georgia","700",300,200,0);
   assert.equal(rows[0].x,rows[1].x);
   const left=Math.min(...rows.map(r=>r.x-r.w/2)),right=Math.max(...rows.map(r=>r.x+r.w/2));
   assert.ok(Math.abs((left+right)/2-150)<1e-6);
   const gap=rows[2].x-rows[2].w/2-Math.max(rows[0].x+rows[0].w/2,rows[1].x+rows[1].w/2);
   assert.ok(gap>0&&gap<20);
 }
});

test("heirloom presets are categorized, keep two- and three-letter initials and export real vector artwork",async()=>{
  const vm=require("node:vm"),context={window:{},Blob,document:{createElement(){return{getContext(){return{font:"",measureText(t){const size=Number(this.font.match(/([0-9.]+)px/)?.[1]||100);return{width:size*.6,actualBoundingBoxLeft:size*.3,actualBoundingBoxRight:size*.3,actualBoundingBoxAscent:size*.35,actualBoundingBoxDescent:size*.35};}}}}}}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,"public/personalize.js"),"utf8"),context);
  const R=context.window.IconicPersonalize;
  assert.equal(R.HEIRLOOM_MONOGRAMS.length,24);
  assert.equal(new Set(R.MONOGRAM_GROUPS.flatMap(g=>g[1])).size,29);
  assert.equal(R.PREMIUM_MONOGRAMS.length,45);
  for(const style of R.PREMIUM_MONOGRAMS)for(const value of ["JD","JDA","IWI","QXZ","WWW"]){
    const a={id:"sample",label:style,layout:"monogram",monogramStyle:style,widthIn:3,heightIn:2,defaults:{font:R.MONOGRAM_FONTS[style]||"Georgia",color:"#85274e"}};
    const blob=R.svgForArea({fields:[{id:"sample",type:"monogram",area:"sample"}]},a,{sample:value});
    const svg=await blob.text();assert.ok(!/NaN|Infinity/.test(svg),style);
    assert.match(svg,/<path /);assert.ok(!svg.includes("<text "));
    if(R.PREMIUM_PRESETS[style].mode==="weave"){assert.match(svg,/<mask id=/);assert.match(svg,/mask="url\(#monogram-cut-/);}
    assert.equal(P.cleanTemplate({name:"Test",areas:[a]}).areas[0].monogramStyle,style);
  }
});


test("laptop product preview remains a separate sticky panel and scales to the true mockup aspect ratio",()=>{
 const js=fs.readFileSync(path.join(__dirname,"public/studio/personalization.js"),"utf8");
 const css=fs.readFileSync(path.join(__dirname,"public/studio/studio.css"),"utf8");
 assert.match(js,/class:"stack pz-quick-preview"/);
 assert.match(js,/class:"stack pz-quick-controls"/);
 assert.match(js,/cap\*img\.naturalWidth\/img\.naturalHeight/);
 assert.match(js,/ro\.observe\(stageWrap\)/);
 assert.match(css,/\.pz-quick-preview\s*\{\s*position:sticky;\s*top:0/);
 assert.match(css,/\.drawer:has\(\.pz-quick-grid\)/);
});

test("approved JDA cipher artwork uses the original traced silhouette in both preview drawing and SVG",async()=>{
  const vm=require("node:vm"),context={window:{},Blob,document:{createElement(){return{getContext(){return{}}}}}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,"public/personalize.js"),"utf8"),context);
  const R=context.window.IconicPersonalize,ids=R.PREMIUM_MONOGRAMS.filter(id=>id.startsWith("cipher_"));
  assert.equal(ids.length,5);
  const shapes=new Set();
  for(const monogramStyle of ids){
    const area={id:"sample",layout:"monogram",monogramStyle,widthIn:3,heightIn:2,defaults:{font:"Georgia",color:"#123456"}};
    const template={fields:[{id:"sample",type:"monogram",area:"sample"}]};
    const svg=await R.svgForArea(template,area,{sample:"JDA"}).text();
    assert.match(svg,/fill="#123456" fill-rule="evenodd"/);
    const pathData=svg.match(/<path d="([^"]+)"/)[1];
    assert.ok(pathData.length>1000);
    assert.ok(!/NaN|Infinity/.test(svg));
    assert.equal((svg.match(/<path /g)||[]).length,1);
    shapes.add(pathData);
    const lower=await R.svgForArea(template,area,{sample:"jda"}).text();
    assert.equal(svg,lower);
    const other=await R.svgForArea(template,area,{sample:"ERI"}).text();
    assert.notEqual(other,svg);
    assert.ok(!/NaN|Infinity/.test(other));
    const trace=[];
    const ctx={save(){},restore(){},translate(){},beginPath(){},closePath(){trace.push("Z");},moveTo(x,y){trace.push("M");assert.ok(x>=0&&x<=288&&y>=0&&y<=192);},lineTo(x,y){trace.push("L");assert.ok(x>=0&&x<=288&&y>=0&&y<=192);},fill(rule){assert.equal(rule,"evenodd");},stroke(){throw Error("Expected original silhouette");}};
    R.drawArtwork(ctx,area,[{field:{type:"monogram"},value:"JDA"}],[],"Georgia","#123456","700",288,192);
    assert.equal(trace.join(""),pathData.match(/[MLZ]/g).join(""));
  }
  assert.equal(shapes.size,5);
});


test("owner-retired monograms are excluded from all picker groups without deleting saved artwork",()=>{
  const vm=require("node:vm"),context={window:{}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,"public/personalize.js"),"utf8"),context);
  const R=context.window.IconicPersonalize;
  const retired=["Fleur de Paris","Arabesque interlace","Calligraphic stack","Élan","Regency","Prima","Gothic revival","Florentine cartouche","Adorned initials","Filigree","Royal cameo","Botanical garland","Fleur interlace","Oval cameo","Modern seal","Diamond emblem","Estate crest","Deco architectural"];
  const visible=R.MONOGRAM_GROUPS.flatMap(g=>g[1]);
  const labels=new Map(R.MONOGRAM_STYLES);
  for(const label of retired){
    const ids=R.MONOGRAM_STYLES.filter(([,name])=>name===label).map(([id])=>id);
    assert.equal(ids.length,1,label);
    const id=ids[0];
    assert.ok(!visible.includes(id),label);
    assert.ok(R.PREMIUM_PRESETS[id],label);
    assert.equal(P.cleanTemplate({name:"Existing product",areas:[{layout:"monogram",monogramStyle:id}]}).areas[0].monogramStyle,id);
  }
  assert.equal(visible.length,29);
  assert.equal(new Set(visible).size,29);
  assert.ok(R.MONOGRAM_GROUPS.every(([,ids])=>ids.length>0));
  assert.equal(R.MONOGRAM_GROUPS[0][0],"Bespoke heirloom");
  assert.equal(R.MONOGRAM_GROUPS[0][1].length,5);
  assert.ok(visible.every(id=>!retired.includes(labels.get(id))));
});
