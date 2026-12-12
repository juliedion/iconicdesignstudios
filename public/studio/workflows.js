"use strict";

// Research-to-merchandise workflows: research → concepts → artwork → placement → print files
// → Yoycol mockups → pricing → review → Shopify drafts. State lives on the server, so runs resume.

(function () {
  const S = window.Studio;
  const T = window.StudioTools;
  const { h, api, toast, money } = S;
  const $ = (selector) => document.querySelector(selector);
  const fill = (el, ...nodes) => el.replaceChildren(...nodes.flat().filter((n) => n !== null && n !== undefined && n !== false));
  const STAGE_LABEL = {
    queued: "Queued", artwork: "Artwork ready", placed: "Placed", print_files: "Print files ready", mockup_requested: "Mockup requested",
    mockups: "Mockups ready", priced: "Priced: needs review", approved: "Approved", rejected: "Rejected", draft_created: "Shopify draft", failed: "Failed"
  };
  const STAGE_CLASS = { priced: "needs_review", approved: "approved", draft_created: "approved", rejected: "rejected", failed: "rejected", mockups: "mockup_ready", print_files: "print_files_ready", mockup_requested: "mockup_requested" };
  const ORDER = ["queued", "artwork", "placed", "print_files", "mockup_requested", "mockups", "priced", "approved", "draft_created"];
  const reached = (stage, target) => ORDER.indexOf(stage) >= ORDER.indexOf(target);
  let busy = false;

  function field(label, control) { return h("label", { class: "field" }, h("span", { text: label }), control); }
  function chip(stage) { return h("span", { class: `status ${STAGE_CLASS[stage] || ""}`, text: STAGE_LABEL[stage] || stage }); }
  const shortName = (name) => String(name || "").split("|")[0].trim();

  // ---------- list & create ----------
  async function renderList() {
    const root = $("#workflows-root");
    fill(root, h("div", { class: "loading", text: "Loading workflows…" }));
    let runs = [];
    let categories = {};
    try {
      [{ runs }, { categories }] = await Promise.all([api("/workflows"), api("/workflow/categories")]);
    } catch (error) {
      fill(root, h("div", { class: "empty", text: error.message }));
      return;
    }
    const group = h("select", {}, h("option", { value: "", text: "Choose a category…" }), Object.keys(categories).map((g) => h("option", { value: g, text: g })));
    const niche = h("select", {}, h("option", { value: "", text: "Choose a niche…" }));
    group.addEventListener("change", () => fill(niche, h("option", { value: "", text: "Choose a niche…" }), (categories[group.value] || []).map((n) => h("option", { value: n, text: n }))));
    const topic = h("input", { type: "text", maxlength: "200", placeholder: "Or type your own niche, e.g. coastal grandmother summer" });
    niche.addEventListener("change", () => { if (niche.value) topic.value = niche.value; });
    const name = h("input", { type: "text", maxlength: "120", placeholder: "Collection name (optional)" });
    const num = (value, max) => h("input", { type: "number", min: "0", max: String(max), value: String(value) });
    const mix = { typography: num(2, 6), pattern: num(1, 6), monogram: num(1, 4) };
    const assignment = h("select", {}, h("option", { value: "one_each", text: "One design per product (test batch)" }), h("option", { value: "all", text: "Every concept on every compatible product" }));
    const chosen = new Set(S.selections().slice(0, 5).map((item) => item.supplierProductId));
    const productGrid = h("div", { class: "pick-grid" }, S.selections().map((item) => {
      const box = h("input", { type: "checkbox", checked: chosen.has(item.supplierProductId) });
      const label = h("label", { class: `pick${chosen.has(item.supplierProductId) ? " is-checked" : ""}` }, box, S.img(item.image, item.name), h("span", { text: item.name }));
      box.addEventListener("change", () => { if (box.checked) chosen.add(item.supplierProductId); else chosen.delete(item.supplierProductId); label.classList.toggle("is-checked", box.checked); });
      return label;
    }));
    const create = h("button", { class: "btn btn-primary", type: "button", text: "Create workflow" });
    create.addEventListener("click", async () => {
      try {
        const { run } = await api("/workflows", { method: "POST", body: JSON.stringify({
          topic: topic.value.trim(), category: [group.value, niche.value].filter(Boolean).join(" › ") || null, name: name.value.trim() || undefined,
          supplierProductIds: [...chosen], assignment: assignment.value,
          mix: { typography: Number(mix.typography.value), pattern: Number(mix.pattern.value), monogram: Number(mix.monogram.value) }
        }) });
        renderRun(run.id);
      } catch (error) { toast(error.message, true); }
    });
    fill(root, h("div", { class: "stack" },
      h("div", { class: "panel-card stack" },
        h("h3", { text: "New research-to-merchandise workflow" }),
        h("div", { class: "form-grid" }, field("Category", group), field("Niche", niche), field("Topic", topic), field("Collection name", name)),
        h("div", { class: "form-grid" }, field("Typography concepts", mix.typography), field("Pattern concepts", mix.pattern), field("Monogram concepts", mix.monogram), field("Assignment", assignment)),
        h("h3", { text: `Products (${S.selections().length} selected in the catalog)` }),
        S.selections().length ? productGrid : h("p", { class: "hint", text: "Select products in the Yoycol catalog first." }),
        h("p", { class: "hint", text: "Research and concepts use Perplexity (about 1¢ each, shown before running). Artwork is generated by the Studio's own tools: no AI image cost. Yoycol mockups and Shopify drafts are free and ask before running." }),
        create),
      runs.length ? h("div", { class: "stack" }, h("h3", { class: "eyebrow", text: "Workflows" }), h("div", { class: "coll-grid" }, runs.map((run) =>
        h("button", { type: "button", class: "coll-card", onclick: () => renderRun(run.id) },
          h("div", { class: "meta" }, h("strong", { text: run.name }), h("div", { class: "muted small", text: `${run.topic} · ${run.status.replace(/_/g, " ")}` }),
            h("div", { class: "actions", style: "margin-top:6px" }, Object.entries(run.stage_counts || {}).map(([stage, n]) => h("span", { class: `status ${STAGE_CLASS[stage] || ""}`, text: `${n} ${STAGE_LABEL[stage] || stage}` })))))))) : null));
  }

  // ---------- run detail ----------
  async function renderRun(runId) {
    const root = $("#workflows-root");
    fill(root, h("div", { class: "loading", text: "Loading workflow…" }));
    let data;
    try {
      data = await api(`/workflows/${runId}`);
    } catch (error) {
      fill(root, h("div", { class: "empty", text: error.message }));
      return;
    }
    const { run, report, items } = data;
    const services = S.state.services || await S.refreshServices();
    const log = h("div", { class: "stack" });
    const note = (text, cls = "progress") => { log.prepend(h("p", { class: cls, text })); };
    const reload = () => renderRun(runId);
    const concepts = run.concepts || [];
    const included = concepts.filter((c) => c.include !== false);
    const conceptByKey = new Map(concepts.map((c) => [c.key, c]));

    const guard = (fn) => async () => {
      if (busy) { toast("A step is already running.", true); return; }
      busy = true;
      try { await fn(); } catch (error) { note(error.message, "warn"); } finally { busy = false; reload(); }
    };

    // Step buttons
    const researchBtn = h("button", { class: "btn btn-primary", type: "button", text: report ? "Re-run research (~1¢)" : "Research trends (~1¢)" });
    researchBtn.addEventListener("click", guard(async () => {
      if (!window.confirm(`Research "${run.topic}" with Perplexity? Estimated cost about 1¢.`)) return;
      note("Researching… (up to a minute)");
      await api(`/workflows/${runId}/research`, { method: "POST", body: JSON.stringify({ confirm: true }) });
      toast("Research saved");
    }));
    const conceptsBtn = h("button", { class: "btn btn-primary", type: "button", text: concepts.length ? "Regenerate concepts (~1¢)" : "Generate concepts (~1¢)" });
    conceptsBtn.addEventListener("click", guard(async () => {
      if (concepts.length && !window.confirm("Replace the current concepts? Designs already created stay in your library.")) return;
      if (!window.confirm("Generate design concepts with Perplexity? Estimated cost about 1¢.")) return;
      note("Generating concepts…");
      const result = await api(`/workflows/${runId}/concepts`, { method: "POST", body: JSON.stringify({ confirm: true }) });
      toast(`${result.run.concepts.length} concepts ready${result.rejected.length ? `, ${result.rejected.length} rejected` : ""}`);
    }));
    const planBtn = h("button", { class: "btn btn-primary", type: "button", text: "Plan products", disabled: !included.length });
    planBtn.addEventListener("click", guard(async () => {
      const result = await api(`/workflows/${runId}/plan`, { method: "POST", body: "{}" });
      toast(`${result.created} item(s) planned${result.skippedIncompatible ? ` (${result.skippedIncompatible} incompatible skipped)` : ""}`);
    }));
    const pending = (target) => items.filter((item) => !["rejected", "failed"].includes(item.stage) && !reached(item.stage, target));
    const buildBtn = h("button", { class: "btn btn-primary", type: "button", text: `Create artwork, placements & print files (${pending("print_files").length})`, disabled: !pending("print_files").length });
    buildBtn.addEventListener("click", guard(async () => {
      for (const item of pending("print_files")) await runBuild(run, item, conceptByKey, note);
    }));
    const mockTargets = items.filter((item) => reached(item.stage, "print_files") && !reached(item.stage, "mockups") && !["rejected", "failed"].includes(item.stage));
    const mockBtn = h("button", { class: "btn btn-navy", type: "button", text: `Get Yoycol mockups (${mockTargets.length})`, disabled: !mockTargets.length || !services.yoycol?.templatesAllowed || services.storage?.mode !== "blob" });
    mockBtn.addEventListener("click", guard(async () => {
      if (!window.confirm(`Create ${mockTargets.length} design(s) in your Yoycol account to get real mockups?\n\nFree. Nothing is published, ordered or charged.`)) return;
      for (const item of mockTargets) await runMockup(runId, item, note);
    }));
    const priceTargets = items.filter((item) => reached(item.stage, "mockups") && !reached(item.stage, "priced") && !["rejected", "failed"].includes(item.stage));
    const priceBtn = h("button", { class: "btn btn-primary", type: "button", text: `Price products (${priceTargets.length})`, disabled: !priceTargets.length });
    priceBtn.addEventListener("click", guard(async () => {
      for (const item of priceTargets) {
        try {
          const { pricing } = await api(`/workflows/${runId}/items/${item.id}/price`, { method: "POST", body: "{}" });
          const row = pricing.rows[0];
          note(`${shortName(item.product_name)}: ${money(row?.price)} · profit ${money(row?.evaluation?.profit)} (${Math.round((row?.evaluation?.margin || 0) * 100)}%)`, "ok-note");
        } catch (error) { note(`${shortName(item.product_name)}: ${error.message}`, "warn"); }
      }
    }));
    const approved = items.filter((item) => item.stage === "approved");
    const draftBtn = h("button", { class: "btn btn-navy", type: "button", text: `Create Shopify drafts (${approved.length} approved)`, disabled: !approved.length || !services.shopify?.configured });
    draftBtn.addEventListener("click", guard(async () => {
      if (!window.confirm(`Create ${approved.length} DRAFT product(s) in Shopify?\n\nDrafts are hidden from customers. Nothing is published.`)) return;
      for (const item of approved) {
        try {
          const result = await api(`/customized/${item.customized_id}/shopify-draft`, { method: "POST", body: JSON.stringify({ confirm: true }) });
          note(`${shortName(item.product_name)}: Shopify draft ${result.updated ? "updated" : "created"}`, "ok-note");
        } catch (error) { note(`${shortName(item.product_name)}: ${error.message}`, "warn"); }
      }
    }));

    // Concept previews
    const conceptCards = h("div", { class: "pick-grid" }, concepts.map((concept) => {
      const canvas = h("canvas", { width: 220, height: 220, style: "background:#fff" });
      previewConcept(canvas, concept);
      const box = h("input", { type: "checkbox", checked: concept.include !== false });
      box.addEventListener("change", async () => { await api(`/workflows/${runId}/concepts`, { method: "PUT", body: JSON.stringify({ concepts: [{ key: concept.key, include: box.checked }] }) }); });
      return h("label", { class: `pick${concept.include !== false ? " is-checked" : ""}`, title: concept.rationale }, box, canvas,
        h("strong", { text: concept.name }), h("span", { class: "muted small", text: `${concept.kind}${concept.audience ? ` · ${concept.audience}` : ""}` }),
        h("span", { class: "small", text: concept.rationale }),
        concept.trademarkRisk !== "low" ? h("span", { class: "warn", style: "font-size:11px;padding:4px 6px", text: `Trademark risk: ${concept.trademarkRisk}. ${concept.trademarkNotes || ""}` }) : null,
        concept.designId ? h("span", { class: "status approved", text: "Artwork created" }) : null);
    }));
    const rejectedConcepts = run.options?.rejectedConcepts || [];

    // Items table + review
    const itemRows = items.map((item) => {
      const concept = conceptByKey.get(item.concept_key);
      const mockup = (item.mockups || []).find((m) => /front/i.test(m.view_name || "")) || item.mockups?.[0];
      const priceSku = Object.entries(item.customized_pricing?.prices || {})[0];
      const retry = h("button", { class: "link-btn", type: "button", text: "Retry" });
      retry.addEventListener("click", guard(async () => {
        if (!reached(item.stage, "print_files")) await runBuild(run, item, conceptByKey, note);
        else if (!reached(item.stage, "mockups")) await runMockup(runId, item, note);
      }));
      const approve = async (status) => {
        try { await api(`/workflows/${runId}/items/${item.id}/approval`, { method: "POST", body: JSON.stringify({ status }) }); reload(); }
        catch (error) { toast(error.message, true); }
      };
      return h("tr", {},
        h("td", {}, mockup ? h("img", { src: mockup.url, alt: "", style: "width:64px;height:64px;object-fit:cover;border-radius:6px", referrerpolicy: "no-referrer" }) : Object.assign(S.img(item.product_image, ""), { style: "width:64px;height:64px;object-fit:cover;border-radius:6px" })),
        h("td", {}, h("strong", { text: shortName(item.product_name) }), h("div", { class: "muted small", text: `${concept?.name || item.concept_key}${item.customized_code ? ` · ${item.customized_code}` : ""}` })),
        h("td", {}, chip(item.stage), item.error ? h("div", { class: "bad small", text: item.error }) : null),
        h("td", { class: "num", text: priceSku ? money(priceSku[1]) : "—" }),
        h("td", {},
          item.stage === "priced" ? h("div", { class: "actions" }, h("button", { class: "btn btn-primary", type: "button", onclick: () => approve("approved"), text: "Approve" }), h("button", { class: "btn", type: "button", onclick: () => approve("rejected"), text: "Reject" })) : null,
          item.error && !reached(item.stage, "mockups") ? retry : null,
          item.customized_id ? h("button", { class: "link-btn", type: "button", onclick: () => { S.showView("products"); setTimeout(() => window.StudioProducts?.renderDetail(item.customized_id), 50); }, text: "Details" }) : null));
    });

    fill(root, h("div", { class: "stack" },
      h("div", { class: "actions" }, h("button", { class: "btn", type: "button", onclick: renderList, text: "← All workflows" })),
      h("div", {}, h("p", { class: "eyebrow", text: `${run.category || "Custom niche"} · ${run.status.replace(/_/g, " ")}` }),
        h("h2", { style: "margin:0;font-family:var(--serif);font-weight:500;font-size:30px;color:var(--navy)", text: run.name }), h("p", { class: "muted", text: `Topic: ${run.topic}` })),
      log,
      h("div", { class: "panel-card stack" }, h("h3", { text: "1. Trend research" }), researchBtn,
        report ? h("details", { class: "region" }, h("summary", { text: `Research from ${S.when(report.created_at)} (${report.sources?.length || 0} sources)` }),
          h("div", { style: "padding:0 14px 14px" }, h("div", { class: "research-answer", text: report.answer }),
            h("ol", { class: "sources" }, (report.sources || []).map((s) => h("li", {}, h("a", { href: s.url, target: "_blank", rel: "noopener noreferrer", text: s.title || s.url })))))) : h("p", { class: "hint", text: "Optional, but concepts are better grounded with research." })),
      h("div", { class: "panel-card stack" }, h("h3", { text: "2. Design concepts" }), conceptsBtn,
        concepts.length ? conceptCards : h("p", { class: "hint", text: "Concepts are rendered with the Studio's typography, pattern and monogram tools." }),
        rejectedConcepts.length ? h("p", { class: "warn", text: `Rejected automatically: ${rejectedConcepts.map((r) => `${r.name} (${r.reason})`).join("; ")}` }) : null),
      h("div", { class: "panel-card stack" }, h("h3", { text: "3. Products & automation" }),
        h("div", { class: "actions" }, planBtn, buildBtn, mockBtn, priceBtn),
        !services.yoycol?.templatesAllowed ? h("p", { class: "hint", text: "Yoycol mockups are off in Settings." }) : null,
        items.length ? h("div", { class: "table-wrap" }, h("table", {},
          h("thead", {}, h("tr", {}, ["", "Product · design", "Stage", "Price", "Review"].map((t) => h("th", { text: t })))),
          h("tbody", {}, itemRows))) : h("p", { class: "hint", text: "Plan products after choosing concepts." })),
      h("div", { class: "panel-card stack" }, h("h3", { text: "4. Shopify drafts" }), draftBtn,
        h("p", { class: "hint", text: "Only approved products are sent, as hidden drafts. Re-running updates the same drafts instead of duplicating them." }))));
  }

  // ---------- previews ----------
  async function previewConcept(canvas, concept) {
    try {
      const ctx = canvas.getContext("2d");
      if (concept.kind === "pattern") {
        await T.fillPattern(ctx, { spec: { patternType: concept.spec.patternType, params: concept.spec.params } }, { width: 220, height: 220, pxPerUnit: 1.2 });
      } else {
        const art = await T.renderTypography(concept.spec, { size: 900 });
        const scale = Math.min(200 / art.width, 200 / art.height);
        ctx.drawImage(art, (220 - art.width * scale) / 2, (220 - art.height * scale) / 2, art.width * scale, art.height * scale);
      }
    } catch { /* preview only */ }
  }

  // ---------- runner steps (browser) ----------
  async function ensureDesign(run, concept) {
    if (concept.designId) {
      try { return (await api(`/designs/${concept.designId}`)).design; } catch { /* recreate below */ }
    }
    let design;
    const tags = ["workflow", concept.kind, ...String(run.topic).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2).slice(0, 4)];
    if (concept.kind === "pattern") {
      const { svg, width } = T.patternSvg(concept.spec.patternType, concept.spec.params || {});
      const tilePx = Math.max(64, Math.round(width * T.PATTERN_UNIT_PX));
      const swatch = T.makeCanvas(Math.max(600, tilePx * 2), Math.max(600, tilePx * 2));
      await T.fillPattern(swatch.getContext("2d"), { spec: concept.spec }, { width: swatch.width, height: swatch.height, pxPerUnit: T.PATTERN_UNIT_PX });
      const asset = await S.uploadFile(await T.canvasToBlob(swatch, "image/png"), { kind: "pattern_tile", filename: concept.name, width: swatch.width, height: swatch.height, hasAlpha: false });
      const svgAsset = await S.uploadFile(new Blob([svg], { type: "image/svg+xml" }), { kind: "pattern_svg", filename: `${concept.name}-tile` });
      design = (await api("/designs", { method: "POST", body: JSON.stringify({ name: concept.name, kind: "pattern", assetId: asset.id, svgAssetId: svgAsset.id, spec: { ...concept.spec, unitPx: T.PATTERN_UNIT_PX, conceptKey: concept.key, runId: run.id }, tags, status: "needs_review", collectionId: run.collection_id }) })).design;
    } else {
      const canvas = await T.renderTypography(concept.spec, { size: 4800 });
      const asset = await S.uploadFile(await T.canvasToBlob(canvas, "image/png"), { kind: "typography", filename: concept.name, width: canvas.width, height: canvas.height, hasAlpha: true });
      design = (await api("/designs", { method: "POST", body: JSON.stringify({ name: concept.name, kind: "typography", assetId: asset.id, spec: { ...concept.spec, conceptKey: concept.key, runId: run.id }, tags, status: "needs_review", collectionId: run.collection_id }) })).design;
    }
    concept.designId = design.id;
    await api(`/workflows/${run.id}/concepts`, { method: "PUT", body: JSON.stringify({ concepts: [{ key: concept.key, designId: design.id }] }) });
    return design;
  }

  function primaryArea(areas) {
    return areas.find((a) => /front/i.test(a.placement)) || areas.slice().sort((a, b) => b.printAreaWidth * b.printAreaHeight - a.printAreaWidth * a.printAreaHeight)[0];
  }

  async function runBuild(run, item, conceptByKey, note) {
    const concept = conceptByKey.get(item.concept_key);
    const label = shortName(item.product_name);
    try {
      if (!concept) throw new Error("Concept missing for this item.");
      note(`${label}: preparing artwork “${concept.name}”…`);
      const design = await ensureDesign(run, concept);
      await api(`/workflows/${run.id}/items/${item.id}`, { method: "PUT", body: JSON.stringify({ stage: "artwork", designId: design.id, error: null, attempt: true }) });

      const { product } = await api(`/products/${item.supplier_product_id}`);
      const areas = product.print_areas || [];
      if (!areas.length) throw new Error("Yoycol lists no print areas for this product.");
      const image = design.kind === "pattern" ? null : await T.loadImage(design.image_url);
      const primary = primaryArea(areas);
      const placements = areas.map((area) => {
        const base = { placement: area.placement, label: area.label || area.placement, mode: "none", designId: null, transform: { x: area.printAreaWidth / 2, y: area.printAreaHeight / 2, scale: 1, rotation: 0 }, pattern: { scale: 1, rotation: 0, offsetX: 0, offsetY: 0 }, printFile: null, dpiEstimate: null };
        if (design.kind === "pattern") return { ...base, mode: "pattern", designId: design.id, dpiEstimate: 300 };
        if (area === primary) { const t = T.autoPlace(image, area, 0.8, product.product_code); return { ...base, mode: "artwork", designId: design.id, transform: t, dpiEstimate: T.estimateDpi(t.scale) }; }
        return base;
      });
      const unmeasuredWrap = design.kind !== "pattern" && T.isWrapArea(primary) && !T.frontZone(product.product_code, primary);
      if (unmeasuredWrap) note(`${label}: wrap-around print area. Check that the artwork sits on the front panel in the Yoycol mockups before approving.`, "warn");
      let customizedId = item.customized_id;
      if (!customizedId) {
        const created = await api("/customized", { method: "POST", body: JSON.stringify({ name: `${concept.name} ${shortName(product.name)}`, supplierProductId: product.id, designId: design.id, collectionId: run.collection_id, placements }) });
        customizedId = created.product.id;
      }
      await api(`/workflows/${run.id}/items/${item.id}`, { method: "PUT", body: JSON.stringify({ stage: "placed", customizedId, designId: design.id }) });

      note(`${label}: rendering print files…`);
      const active = placements.filter((p) => p.mode !== "none");
      for (const placement of active) {
        const area = areas.find((a) => a.placement === placement.placement);
        const canvas = await T.renderPrintFile({ area, mode: placement.mode, design, image, transform: placement.transform, pattern: placement.pattern, phase: { x: area.printAreaLeft || 0, y: area.printAreaTop || 0 } });
        const dpi = placement.mode === "artwork" ? T.estimateDpi(placement.transform.scale) : 300;
        if (dpi !== null && dpi < 150) throw new Error(`${placement.label}: artwork would print at only ≈${dpi} DPI.`);
        const opaque = placement.mode === "pattern" && !T.hasTransparency(canvas);
        const blob = await T.canvasToBlob(canvas, opaque ? "image/jpeg" : "image/png", 0.93);
        const asset = await S.uploadFile(blob, { kind: "print_file", filename: `${item.id}-${placement.placement}`, width: canvas.width, height: canvas.height, hasAlpha: !opaque, meta: { workflowItem: item.id, placement: placement.placement } });
        placement.printFile = { assetId: asset.id, url: asset.url, width: canvas.width, height: canvas.height, left: area.printAreaLeft || 0, top: area.printAreaTop || 0 };
        canvas.width = 1;
        canvas.height = 1;
      }
      await api(`/customized/${customizedId}`, { method: "PUT", body: JSON.stringify({ placements }) });
      await api(`/workflows/${run.id}/items/${item.id}`, { method: "PUT", body: JSON.stringify({ stage: "print_files", error: null }) });
      note(`${label}: print files ready`, "ok-note");
    } catch (error) {
      note(`${label}: ${error.message}`, "warn");
      await api(`/workflows/${run.id}/items/${item.id}`, { method: "PUT", body: JSON.stringify({ error: error.message, attempt: true }) }).catch(() => {});
    }
  }

  async function runMockup(runId, item, note) {
    const label = shortName(item.product_name);
    try {
      if (item.stage !== "mockup_requested") {
        await api(`/customized/${item.customized_id}/yoycol-template`, { method: "POST", body: JSON.stringify({ confirm: true }) });
        await api(`/workflows/${runId}/items/${item.id}`, { method: "PUT", body: JSON.stringify({ stage: "mockup_requested", error: null, attempt: true }) });
      }
      note(`${label}: waiting for Yoycol mockups…`);
      for (let attempt = 0; attempt < 30; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, attempt ? 5000 : 3000));
        const result = await api(`/customized/${item.customized_id}/yoycol-template/refresh`, { method: "POST", body: "{}" });
        if (!result.pending) {
          if (result.product.status !== "mockup_ready") throw new Error("Yoycol couldn't create this design.");
          const dpi = (result.product.quality?.yoycolDpi || []).flatMap((p) => p.layers || []).map((l) => l.dpi);
          await api(`/workflows/${runId}/items/${item.id}`, { method: "PUT", body: JSON.stringify({ stage: "mockups", error: dpi.some((d) => d < 150) ? `Yoycol reports low DPI (${Math.min(...dpi)})` : null }) });
          note(`${label}: ${result.product.mockups.length} mockups, Yoycol DPI ${dpi.join("/") || "n/a"}`, "ok-note");
          return;
        }
      }
      throw new Error("Still processing at Yoycol. Use Retry in a minute.");
    } catch (error) {
      note(`${label}: ${error.message}`, "warn");
      await api(`/workflows/${runId}/items/${item.id}`, { method: "PUT", body: JSON.stringify({ error: error.message }) }).catch(() => {});
    }
  }

  S.registerView("workflows", renderList);
  window.StudioWorkflows = { renderRun };
})();
