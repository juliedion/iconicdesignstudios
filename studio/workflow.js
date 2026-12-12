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
      `SELECT i.*, p.name AS product_name, p.image_url AS product_image, p.external_id AS product_external_id, p.all_over_print,
              d.name AS design_name, d.code AS design_code, cp.code AS customized_code, cp.status AS customized_status,
              cp.approval_status, cp.pricing AS customized_pricing,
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
    await send(response, 200, { categories: MERCH_CATEGORIES });
    return true;
  }

  if (route === "/workflows") {
    if (method === "GET") { await send(response, 200, { runs: await wf.listRuns() }); return true; }
    if (method === "POST") {
      const body = await readBodyJson(readJson, request);
      const topic = String(body.topic || "").trim().slice(0, 200);
      if (topic.length < 3) throw new WorkflowError(400, "Enter a niche or topic.");
      const productIds = [...new Set((body.supplierProductIds || []).map(Number).filter(Number.isFinite))].slice(0, 25);
      if (!productIds.length) throw new WorkflowError(400, "Choose at least one product.");
      for (const id of productIds) if (!(await repo.getSupplierProduct(id))) throw new WorkflowError(404, `Product ${id} not found. Select it from the catalog first.`);
      const mix = { typography: Math.min(6, Number(body.mix?.typography ?? 2)), pattern: Math.min(6, Number(body.mix?.pattern ?? 1)), monogram: Math.min(4, Number(body.mix?.monogram ?? 1)) };
      const name = String(body.name || `${topic} collection`).trim().slice(0, 120);
      const collection = await repo.createCollection({ name, description: `Workflow: ${topic}` });
      const run = await wf.createRun({
        name, category: body.category ? String(body.category).slice(0, 120) : null, topic,
        options: { productIds, mix, assignment: body.assignment === "all" ? "all" : "one_each" }, collectionId: collection.id
      });
      await send(response, 201, { run });
      return true;
    }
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
    const result = await generateConcepts(env, { topic: run.topic, category: run.category, research: report?.answer, mix: run.options?.mix }, fetchImpl);
    await repo.logUsage("perplexity", "workflow_concepts", { cost: result.cost, meta: { runId, concepts: result.concepts.length } });
    const concepts = result.concepts.map((concept) => ({ ...concept, include: true }));
    await send(response, 200, { run: await wf.updateRun(runId, { status: "concepts_ready", concepts, options: { ...run.options, rejectedConcepts: result.rejected } }), rejected: result.rejected });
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
    for (const id of run.options?.productIds || []) { const p = await repo.getSupplierProduct(id); if (p) products.push(p); }
    const pairs = [];
    if (run.options?.assignment === "all") {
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
    await send(response, 200, { created, skippedIncompatible: products.length * (run.options?.assignment === "all" ? included.length : 1) - pairs.length, items: await wf.listItems(runId) });
    return true;
  }

  // Item updates reported by the browser runner.
  if (action === "items" && itemId && !itemAction && method === "PUT") {
    const item = await wf.getItem(runId, itemId);
    if (!item) throw new WorkflowError(404, "Item not found.");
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
    const context = await pricingContext(env, fetchImpl, repo, customized);
    const prices = Object.fromEntries(context.rows.filter((r) => r.suggested).map((r) => [r.sku, r.suggested]));
    if (!Object.keys(prices).length) throw new WorkflowError(400, context.rows[0]?.suggestionError || "No price could be suggested.");
    await repo.savePricing(item.customized_id, { overrides: customized.pricing?.overrides || {}, prices });
    const fresh = await pricingContext(env, fetchImpl, repo, await repo.getCustomized(item.customized_id));
    await repo.saveRetailPrices(item.customized_id, fresh.rows.filter((r) => r.price !== null).map((r) => ({ supplierVariantId: r.supplierVariantId, price: r.price, targetMargin: fresh.settings.targetMargin })));
    await wf.updateItem(itemId, { stage: "priced", error: null });
    await send(response, 200, { pricing: fresh });
    return true;
  }

  // Owner approval per item (mirrors the customized product's approval).
  if (action === "items" && itemAction === "approval" && method === "POST") {
    const item = await wf.getItem(runId, itemId);
    const body = await readBodyJson(readJson, request);
    if (!["approved", "rejected"].includes(body.status)) throw new WorkflowError(400, "Choose approve or reject.");
    if (!item?.customized_id) throw new WorkflowError(400, "Nothing to approve yet.");
    await repo.setCustomizedApproval(item.customized_id, body.status, body.note || null);
    await send(response, 200, { item: await wf.updateItem(itemId, { stage: body.status }) });
    return true;
  }

  throw new WorkflowError(405, "Method not allowed.");
}

module.exports = { handleWorkflowApi, compatible, WorkflowError };
