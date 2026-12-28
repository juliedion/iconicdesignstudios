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
  let stopRequested = false;
  const PAGE_SIZE = 50;
  const pageState = new Map(); // runId -> { page, stage }

  function field(label, control) { return h("label", { class: "field" }, h("span", { text: label }), control); }
  function chip(stage) { return h("span", { class: `status ${STAGE_CLASS[stage] || ""}`, text: STAGE_LABEL[stage] || stage }); }
  const shortName = (name) => String(name || "").split("|")[0].trim();

  // ---------- list & create (Bulk Merchandise Builder) ----------
  async function renderList() {
    const root = $("#workflows-root");
    fill(root, h("div", { class: "loading", text: "Loading workflows…" }));
    let runs = [];
    let options = {};
    let collections = [];
    try {
      [{ runs }, options, { collections }] = await Promise.all([api("/workflows"), api("/workflow/categories"), api("/collections")]);
    } catch (error) {
      fill(root, h("div", { class: "empty", text: error.message }));
      return;
    }
    const categories = options.categories || {};
    const group = h("select", {}, h("option", { value: "", text: "Choose a category…" }), Object.keys(categories).map((g) => h("option", { value: g, text: g })));
    const niche = h("select", {}, h("option", { value: "", text: "Choose a niche…" }));
    group.addEventListener("change", () => fill(niche, h("option", { value: "", text: "Choose a niche…" }), (categories[group.value] || []).map((n) => h("option", { value: n, text: n }))));
    const topic = h("input", { type: "text", maxlength: "200", placeholder: "Theme or niche, e.g. coastal summer (optional when audiences are chosen)" });
    niche.addEventListener("change", () => { if (niche.value) topic.value = niche.value; });
    const name = h("input", { type: "text", maxlength: "120", placeholder: "Collection name (optional)" });
    const num = (value, max) => h("input", { type: "number", min: "0", max: String(max), value: String(value) });
    const mix = { typography: num(3, 6), pattern: num(1, 6), monogram: num(1, 4) };
    const chipChecks = (values, checked = [], label = (v) => v) => {
      const boxes = new Map(values.map((v) => [v, h("input", { type: "checkbox", checked: checked.includes(v) })]));
      return { boxes, values: () => [...boxes.entries()].filter(([, b]) => b.checked).map(([v]) => v),
        node: h("div", { class: "actions" }, [...boxes.entries()].map(([v, box]) => h("label", { class: "check" }, box, ` ${label(v)}`))) };
    };
    const audiences = chipChecks(options.audiences || []);
    const customAudience = h("input", { type: "text", maxlength: "60", placeholder: "Add your own audience, e.g. lake house owners" });
    const families = chipChecks(options.families || [], [], (f) => f[0].toUpperCase() + f.slice(1));
    const layouts = chipChecks(options.layouts || [], options.layouts || [], (l) => T.TYPE_LAYOUTS[l]?.label || l);
    const patterns = chipChecks(options.patternTypes || [], options.patternTypes || [], (p) => T.PATTERNS[p]?.label || p);
    const monogramOn = h("input", { type: "checkbox", checked: true });
    const batch = h("select", {}, h("option", { value: "", text: "Test batch: one design per product" }), h("option", { value: "all", text: "Every concept on every compatible product" }),
      (options.batchSizes || []).filter((n) => n >= 10).map((n) => h("option", { value: String(n), text: `${n} product listings` })));
    const collectionPick = h("select", {}, h("option", { value: "", text: "New collection for this batch" }), collections.map((c) => h("option", { value: c.id, text: `${c.name}${c.identity?.palette?.length ? " (has visual identity)" : ""}` })));
    const research = h("input", { type: "checkbox", checked: true });
    const chosen = new Set(S.selections().slice(0, 5).map((item) => item.supplierProductId));
    const productGrid = h("div", { class: "pick-grid" }, S.selections().slice(0, 100).map((item) => {
      const box = h("input", { type: "checkbox", checked: chosen.has(item.supplierProductId) });
      const label = h("label", { class: `pick${chosen.has(item.supplierProductId) ? " is-checked" : ""}` }, box, S.img(item.image, item.name), h("span", { text: item.name }));
      box.addEventListener("change", () => { if (box.checked) chosen.add(item.supplierProductId); else chosen.delete(item.supplierProductId); label.classList.toggle("is-checked", box.checked); });
      return label;
    }));
    const estimateBox = h("div", { class: "stack" });
    const payload = () => {
      const auds = [...audiences.values(), ...(customAudience.value.trim() ? [customAudience.value.trim()] : [])];
      const batchSize = /^\d+$/.test(batch.value) ? Number(batch.value) : null;
      return {
        topic: topic.value.trim(), category: [group.value, niche.value].filter(Boolean).join(" › ") || null, name: name.value.trim() || undefined,
        supplierProductIds: [...chosen], assignment: batch.value === "all" ? "all" : "one_each", batchSize, audiences: auds, families: families.values(),
        styles: { layouts: layouts.values(), patternTypes: patterns.values(), monogram: monogramOn.checked }, collectionId: collectionPick.value || undefined, research: research.checked,
        mix: { typography: Number(mix.typography.value), pattern: patterns.values().length ? Number(mix.pattern.value) : 0, monogram: monogramOn.checked ? Number(mix.monogram.value) : 0 }
      };
    };
    const estimateBtn = h("button", { class: "btn", type: "button", text: "Estimate cost", onclick: async () => {
      try {
        const { estimate: e } = await api("/workflows/estimate", { method: "POST", body: JSON.stringify(payload()) });
        fill(estimateBox, h("p", { class: "ok-note", text: `${e.listings} listings · about ${e.conceptsNeeded} design concepts · ${e.conceptCalls + e.researchCalls} Perplexity calls ≈ $${e.estimatedCost.toFixed(2)} · ${e.yoycolDesigns} Yoycol mockup designs (free, about ${e.yoycolMinutes} min)` }),
          h("p", { class: "hint", text: e.notes }));
      } catch (error) { toast(error.message, true); }
    } });
    const create = h("button", { class: "btn btn-primary", type: "button", text: "Create workflow" });
    create.addEventListener("click", async () => {
      const body = payload();
      if (!body.supplierProductIds.length) { toast("Choose at least one product.", true); return; }
      try {
        if (body.batchSize && body.batchSize >= 50) {
          const { estimate: e } = await api("/workflows/estimate", { method: "POST", body: JSON.stringify(body) });
          if (!window.confirm(`Create a ${e.listings}-listing batch?\n\nEstimated Perplexity cost ≈ $${e.estimatedCost.toFixed(2)} (each paid step still asks first). Yoycol mockups are free. Nothing is published.`)) return;
        }
        const { run } = await api("/workflows", { method: "POST", body: JSON.stringify(body) });
        renderRun(run.id);
      } catch (error) { toast(error.message, true); }
    });
    fill(root, h("div", { class: "stack" },
      h("div", { class: "panel-card stack" },
        h("h3", { text: "New merchandise batch" }),
        h("div", { class: "form-grid" }, field("Category", group), field("Niche", niche), field("Theme / topic", topic), field("Collection name", name)),
        h("div", { class: "stack" }, h("strong", { class: "small", text: "Gift-buying audiences (each gets its own concepts)" }), audiences.node, field("Another audience (optional)", customAudience)),
        h("div", { class: "stack" }, h("strong", { class: "small", text: "Product categories (leave empty for all chosen products)" }), families.node),
        h("div", { class: "stack" }, h("strong", { class: "small", text: "Design styles" }), layouts.node, patterns.node, h("label", { class: "check" }, monogramOn, " Monograms & personalized designs")),
        h("div", { class: "form-grid" }, field("Batch size", batch), field("Typography concepts per audience", mix.typography), field("Pattern concepts per audience", mix.pattern), field("Monogram concepts per audience", mix.monogram)),
        h("div", { class: "form-grid" }, field("Collection", collectionPick)),
        h("label", { class: "check" }, research, " Research trends first (about 1¢; included in the estimate)"),
        h("h3", { text: `Products (${S.selections().length} selected in the catalog)` }),
        S.selections().length ? productGrid : h("p", { class: "hint", text: "Select products in the Yoycol catalog first." }),
        h("p", { class: "hint", text: "Only Perplexity research and concepts cost money (about 1¢ per call, always shown first). Artwork is generated by the Studio's own tools, and you can also reuse designs from your library or a collection's visual identity. Yoycol mockups and Shopify drafts are free and ask before running. Nothing is ever published." }),
        h("div", { class: "actions" }, estimateBtn, create), estimateBox),
      runs.length ? h("div", { class: "stack" }, h("h3", { class: "eyebrow", text: "Workflows" }), h("div", { class: "coll-grid" }, runs.map((run) =>
        h("button", { type: "button", class: "coll-card", onclick: () => renderRun(run.id) },
          h("div", { class: "meta" }, h("strong", { text: run.name }), h("div", { class: "muted small", text: `${run.topic} · ${run.status.replace(/_/g, " ")}${run.options?.batchSize ? ` · batch of ${run.options.batchSize}` : ""}` }),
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
      stopRequested = false;
      pauseBtn.hidden = false;
      try { await fn(); } catch (error) { note(error.message, "warn"); } finally { busy = false; pauseBtn.hidden = true; reload(); }
    };
    // Long batches can be paused between items; progress is saved on the server, so they resume later.
    const pauseBtn = h("button", { class: "btn", type: "button", text: "Pause after the current item", hidden: true, onclick: () => { stopRequested = true; pauseBtn.disabled = true; note("Pausing after the current item…"); } });
    const each = async (list, fn) => { for (const item of list) { if (stopRequested) { note("Paused. Run the step again to continue.", "warn"); return; } await fn(item); } };

    // Step buttons
    const researchBtn = h("button", { class: "btn btn-primary", type: "button", text: report ? "Re-run research (~1¢)" : "Research trends (~1¢)" });
    researchBtn.addEventListener("click", guard(async () => {
      if (!window.confirm(`Research "${run.topic}" with Perplexity? Estimated cost about 1¢.`)) return;
      note("Researching… (up to a minute)");
      await api(`/workflows/${runId}/research`, { method: "POST", body: JSON.stringify({ confirm: true }) });
      toast("Research saved");
    }));
    const audienceList = run.options?.audiences || [];
    const bulk = audienceList.length > 0;
    const generated = concepts.filter((c) => c.source !== "library" && c.source !== "identity");
    const conceptsBtn = h("button", { class: "btn btn-primary", type: "button",
      text: bulk ? `${generated.length ? "Add more" : "Generate"} concepts for ${audienceList.length} audience${audienceList.length === 1 ? "" : "s"} (~${audienceList.length}¢)` : generated.length ? "Regenerate concepts (~1¢)" : "Generate concepts (~1¢)" });
    conceptsBtn.addEventListener("click", guard(async () => {
      if (bulk) {
        if (!window.confirm(`Generate design concepts for ${audienceList.length} gift audience(s) with Perplexity?\n\nOne call per audience, about ${audienceList.length}¢ in total.`)) return;
        await each(audienceList, async (audience) => {
          note(`Generating concepts for ${audience}…`);
          try {
            const result = await api(`/workflows/${runId}/concepts`, { method: "POST", body: JSON.stringify({ confirm: true, audience }) });
            note(`${audience}: ${result.added} concepts${result.rejected.length ? `, ${result.rejected.length} rejected` : ""}`, "ok-note");
          } catch (error) { note(`${audience}: ${error.message}`, "warn"); }
        });
        return;
      }
      if (generated.length && !window.confirm("Replace the generated concepts? Designs already created stay in your library.")) return;
      if (!window.confirm("Generate design concepts with Perplexity? Estimated cost about 1¢.")) return;
      note("Generating concepts…");
      const result = await api(`/workflows/${runId}/concepts`, { method: "POST", body: JSON.stringify({ confirm: true }) });
      toast(`${result.run.concepts.length} concepts ready${result.rejected.length ? `, ${result.rejected.length} rejected` : ""}`);
    }));
    // Free design sources: the permanent library and the collection's visual identity.
    const libraryPicker = h("div", { class: "stack", hidden: true });
    const libraryBtn = h("button", { class: "btn", type: "button", text: "Add designs from your library (free)", onclick: () => { libraryPicker.hidden = !libraryPicker.hidden; if (!libraryPicker.hidden) openLibraryPicker(); } });
    async function openLibraryPicker() {
      const search = h("input", { type: "search", placeholder: "Search your library (names, tags, wording)…" });
      const grid = h("div", { class: "pick-grid" });
      const picked = new Set();
      const addBtn = h("button", { class: "btn btn-primary", type: "button", text: "Add selected designs" });
      const load = async () => {
        const { designs } = await api(`/designs?limit=120${search.value.trim() ? `&q=${encodeURIComponent(search.value.trim())}` : ""}`);
        fill(grid, designs.filter((d) => d.status !== "rejected").map((d) => {
          const box = h("input", { type: "checkbox", checked: picked.has(d.id) });
          const label = h("label", { class: `pick${picked.has(d.id) ? " is-checked" : ""}` }, box, h("div", { class: d.kind === "pattern" ? "" : "checker" }, S.img(d.image_url, d.name)), h("span", { class: "small", text: `${d.code} ${d.name}` }));
          box.addEventListener("change", () => { if (box.checked) picked.add(d.id); else picked.delete(d.id); label.classList.toggle("is-checked", box.checked); });
          return label;
        }));
      };
      let timer;
      search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(load, 250); });
      addBtn.addEventListener("click", async () => {
        if (!picked.size) { toast("Pick at least one design.", true); return; }
        const result = await api(`/workflows/${runId}/concepts/import`, { method: "POST", body: JSON.stringify({ designIds: [...picked] }) });
        toast(`${result.added} design(s) added as concepts.`);
        reload();
      });
      fill(libraryPicker, search, grid, addBtn);
      load();
    }
    const identityBtn = h("button", { class: "btn", type: "button", text: "Use the collection's visual identity (free)", onclick: guard(async () => {
      const result = await api(`/workflows/${runId}/concepts/import`, { method: "POST", body: JSON.stringify({ identity: true }) });
      toast(result.added ? `${result.added} identity designs added.` : "Nothing new: set up the collection's visual identity in Collections first.");
    }) });
    const planBtn = h("button", { class: "btn btn-primary", type: "button", text: "Plan products", disabled: !included.length });
    planBtn.addEventListener("click", guard(async () => {
      const result = await api(`/workflows/${runId}/plan`, { method: "POST", body: "{}" });
      toast(`${result.created} item(s) planned${result.skippedIncompatible ? ` (${result.skippedIncompatible} incompatible skipped)` : ""}`);
    }));
    const pending = (target) => items.filter((item) => !["rejected", "failed"].includes(item.stage) && !reached(item.stage, target));
    const buildBtn = h("button", { class: "btn btn-primary", type: "button", text: `Create artwork, placements & print files (${pending("print_files").length})`, disabled: !pending("print_files").length });
    buildBtn.addEventListener("click", guard(async () => {
      await each(pending("print_files"), (item) => runBuild(run, item, conceptByKey, note));
    }));
    const mockTargets = items.filter((item) => reached(item.stage, "print_files") && !reached(item.stage, "mockups") && !["rejected", "failed"].includes(item.stage));
    // Yoycol products get real Yoycol mockups; other suppliers' products get a Studio preview on their product photo.
    const yoycolTargets = mockTargets.filter((item) => item.supplier_id === "yoycol");
    const studioTargets = mockTargets.filter((item) => item.supplier_id !== "yoycol");
    const yoycolReady = services.yoycol?.templatesAllowed && services.storage?.mode === "blob";
    const mockBtn = h("button", { class: "btn btn-navy", type: "button", text: `Get mockups (${mockTargets.length})`, disabled: !(studioTargets.length || (yoycolTargets.length && yoycolReady)) });
    mockBtn.addEventListener("click", guard(async () => {
      const parts = [];
      if (yoycolTargets.length && yoycolReady) parts.push(`Create ${yoycolTargets.length} design(s) in your Yoycol account to get real mockups.`);
      if (studioTargets.length) parts.push(`Make ${studioTargets.length} Studio preview(s) on your product photos (other suppliers).`);
      if (!window.confirm(`${parts.join("\n")}\n\nFree. Nothing is published, ordered or charged.${yoycolTargets.length > 20 ? ` Large Yoycol batches take about ${Math.ceil(yoycolTargets.length / 20)} minutes and can be paused.` : ""}`)) return;
      await each(studioTargets, (item) => runStudioMockup(runId, item, note));
      if (!yoycolReady) return;
      await each(yoycolTargets, async (item) => {
        await runMockup(runId, item, note);
        // Stay well under Yoycol's limit of 30 design creations per minute.
        if (yoycolTargets.length > 20) await new Promise((resolve) => setTimeout(resolve, 3000));
      });
    }));
    const priceTargets = items.filter((item) => reached(item.stage, "mockups") && !reached(item.stage, "priced") && !["rejected", "failed"].includes(item.stage));
    const priceBtn = h("button", { class: "btn btn-primary", type: "button", text: `Price products (${priceTargets.length})`, disabled: !priceTargets.length });
    // Prices from the supplier's own cost with your pricing rules, then the automatic quality review.
    const priceOne = async (item) => {
      try {
        const { pricing, review } = await api(`/workflows/${runId}/items/${item.id}/price`, { method: "POST", body: "{}" });
        const row = pricing.rows[0];
        note(`${shortName(item.product_name)}: ${money(row?.price)} · profit ${money(row?.evaluation?.profit)} (${Math.round((row?.evaluation?.margin || 0) * 100)}%) · quality ${review?.status || "n/a"}`, row?.evaluation?.belowMinimum || review?.status === "fail" ? "warn" : "ok-note");
      } catch (error) { note(`${shortName(item.product_name)}: ${error.message}`, "warn"); }
    };
    const mockupOne = async (item, throttle) => {
      if (item.supplier_id !== "yoycol") return runStudioMockup(runId, item, note);
      if (!yoycolReady) return;
      await runMockup(runId, item, note);
      // Stay well under Yoycol's limit of 30 design creations per minute.
      if (throttle) await new Promise((resolve) => setTimeout(resolve, 3000));
    };
    priceBtn.addEventListener("click", guard(async () => { await each(priceTargets, priceOne); }));
    // Market research for each distinct product in the batch (cached 30 days; only missing ones are researched).
    const productIds = [...new Set(items.map((i) => i.supplier_product_id))];
    const marketBtn = h("button", { class: "btn", type: "button", text: `Research market prices (${productIds.length} product${productIds.length === 1 ? "" : "s"}, ≤${productIds.length}¢)`, disabled: !productIds.length });
    marketBtn.addEventListener("click", guard(async () => {
      const missing = [];
      for (const id of productIds) { const { comps } = await api(`/market/${id}`); if (!comps) missing.push(id); }
      if (!missing.length) { toast("Market prices are already researched for every product (refreshed every 30 days)."); return; }
      if (!window.confirm(`Research comparable retail prices for ${missing.length} product(s) with Perplexity? About ${missing.length}¢.\n\nNew prices use them when you price (or re-price) products.`)) return;
      await each(missing, async (id) => {
        try {
          const { comps } = await api(`/market/${id}`, { method: "POST", body: JSON.stringify({ confirm: true }) });
          const name = shortName(items.find((i) => i.supplier_product_id === id)?.product_name);
          note(comps.summary.count ? `${name}: ${comps.summary.count} comparable listings, median ${money(comps.summary.median)}` : `${name}: no reliable comparables found (margin pricing will be used)`, comps.summary.count ? "ok-note" : "warn");
        } catch (error) { note(error.message, "warn"); }
      });
    }));
    // Re-price already-priced items (e.g. after market research); approved/drafted items are left alone.
    const repriceTargets = items.filter((item) => item.stage === "priced");
    const repriceBtn = h("button", { class: "btn", type: "button", text: `Re-price (${repriceTargets.length})`, disabled: !repriceTargets.length });
    repriceBtn.addEventListener("click", guard(async () => {
      await each(repriceTargets, async (item) => {
        try {
          const { pricing } = await api(`/workflows/${runId}/items/${item.id}/price`, { method: "POST", body: "{}" });
          note(`${shortName(item.product_name)}: ${money(pricing.rows[0]?.price)}`, "ok-note");
        } catch (error) { note(`${shortName(item.product_name)}: ${error.message}`, "warn"); }
      });
    }));
    const passing = items.filter((item) => item.stage === "priced" && item.quality_review?.status === "pass" && !item.error);
    const approvePassingBtn = h("button", { class: "btn btn-primary", type: "button", text: `Approve all that passed review (${passing.length})`, disabled: !passing.length });
    approvePassingBtn.addEventListener("click", guard(async () => {
      if (!window.confirm(`Approve ${passing.length} product(s) whose quality review passed with no warnings and whose margin is above your minimum?\n\nYou should still have looked at their mockups. Nothing is published.`)) return;
      await each(passing, async (item) => {
        try { await api(`/workflows/${runId}/items/${item.id}/approval`, { method: "POST", body: JSON.stringify({ status: "approved" }) }); }
        catch (error) { note(`${shortName(item.product_name)}: ${error.message}`, "warn"); }
      });
    }));
    // One click for every free step up to your review: print files, mockups, prices and quality review.
    // Stops before approval; nothing is published, ordered or charged. Pausing keeps the progress.
    const readyForReview = items.filter((item) => !["rejected", "failed"].includes(item.stage) && !reached(item.stage, "priced"));
    const prepareBtn = h("button", { class: "btn btn-navy", type: "button", text: `Prepare all for review (${readyForReview.length})`, disabled: !readyForReview.length });
    prepareBtn.addEventListener("click", guard(async () => {
      const yoycolCount = readyForReview.filter((item) => item.supplier_id === "yoycol" && !reached(item.stage, "mockups")).length;
      if (!window.confirm(`Prepare ${readyForReview.length} product(s) for your review?\n\n1. Artwork placements and print files\n2. Mockups${yoycolCount && yoycolReady ? ` (creates ${yoycolCount} design(s) in your Yoycol account for real mockups)` : ""}\n3. Prices from supplier costs and your pricing rules, plus the quality review\n\nFree. It stops before approval. Nothing is published, ordered or charged.`)) return;
      const fresh = async () => (await api(`/workflows/${runId}`)).items.filter((item) => !["rejected", "failed"].includes(item.stage));
      let list = await fresh();
      const build = list.filter((item) => !reached(item.stage, "print_files"));
      if (build.length) { note(`Step 1 of 3: print files for ${build.length} product(s)…`); await each(build, (item) => runBuild(run, item, conceptByKey, note)); }
      if (stopRequested) return;
      list = await fresh();
      const mocks = list.filter((item) => reached(item.stage, "print_files") && !reached(item.stage, "mockups"));
      if (mocks.length) { note(`Step 2 of 3: mockups for ${mocks.length} product(s)…`); await each(mocks, (item) => mockupOne(item, mocks.length > 20)); }
      if (stopRequested) return;
      list = await fresh();
      const prices = list.filter((item) => reached(item.stage, "mockups") && !reached(item.stage, "priced"));
      if (prices.length) { note(`Step 3 of 3: prices and quality review for ${prices.length} product(s)…`); await each(prices, priceOne); }
      const waiting = (await fresh()).filter((item) => !reached(item.stage, "priced")).length;
      note(waiting ? `${waiting} product(s) still need attention (see their notes), the rest are ready for your review.` : "Everything is ready for your review: check the mockups and prices, then approve.", waiting ? "warn" : "ok-note");
    }));
    const approved = items.filter((item) => item.stage === "approved");
    const draftBtn = h("button", { class: "btn btn-navy", type: "button", text: `Create Shopify drafts (${approved.length} approved)`, disabled: !approved.length || !services.shopify?.configured });
    draftBtn.addEventListener("click", guard(async () => {
      if (!window.confirm(`Create ${approved.length} DRAFT product(s) in Shopify?\n\nDrafts are hidden from customers. Nothing is published.`)) return;
      await each(approved, async (item) => {
        try {
          const result = await api(`/customized/${item.customized_id}/shopify-draft`, { method: "POST", body: JSON.stringify({ confirm: true }) });
          note(`${shortName(item.product_name)}: Shopify draft ${result.updated ? "updated" : "created"}`, "ok-note");
        } catch (error) { note(`${shortName(item.product_name)}: ${error.message}`, "warn"); }
      });
    }));

    // Concept previews
    const PREVIEW_LIMIT = 60;
    const conceptCard = (concept) => {
      let canvas;
      if (concept.imageUrl) canvas = h("div", { class: concept.kind === "pattern" ? "" : "checker" }, S.img(concept.imageUrl, concept.name));
      else { canvas = h("canvas", { width: 220, height: 220, style: "background:#fff" }); previewConcept(canvas, concept); }
      const box = h("input", { type: "checkbox", checked: concept.include !== false });
      box.addEventListener("change", async () => { await api(`/workflows/${runId}/concepts`, { method: "PUT", body: JSON.stringify({ concepts: [{ key: concept.key, include: box.checked }] }) }); });
      return h("label", { class: `pick${concept.include !== false ? " is-checked" : ""}`, title: concept.rationale }, box, canvas,
        h("strong", { text: concept.name }), h("span", { class: "muted small", text: `${concept.kind}${concept.audience ? ` · ${concept.audience}` : ""}` }),
        h("span", { class: "small", text: concept.rationale }),
        concept.trademarkRisk !== "low" ? h("span", { class: "warn", style: "font-size:11px;padding:4px 6px", text: `Trademark risk: ${concept.trademarkRisk}. ${concept.trademarkNotes || ""}` }) : null,
        concept.source === "library" ? h("span", { class: "chip navy", text: "From library" }) : concept.source === "identity" ? h("span", { class: "chip pink", text: "Collection identity" }) : null,
        concept.designId && concept.source !== "library" ? h("span", { class: "status approved", text: "Artwork created" }) : null);
    };
    const conceptCards = h("div", { class: "stack" }, h("div", { class: "pick-grid" }, concepts.slice(0, PREVIEW_LIMIT).map(conceptCard)),
      concepts.length > PREVIEW_LIMIT ? (() => {
        const more = h("button", { class: "btn", type: "button", text: `Show all ${concepts.length} concepts` });
        more.addEventListener("click", () => more.replaceWith(h("div", { class: "pick-grid" }, concepts.slice(PREVIEW_LIMIT).map(conceptCard))));
        return more;
      })() : null);
    const rejectedConcepts = run.options?.rejectedConcepts || [];

    // Items table + review (paged; large batches can have hundreds of items)
    const view = pageState.get(runId) || { page: 0, stage: "" };
    pageState.set(runId, view);
    const filtered = items.filter((item) => !view.stage || (view.stage === "attention" ? (item.error || item.quality_review?.status === "fail" || item.quality_review?.status === "warn") : item.stage === view.stage));
    const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    view.page = Math.min(view.page, pages - 1);
    const pageItems = filtered.slice(view.page * PAGE_SIZE, (view.page + 1) * PAGE_SIZE);
    const qualityChip = (r) => r?.status ? h("span", { class: `status ${{ pass: "approved", warn: "needs_review", fail: "rejected" }[r.status]}`, text: `Quality: ${r.status}` }) : null;
    const itemRows = pageItems.map((item) => {
      const concept = conceptByKey.get(item.concept_key);
      const mockup = (item.mockups || []).find((m) => /front/i.test(m.view_name || "")) || item.mockups?.[0];
      const prices = Object.entries(item.customized_pricing?.prices || {});
      const priceText = prices.length ? [...new Set(prices.map(([, p]) => money(p)))].join(" / ") : "—";
      const retry = h("button", { class: "link-btn", type: "button", text: "Retry" });
      retry.addEventListener("click", guard(async () => {
        if (!reached(item.stage, "print_files")) await runBuild(run, item, conceptByKey, note);
        else if (!reached(item.stage, "mockups")) await (item.supplier_id === "yoycol" ? runMockup(runId, item, note) : runStudioMockup(runId, item, note));
      }));
      const approve = async (status) => {
        try {
          const failed = status === "approved" && item.quality_review?.status === "fail";
          if (failed && !window.confirm(`${shortName(item.product_name)} failed its quality review:\n\n${(item.quality_review.checks || []).filter((c) => c.status === "fail").map((c) => `• ${c.label}: ${c.detail}`).join("\n")}\n\nApprove it anyway?`)) return;
          await api(`/workflows/${runId}/items/${item.id}/approval`, { method: "POST", body: JSON.stringify({ status, override: failed }) });
          reload();
        } catch (error) { toast(error.message, true); }
      };
      const checks = item.quality_review?.checks?.filter((c) => c.status !== "pass") || [];
      return h("tr", {},
        h("td", {}, mockup ? h("img", { src: mockup.url, alt: "", style: "width:64px;height:64px;object-fit:cover;border-radius:6px", referrerpolicy: "no-referrer" }) : Object.assign(S.img(item.product_image, ""), { style: "width:64px;height:64px;object-fit:cover;border-radius:6px" })),
        h("td", {}, h("strong", { text: shortName(item.product_name) }), h("div", { class: "muted small", text: `${concept?.name || item.concept_key}${concept?.audience ? ` · for ${concept.audience}` : ""}${item.customized_code ? ` · ${item.customized_code}` : ""}` })),
        h("td", { "data-label": "Stage" }, chip(item.stage), item.error ? h("div", { class: "bad small", text: item.error }) : null),
        h("td", { "data-label": "Quality" }, qualityChip(item.quality_review),
          checks.length ? h("details", {}, h("summary", { class: "small", text: `${checks.length} to check` }), h("ul", { class: "plain-list" }, checks.map((c) => h("li", { class: "small", text: `${c.label}: ${c.detail}` })))) : null),
        h("td", { class: "num", "data-label": "Price", text: priceText }),
        h("td", { "data-label": "Review" },
          item.stage === "priced" ? h("div", { class: "actions" }, h("button", { class: "btn btn-primary", type: "button", onclick: () => approve("approved"), text: "Approve" }), h("button", { class: "btn", type: "button", onclick: () => approve("rejected"), text: "Reject" })) : null,
          item.error && !reached(item.stage, "mockups") ? retry : null,
          item.customized_id ? h("button", { class: "link-btn", type: "button", onclick: () => { S.showView("products"); setTimeout(() => window.StudioProducts?.renderDetail(item.customized_id), 50); }, text: "Preview product" }) : null));
    });
    const stageFilter = h("select", {}, h("option", { value: "", text: `All items (${items.length})` }),
      h("option", { value: "attention", text: "Needs attention (errors or quality warnings)" }),
      ORDER.concat(["rejected", "failed"]).filter((st) => items.some((i) => i.stage === st)).map((st) => h("option", { value: st, text: `${STAGE_LABEL[st]} (${items.filter((i) => i.stage === st).length})` })));
    stageFilter.value = view.stage;
    stageFilter.addEventListener("change", () => { view.stage = stageFilter.value; view.page = 0; reload(); });
    const pager = pages > 1 ? h("div", { class: "actions" },
      h("button", { class: "btn", type: "button", text: "← Previous", disabled: view.page === 0, onclick: () => { view.page -= 1; reload(); } }),
      h("span", { class: "muted small", text: `Page ${view.page + 1} of ${pages} (${filtered.length} items)` }),
      h("button", { class: "btn", type: "button", text: "Next →", disabled: view.page >= pages - 1, onclick: () => { view.page += 1; reload(); } })) : null;
    const counts = ORDER.concat(["rejected", "failed"]).map((st) => [st, items.filter((i) => i.stage === st).length]).filter(([, n]) => n);
    const target = run.options?.batchSize;
    const reviewable = items.filter((item) => item.stage === "priced");
    const canPrepare = readyForReview.some((item) => !reached(item.stage, "print_files") || reached(item.stage, "mockups") || item.supplier_id !== "yoycol" || yoycolReady);
    const jumpToProducts = () => $("#workflow-product-review")?.scrollIntoView({ behavior: "smooth", block: "start" });
    const next = !items.length
      ? { title: "Choose your designs, then plan products", description: "Pick the artwork you want to use in this batch. Planning pairs the selected designs with products; nothing is published.", label: "Go to design selection", action: () => $("#workflow-design-selection")?.scrollIntoView({ behavior: "smooth", block: "start" }) }
      : reviewable.length
        ? { title: `Review ${reviewable.length} finished product${reviewable.length === 1 ? "" : "s"}`, description: "Inspect the mockups, prices and quality notes. Approve only the products you want to sell; reject the rest.", label: "Review products", action: () => { stageFilter.value = "priced"; view.stage = "priced"; view.page = 0; return reload(); } }
        : canPrepare
          ? { title: "Your designs are ready to prepare", description: "Create the print files, get product mockups, calculate prices and run quality checks in one step. It stops before approval.", label: `Prepare for review (${readyForReview.length})`, action: () => prepareBtn.click() }
          : approved.length && services.shopify?.configured
            ? { title: `${approved.length} approved product${approved.length === 1 ? "" : "s"} ready for listing`, description: "Create hidden Shopify drafts. Nothing goes live until you publish it separately.", label: "Create Shopify drafts", action: () => draftBtn.click() }
            : { title: readyForReview.length ? "Some products need attention" : approved.length ? "Connect Shopify to create drafts" : "Review your batch", description: readyForReview.length ? "Check the product notes and the Yoycol mockup settings before preparing again." : approved.length ? "Approved products stay saved here until Shopify is connected." : "Check product statuses and open Details to inspect any product. No additional approval or publishing happens automatically.", label: "View products and statuses", action: jumpToProducts };

    fill(root, h("div", { class: "stack" },
      h("div", { class: "actions" }, h("button", { class: "btn", type: "button", onclick: renderList, text: "← All workflows" })),
      h("div", {}, h("p", { class: "eyebrow", text: `${run.category || "Custom niche"} · ${run.status.replace(/_/g, " ")}${target ? ` · batch of ${target}` : ""}` }),
        h("h2", { style: "margin:0;font-family:var(--serif);font-weight:500;font-size:30px;color:var(--navy)", text: run.name }),
        h("p", { class: "muted", text: `Topic: ${run.topic}${audienceList.length ? ` · Audiences: ${audienceList.join(", ")}` : ""}${run.options?.families?.length ? ` · Categories: ${run.options.families.join(", ")}` : ""}` }),
        counts.length ? h("div", { class: "actions" }, counts.map(([st, n]) => h("span", { class: `status ${STAGE_CLASS[st] || ""}`, text: `${n} ${STAGE_LABEL[st]}` }))) : null),
      h("div", { class: "panel-card stack", style: "border-left:4px solid var(--navy)" },
        h("span", { class: "eyebrow", text: "Your next step" }), h("h3", { text: next.title }), h("p", { class: "muted", text: next.description }),
        h("div", { class: "actions" }, h("button", { class: "btn btn-primary", type: "button", text: next.label, onclick: async () => { await next.action(); if (reviewable.length) requestAnimationFrame(jumpToProducts); } }), reviewable.length && canPrepare ? h("button", { class: "btn", type: "button", text: `Prepare remaining (${readyForReview.length})`, onclick: () => prepareBtn.click() }) : null)),
      pauseBtn, log,
      h("div", { class: "panel-card stack" }, h("h3", { text: "1. Trend research" }), researchBtn,
        report ? h("details", { class: "region" }, h("summary", { text: `Research from ${S.when(report.created_at)} (${report.sources?.length || 0} sources)` }),
          h("div", { style: "padding:0 14px 14px" }, h("div", { class: "research-answer", text: report.answer }),
            h("ol", { class: "sources" }, (report.sources || []).map((s) => h("li", {}, h("a", { href: s.url, target: "_blank", rel: "noopener noreferrer", text: s.title || s.url })))))) : h("p", { class: "hint", text: "Optional, but concepts are better grounded with research." })),
      h("div", { class: "panel-card stack", id: "workflow-design-selection" }, h("h3", { text: `2. Design concepts (${included.length} included of ${concepts.length})` }),
        h("div", { class: "actions" }, conceptsBtn, libraryBtn, run.collection_id ? identityBtn : null), libraryPicker,
        concepts.length ? conceptCards : h("p", { class: "hint", text: "Concepts are rendered with the Studio's typography, pattern and monogram tools, or reuse designs from your library." }),
        rejectedConcepts.length ? h("details", {}, h("summary", { class: "small warn", text: `${rejectedConcepts.length} concept(s) rejected automatically` }), h("p", { class: "small", text: rejectedConcepts.map((r) => `${r.name} (${r.reason})`).join("; ") })) : null),
      h("div", { class: "panel-card stack", id: "workflow-product-review" }, h("h3", { text: `3. Products & automation${target ? ` (${items.length} of ${target} planned)` : ""}` }),
        h("div", { class: "actions" }, planBtn, prepareBtn),
        h("details", { class: "region" }, h("summary", { text: "Advanced controls — run steps individually" }), h("div", { class: "actions", style: "padding:12px" }, buildBtn, mockBtn, marketBtn, priceBtn, repriceBtn)),
        !services.yoycol?.templatesAllowed ? h("p", { class: "hint", text: "Yoycol mockups are off in Settings." }) : null,
        items.length ? h("div", { class: "actions" }, field("Show", stageFilter), approvePassingBtn) : null,
        items.length ? h("div", { class: "table-wrap stack-tablet" }, h("table", { class: "wf-table" },
          h("thead", {}, h("tr", {}, ["", "Product · design", "Stage", "Quality", "Price", "Review"].map((t) => h("th", { text: t })))),
          h("tbody", {}, itemRows))) : h("p", { class: "hint", text: "Plan products after choosing concepts." }),
        pager),
      h("div", { class: "panel-card stack" }, h("h3", { text: "4. Shopify drafts" }), draftBtn,
        h("p", { class: "hint", text: "Only approved products are sent, as hidden drafts. Re-running updates the same drafts instead of duplicating them." }))));
  }

  // ---------- previews ----------
  async function previewConcept(canvas, concept) {
    try {
      const ctx = canvas.getContext("2d");
      if (concept.kind === "pattern") {
        await T.fillPattern(ctx, { spec: concept.spec }, { width: 220, height: 220, pxPerUnit: 1.2 });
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
    if (concept.kind === "artwork") throw new Error("This library design is no longer available.");
    const tags = ["workflow", ...String(run.topic).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2).slice(0, 4),
      ...(concept.audience ? [String(concept.audience).toLowerCase().slice(0, 40)] : [])];
    // Rendered with the Studio's own tools (free); identical artwork already in the library is reused.
    const design = await window.StudioDesigns.designFromConcept(concept, { collectionId: run.collection_id, tags, status: "needs_review", extraSpec: { conceptKey: concept.key, runId: run.id } });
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
      const options = run.options?.productOptions?.[product.id] || {};
      // Library products: only the areas the chosen (or first) decoration method can print on.
      const method = product.supplier_id === "yoycol" ? null
        : (product.details?.decorations || []).find((d) => d.method === options.decoration) || (product.details?.decorations || []).find((d) => d.method !== "none" && d.areas.length);
      const areas = (product.print_areas || []).filter((a) => !method || method.areas.includes(a.placement));
      if (!areas.length) throw new Error(product.supplier_id === "yoycol" ? "Yoycol lists no print areas for this product." : "No print area for this product's decoration method (Product Library → Decoration).");
      const image = design.kind === "pattern" ? null : await T.loadImage(design.image_url);
      const primary = primaryArea(areas);
      const placements = areas.map((area) => {
        const base = { placement: area.placement, label: area.label || area.placement, mode: "none", designId: null, transform: { x: area.printAreaWidth / 2, y: area.printAreaHeight / 2, scale: 1, rotation: 0 }, pattern: { scale: 1, rotation: 0, offsetX: 0, offsetY: 0 }, printFile: null, dpiEstimate: null };
        if (design.kind === "pattern") return { ...base, mode: "pattern", designId: design.id, dpiEstimate: 300 };
        if (area === primary) { const t = T.autoPlace(image, area, 0.8, T.zoneFor(product, area)); return { ...base, mode: "artwork", designId: design.id, transform: t, dpiEstimate: T.estimateDpi(t.scale) }; }
        return base;
      });
      // Placements that haven't been verified in the Placement Library are flagged (also in quality review).
      const profile = T.profileFor(product, primary);
      if (design.kind !== "pattern" && profile?.status !== "verified") {
        note(`${label}: placement on this product isn't verified yet${T.isWrapArea(primary) ? " (wrap-around area)" : ""}. Check the Yoycol mockup, then verify it in the Placement Library.`, "warn");
      }
      let customizedId = item.customized_id;
      if (!customizedId) {
        const created = await api("/customized", { method: "POST", body: JSON.stringify({ name: `${concept.name} ${shortName(product.name)}`, supplierProductId: product.id, designId: design.id, collectionId: run.collection_id, placements, decoration: method?.method || undefined, variantFilter: options.variantFilter || undefined }) });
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

  // Studio preview for non-Yoycol products: each print file drawn into its marked area on the product photo.
  // A flat overlay (no fabric folds or perspective); the Mockup Generator (Phase 3) will replace it.
  // Ready Mockup Generator templates for this product are used first (warped, lit, one image per view);
  // otherwise the quick flat preview from the Product Library's mockup area.
  async function runTemplateMockups(item, customized, templates) {
    const made = [];
    for (const t of templates) {
      const res = await api("/mockups/renders", { method: "POST", body: JSON.stringify({ templateId: t.id, designId: customized.design_id || null, customizedId: customized.id, decoration: customized.decoration || null }) });
      const id = res.render ? res.render.id : res.existing.id;
      if (res.render) await window.StudioMockups.renderAndReport(res.render);
      made.push(id);
    }
    const reviewed = await api("/mockups/renders/review", { method: "POST", body: JSON.stringify({ ids: made, status: "approved" }) });
    const approved = made.filter((id) => !reviewed.refused.some((r) => r.id === id));
    const attached = approved.length ? await api("/mockups/renders/attach", { method: "POST", body: JSON.stringify({ ids: approved }) }) : { attached: [], skipped: [] };
    return { made: made.length, attached: attached.attached.length, held: reviewed.refused };
  }

  async function runStudioMockup(runId, item, note) {
    const label = shortName(item.product_name);
    try {
      const templates = window.StudioMockups ? (await api(`/mockups/templates?product=${item.supplier_product_id}&ready=1`)).templates : [];
      if (templates.length) {
        note(`${label}: rendering ${templates.length} template view${templates.length === 1 ? "" : "s"}…`);
        const { product: customized } = await api(`/customized/${item.customized_id}`);
        const r = await runTemplateMockups(item, customized, templates);
        if (!r.attached && !(customized.mockups || []).length) throw new Error(r.held[0]?.reason ? `Mockups need review: ${r.held[0].reason} (Mockup Generator → Review)` : "No mockup could be added.");
        await api(`/workflows/${runId}/items/${item.id}`, { method: "PUT", body: JSON.stringify({ stage: "mockups", error: r.held.length ? `${r.held.length} mockup(s) held for review in the Mockup Generator` : null, attempt: true }) });
        note(`${label}: ${r.attached} template mockup${r.attached === 1 ? "" : "s"} added${r.held.length ? `, ${r.held.length} held for review` : ""}`, "ok-note");
        return;
      }
      note(`${label}: making a Studio preview…`);
      const { product } = await api(`/products/${item.supplier_product_id}`);
      const { product: customized } = await api(`/customized/${item.customized_id}`);
      const mock = product.details?.mockup || {};
      const photoUrl = mock.photo || product.details?.photos?.[0]?.url || product.image_url;
      if (!photoUrl) throw new Error("Add a product photo in the Product Library first.");
      const active = (customized.placements || []).filter((p) => p.mode !== "none" && p.printFile?.url);
      const missing = active.filter((p) => !mock.zones?.[p.placement]).map((p) => p.label || p.placement);
      if (missing.length) throw new Error(`Mark where ${missing.join(", ")} sits on the product photo (Product Library → Mockup area).`);
      const canvas = await window.StudioProductLibrary.composeMockup(photoUrl, active.map((p) => ({ url: p.printFile.url, zone: mock.zones[p.placement] })));
      const blob = await T.canvasToBlob(canvas, "image/jpeg", 0.9);
      const asset = await S.uploadFile(blob, { kind: "mockup", filename: `${item.id}-studio-preview`, width: canvas.width, height: canvas.height, hasAlpha: false, meta: { workflowItem: item.id, studioPreview: true } });
      await api(`/library/customized/${item.customized_id}/mockups`, { method: "POST", body: JSON.stringify({ mockups: [{ assetId: asset.id, viewName: "Studio preview" }] }) });
      await api(`/workflows/${runId}/items/${item.id}`, { method: "PUT", body: JSON.stringify({ stage: "mockups", error: null, attempt: true }) });
      note(`${label}: Studio preview ready`, "ok-note");
    } catch (error) {
      note(`${label}: ${error.message}`, "warn");
      await api(`/workflows/${runId}/items/${item.id}`, { method: "PUT", body: JSON.stringify({ error: error.message }) }).catch(() => {});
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
