"use strict";

// Research-to-merchandise workflows. The server owns state (resumable, duplicate-safe);
// browser-side steps (artwork and print-file rendering) report their results back here.
//
// Paid steps (Perplexity research and concepts, ~1¢ each) require confirm:true. Yoycol designs use the
// existing approval-gated endpoint; Shopify drafts require each item to be approved.

const perplexity = require("./research");
const { generateConcepts, sanitizeConcept } = require("./concepts");
const { MERCH_CATEGORIES } = require("./merch-categories");
const { pricingContext } = require("./commerce");
const { TYPE_LAYOUTS, PATTERN_TYPES } = require("./concepts");
const market = require("./market");
const { reviewCustomized } = require("./quality");
const { sanitizeIdentity, identityConcepts } = require("./identity");

// Bulk Merchandise Builder options.
const GIFT_AUDIENCES = [
  "Moms", "Dads", "Grandparents", "New parents", "Brides & bridal party", "Newlyweds", "Graduates", "Teachers", "Nurses & healthcare",
  "Coworkers & bosses", "Best friends", "Sisters", "Kids", "Teens", "Pet lovers", "Dog moms", "Cat lovers", "Coffee lovers", "Book lovers",
  "Gardeners", "Golfers", "Tennis & pickleball players", "Travelers", "Beach & lake lovers", "Hosts & entertainers", "New homeowners",
  "Small business owners", "Wellness & yoga", "Holiday & Christmas", "Birthdays"
];
const FAMILIES = ["apparel", "bags", "home", "drinkware", "accessories", "stationery"];
const BATCH_SIZES = [5, 10, 25, 50, 100, 500];
const CONCEPTS_PER_CALL = 12;
const COST_PER_CALL = 0.01;
const YOYCOL_DESIGNS_PER_MINUTE = 20; // stays under Yoycol's 30/min limit for heavy writes
const slugify = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "x";

function cleanBulkOptions(body) {
  const audiences = [...new Set((Array.isArray(body.audiences) ? body.audiences : []).map((a) => String(a).replace(/[<>]/g, "").trim().slice(0, 60)).filter(Boolean))].slice(0, 20);
  const families = (Array.isArray(body.families) ? body.families : []).filter((f) => FAMILIES.includes(f));
  const styles = {
    layouts: (Array.isArray(body.styles?.layouts) ? body.styles.layouts : []).filter((l) => TYPE_LAYOUTS.includes(l)),
    patternTypes: (Array.isArray(body.styles?.patternTypes) ? body.styles.patternTypes : []).filter((p) => PATTERN_TYPES[p]),
    monogram: body.styles?.monogram !== false
  };
  const batchSize = BATCH_SIZES.includes(Number(body.batchSize)) ? Number(body.batchSize) : null;
  return { audiences, families, styles, batchSize };
}

// What a batch will cost and take, before anything runs.
function estimateBatch({ batchSize, audiences, productCount, mix, research }) {
  const listings = batchSize || productCount;
  const perConcept = Math.max(1, Math.min(productCount, 3)); // each concept is spread over up to 3 products
  const conceptsNeeded = Math.max(1, Math.ceil(listings / perConcept));
  const groups = Math.max(1, audiences.length);
  const perGroup = Math.ceil(conceptsNeeded / groups);
  const perCall = Math.min(CONCEPTS_PER_CALL, Math.max(1, (mix?.typography ?? 2) + (mix?.pattern ?? 1) + (mix?.monogram ?? 1)));
  const conceptCalls = groups * Math.ceil(perGroup / perCall);
  const researchCalls = research ? 1 : 0; // one trend report per batch (topic + audiences)
  return {
    listings, conceptsNeeded, conceptCalls, researchCalls,
    estimatedCost: Math.round((conceptCalls + researchCalls) * COST_PER_CALL * 100) / 100,
    yoycolDesigns: listings, yoycolMinutes: Math.ceil(listings / YOYCOL_DESIGNS_PER_MINUTE),
    notes: "Perplexity is the only paid step (about 1¢ per call). Artwork, print files, Yoycol mockups and Shopify drafts are free. Market price research is optional (about 1¢ per product type)."
  };
}

const { licenseCheck } = require("./design-library");

class WorkflowError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const STAGES = ["queued", "artwork", "placed", "print_files", "mockup_requested", "mockups", "priced", "approved", "rejected", "draft_created", "failed"];
const json = (v) => JSON.stringify(v ?? null);

// Which product families suit a concept (empty bestFor = any product).
const FAMILY = (product) => {
  const label = `${product.category_group || ""} ${product.subcategory || ""}`.toLowerCase();
  if (/bag|tote|purse|wallet/.test(label)) return "bags";
  if (/drinkware|tumbler|mug|bottle|glass/.test(label)) return "drinkware";
  if (/home|pillow|blanket|towel|rug|wall|decor|kitchen|bedding/.test(label)) return "home";
  if (/apparel|shirt|hoodie|sweatshirt|kids/.test(label)) return "apparel";
  if (/stationery|notebook|planner/.test(label)) return "stationery";
  return "accessories";
};

function compatible(concept, product) {
  if (concept.kind === "pattern" && !product.all_over_print && !(product.print_areas || []).length) return false;
  return !concept.bestFor?.length || concept.bestFor.includes(FAMILY(product));
}

function createWorkflowRepo(db) {
  const q = (text, params) => db.query(text, params);
  const one = async (p) => (await p)[0] || null;
  return {
    listRuns: () => q(`SELECT r.*, (SELECT json_object_agg(stage, n) FROM (SELECT stage, count(*)::int n FROM workflow_items i WHERE i.run_id = r.id GROUP BY stage) s) AS stage_counts
                       FROM workflow_runs r WHERE r.status <> 'archived' ORDER BY r.updated_at DESC`, []),
    getRun: (id) => one(q("SELECT * FROM workflow_runs WHERE id = $1", [id])),
    createRun: ({ name, category, topic, options, collectionId }) => one(q(
      `INSERT INTO workflow_runs (name, category, topic, options, collection_id) VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING *`,
      [name, category, topic, json(options), collectionId])),
    updateRun: (id, fields) => one(q(
      `UPDATE workflow_runs SET status = COALESCE($2, status), research_report_id = COALESCE($3, research_report_id),
         concepts = COALESCE($4::jsonb, concepts), options = COALESCE($5::jsonb, options), updated_at = now() WHERE id = $1 RETURNING *`,
      [id, fields.status || null, fields.researchReportId || null, fields.concepts ? json(fields.concepts) : null, fields.options ? json(fields.options) : null])),
    listItems: (runId) => q(
      `SELECT i.*, p.name AS product_name, p.image_url AS product_image, p.external_id AS product_external_id, p.all_over_print, p.supplier_id,
              d.name AS design_name, d.code AS design_code, cp.code AS customized_code, cp.status AS customized_status,
              cp.approval_status, cp.pricing AS customized_pricing, cp.quality_review,
              COALESCE((SELECT json_agg(m ORDER BY m.id) FROM mockups m WHERE m.customized_product_id = cp.id), '[]'::json) AS mockups,
              (SELECT shopify_product_gid FROM shopify_mappings sm WHERE sm.customized_product_id = cp.id AND sm.shopify_product_gid IS NOT NULL LIMIT 1) AS shopify_product_gid
       FROM workflow_items i
       JOIN supplier_products p ON p.id = i.supplier_product_id
       LEFT JOIN designs d ON d.id = i.design_id
       LEFT JOIN customized_products cp ON cp.id = i.customized_id
       WHERE i.run_id = $1 ORDER BY i.created_at, i.concept_key`, [runId]),
    getItem: (runId, itemId) => one(q("SELECT * FROM workflow_items WHERE run_id = $1 AND id = $2", [runId, itemId])),
    addItem: (runId, conceptKey, supplierProductId) => one(q(
      `INSERT INTO workflow_items (run_id, concept_key, supplier_product_id) VALUES ($1, $2, $3)
       ON CONFLICT (run_id, concept_key, supplier_product_id) DO NOTHING RETURNING *`, [runId, conceptKey, supplierProductId])),
    updateItem: (itemId, fields) => one(q(
      `UPDATE workflow_items SET stage = COALESCE($2, stage), design_id = COALESCE($3, design_id), customized_id = COALESCE($4, customized_id),
         error = CASE WHEN $5::boolean THEN $6 ELSE error END, attempts = attempts + CASE WHEN $7::boolean THEN 1 ELSE 0 END, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [itemId, fields.stage || null, fields.designId || null, fields.customizedId || null, "error" in fields, fields.error ?? null, Boolean(fields.attempt)]))
  };
}

async function readBodyJson(readJson, request) {
  const body = await readJson(request);
  return body && typeof body === "object" ? body : {};
}

async function handleWorkflowApi({ request, route, env, fetchImpl, db, repo, send, readJson, response }) {
  const method = request.method;
  if (!route.startsWith("/workflow")) return false;
  const wf = createWorkflowRepo(db);

  if (route === "/workflow/categories" && method === "GET") {
    await send(response, 200, { categories: MERCH_CATEGORIES, audiences: GIFT_AUDIENCES, families: FAMILIES, layouts: TYPE_LAYOUTS, patternTypes: Object.keys(PATTERN_TYPES), batchSizes: BATCH_SIZES });
    return true;
  }
  if (route === "/workflows/estimate" && method === "POST") {
    const body = await readBodyJson(readJson, request);
    const bulk = cleanBulkOptions(body);
    const productCount = Math.max(1, (body.supplierProductIds || []).length);
    await send(response, 200, { estimate: estimateBatch({ ...bulk, productCount, mix: body.mix, research: body.research !== false }) });
    return true;
  }

  if (route === "/workflows") {
    if (method === "GET") { await send(response, 200, { runs: await wf.listRuns() }); return true; }
    if (method === "POST") {
      const body = await readBodyJson(readJson, request);
      const bulk = cleanBulkOptions(body);
      const topic = (String(body.topic || "").trim() || (bulk.audiences.length ? `Gifts for ${bulk.audiences.slice(0, 3).join(", ")}` : "")).slice(0, 200);
      if (topic.length < 3) throw new WorkflowError(400, "Enter a niche or topic, or choose gift audiences.");
      const productIds = [...new Set((body.supplierProductIds || []).map(Number).filter(Number.isFinite))].slice(0, 100);
      if (!productIds.length) throw new WorkflowError(400, "Choose at least one product.");
      for (const id of productIds) if (!(await repo.getSupplierProduct(id))) throw new WorkflowError(404, `Product ${id} not found. Select it from the catalog first.`);
      const mix = { typography: Math.min(6, Number(body.mix?.typography ?? 2)), pattern: Math.min(6, Number(body.mix?.pattern ?? 1)), monogram: Math.min(4, Number(body.mix?.monogram ?? 1)) };
      const name = String(body.name || `${topic} collection`).trim().slice(0, 120);
      // Reuse an existing collection (and its visual identity) or start a new one.
      const existing = body.collectionId ? await repo.getCollection(String(body.collectionId)) : null;
      if (body.collectionId && !existing) throw new WorkflowError(404, "Collection not found.");
      const collection = existing || await repo.createCollection({ name, description: `Workflow: ${topic}` });
      // Explicit design × product pairs (from the Design Library's compatibility preview).
      const pairs = Array.isArray(body.pairs) ? body.pairs
        .map((p) => ({ designId: String(p.designId || ""), productId: Number(p.productId) }))
        .filter((p) => /^[0-9a-f-]{36}$/.test(p.designId) && productIds.includes(p.productId)).slice(0, 2000) : [];
      if (body.assignment === "pairs" && !pairs.length) throw new WorkflowError(400, "No compatible design and product pairs to build.");
      const assignment = pairs.length ? "pairs" : bulk.batchSize ? "batch" : body.assignment === "all" ? "all" : "one_each";
      // Per product: decoration method and which colors / sizes to sell (Universal Product Library).
      const productOptions = {};
      for (const [key, value] of Object.entries(body.productOptions || {}).slice(0, 100)) {
        const id = Number(key);
        if (!productIds.includes(id)) continue;
        const { DECORATION_METHODS, cleanVariantFilter } = require("./product-library");
        productOptions[id] = { decoration: DECORATION_METHODS[value?.decoration] ? value.decoration : null, variantFilter: cleanVariantFilter(value?.variantFilter) };
      }
      const run = await wf.createRun({
        name, category: body.category ? String(body.category).slice(0, 120) : null, topic,
        options: { productIds, mix, assignment, ...bulk, ...(pairs.length ? { pairs } : {}), ...(Object.keys(productOptions).length ? { productOptions } : {}) }, collectionId: collection.id
      });
      await send(response, 201, { run });
      return true;
    }
  }

  // Reuse designs from the library, or a collection's visual identity, as concepts (free).
  const importMatch = route.match(new RegExp(`^/workflows/(${UUID})/concepts/import$`));
  if (importMatch && method === "POST") {
    const run = await wf.getRun(importMatch[1]);
    if (!run) throw new WorkflowError(404, "Workflow not found.");
    const body = await readBodyJson(readJson, request);
    const current = run.concepts || [];
    const keys = new Set(current.map((c) => c.key));
    const added = [];
    const skipped = [];
    for (const id of (Array.isArray(body.designIds) ? body.designIds : []).slice(0, 200)) {
      const design = await repo.getDesign(String(id));
      if (!design || design.status === "archived" || design.status === "rejected") continue;
      // Workflow products are print-on-demand: skip designs whose license doesn't allow it.
      const rights = licenseCheck(design, { pod: true });
      if (rights.status === "block") { skipped.push({ code: design.code, reason: rights.reasons[0] }); continue; }
      const key = `lib-${design.code}`;
      if (keys.has(key)) continue;
      keys.add(key);
      const kind = design.kind === "pattern" ? "pattern" : design.spec?.layout === "monogram" ? "monogram" : design.kind === "typography" ? "typography" : "artwork";
      added.push({ key, name: design.name, kind, designId: design.id, imageUrl: design.image_url, spec: design.spec || {}, palette: [], bestFor: [], rationale: `From your library (${design.code}).`, trademarkRisk: "low", include: true, source: "library" });
    }
    if (body.identity === true) {
      const collection = run.collection_id ? await repo.getCollection(run.collection_id) : null;
      const identity = sanitizeIdentity(collection?.identity || {});
      for (const concept of identityConcepts(identity, { maxTypography: Math.min(24, Number(body.maxTypography) || 8) })) {
        const key = `col-${concept.key}`;
        if (keys.has(key)) continue;
        keys.add(key);
        added.push({ ...concept, key, rationale: "From the collection's visual identity.", trademarkRisk: "low", include: true, source: "identity" });
      }
    }
    await send(response, 200, { added: added.length, skipped, run: await wf.updateRun(run.id, { status: "concepts_ready", concepts: [...current, ...added] }) });
    return true;
  }

  const match = route.match(new RegExp(`^/workflows/(${UUID})(?:/(research|concepts|plan|items)(?:/(${UUID})(?:/(price|approval))?)?)?$`));
  if (!match) return false;
  const [, runId, action, itemId, itemAction] = match;
  const run = await wf.getRun(runId);
  if (!run) throw new WorkflowError(404, "Workflow not found.");

  if (!action && method === "GET") {
    const report = run.research_report_id ? (await repo.listResearch(50)).find((r) => String(r.id) === String(run.research_report_id)) : null;
    await send(response, 200, { run, report, items: await wf.listItems(runId) });
    return true;
  }
  if (!action && method === "PUT") {
    const body = await readBodyJson(readJson, request);
    if (body.status === "archived") await wf.updateRun(runId, { status: "archived" });
    await send(response, 200, { run: await wf.getRun(runId) });
    return true;
  }

  // Step 1: trend research (Perplexity, ~1¢).
  if (action === "research" && method === "POST") {
    const body = await readBodyJson(readJson, request);
    if (body.confirm !== true) throw new WorkflowError(400, "Confirm the research cost first.");
    await wf.updateRun(runId, { status: "researching" });
    const result = await perplexity.research(env, { topic: run.topic, focus: run.category ? `the ${run.category} niche` : "", depth: "quick" }, fetchImpl);
    const report = await repo.saveResearch(result);
    await repo.logUsage("perplexity", "workflow_research", { cost: Number(result.usage?.cost?.total_cost) || null, meta: { runId } });
    await send(response, 200, { run: await wf.updateRun(runId, { researchReportId: report.id }), report });
    return true;
  }

  // Step 2: design concepts (Perplexity, ~1¢), validated + trademark-screened.
  if (action === "concepts" && method === "POST") {
    const body = await readBodyJson(readJson, request);
    if (body.confirm !== true) throw new WorkflowError(400, "Confirm the concept-generation cost first.");
    const report = run.research_report_id ? (await repo.listResearch(50)).find((r) => String(r.id) === String(run.research_report_id)) : null;
    // Bulk runs generate one call per gift audience and append; single runs replace.
    const audience = body.audience ? String(body.audience).slice(0, 60) : null;
    const append = body.append === true || Boolean(audience);
    const existing = append ? run.concepts || [] : (run.concepts || []).filter((c) => c.source === "library" || c.source === "identity");
    const styles = run.options?.styles || {};
    const mix = { ...run.options?.mix };
    if (styles.monogram === false) mix.monogram = 0;
    const result = await generateConcepts(env, {
      topic: run.topic, category: run.category, research: report?.answer, mix, audience,
      layouts: styles.layouts, patternTypes: styles.patternTypes, avoidNames: existing.map((c) => c.name)
    }, fetchImpl);
    await repo.logUsage("perplexity", "workflow_concepts", { cost: result.cost, meta: { runId, audience, concepts: result.concepts.length } });
    const prefix = audience ? `${slugify(audience)}-${Date.now().toString(36)}-` : "";
    const keys = new Set(existing.map((c) => c.key));
    const fresh = result.concepts.map((concept) => ({ ...concept, key: `${prefix}${concept.key}`, include: true, source: "perplexity" })).filter((c) => !keys.has(c.key));
    const rejectedConcepts = [...(append ? run.options?.rejectedConcepts || [] : []), ...result.rejected].slice(-100);
    await send(response, 200, { run: await wf.updateRun(runId, { status: "concepts_ready", concepts: [...existing, ...fresh], options: { ...run.options, rejectedConcepts } }), rejected: result.rejected, added: fresh.length });
    return true;
  }
  // Edit concepts (toggle include, record the design created for a concept, or replace wording).
  if (action === "concepts" && method === "PUT") {
    const body = await readBodyJson(readJson, request);
    const byKey = new Map((run.concepts || []).map((c) => [c.key, c]));
    for (const patch of Array.isArray(body.concepts) ? body.concepts : []) {
      const current = byKey.get(patch.key);
      if (!current) continue;
      if (typeof patch.include === "boolean") current.include = patch.include;
      if (patch.designId) current.designId = String(patch.designId);
      if (patch.spec) {
        const checked = sanitizeConcept({ ...current, ...{ [current.kind === "typography" ? "typography" : current.kind]: patch.spec } }, 0);
        if (checked.rejected) throw new WorkflowError(400, checked.rejected);
        current.spec = checked.concept.spec;
      }
    }
    await send(response, 200, { run: await wf.updateRun(runId, { concepts: [...byKey.values()] }) });
    return true;
  }

  // Step 3: plan items (concept × compatible product), duplicate-safe.
  if (action === "plan" && method === "POST") {
    const included = (run.concepts || []).filter((c) => c.include !== false);
    if (!included.length) throw new WorkflowError(400, "Include at least one concept.");
    const products = [];
    const families = run.options?.families || [];
    for (const id of run.options?.productIds || []) {
      const p = await repo.getSupplierProduct(id);
      if (p && (!families.length || families.includes(FAMILY(p)))) products.push(p);
    }
    if (!products.length) throw new WorkflowError(400, "None of the chosen products are in the selected product categories.");
    const pairs = [];
    if (run.options?.assignment === "batch") {
      // Spread concepts evenly: each concept takes its next compatible product in turn until the batch is full.
      const existingCount = (await wf.listItems(runId)).length;
      const limit = Math.max(0, (run.options.batchSize || 0) - existingCount);
      const queues = included.map((concept, index) => ({ concept, products: products.map((_, i) => products[(i + index) % products.length]).filter((p) => compatible(concept, p)) }));
      let progress = true;
      while (pairs.length < limit && progress) {
        progress = false;
        for (const queue of queues) {
          if (pairs.length >= limit) break;
          const product = queue.products.shift();
          if (product) { pairs.push([queue.concept, product]); progress = true; }
        }
      }
    } else if (run.options?.assignment === "pairs") {
      // Exactly the pairs you chose in the Design Library (already checked for fit and rights).
      const conceptByDesign = new Map(included.filter((c) => c.designId).map((c) => [c.designId, c]));
      const productById = new Map(products.map((p) => [Number(p.id), p]));
      for (const pair of run.options.pairs || []) {
        const concept = conceptByDesign.get(pair.designId);
        const product = productById.get(Number(pair.productId));
        if (concept && product) pairs.push([concept, product]);
      }
    } else if (run.options?.assignment === "all") {
      for (const concept of included) for (const product of products) if (compatible(concept, product)) pairs.push([concept, product]);
    } else {
      // One design per product, rotating through compatible concepts (the "test batch" mode).
      products.forEach((product, index) => {
        const options = included.filter((c) => compatible(c, product));
        if (options.length) pairs.push([options[index % options.length], product]);
      });
    }
    let created = 0;
    for (const [concept, product] of pairs) if (await wf.addItem(runId, concept.key, product.id)) created += 1;
    await wf.updateRun(runId, { status: "in_progress" });
    const target = run.options?.assignment === "batch" ? run.options.batchSize : null;
    await send(response, 200, {
      created, target,
      shortBy: target ? Math.max(0, target - (await wf.listItems(runId)).length) : 0,
      skippedIncompatible: run.options?.assignment === "batch" ? 0 : run.options?.assignment === "pairs" ? (run.options.pairs || []).length - pairs.length : products.length * (run.options?.assignment === "all" ? included.length : 1) - pairs.length,
      items: await wf.listItems(runId)
    });
    return true;
  }

  // Item updates reported by the browser runner.
  if (action === "items" && itemId && !itemAction && method === "PUT") {
    const item = await wf.getItem(runId, itemId);
    if (!item) throw new WorkflowError(404, "Item not found.");
    if (item.customized_id && (await repo.getCustomized(item.customized_id))?.status === "archived") throw new WorkflowError(409, "This product was removed and cannot be processed.");
    const body = await readBodyJson(readJson, request);
    if (body.stage && !STAGES.includes(body.stage)) throw new WorkflowError(400, "Invalid stage.");
    if (["approved", "rejected", "draft_created"].includes(body.stage)) throw new WorkflowError(400, "Use the approval and Shopify endpoints for that stage.");
    const fields = { stage: body.stage, designId: body.designId, customizedId: body.customizedId, attempt: body.attempt === true };
    if ("error" in body) fields.error = body.error ? String(body.error).slice(0, 500) : null;
    await send(response, 200, { item: await wf.updateItem(itemId, fields) });
    return true;
  }

  // Automatic pricing: suggested prices from the trusted/verified cost and live shipping quote.
  if (action === "items" && itemAction === "price" && method === "POST") {
    const item = await wf.getItem(runId, itemId);
    if (!item?.customized_id) throw new WorkflowError(400, "This item has no customized product yet.");
    const customized = await repo.getCustomized(item.customized_id);
    if (customized?.status === "archived") throw new WorkflowError(409, "This product was removed and cannot be priced.");
    const context = await pricingContext(env, fetchImpl, repo, customized);
    // Market-based when comparable prices have been researched for this product; margin-based otherwise.
    const strategy = await repo.getSetting("pricing_strategy", "balanced");
    const stored = await market.createMarketRepo(db).latest(customized.supplier_product_id);
    const comps = stored ? { ...stored, ...market.summarize(stored.comps || []) } : null;
    const prices = {};
    const marketNotes = [];
    for (const row of context.rows) {
      if (!row.suggested) continue;
      if (comps?.summary?.count >= market.MIN_COMPS && strategy !== "margin" && row.cost && row.shipping) {
        const rec = market.recommend({ cost: row.cost, shippingFirst: row.shipping.first, shippingAdditional: row.shipping.additional }, context.settings, comps.summary, strategy);
        if (rec.ok) { prices[row.sku] = rec.price; marketNotes.push(...rec.flags); continue; }
      }
      prices[row.sku] = row.suggested;
    }
    if (!Object.keys(prices).length) throw new WorkflowError(400, context.rows[0]?.suggestionError || "No price could be suggested.");
    await repo.savePricing(item.customized_id, { overrides: customized.pricing?.overrides || {}, prices, strategy: comps?.summary?.count >= market.MIN_COMPS ? strategy : "margin", marketNotes: [...new Set(marketNotes)] });
    const fresh = await pricingContext(env, fetchImpl, repo, await repo.getCustomized(item.customized_id));
    await repo.saveRetailPrices(item.customized_id, fresh.rows.filter((r) => r.price !== null).map((r) => ({ supplierVariantId: r.supplierVariantId, price: r.price, targetMargin: fresh.settings.targetMargin })));
    // Automatic quality review once the product is complete.
    const review = await reviewCustomized({ db, repo }, await repo.getCustomized(item.customized_id), { allowWords: (await repo.getSetting("spelling_allow_words", [])) || [] });
    const below = fresh.rows.filter((r) => r.evaluation?.belowMinimum).map((r) => r.sku);
    await wf.updateItem(itemId, { stage: "priced", error: below.length ? `Below minimum margin: ${below.join(", ")}` : null });
    await send(response, 200, { pricing: fresh, review });
    return true;
  }

  // Owner approval per item (mirrors the customized product's approval).
  if (action === "items" && itemAction === "approval" && method === "POST") {
    const item = await wf.getItem(runId, itemId);
    const body = await readBodyJson(readJson, request);
    if (!["approved", "rejected"].includes(body.status)) throw new WorkflowError(400, "Choose approve or reject.");
    if (!item?.customized_id) throw new WorkflowError(400, "Nothing to approve yet.");
    if ((await repo.getCustomized(item.customized_id))?.status === "archived") throw new WorkflowError(409, "This product was removed and cannot be approved.");
    if (body.status === "approved") {
      const current = await repo.getCustomized(item.customized_id);
      if (current?.quality_review?.status === "fail" && body.override !== true) {
        const failed = (current.quality_review.checks || []).filter((c) => c.status === "fail").map((c) => `${c.label}: ${c.detail}`);
        throw new WorkflowError(400, `Quality review failed: ${failed.join(" ")} Fix it, or approve with an override.`);
      }
    }
    await repo.setCustomizedApproval(item.customized_id, body.status, body.note || null);
    await send(response, 200, { item: await wf.updateItem(itemId, { stage: body.status }) });
    return true;
  }

  throw new WorkflowError(405, "Method not allowed.");
}

module.exports = { handleWorkflowApi, compatible, estimateBatch, cleanBulkOptions, GIFT_AUDIENCES, BATCH_SIZES, WorkflowError };
