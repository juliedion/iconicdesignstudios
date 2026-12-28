"use strict";

// Routes for the Customer Personalization Engine.
//   Studio (signed in):  /api/studio/personalization/…
//   Storefront (public): /api/personalize/…  — answers only when personalization is switched on for customers,
//                        or for the signed-in owner (preview), so it stays invisible to shoppers until approved.

const crypto = require("node:crypto");
const P = require("./personalization");
const CF = require("./customer-files");
const S = require("./personalization-service");
const auth = require("./auth");
const shopify = require("./shopify-admin");
const { redact } = require("./redact");

const { PersonalizationError } = P;
const json = (v) => JSON.stringify(v ?? null);
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const isUuid = (v) => new RegExp(`^${UUID}$`).test(String(v || ""));

// ---------- Studio ----------
async function handlePersonalizationStudio({ request, route, url, env, fetchImpl, db, repo, send, readJson, readBody, response }) {
  if (!route.startsWith("/personalization")) return false;
  const method = request.method;
  const q = (text, params) => db.query(text, params);
  const one = async (p) => (await p)[0] || null;

  // ---- overview & settings ----
  if (route === "/personalization/overview" && method === "GET") {
    const counts = Object.fromEntries((await q("SELECT status, count(*)::int AS n FROM personalizations GROUP BY status")).map((r) => [r.status, r.n]));
    const s = await S.settings(repo);
    await send(response, 200, {
      statuses: P.STATUSES, counts, settings: s, keyStatus: CF.keyStatus(env), keys: await S.keyReport(env, db).catch(() => null),
      lastOrderCheck: await repo.getSetting("personalization_last_order_check", null),
      orderIssues: ((await repo.getSetting("personalization_order_issues", [])) || []).slice(0, 50),
      quotes: Object.fromEntries((await q("SELECT status, count(*)::int AS n FROM quote_requests GROUP BY status")).map((r) => [r.status, r.n])),
      fieldTypes: P.FIELD_TYPES, ruleKinds: P.RULE_KINDS, decorations: P.DECORATION_LABELS, fonts: P.FONTS, colors: P.BRAND_COLORS,
      starters: Object.entries(P.STARTERS).map(([key, t]) => ({ key, name: t.name, category: t.category })),
      quoteKinds: P.QUOTE_KINDS, limits: { maxLevels: P.MAX_LEVELS, maxOptions: P.SHOPIFY_MAX_OPTIONS, maxVariants: P.SHOPIFY_MAX_VARIANTS }
    });
    return true;
  }
  if (route === "/personalization/settings" && method === "PUT") {
    const body = await readJson(request);
    const s = await S.settings(repo);
    const next = { ...s };
    if (typeof body.enabled === "boolean" && body.enabled !== s.enabled) {
      if (body.enabled && body.confirm !== true) throw new PersonalizationError(400, "Confirm switching personalization on for customers.");
      if (body.enabled && CF.keyStatus(env) === "missing") throw new PersonalizationError(400, "Add CUSTOMER_FILES_KEY in Vercel first.");
      next.enabled = body.enabled;
    }
    if (typeof body.quotes === "boolean" && body.quotes !== s.quotes) {
      if (body.quotes && body.confirm !== true) throw new PersonalizationError(400, "Confirm switching quote requests on for customers.");
      next.quotes = body.quotes;
    }
    if (body.retention) {
      const days = (v, min, max, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
      next.retention = { unorderedDays: days(body.retention.unorderedDays, 1, 365, s.retention.unorderedDays), completedDays: days(body.retention.completedDays, 30, 3650, s.retention.completedDays) };
    }
    if (Array.isArray(body.verifiedSuppliers)) next.verifiedSuppliers = body.verifiedSuppliers.filter((v) => ["yoycol"].includes(v));
    await repo.setSetting("personalization", next);
    await repo.logApproval("setting", "personalization", "change", "approved", null, { enabled: next.enabled, quotes: next.quotes, retention: next.retention, verifiedSuppliers: next.verifiedSuppliers });
    await send(response, 200, { settings: next });
    return true;
  }

  // ---- templates ----
  if (route === "/personalization/templates" && method === "GET") {
    const rows = await q(`SELECT t.*, (SELECT count(*)::int FROM personalization_assignments a WHERE a.template_id = t.id) AS assignments,
      (SELECT count(*)::int FROM personalization_products pp WHERE pp.template_id = t.id) AS products FROM personalization_templates t WHERE t.status <> 'archived' OR $1 ORDER BY t.updated_at DESC`, [url.searchParams.get("archived") === "1"]);
    await send(response, 200, { templates: rows });
    return true;
  }
  if (route === "/personalization/templates" && method === "POST") {
    const body = await readJson(request);
    const input = body.starter ? P.starter(body.starter) : P.cleanTemplate(body);
    if (!input) throw new PersonalizationError(400, "Unknown starter template.");
    const t = P.cleanTemplate({ ...input, name: body.name || input.name });
    const row = await one(q(`INSERT INTO personalization_templates (name, category, description, fields, areas, pricing, settings) VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7::jsonb) RETURNING *`,
      [t.name, t.category, t.description, json(t.fields), json(t.areas), json(t.pricing), json(t.settings)]));
    await send(response, 201, { template: row });
    return true;
  }
  const tMatch = route.match(new RegExp(`^/personalization/templates/(${UUID})(/duplicate)?$`));
  if (tMatch) {
    const current = await one(q("SELECT * FROM personalization_templates WHERE id = $1", [tMatch[1]]));
    if (!current) throw new PersonalizationError(404, "Template not found.");
    if (tMatch[2] && method === "POST") {
      const row = await one(q(`INSERT INTO personalization_templates (name, category, description, fields, areas, pricing, settings) SELECT name || ' (copy)', category, description, fields, areas, pricing, settings FROM personalization_templates WHERE id = $1 RETURNING *`, [current.id]));
      await send(response, 201, { template: row });
      return true;
    }
    if (method === "GET") { await send(response, 200, { template: current }); return true; }
    if (method === "PUT") {
      const body = await readJson(request);
      const t = P.cleanTemplate({ name: current.name, category: current.category, description: current.description, fields: current.fields, areas: current.areas, pricing: current.pricing, settings: current.settings, ...body });
      const status = ["draft", "ready", "archived"].includes(body.status) ? body.status : current.status;
      const changed = json(t.fields) !== json(current.fields) || json(t.areas) !== json(current.areas) || json(t.pricing) !== json(current.pricing);
      const row = await one(q(`UPDATE personalization_templates SET name = $2, category = $3, description = $4, fields = $5::jsonb, areas = $6::jsonb, pricing = $7::jsonb, settings = $8::jsonb, status = $9,
        version = version + $10, updated_at = now() WHERE id = $1 RETURNING *`, [current.id, t.name, t.category, t.description, json(t.fields), json(t.areas), json(t.pricing), json(t.settings), status, changed ? 1 : 0]));
      await send(response, 200, { template: row, versionChanged: changed });
      return true;
    }
    if (method === "DELETE") {
      await q("UPDATE personalization_templates SET status = 'archived', updated_at = now() WHERE id = $1", [current.id]);
      await send(response, 200, { archived: true });
      return true;
    }
  }
  // Live check of a template while editing: validation + charges for sample values, and its price levels.
  if (route === "/personalization/templates/preview" && method === "POST") {
    const body = await readJson(request);
    const t = P.cleanTemplate(body.template || {});
    const check = P.validateSubmission(t, body.values || {}, { method: body.method || null, rightsConfirmed: true, files: Object.fromEntries(t.fields.filter((f) => P.FIELD_TYPES[f.type].kind === "upload" && body.values?.[f.id]).map((f) => [f.id, { id: "sample", format: f.allowed[0], checks: { errors: [], warnings: [] } }])) });
    const charges = P.computeCharges(t, check.values, { method: body.method || null, quantity: Number(body.quantity) || 1, wantsProof: body.wantsProof === true });
    let levels = null;
    try { levels = P.planLevels(t, { baseVariantCount: Number(body.variantCount) || 1, methods: body.method ? [body.method] : [] }); } catch (error) { levels = { problems: [error.message], levels: [] }; }
    await send(response, 200, { template: t, check, charges, levels, summary: P.summarize(t, check.values) });
    return true;
  }

  // ---- assignments ----
  if (route === "/personalization/assignments" && method === "GET") {
    await send(response, 200, { assignments: await q(`SELECT a.*, t.name AS template_name, cp.name AS product_name, cp.code AS product_code, dc.name AS collection_name
      FROM personalization_assignments a JOIN personalization_templates t ON t.id = a.template_id
      LEFT JOIN customized_products cp ON a.scope = 'product' AND cp.id::text = a.target LEFT JOIN design_collections dc ON a.scope = 'collection' AND dc.id::text = a.target ORDER BY a.scope, a.target`) });
    return true;
  }
  if (route === "/personalization/assignments" && method === "POST") {
    const body = await readJson(request);
    if (!isUuid(body.templateId)) throw new PersonalizationError(400, "Choose a template.");
    if (!["product", "category", "collection"].includes(body.scope)) throw new PersonalizationError(400, "Choose products, a category or a collection.");
    const target = String(body.target || "").trim().slice(0, 120);
    if (!target) throw new PersonalizationError(400, "Choose what to assign it to.");
    const row = await one(q(`INSERT INTO personalization_assignments (template_id, scope, target) VALUES ($1, $2, $3) ON CONFLICT (scope, target) DO UPDATE SET template_id = EXCLUDED.template_id RETURNING *`, [body.templateId, body.scope, body.scope === "category" ? target.toLowerCase() : target]));
    await send(response, 201, { assignment: row });
    return true;
  }
  const aMatch = route.match(new RegExp(`^/personalization/assignments/(${UUID})$`));
  if (aMatch && method === "DELETE") { await q("DELETE FROM personalization_assignments WHERE id = $1", [aMatch[1]]); await send(response, 200, { removed: true }); return true; }

  // ---- products ----
  if (route === "/personalization/products" && method === "GET") {
    const rows = await q(`SELECT cp.id FROM customized_products cp WHERE cp.status IS DISTINCT FROM 'archived' ORDER BY cp.updated_at DESC LIMIT 300`);
    const out = [];
    for (const { id } of rows) {
      const c = await repo.getCustomized(id);
      const plan = await S.productPlan(db, repo, c);
      const pp = await one(q("SELECT * FROM personalization_products WHERE customized_product_id = $1", [id]));
      const mapping = await one(q("SELECT shopify_product_gid FROM shopify_mappings WHERE customized_product_id = $1 AND shopify_product_gid IS NOT NULL LIMIT 1", [id]));
      const synced = pp?.plan?.syncedLevels || null;
      const current = (plan.plan?.levels || []).map((l) => l.label);
      out.push({
        id, code: c.code, name: c.name, supplier: c.supplier_name, collectionId: c.collection_id, template: plan.template ? { id: plan.template.id, name: plan.template.name, status: plan.template.status } : null,
        source: plan.source, enabled: plan.enabled, method: plan.method, methodLabel: P.DECORATION_LABELS[plan.method], route: plan.route, capability: plan.capability, plan: plan.plan,
        overrides: plan.overrides || {}, shopifyDraft: Boolean(mapping), needsShopifyUpdate: Boolean(mapping) && plan.enabled && json(synced || []) !== json(current)
      });
    }
    await send(response, 200, { products: out });
    return true;
  }
  const ppMatch = route.match(new RegExp(`^/personalization/products/(${UUID})$`));
  if (ppMatch && method === "GET") {
    const c = await repo.getCustomized(ppMatch[1]);
    if (!c || c.status === "archived") throw new PersonalizationError(404, "Active product not found.");
    const sp = await repo.getSupplierProduct(c.supplier_product_id);
    const plan = await S.productPlan(db, repo, c);
    await send(response, 200, { product: { id: c.id, name: c.name, code: c.code, status: c.status,
      mockups: c.status === "mockup_ready" ? c.mockups || [] : [], printAreas: sp?.print_areas || [] },
      ...plan });
    return true;
  }
  if (ppMatch && method === "PUT") {
    const c = await repo.getCustomized(ppMatch[1]);
    if (!c || c.status === "archived") throw new PersonalizationError(404, "Active product not found.");
    const body = await readJson(request);
    // Do not let a Studio toggle imply an unverified supplier can fulfill a personalized item.
    if (body.enabled === true && (await S.productPlan(db, repo, c)).capability.status !== "supported") {
      throw new PersonalizationError(400, "Supplier personalization fulfillment is not verified. Save the setup without enabling it.");
    }
    const existing = await one(q("SELECT * FROM personalization_products WHERE customized_product_id = $1", [c.id]));
    const templateId = body.templateId === null ? null : isUuid(body.templateId) ? body.templateId : existing?.template_id || null;
    const overrides = body.overrides && typeof body.overrides === "object"
      ? Object.fromEntries(Object.entries(body.overrides).filter(([k, v]) => /^[a-z0-9_]{1,40}$/.test(k) && v !== "" && v !== null && Number.isFinite(Number(v))).map(([k, v]) => [k, Math.max(0, Math.min(10000, Math.round(Number(v) * 100) / 100))]))
      : existing?.plan?.overrides || {};
    await q(`INSERT INTO personalization_products (customized_product_id, enabled, template_id, plan) VALUES ($1, false, $2, $3::jsonb)
      ON CONFLICT (customized_product_id) DO UPDATE SET template_id = $2, plan = personalization_products.plan || $3::jsonb, updated_at = now()`, [c.id, templateId, json({ overrides })]);
    const plan = await S.productPlan(db, repo, c);
    let enabled = existing?.enabled || false;
    if (typeof body.enabled === "boolean") {
      if (body.enabled) {
        if (!plan.template) throw new PersonalizationError(400, "Assign a personalization template first.");
        if (plan.template.status !== "ready") throw new PersonalizationError(400, "Mark the template “ready” first.");
        if (!plan.plan.ok) throw new PersonalizationError(400, plan.plan.problems[0]);
      }
      enabled = body.enabled;
    }
    await q("UPDATE personalization_products SET enabled = $2, levels = $3::jsonb, updated_at = now() WHERE customized_product_id = $1", [c.id, enabled, json(plan.plan?.levels || [])]);
    await repo.logApproval("customized_product", c.id, "personalization", "approved", null, { enabled, templateId, levels: (plan.plan?.levels || []).length });
    await send(response, 200, { enabled, plan: (await S.productPlan(db, repo, c)).plan, note: plan.plan?.paid ? "Update the Shopify draft (Products → Shopify draft) to add the Personalization price levels." : null });
    return true;
  }

  // ---- personalizations (orders) ----
  if (route === "/personalization/items" && method === "GET") {
    const where = [];
    const params = [];
    const status = url.searchParams.get("status");
    if (status && P.STATUSES[status]) { params.push(status); where.push(`p.status = $${params.length}`); }
    else if (url.searchParams.get("include") !== "all") where.push("p.status NOT IN ('pending', 'expired')");
    const term = String(url.searchParams.get("q") || "").trim().slice(0, 80);
    if (term) { params.push(`%${term.toLowerCase()}%`); where.push(`(lower(p.ref) LIKE $${params.length} OR lower(coalesce(p.summary, '')) LIKE $${params.length} OR lower(coalesce(p.order_name, '')) LIKE $${params.length} OR lower(coalesce(cp.name, '')) LIKE $${params.length})`); }
    if (isUuid(url.searchParams.get("bulk"))) { params.push(url.searchParams.get("bulk")); where.push(`p.bulk_id = $${params.length}`); }
    if (isUuid(url.searchParams.get("product"))) { params.push(url.searchParams.get("product")); where.push(`p.customized_product_id = $${params.length}`); }
    const rows = await q(`SELECT p.id, p.ref, p.status, p.summary, p.order_name, p.quantity, p.color, p.size, p.decoration, p.proof_required, p.hold_reason, p.level, p.bulk_id, p.created_at, p.updated_at,
        cp.name AS product_name, cp.code AS product_code,
        (SELECT count(*)::int FROM customer_files f WHERE f.personalization_id = p.id AND f.deleted_at IS NULL AND f.role = 'original') AS uploads,
        (SELECT count(*)::int FROM customer_files f WHERE f.personalization_id = p.id AND f.deleted_at IS NULL AND f.role = 'production') AS production_files
      FROM personalizations p LEFT JOIN customized_products cp ON cp.id = p.customized_product_id ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY p.updated_at DESC LIMIT 300`, params);
    await send(response, 200, { items: rows });
    return true;
  }
  const iMatch = route.match(new RegExp(`^/personalization/items/(${UUID})(?:/(status|proof|files))?$`));
  if (iMatch) {
    const p = await one(q("SELECT * FROM personalizations WHERE id = $1", [iMatch[1]]));
    if (!p) throw new PersonalizationError(404, "Not found.");
    const section = iMatch[2];
    if (!section && method === "GET") {
      const template = p.template_id ? await one(q("SELECT * FROM personalization_templates WHERE id = $1", [p.template_id])) : null;
      const c = p.customized_product_id ? await repo.getCustomized(p.customized_product_id) : null;
      const product = c ? await repo.getSupplierProduct(c.supplier_product_id) : null;
      await send(response, 200, {
        item: p, template, product: c ? { id: c.id, code: c.code, name: c.name, printAreas: product?.print_areas || [] } : null,
        files: await q("SELECT id, role, content_type, file_name, bytes, width, height, has_alpha, checks, meta, uploader, rights_confirmed, retain_until, deleted_at, created_at FROM customer_files WHERE personalization_id = $1 ORDER BY created_at", [p.id]),
        events: await q("SELECT status, note, actor, created_at FROM personalization_events WHERE personalization_id = $1 ORDER BY id DESC", [p.id]),
        proofs: await q("SELECT id, version, file_id, status, note, response, expires_at, responded_at, created_at FROM personalization_proofs WHERE personalization_id = $1 ORDER BY version DESC", [p.id]),
        statuses: P.STATUSES, next: P.TRANSITIONS[p.status] || []
      });
      return true;
    }
    if (section === "status" && method === "POST") {
      const body = await readJson(request);
      await send(response, 200, { item: await S.setStatus(db, p, body.status, body.note) });
      return true;
    }
    if (section === "proof" && method === "POST") {
      const body = await readJson(request);
      const origin = /^https?:\/\/[a-z0-9.:-]+$/i.test(String(request.headers.origin || "")) ? request.headers.origin : "https://www.iconicdesignshoppe.com";
      await send(response, 201, await S.createProof({ db, p, fileId: body.fileId, note: body.note, origin }));
      return true;
    }
    if (section === "files" && method === "POST") {
      // Studio-made production or proof files (encrypted in the browser, like customer uploads).
      const body = await readJson(request);
      const role = ["production", "proof"].includes(body.role) ? body.role : null;
      if (!role) throw new PersonalizationError(400, "Choose production or proof.");
      S.assertProducible(p);
      const file = await S.finalizeFile({ env, db, fetchImpl, body, prefix: "studio", role, uploader: "studio", personalizationId: p.id, rules: { allowed: role === "production" ? ["png", "svg", "pdf"] : ["png", "jpg"], maxBytes: CF.MAX_UPLOAD_BYTES }, retainDays: 3650 });
      await q("UPDATE customer_files SET retain_until = NULL, meta = meta || $2::jsonb WHERE id = $1", [file.id, json({ area: String(body.area || "").slice(0, 40) || null, dpi: Number(body.dpi) || null, widthIn: Number(body.widthIn) || null, heightIn: Number(body.heightIn) || null, kind: String(body.kind || "").slice(0, 40) || null })]);
      await S.event(db, p.id, p.status, `${role === "production" ? "Production" : "Proof"} file added (${file.format.toUpperCase()}${body.area ? `, ${body.area}` : ""})`);
      await send(response, 201, { file });
      return true;
    }
  }

  const pdfMatch = route.match(new RegExp(`^/personalization/items/(${UUID})/files/(${UUID})/production$`));
  if (pdfMatch && method === "POST") {
    const p = await one(q("SELECT * FROM personalizations WHERE id = $1", [pdfMatch[1]]));
    if (!p) throw new PersonalizationError(404, "Not found.");
    await send(response, 200, await S.approvePdfForProduction({ env, fetchImpl, db, p, fileId: pdfMatch[2] }));
    return true;
  }

  // ---- encryption key status & rotation (never shows a key) ----
  if (route === "/personalization/keys" && method === "GET") {
    await send(response, 200, await S.keyReport(env, db));
    return true;
  }
  if (route === "/personalization/keys/rewrap" && method === "POST") {
    const body = await readJson(request);
    if (body.confirm !== true) throw new PersonalizationError(400, "Confirm re-wrapping the file keys first.");
    const result = await S.rewrapFiles({ env, db });
    await repo.logApproval("customer_files", "keys", "rewrap", "approved", null, { moved: result.moved, failed: result.failed });
    await send(response, 200, result);
    return true;
  }

  // ---- files: direct-upload tokens, local uploads, decryption keys ----
  if (route === "/personalization/upload-token" && method === "POST") {
    await send(response, 200, await S.presignCustomerUpload({ request, body: await readJson(request), env, prefix: "studio" }));
    return true;
  }
  if (route === "/personalization/upload-local" && method === "POST") {
    await send(response, 200, S.saveLocalCiphertext(env, "studio", await readBody(request, CF.MAX_UPLOAD_BYTES + 16)));
    return true;
  }
  const fMatch = route.match(new RegExp(`^/personalization/files/(${UUID})/(key|raw)$`));
  if (fMatch && method === "GET") {
    const file = await one(q("SELECT * FROM customer_files WHERE id = $1 AND deleted_at IS NULL", [fMatch[1]]));
    if (!file) throw new PersonalizationError(404, "File not found (it may have been removed after the retention period).");
    if (fMatch[2] === "raw") {
      if (file.storage !== "local") throw new PersonalizationError(400, "Use the signed link.");
      const body = require("node:fs").readFileSync(S.localPath(env, file.storage_key));
      response.writeHead(200, { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'" });
      response.end(body);
      return true;
    }
    await repo.logApproval("customer_file", file.id, "open", "approved", null, { role: file.role });
    await send(response, 200, await S.fileKeyFor(env, file, `/api/studio/personalization/files/${file.id}/raw`));
    return true;
  }

  // ---- orders: check Shopify orders (read_orders), nothing is changed in Shopify ----
  if (route === "/personalization/orders/check" && method === "POST") {
    if (!shopify.adminConfig(env).configured) throw new PersonalizationError(503, "Shopify Admin access isn't set up.");
    try {
      await send(response, 200, await S.syncOrders({ env, fetchImpl, db, repo }));
    } catch (error) {
      if (/access|scope|denied|read_orders/i.test(error.message)) throw new PersonalizationError(403, "The Studio needs the read_orders permission to check orders. Add it in the app's next version (see Settings → Shopify connection).");
      throw error;
    }
    return true;
  }

  // ---- retention ----
  if (route === "/personalization/retention" && method === "GET") {
    const c = await S.retentionCandidates(db, repo);
    await send(response, 200, { settings: c.settings, files: c.files.length, bytes: c.bytes, expire: c.expire.length, sample: c.files.slice(0, 20).map((f) => ({ role: f.role, ref: f.ref, status: f.status, created_at: f.created_at })) });
    return true;
  }
  if (route === "/personalization/retention" && method === "POST") {
    const body = await readJson(request);
    if (body.confirm !== true) throw new PersonalizationError(400, "Review the list and confirm the deletion first.");
    await send(response, 200, await S.applyRetention({ env, db, repo }));
    return true;
  }

  // ---- quotes ----
  if (route === "/personalization/quotes" && method === "GET") {
    await send(response, 200, { quotes: await q("SELECT * FROM quote_requests ORDER BY created_at DESC LIMIT 300") });
    return true;
  }
  const qMatch = route.match(new RegExp(`^/personalization/quotes/(${UUID})(/draft-order)?$`));
  if (qMatch) {
    const quote = await one(q("SELECT * FROM quote_requests WHERE id = $1", [qMatch[1]]));
    if (!quote) throw new PersonalizationError(404, "Quote not found.");
    if (!qMatch[2] && method === "GET") {
      const files = await q("SELECT id, content_type, file_name, bytes, width, height, checks, meta FROM customer_files WHERE quote_id = $1 AND deleted_at IS NULL", [quote.id]);
      await send(response, 200, { quote, files });
      return true;
    }
    if (!qMatch[2] && method === "PUT") {
      const body = await readJson(request);
      const status = ["new", "reviewing", "quoted", "draft_order_created", "won", "lost", "archived"].includes(body.status) ? body.status : quote.status;
      const next = body.quote ? { lines: S.cleanQuoteLines(body.quote.lines), note: String(body.quote.note || "").slice(0, 1000) } : quote.quote;
      const row = await one(q("UPDATE quote_requests SET status = $2, quote = $3::jsonb, notes = $4, updated_at = now() WHERE id = $1 RETURNING *", [quote.id, status, json(next), body.notes !== undefined ? String(body.notes).slice(0, 2000) : quote.notes]));
      await send(response, 200, { quote: row });
      return true;
    }
    if (qMatch[2] && method === "POST") {
      const body = await readJson(request);
      if (body.confirm !== true) throw new PersonalizationError(400, "Confirm creating the Shopify draft order.");
      if (!shopify.adminConfig(env).configured) throw new PersonalizationError(503, "Shopify Admin access isn't set up.");
      try {
        await send(response, 200, await S.quoteDraftOrder({ env, fetchImpl, db, quote }));
      } catch (error) {
        if (/access|scope|denied/i.test(error.message)) throw new PersonalizationError(403, "The Studio needs the write_draft_orders permission for quotes (see Settings → Shopify connection).");
        throw error;
      }
      await repo.logApproval("quote", quote.ref, "draft_order", "approved");
      return true;
    }
  }
  if (route === "/personalization/outbox" && method === "GET") {
    await send(response, 200, { messages: await q("SELECT * FROM outbox ORDER BY id DESC LIMIT 200") });
    return true;
  }
  if (route === "/personalization/bulk" && method === "GET") {
    await send(response, 200, { bulk: await q("SELECT b.*, cp.name AS product_name FROM personalization_bulk b LEFT JOIN customized_products cp ON cp.id = b.customized_product_id ORDER BY b.created_at DESC LIMIT 200") });
    return true;
  }
  throw new PersonalizationError(404, "Unknown personalization route.");
}

// ---------- storefront (public) ----------
const SESSION_COOKIE = "ids_ps";
function shopperSession(request, response) {
  const cookies = auth.parseCookies(request.headers.cookie || "");
  let value = cookies[SESSION_COOKIE];
  if (!/^[A-Za-z0-9_-]{32}$/.test(String(value || ""))) {
    value = crypto.randomBytes(24).toString("base64url");
    const secure = auth.isSecureRequest(request) ? "; Secure" : "";
    response.setHeader("Set-Cookie", `${SESSION_COOKIE}=${value}; Path=/api; HttpOnly; SameSite=Lax; Max-Age=${7 * 86400}${secure}`);
  }
  return S.sha(value);
}
function existingSession(request) {
  const value = auth.parseCookies(request.headers.cookie || "")[SESSION_COOKIE];
  return /^[A-Za-z0-9_-]{32}$/.test(String(value || "")) ? S.sha(value) : null;
}

// Per-instance limits (serverless instances don't share memory, so this slows abuse rather than stopping it).
const buckets = new Map();
function limit(request, name, max, windowMs) {
  const ip = String(request.headers["x-forwarded-for"] || request.socket?.remoteAddress || "").split(",")[0].trim();
  const key = `${name}:${ip}`;
  const now = Date.now();
  const b = buckets.get(key) || { n: 0, reset: now + windowMs };
  if (now > b.reset) { b.n = 0; b.reset = now + windowMs; }
  b.n += 1;
  buckets.set(key, b);
  if (buckets.size > 20000) buckets.clear();
  if (b.n > max) throw new PersonalizationError(429, "Too many requests. Please wait a few minutes and try again.");
}

function sendPublic(response, status, payload, extra = {}) {
  if (response.headersSent) return;
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex", ...extra });
  response.end(JSON.stringify(payload));
}

async function readRaw(request, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > max) throw new PersonalizationError(413, "That file is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function readPublicJson(request, max = 256 * 1024) {
  const raw = await readRaw(request, max);
  if (!raw.length) return {};
  try { return JSON.parse(raw.toString("utf8")); } catch { throw new PersonalizationError(400, "Invalid request."); }
}

async function handlePersonalizePublic(request, response, url, env, fetchImpl) {
  const { getDatabase } = require("./db");
  const { createRepo } = require("./repo");
  const method = request.method;
  const route = url.pathname.replace(/^\/api\/personalize/, "") || "/";
  try {
    const db = await getDatabase(env);
    const repo = createRepo(db);
    const s = await S.settings(repo);
    const owner = auth.isAuthenticated(request, env);
    const open = s.enabled || owner;

    // Proof links work independently of the storefront switch (they're only created by you, for real orders).
    const proofMatch = route.match(/^\/proof\/([A-Za-z0-9_-]{43})(\/image)?$/);
    if (proofMatch) {
      limit(request, "proof", 60, 10 * 60 * 1000);
      const found = await S.proofByToken(db, proofMatch[1]);
      if (!found) throw new PersonalizationError(404, "This proof link isn't valid.");
      const { proof, p } = found;
      if (proofMatch[2] && method === "GET") {
        if (proof.status === "superseded") throw new PersonalizationError(410, "A newer proof replaced this one.");
        const file = (await db.query("SELECT * FROM customer_files WHERE id = $1 AND deleted_at IS NULL", [proof.file_id]))[0];
        if (!file || file.bytes > 4 * 1024 * 1024) throw new PersonalizationError(404, "The proof image isn't available.");
        const body = await S.decryptStored(env, fetchImpl, file);
        response.writeHead(200, { "Content-Type": file.content_type, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'", "Referrer-Policy": "no-referrer" });
        response.end(body);
        return;
      }
      if (method === "GET") {
        sendPublic(response, 200, { ref: p.ref, product: p.product_name, summary: p.summary, version: proof.version, status: proof.status, note: proof.note, expires: proof.expires_at, response: proof.response, color: p.color, size: p.size, quantity: p.quantity }, { "Referrer-Policy": "no-referrer" });
        return;
      }
      if (method === "POST") {
        const body = await readPublicJson(request, 8 * 1024);
        sendPublic(response, 200, await S.respondToProof(db, proofMatch[1], body), { "Referrer-Policy": "no-referrer" });
        return;
      }
    }

    if (route === "/status" && method === "GET") {
      sendPublic(response, 200, { enabled: open, preview: !s.enabled && owner, quotes: s.quotes || owner, storage: require("./storage").storageMode(env) === "blob" ? "blob" : "local" });
      return;
    }

    if (route === "/quote" && method === "POST") {
      if (!(s.quotes || owner)) throw new PersonalizationError(404, "Not available.");
      limit(request, "quote", 8, 60 * 60 * 1000);
      const session = shopperSession(request, response);
      const body = await readPublicJson(request, 32 * 1024);
      if (body.website) { sendPublic(response, 201, { ref: P.newRef("Q") }); return; } // honeypot field: bots fill it
      const clean = P.cleanQuote(body);
      const ref = P.newRef("Q");
      const row = (await db.query("INSERT INTO quote_requests (ref, kind, contact, details) VALUES ($1, $2, $3::jsonb, $4::jsonb) RETURNING id, ref", [ref, clean.kind, json(clean.contact), json(clean.details)]))[0];
      if (clean.details.fileIds.length) await db.query("UPDATE customer_files SET quote_id = $1, retain_until = now() + interval '180 days' WHERE id = ANY($2::uuid[]) AND session_hash = $3 AND personalization_id IS NULL", [row.id, clean.details.fileIds, session]);
      await db.query(`INSERT INTO outbox (kind, reference, recipient, subject, body, status, reason) VALUES ('quote_received', $1, 'customer', $2, $3, 'not_sent', 'Development: emails are never sent')`,
        [ref, `We received your quote request (${ref})`, `Thank you! We'll review your ${P.QUOTE_KINDS[clean.kind].toLowerCase()} request and reply by email.`]);
      sendPublic(response, 201, { ref });
      return;
    }

    if (!open) throw new PersonalizationError(404, "Personalization isn't available yet.");
    const session = shopperSession(request, response);

    if (route === "/product" && method === "GET") {
      limit(request, "config", 300, 10 * 60 * 1000);
      const id = String(url.searchParams.get("id") || "");
      if (!/^gid:\/\/shopify\/Product\/\d+$/.test(id)) throw new PersonalizationError(400, "Invalid product.");
      const config = await S.storefrontConfig({ env, db, repo, productGid: id });
      if (!config) throw new PersonalizationError(404, "This product can't be personalized.");
      sendPublic(response, 200, { ...config, preview: !s.enabled && owner });
      return;
    }
    if (route === "/upload-token" && method === "POST") {
      limit(request, "upload", 40, 60 * 60 * 1000);
      if (CF.keyStatus(env) === "missing" || CF.keyStatus(env) === "invalid") throw new PersonalizationError(503, "Uploads aren't available right now.");
      sendPublic(response, 200, await S.presignCustomerUpload({ request, body: await readPublicJson(request, 8 * 1024), env, prefix: "incoming" }));
      return;
    }
    if (route === "/upload-local" && method === "POST") {
      limit(request, "upload", 40, 60 * 60 * 1000);
      sendPublic(response, 200, S.saveLocalCiphertext(env, "incoming", await readRaw(request, CF.MAX_UPLOAD_BYTES + 16)));
      return;
    }
    if (route === "/files" && method === "POST") {
      limit(request, "upload", 40, 60 * 60 * 1000);
      const body = await readPublicJson(request, 16 * 1024);
      let rules = { allowed: ["png", "jpg", "svg", "pdf"], maxBytes: CF.MAX_UPLOAD_BYTES };
      const role = body.role === "preview" ? "preview" : "original";
      if (role === "preview") rules = { allowed: ["png", "jpg"], maxBytes: 4 * 1024 * 1024 };
      else if (body.productId && body.fieldId) {
        const config = await S.storefrontConfig({ env, db, repo, productGid: String(body.productId) });
        const field = config?.template.fields.find((f) => f.id === body.fieldId && P.FIELD_TYPES[f.type].kind === "upload");
        if (!field) throw new PersonalizationError(400, "This upload isn't part of the product's personalization.");
        const area = config.template.areas.find((a) => a.id === field.area);
        rules = { allowed: field.allowed, maxBytes: Math.round(field.maxMB * 1024 * 1024), minDpi: field.minDpi, area, needsTransparency: field.type === "logo_upload" };
      }
      const s2 = await S.settings(repo);
      const file = await S.finalizeFile({ env, db, fetchImpl, body, prefix: "incoming", role, uploader: "customer", sessionHash: session, rules, retainDays: s2.retention.unorderedDays });
      sendPublic(response, 201, { file });
      return;
    }
    if (route === "/price" && method === "POST") {
      limit(request, "price", 600, 10 * 60 * 1000);
      const body = await readPublicJson(request);
      const r = await S.priceAndValidate({ db, repo, env, productGid: body.productId, baseVariantGid: body.variantId, values: body.values, quantity: body.quantity || 1, wantsProof: body.wantsProof, rightsConfirmed: body.rightsConfirmed, sessionHash: session })
        .catch((error) => { if (error.status === 409) return { conflict: error.message }; throw error; });
      if (r.conflict) { sendPublic(response, 200, { ok: false, errors: [{ field: null, message: r.conflict }] }); return; }
      sendPublic(response, 200, { ok: r.check.ok, errors: r.check.errors, warnings: r.check.warnings, charges: r.charges, level: r.level || null });
      return;
    }
    if (route === "/" && method === "POST") {
      limit(request, "create", 120, 60 * 60 * 1000);
      const body = await readPublicJson(request);
      const created = await S.createPersonalization({ db, repo, env, body, sessionHash: session });
      sendPublic(response, 201, { ref: created.personalization.ref, summary: created.personalization.summary, cartLines: created.cartLines, charges: created.charges, warnings: created.warnings });
      return;
    }
    if (route === "/bulk" && method === "POST") {
      limit(request, "bulk", 30, 60 * 60 * 1000);
      const body = await readPublicJson(request, 512 * 1024);
      sendPublic(response, 200, await S.bulkOrder({ db, repo, env, body, sessionHash: session, confirm: body.confirm === true }));
      return;
    }
    throw new PersonalizationError(404, "Not found.");
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status >= 500) console.error(redact(`Personalize request failed [${status}] ${method} ${route}: ${error?.stack || error}`));
    sendPublic(response, status, { error: status === 500 ? "Something went wrong. Please try again." : redact(error.message), ...(error.details ? { details: error.details } : {}) });
  }
}

module.exports = { handlePersonalizationStudio, handlePersonalizePublic, shopperSession, existingSession };
