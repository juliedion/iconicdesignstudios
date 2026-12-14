"use strict";

// Design Studio (library, upload, pattern maker, typography, AI artwork, research) and Settings.

(function () {
  const S = window.Studio;
  const T = window.StudioTools;
  const { h, api, toast } = S;
  const $ = (selector) => document.querySelector(selector);

  const local = { tab: "library", designs: [], collections: [], licenses: [], filters: { q: "", kind: "", status: "", source: "", license: "", collection: "" } };
  const STATUS_LABEL = { draft: "Draft", needs_review: "Needs review", approved: "Approved", rejected: "Rejected", archived: "Archived" };
  const KIND_LABEL = { artwork: "Uploaded artwork", typography: "Typography", pattern: "Pattern", ai: "AI artwork" };
  const AI_STYLES = {
    "Luxury editorial": "luxury editorial style, refined serif lettering, generous negative space",
    "Country club & preppy": "country club preppy style, crisp classic motifs, navy and cream palette",
    "Collegiate & varsity": "collegiate varsity style, bold athletic block lettering, arched layout",
    "Heritage crest": "heritage crest emblem, symmetrical shield or laurel, engraved line detail",
    "Retro & nostalgic": "retro 1970s inspired graphic, warm muted palette, clean vector shapes",
    "Minimalist line art": "minimalist single-weight line art illustration, elegant and sparse",
    "Bold statement type": "bold statement typography, modern grotesque sans serif, high contrast",
    "Vintage badge": "vintage badge emblem, circular composition, clean modern lettering",
    "Social club": "members social club emblem, monogram and fine rules, understated luxury",
    "Souvenir graphic": "souvenir travel graphic, landmark illustration, modern clean lettering",
    "Modern geometric": "modern geometric composition, precise shapes, limited palette",
    "Botanical": "botanical illustration, delicate florals and leaves, fine detail",
    "Western": "modern western motif, clean desert illustration, refined slab lettering",
    "Celestial": "celestial motif, stars and moon phases, fine gold-line style",
    "Original illustration": "original hand-drawn style illustration with clean confident linework"
  };

  // ---------- helpers ----------
  function statusChip(status) {
    return h("span", { class: `status ${status}`, text: STATUS_LABEL[status] || status });
  }

  function field(label, control) {
    return h("label", { class: "field" }, h("span", { text: label }), control);
  }

  function bgToggle(target) {
    const options = [["checker", "Transparent"], ["bg-light", "Light garment"], ["bg-dark", "Navy garment"], ["bg-black", "Black garment"]];
    const wrap = h("div", { class: "bg-toggle", role: "group", "aria-label": "Preview background" });
    const set = (cls) => {
      target.classList.remove(...options.map(([c]) => c));
      target.classList.add(cls);
      wrap.querySelectorAll("button").forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.bg === cls)));
    };
    for (const [cls, label] of options) {
      wrap.append(h("button", { type: "button", class: cls, "data-bg": cls, title: label, "aria-label": label, onclick: () => set(cls) }));
    }
    set("checker");
    return wrap;
  }

  async function loadCollections() {
    local.collections = (await api("/collections")).collections;
    return local.collections;
  }

  function collectionSelect(includeNone = true) {
    return h("select", {}, includeNone ? h("option", { value: "", text: "No collection" }) : null,
      local.collections.map((collection) => h("option", { value: collection.id, text: collection.name })));
  }

  // Fingerprints for the permanent library: exact file hash + visual hash (near-duplicates).
  async function fingerprints(blob, image = null) {
    const contentHash = await T.sha256Hex(blob);
    let visualHash = null;
    try {
      if (image) visualHash = T.visualHash(image);
      else {
        const url = URL.createObjectURL(blob);
        try { visualHash = T.visualHash(await T.loadImage(url)); } finally { URL.revokeObjectURL(url); }
      }
    } catch { /* visual hash is optional */ }
    return { contentHash, visualHash };
  }

  // Saves a design once: an identical file already in the library is returned instead of re-uploaded.
  async function saveDesign({ name, kind, blob, filename, width, height, hasAlpha, spec, tags, collectionId, svgBlob, status, image, allowDuplicate = false, source, licenseId, attributes }) {
    const { contentHash, visualHash } = await fingerprints(blob, image);
    if (!allowDuplicate) {
      const { exact } = await api("/designs/duplicates", { method: "POST", body: JSON.stringify({ contentHashes: [contentHash] }) });
      if (exact.length) {
        const existing = (await api(`/designs/${exact[0].id}`)).design;
        if (collectionId) await api(`/collections/${collectionId}/designs`, { method: "POST", body: JSON.stringify({ designId: existing.id }) }).catch(() => {});
        return Object.assign(existing, { reused: true });
      }
    }
    const assetKind = { artwork: "upload", typography: "typography", pattern: "pattern_tile", ai: "ai" }[kind];
    const asset = await S.uploadFile(blob, { kind: assetKind, filename, width, height, hasAlpha, meta: { source: kind } });
    let svgAsset = null;
    if (svgBlob) svgAsset = await S.uploadFile(svgBlob, { kind: "pattern_svg", filename: `${filename}-tile`, meta: { source: kind } });
    const { design } = await api("/designs", {
      method: "POST",
      body: JSON.stringify({ name, kind, assetId: asset.id, svgAssetId: svgAsset?.id, spec: spec || {}, tags: tags || [], collectionId: collectionId || null, status: status || "draft", contentHash, visualHash, allowDuplicate, source, licenseId, attributes })
    });
    return design;
  }

  // Renders a concept (typography, monogram or seamless pattern spec) with the Studio's own tools and
  // saves it to the library. Free: no AI provider. Identical artwork already in the library is reused.
  async function designFromConcept(concept, { collectionId = null, tags = [], status = "needs_review", extraSpec = {}, source, attributes } = {}) {
    if (concept.kind === "pattern" && concept.spec?.patternType === "motif") {
      // Repeat artwork: the library tile is a swatch at 300 DPI print scale; the motif stays the master file.
      const params = { ...T.MOTIF_DEFAULTS, ...(concept.spec.params || {}) };
      const spec = { ...concept.spec, params };
      const { width, height } = T.motifLayout(params);
      const tileW = Math.round(width * T.PATTERN_UNIT_PX);
      const tileH = Math.round(height * T.PATTERN_UNIT_PX);
      const swatch = T.makeCanvas(Math.min(2400, Math.max(600, tileW * 2)), Math.min(2400, Math.max(600, tileH * 2)));
      await T.fillPattern(swatch.getContext("2d"), { spec }, { width: swatch.width, height: swatch.height, pxPerUnit: T.PATTERN_UNIT_PX });
      const blob = await T.canvasToBlob(swatch, "image/png");
      return saveDesign({
        name: concept.name, kind: "pattern", blob, filename: concept.name, width: swatch.width, height: swatch.height, hasAlpha: Boolean(params.transparent), image: swatch,
        spec: { ...spec, tileUnits: { width, height }, unitPx: T.PATTERN_UNIT_PX, ...extraSpec },
        tags: ["pattern", "repeat", ...tags], collectionId, status, source, attributes
      });
    }
    if (concept.kind === "pattern") {
      const { svg, width, height } = T.patternSvg(concept.spec.patternType, concept.spec.params || {});
      const tilePx = Math.max(64, Math.round(width * T.PATTERN_UNIT_PX));
      const swatch = T.makeCanvas(Math.max(600, tilePx * 2), Math.max(600, tilePx * 2));
      await T.fillPattern(swatch.getContext("2d"), { spec: concept.spec }, { width: swatch.width, height: swatch.height, pxPerUnit: T.PATTERN_UNIT_PX });
      const blob = await T.canvasToBlob(swatch, "image/png");
      return saveDesign({
        name: concept.name, kind: "pattern", blob, filename: concept.name, width: swatch.width, height: swatch.height, hasAlpha: false, image: swatch,
        svgBlob: new Blob([svg], { type: "image/svg+xml" }), spec: { ...concept.spec, tileUnits: { width, height }, unitPx: T.PATTERN_UNIT_PX, ...extraSpec },
        tags: ["pattern", concept.spec.patternType, ...tags], collectionId, status, source, attributes
      });
    }
    const canvas = await T.renderTypography(concept.spec, { size: 4800 });
    const blob = await T.canvasToBlob(canvas, "image/png");
    const design = await saveDesign({
      name: concept.name, kind: "typography", blob, filename: concept.name, width: canvas.width, height: canvas.height, hasAlpha: true, image: canvas,
      spec: { ...concept.spec, ...extraSpec }, tags: [concept.kind === "monogram" ? "monogram" : "typography", concept.spec.layout, ...tags].filter(Boolean), collectionId, status
    });
    canvas.width = 1;
    canvas.height = 1;
    return design;
  }

  // ---------- Tabs ----------
  function showTab(tab) {
    local.tab = tab;
    document.querySelectorAll("#design-tabs .tab").forEach((button) => button.setAttribute("aria-selected", String(button.dataset.tab === tab)));
    const panel = $("#design-panel");
    panel.replaceChildren(h("div", { class: "loading", text: "Loading…" }));
    const render = { library: renderLibrary, upload: renderUpload, licenses: renderLicenses, pattern: renderPatternMaker, typography: renderTypography, ai: renderAi, research: renderResearch }[tab];
    Promise.resolve(render(panel)).catch((error) => panel.replaceChildren(h("div", { class: "empty", text: error.message })));
  }

  // ---------- Library ----------
  const SOURCE_LABEL = { original: "Original", licensed: "Licensed", public_domain: "Public domain", ai_generated: "AI-generated" };
  const ATTRIBUTE_LABEL = { themes: "Themes", recipients: "Recipients", interests: "Interests", occasions: "Occasions" };
  const RIGHTS_CLASS = { ok: "approved", warn: "needs_review", block: "rejected" };
  const selected = new Set();
  // replaceChildren() would print "null" for skipped optional parts, so drop them first.
  const put = (node, ...kids) => node.replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));

  async function loadLicenses() {
    local.licenses = (await api("/licenses")).licenses;
    return local.licenses;
  }
  function licenseSelect(value = "", { none = "No license" } = {}) {
    const select = h("select", {}, h("option", { value: "", text: none }), (local.licenses || []).map((l) => h("option", { value: l.id, text: l.name })));
    select.value = value || "";
    return select;
  }
  function sourceSelect(value = "original") {
    const select = h("select", {}, Object.entries(SOURCE_LABEL).map(([v, t]) => h("option", { value: v, text: t })));
    select.value = value;
    return select;
  }
  const splitList = (value) => String(value || "").split(",").map((v) => v.trim()).filter(Boolean);

  async function renderLibrary(panel) {
    await Promise.all([loadCollections(), loadLicenses()]);
    const f = local.filters;
    const search = h("input", { type: "search", placeholder: "Search names, codes, tags, wording and themes…", value: f.q || "" });
    const kind = h("select", {}, h("option", { value: "", text: "All types" }), Object.entries(KIND_LABEL).map(([value, label]) => h("option", { value, text: label })));
    const status = h("select", {}, h("option", { value: "", text: "All statuses" }), Object.entries(STATUS_LABEL).map(([value, label]) => h("option", { value, text: label })));
    const source = h("select", {}, h("option", { value: "", text: "All sources" }), Object.entries(SOURCE_LABEL).map(([value, label]) => h("option", { value, text: label })), h("option", { value: "unlicensed", text: "Licensed, no license recorded" }));
    const license = licenseSelect(f.license, { none: "All licenses" });
    const collection = h("select", {}, h("option", { value: "", text: "All collections" }), local.collections.map((c) => h("option", { value: c.id, text: c.name })));
    kind.value = f.kind || "";
    status.value = f.status || "";
    source.value = f.source || "";
    collection.value = f.collection || "";
    const grid = h("div", { class: "design-grid" });
    const count = h("p", { class: "result-count" });
    const PAGE = 120;
    const more = h("button", { class: "btn", type: "button", text: "Load more", hidden: true });
    const bar = h("div", { class: "bulk-bar", hidden: true });
    let total = 0;
    const query = (offset) => {
      const params = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
      if (local.filters.q) params.set("q", local.filters.q);
      if (local.filters.kind) params.set("kind", local.filters.kind);
      if (local.filters.status) params.set("status", local.filters.status);
      if (local.filters.source === "unlicensed") params.set("unlicensed", "1");
      else if (local.filters.source) params.set("source", local.filters.source);
      if (local.filters.license) params.set("license", local.filters.license);
      if (local.filters.collection) params.set("collection", local.filters.collection);
      return api(`/designs?${params}`);
    };
    const showCount = (hasMore) => {
      const filtered = ["q", "kind", "status", "source", "license", "collection"].some((k) => local.filters[k]);
      count.textContent = `${local.designs.length}${hasMore ? "+" : ""} ${local.designs.length === 1 ? "design" : "designs"}${filtered ? " match" : ""} · ${total} in your library`;
      more.hidden = !hasMore;
    };
    const card = (design) => designCard(design, { selectable: true, onToggle: renderBar });
    async function refresh() {
      local.filters = { q: search.value.trim(), kind: kind.value, status: status.value, source: source.value, license: license.value, collection: collection.value };
      const result = await query(0);
      local.designs = result.designs;
      total = result.total;
      showCount(result.hasMore);
      renderBar();
      if (!local.designs.length) {
        grid.replaceChildren(h("div", { class: "empty" }, h("p", { text: total ? "No designs match these filters." : "No designs yet. Upload artwork or a ZIP, or create a pattern, typography or AI design to start your library." })));
        return;
      }
      grid.replaceChildren(...local.designs.map(card));
    }
    more.addEventListener("click", async () => {
      more.disabled = true;
      const result = await query(local.designs.length);
      local.designs.push(...result.designs);
      grid.append(...result.designs.map(card));
      showCount(result.hasMore);
      more.disabled = false;
    });

    // ---- bulk actions on the selected designs ----
    function renderBar() {
      bar.hidden = selected.size === 0;
      if (!selected.size) return;
      const action = h("select", { "aria-label": "Bulk action" },
        h("optgroup", { label: "Review" }, [["approve", "Approve"], ["needs_review", "Mark needs review"], ["reject", "Reject"], ["archive", "Archive"]].map(([v, t]) => h("option", { value: v, text: t }))),
        h("optgroup", { label: "Edit" }, [["add_tags", "Add tags"], ["remove_tags", "Remove tags"], ["set_source", "Set source"], ["set_license", "Set license"], ["set_attributes", "Add themes, recipients…"], ["apply_suggestions", "Apply suggestions"], ["add_to_collection", "Add to collection"], ["remove_from_collection", "Remove from collection"]].map(([v, t]) => h("option", { value: v, text: t }))),
        h("optgroup", { label: "Products" }, h("option", { value: "apply_products", text: "Apply to products…" })));
      const slot = h("span", { class: "bulk-slot" });
      const controls = {};
      const showControls = () => {
        const a = action.value;
        const nodes = [];
        if (["add_tags", "remove_tags"].includes(a)) nodes.push(controls.tags = h("input", { type: "text", placeholder: "coastal, monogram" }));
        if (a === "set_source") nodes.push(controls.source = sourceSelect("licensed"));
        if (a === "set_license") nodes.push(controls.license = licenseSelect("", { none: "Remove license" }));
        if (a === "set_attributes") {
          controls.attrKey = h("select", {}, Object.entries(ATTRIBUTE_LABEL).map(([v, t]) => h("option", { value: v, text: t })));
          controls.attrValues = h("input", { type: "text", placeholder: "Mom, Teacher" });
          nodes.push(controls.attrKey, controls.attrValues);
        }
        if (a === "apply_suggestions") nodes.push(h("label", { class: "check" }, controls.withCollections = h("input", { type: "checkbox" }), " also add to the best-matching collection"));
        if (["add_to_collection", "remove_from_collection"].includes(a)) nodes.push(controls.collection = collectionSelect(false));
        if (["approve", "reject", "needs_review"].includes(a)) nodes.push(controls.note = h("input", { type: "text", placeholder: "Note (optional)" }));
        slot.replaceChildren(...nodes);
      };
      action.addEventListener("change", showControls);
      showControls();
      const run = h("button", { class: "btn btn-primary", type: "button", text: "Apply" });
      run.addEventListener("click", async () => {
        const a = action.value;
        const ids = [...selected];
        if (a === "apply_products") { applyToProducts(ids); return; }
        const body = { ids };
        if (["approve", "reject", "needs_review", "archive"].includes(a)) Object.assign(body, { action: "set_status", status: { approve: "approved", reject: "rejected", needs_review: "needs_review", archive: "archived" }[a], note: controls.note?.value || "" });
        else Object.assign(body, { action: a });
        if (controls.tags && ["add_tags", "remove_tags"].includes(a)) { body.tags = splitList(controls.tags.value); if (!body.tags.length) { toast("Enter at least one tag.", true); return; } }
        if (a === "set_source") body.source = controls.source.value;
        if (a === "set_license") body.licenseId = controls.license.value || null;
        if (a === "set_attributes") { body.attributes = { [controls.attrKey.value]: splitList(controls.attrValues.value) }; body.mode = "add"; }
        if (a === "apply_suggestions") body.collections = controls.withCollections.checked;
        if (["add_to_collection", "remove_from_collection"].includes(a)) body.collectionId = controls.collection.value;
        if (["approve", "reject", "archive"].includes(a) && !window.confirm(`${action.selectedOptions[0].text} ${ids.length} design(s)?`)) return;
        run.disabled = true;
        try {
          const r = await api("/designs/bulk", { method: "POST", body: JSON.stringify(body) });
          toast(`${r.updated} updated${r.failed.length ? `, ${r.failed.length} not: ${r.failed.slice(0, 3).map((x) => `${x.code || ""} ${x.error}`).join(" · ")}${r.failed.length > 3 ? " …" : ""}` : ""}.`, r.failed.length > 0);
          await refresh();
        } catch (error) { toast(error.message, true); }
        run.disabled = false;
      });
      bar.replaceChildren(
        h("strong", { text: `${selected.size} selected` }),
        h("button", { class: "link-btn", type: "button", text: "Select all shown", onclick: () => { local.designs.forEach((d) => selected.add(d.id)); grid.querySelectorAll(".design-card").forEach((c) => c.classList.add("is-selected")); grid.querySelectorAll(".design-card input").forEach((i) => { i.checked = true; }); renderBar(); } }),
        h("button", { class: "link-btn", type: "button", text: "Clear", onclick: () => { selected.clear(); refresh(); } }),
        action, slot, run);
    }

    let timer;
    search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(refresh, 200); });
    for (const select of [kind, status, source, license, collection]) select.addEventListener("change", refresh);
    panel.replaceChildren(h("div", { class: "lib-toolbar" }, h("label", { class: "search" }, search), kind, status, source, license, collection), count, bar, grid, more);
    await refresh();
  }

  function designCard(design, { selectable = false, onToggle } = {}) {
    const isPattern = design.kind === "pattern";
    const rights = design.licenseCheck;
    const a = design.analysis || {};
    const open = h("button", { type: "button", class: "design-open", onclick: () => openDesign(design.id), "aria-label": `Open ${design.code} ${design.name}` },
      h("div", { class: `thumb ${isPattern ? "cover" : "checker"}` }, S.img(design.image_url, design.name)),
      h("div", { class: "meta" },
        h("span", { class: "product-cat", text: `${design.code} · ${SOURCE_LABEL[design.source] || KIND_LABEL[design.kind] || design.kind}` }),
        h("span", { class: "name", text: design.name }),
        h("span", { class: "small muted", text: [a.orientation, a.tier && a.tier !== "vector" && a.tier !== "pattern" ? `${a.printInches?.width}×${a.printInches?.height} in @300` : a.tier].filter(Boolean).join(" · ") }),
        h("span", { class: "row", style: "gap:4px;flex-wrap:wrap" }, statusChip(design.status),
          rights && rights.status !== "ok" ? h("span", { class: `status ${RIGHTS_CLASS[rights.status]}`, title: rights.reasons.join(" "), text: rights.status === "block" ? "Rights issue" : "Rights note" }) : null)));
    const node = h("div", { class: `design-card${selected.has(design.id) ? " is-selected" : ""}` }, open);
    if (selectable) {
      const box = h("input", { type: "checkbox", class: "design-select", "aria-label": `Select ${design.code}`, checked: selected.has(design.id) });
      box.addEventListener("change", () => { if (box.checked) selected.add(design.id); else selected.delete(design.id); node.classList.toggle("is-selected", box.checked); onToggle?.(); });
      node.prepend(box);
    }
    return node;
  }

  async function openDesign(id) {
    const drawer = $("#drawer");
    $("#drawer-eyebrow").textContent = "Design";
    $("#drawer-title").textContent = "Loading…";
    $("#drawer-body").replaceChildren(h("div", { class: "loading", text: "Loading design…" }));
    $("#overlay").hidden = false;
    drawer.hidden = false;
    const [{ design, suggestions }] = await Promise.all([api(`/designs/${id}`), loadCollections(), loadLicenses()]);
    renderDesignDetail(design, suggestions);
  }

  function renderDesignDetail(design, suggestions = null) {
    $("#drawer-eyebrow").textContent = `${design.code} · ${KIND_LABEL[design.kind] || design.kind}`;
    $("#drawer-title").textContent = design.name;
    const preview = h("div", { class: "preview-box" });
    if (design.kind === "pattern") {
      const canvas = T.makeCanvas(720, 720);
      preview.append(canvas);
      T.fillPattern(canvas.getContext("2d"), design, { width: 720, height: 720, pxPerUnit: 2 }).catch(() => preview.replaceChildren(S.img(design.image_url, design.name)));
    } else {
      preview.append(S.img(design.image_url, design.name));
    }
    const name = h("input", { type: "text", value: design.name, maxlength: "120" });
    const tags = h("input", { type: "text", value: (design.tags || []).join(", "), placeholder: "preppy, coastal, gift" });
    const note = h("input", { type: "text", placeholder: "Optional review note" });
    const source = sourceSelect(design.source || "original");
    const license = licenseSelect(design.license_id);
    const attrs = Object.fromEntries(Object.keys(ATTRIBUTE_LABEL).map((key) => [key, h("input", { type: "text", value: (design.attributes?.[key] || []).join(", "), placeholder: "comma separated" })]));
    const addTo = collectionSelect(false);
    const reload = async (promise, message) => {
      try {
        const result = await promise;
        if (message) toast(message);
        const fresh = await api(`/designs/${design.id}`);
        renderDesignDetail(fresh.design, fresh.suggestions);
        if (local.tab === "library") renderLibrary($("#design-panel"));
        return result;
      } catch (error) {
        toast(error.message, true);
        return null;
      }
    };
    const a = design.analysis || {};
    const rights = design.licenseCheck || { status: "ok", reasons: [] };
    const facts = h("dl", { class: "facts" },
      h("dt", { text: "Status" }), h("dd", {}, statusChip(design.status)),
      h("dt", { text: "Size" }), h("dd", { text: design.image_width ? `${design.image_width} × ${design.image_height} px · ${a.orientation || ""}` : "—" }),
      a.printInches ? h("dt", { text: "Print size" }) : null, a.printInches ? h("dd", { text: a.vector ? "Any size (vector)" : `${a.printInches.width} × ${a.printInches.height} in at 300 DPI` }) : null,
      h("dt", { text: "Background" }), h("dd", { text: design.image_has_alpha === true ? "Transparent" : design.image_has_alpha === false ? "Solid" : "—" }),
      h("dt", { text: "Print quality" }), h("dd", { text: (a.notes || []).join(" ") || "—" }),
      h("dt", { text: "Rights" }), h("dd", {}, h("span", { class: `status ${RIGHTS_CLASS[rights.status]}`, text: { ok: "OK", warn: "Check", block: "Blocked" }[rights.status] }), " ", h("span", { class: "small", text: rights.reasons.join(" ") })),
      h("dt", { text: "Collections" }), h("dd", { text: (design.collections || []).map((c) => c.name).join(", ") || "None" }),
      h("dt", { text: "Created" }), h("dd", { text: S.when(design.created_at) }),
      design.review_note ? h("dt", { text: "Review note" }) : null, design.review_note ? h("dd", { text: design.review_note }) : null);
    // Suggestions: click a chip to add it, or add them all.
    const suggestionBox = (() => {
      if (!suggestions) return null;
      const chips = [];
      for (const key of Object.keys(ATTRIBUTE_LABEL)) for (const value of suggestions[key] || []) chips.push(h("button", { type: "button", class: "chip pink", text: `+ ${value}`, title: ATTRIBUTE_LABEL[key], onclick: () => { attrs[key].value = [...splitList(attrs[key].value), value].join(", "); } }));
      for (const c of suggestions.collections || []) chips.push(h("button", { type: "button", class: "chip navy", text: `+ ${c.name}`, title: `Collection (shares: ${c.shared.join(", ")})`, onclick: () => reload(api(`/collections/${c.id}/designs`, { method: "POST", body: JSON.stringify({ designId: design.id }) }), `Added to ${c.name}`) }));
      return chips.length ? h("div", { class: "stack" }, h("span", { class: "small muted", text: "Suggested from the name, tags and wording (click to add):" }), h("div", { class: "row", style: "flex-wrap:wrap;gap:6px" }, chips)) : null;
    })();
    const downloads = h("div", { class: "actions" },
      design.image_url ? h("a", { class: "btn", href: design.image_url, download: `${design.code}.png`, target: "_blank", rel: "noopener", text: "Download PNG" }) : null,
      design.svg_url ? h("a", { class: "btn", href: design.svg_url, download: `${design.code}-tile.svg`, target: "_blank", rel: "noopener", text: "Download SVG tile" }) : null);
    const save = () => reload(api(`/designs/${design.id}`, { method: "PUT", body: JSON.stringify({
      name: name.value.trim(), tags: splitList(tags.value), source: source.value, licenseId: license.value || null,
      attributes: Object.fromEntries(Object.entries(attrs).map(([k, input]) => [k, splitList(input.value)]))
    }) }), "Saved");
    $("#drawer-body").replaceChildren(
      h("div", { class: "split" },
        h("div", { class: "stack" }, preview, bgToggle(preview)),
        h("div", { class: "stack" },
          facts,
          h("div", { class: "actions" },
            h("button", { class: "btn btn-primary", type: "button", onclick: () => reload(api(`/designs/${design.id}/status`, { method: "POST", body: JSON.stringify({ status: "approved", note: note.value }) }), "Design approved"), text: "Approve" }),
            h("button", { class: "btn", type: "button", onclick: () => reload(api(`/designs/${design.id}/status`, { method: "POST", body: JSON.stringify({ status: "rejected", note: note.value }) }), "Design rejected"), text: "Reject" }),
            h("button", { class: "btn", type: "button", onclick: () => reload(api(`/designs/${design.id}/status`, { method: "POST", body: JSON.stringify({ status: "archived" }) }), "Design archived"), text: "Archive" })),
          field("Review note", note),
          field("Name", name),
          field("Tags", tags),
          h("div", { class: "form-grid" }, field("Source", source), field("License", license)),
          h("div", { class: "form-grid" }, Object.entries(attrs).map(([key, input]) => field(ATTRIBUTE_LABEL[key], input))),
          suggestionBox,
          h("button", { class: "btn", type: "button", onclick: save, text: "Save details" }),
          local.collections.length ? h("div", { class: "actions" }, addTo, h("button", { class: "btn", type: "button", onclick: () => reload(api(`/collections/${addTo.value}/designs`, { method: "POST", body: JSON.stringify({ designId: design.id }) }), "Added to collection"), text: "Add to collection" })) : h("p", { class: "hint", text: "Create a collection in Collections to group designs." }),
          h("div", { class: "actions" },
            h("button", { class: "btn", type: "button", onclick: () => reload(api(`/designs/${design.id}/duplicate`, { method: "POST", body: "{}" }), "Duplicated as a new draft"), text: "Duplicate" }),
            (design.kind === "pattern" && design.spec?.patternType) || design.kind === "typography" ? h("button", { class: "btn", type: "button", onclick: () => editAsNew(design), text: "Edit as new" }) : null,
            h("button", { class: "btn btn-navy", type: "button", onclick: () => { closeDrawer(); applyToProducts([design.id]); }, text: "Apply to products…" }),
            h("button", { class: "btn", type: "button", onclick: () => { S.state.customizeDesignId = design.id; closeDrawer(); S.showView("customize"); }, text: "Open in Customizer" })),
          downloads)));
  }

  function closeDrawer() {
    $("#overlay").hidden = true;
    $("#drawer").hidden = true;
  }

  function editAsNew(design) {
    closeDrawer();
    local.editSpec = design.spec;
    showTab(design.kind === "typography" ? "typography" : "pattern");
  }

  // ---------- Apply designs to products (compatibility preview → workflow with exact pairs) ----------
  // Products come from the Universal Product Library (Yoycol selections, wholesale, blanks, in-house…).
  // opts.productIds preselects products; opts.productOptions carries decoration and colors/sizes per product.
  async function applyToProducts(designIds, opts = {}) {
    let products = [];
    try {
      products = (await api("/library/products?limit=300")).products.map((p) => ({ supplierProductId: p.id, name: p.name, image: p.photo, supplier: p.supplier?.name || "" }));
    } catch { products = S.selections().map((p) => ({ ...p, supplier: "Yoycol" })); }
    const drawer = $("#drawer");
    $("#drawer-eyebrow").textContent = `${designIds.length} design${designIds.length === 1 ? "" : "s"}`;
    $("#drawer-title").textContent = "Apply to products";
    $("#overlay").hidden = false;
    drawer.hidden = false;
    const body = $("#drawer-body");
    if (!products.length) {
      body.replaceChildren(h("div", { class: "empty" }, h("p", { text: "Add products to the Product Library first (or select Yoycol products from the catalog); they appear here." }), h("a", { class: "btn", href: "/studio/library", "data-view": "library", text: "Open the Product Library" })));
      return;
    }
    const chosen = new Set((opts.productIds || []).map(Number));
    const boxes = new Map();
    body.replaceChildren(h("p", { class: "loading", text: "Reading the designs…" }));
    // Planned pairings: designs tagged for-tote, for-mug… are built only on the product chosen for that type.
    const designTags = {};
    for (let i = 0; i < designIds.length; i += 8) {
      await Promise.all(designIds.slice(i, i + 8).map(async (id) => { try { designTags[id] = (await api(`/designs/${id}`)).design.tags || []; } catch { designTags[id] = []; } }));
    }
    const L = window.StudioLibrary;
    const plannedTypes = [...new Set(Object.values(designTags).flatMap((tags) => L.plannedKeys(tags)))].sort();
    const mapping = {};
    for (const key of plannedTypes) { mapping[key] = L.guessProduct(key, products); if (mapping[key]) chosen.add(mapping[key]); }
    const usePlan = h("input", { type: "checkbox", checked: plannedTypes.length > 0 });
    const planCard = plannedTypes.length ? h("div", { class: "panel-card stack" },
      h("strong", { text: `Planned products for ${plannedTypes.length} product type${plannedTypes.length === 1 ? "" : "s"}` }),
      h("p", { class: "hint", text: "These designs carry the products they were planned for. Check the product chosen for each type (matched by name; change any that are wrong)." }),
      h("div", { class: "form-grid" }, plannedTypes.map((key) => {
        const count = Object.values(designTags).filter((tags) => L.plannedKeys(tags).includes(key)).length;
        const select = h("select", {}, h("option", { value: "", text: "Not this batch" }), products.map((p) => h("option", { value: String(p.supplierProductId), text: `${p.name}${p.supplier ? ` · ${p.supplier}` : ""}` })));
        select.value = mapping[key] ? String(mapping[key]) : "";
        select.addEventListener("change", () => {
          mapping[key] = select.value ? Number(select.value) : null;
          if (mapping[key]) { chosen.add(mapping[key]); const box = boxes.get(mapping[key]); if (box) { box.checked = true; box.parentElement.classList.add("is-checked"); } }
        });
        return field(`${key.replace(/-/g, " ")} (${count} design${count === 1 ? "" : "s"})`, select);
      })),
      h("label", { class: "check" }, usePlan, " Build only the planned pairings")) : null;
    const productFilter = h("input", { type: "search", placeholder: "Filter products…", "aria-label": "Filter products" });
    const picker = h("div", { class: "pick-grid" }, products.map((item) => {
      const box = h("input", { type: "checkbox", checked: chosen.has(item.supplierProductId) });
      boxes.set(item.supplierProductId, box);
      const label = h("label", { class: `pick${box.checked ? " is-checked" : ""}` }, box, item.image ? S.img(item.image, item.name) : h("span", { class: "pick-ph", "aria-hidden": "true" }), h("span", { text: item.name }), item.supplier ? h("span", { class: "small muted", text: item.supplier }) : null);
      label.dataset.search = `${item.name} ${item.supplier}`.toLowerCase();
      box.addEventListener("change", () => { if (box.checked) chosen.add(item.supplierProductId); else chosen.delete(item.supplierProductId); label.classList.toggle("is-checked", box.checked); });
      return label;
    }));
    productFilter.addEventListener("input", () => { const t = productFilter.value.trim().toLowerCase(); for (const el of picker.children) el.hidden = Boolean(t) && !el.dataset.search.includes(t); });
    const includeWarn = h("input", { type: "checkbox", checked: true });
    const name = h("input", { type: "text", maxlength: "120", placeholder: "e.g. Coastal licensed bundle, batch 1" });
    const coll = collectionSelect(true);
    const out = h("div", { class: "stack" });
    let lastCheck = null;
    const check = h("button", { class: "btn btn-primary", type: "button", text: "Check compatibility" });
    check.addEventListener("click", async () => {
      if (!chosen.size) { toast("Choose at least one product.", true); return; }
      check.disabled = true;
      out.replaceChildren(h("p", { class: "loading", text: "Checking print areas, resolution and rights…" }));
      try {
        lastCheck = await api("/designs/compatibility", { method: "POST", body: JSON.stringify({ designIds, productIds: [...chosen] }) });
        renderMatrix();
      } catch (error) { out.replaceChildren(h("p", { class: "warn", text: error.message })); }
      check.disabled = false;
    });
    const icon = { ok: "✓", warn: "!", block: "✕" };
    function renderMatrix() {
      const planned = usePlan.checked && plannedTypes.length;
      const pairs = planned ? L.plannedPairs(lastCheck.pairs, designTags, mapping) : lastCheck.pairs;
      const summary = planned ? { ok: pairs.filter((p) => p.status === "ok").length, warn: pairs.filter((p) => p.status === "warn").length, block: pairs.filter((p) => p.status === "block").length } : lastCheck.summary;
      const productIds = [...new Set(pairs.map((p) => p.productId))];
      const designRows = [...new Map(pairs.map((p) => [p.designId, p])).values()];
      const cell = (designId, productId) => pairs.find((p) => p.designId === designId && p.productId === productId);
      const buildable = pairs.filter((p) => p.status === "ok" || (includeWarn.checked && p.status === "warn"));
      const build = h("button", { class: "btn btn-navy", type: "button", text: `Build ${buildable.length} product${buildable.length === 1 ? "" : "s"} in a workflow`, disabled: !buildable.length });
      build.addEventListener("click", async () => {
        if (!window.confirm(`Create a workflow with ${buildable.length} product(s)?\n\nFree: it places each design on its product. Mockups, prices, approval and Shopify drafts are later steps you run and approve. Nothing is published or ordered.`)) return;
        build.disabled = true;
        try {
          const topic = name.value.trim() || `Library designs (${new Date().toLocaleDateString()})`;
          const ids = [...new Set(buildable.map((p) => p.productId))];
          const { run } = await api("/workflows", { method: "POST", body: JSON.stringify({ topic, name: topic, collectionId: coll.value || undefined, supplierProductIds: ids, assignment: "pairs", pairs: buildable.map((p) => ({ designId: p.designId, productId: p.productId })), productOptions: opts.productOptions || undefined }) });
          const imported = await api(`/workflows/${run.id}/concepts/import`, { method: "POST", body: JSON.stringify({ designIds: [...new Set(buildable.map((p) => p.designId))] }) });
          const planned = await api(`/workflows/${run.id}/plan`, { method: "POST", body: "{}" });
          toast(`${planned.created} product(s) queued${imported.skipped?.length ? `; ${imported.skipped.length} design(s) skipped for rights` : ""}.`);
          selected.clear();
          closeDrawer();
          S.showView("workflows");
          setTimeout(() => window.StudioWorkflows?.renderRun(run.id), 50);
        } catch (error) { toast(error.message, true); build.disabled = false; }
      });
      put(out,
        h("p", { class: summary.block ? "warn" : "ok-note", text: `${summary.ok} fit · ${summary.warn} with notes · ${summary.block} can't be made. Hover a cell for details.` }),
        h("div", { class: "table-wrap" }, h("table", { class: "data-table compat" },
          h("thead", {}, h("tr", {}, h("th", { text: "Design" }), productIds.map((id) => h("th", { text: (pairs.find((p) => p.productId === id)?.productName || "").split("|")[0].trim() })))),
          h("tbody", {}, designRows.map((d) => h("tr", {}, h("th", { text: `${d.designCode} ${d.designName}` }),
            productIds.map((pid) => { const c = cell(d.designId, pid); return c ? h("td", { class: `compat-${c.status}`, title: c.reasons.join(" "), text: icon[c.status] }) : h("td", { class: "muted", text: "–" }); })))))),
        h("label", { class: "check" }, includeWarn, " Include combinations with notes (for example ≈200 DPI)"),
        h("div", { class: "form-grid" }, field("Workflow name", name), field("Collection (optional)", coll)),
        build,
        summary.block ? h("details", {}, h("summary", { text: "Why some can't be made" }), h("ul", {}, pairs.filter((p) => p.status === "block").slice(0, 50).map((p) => h("li", { class: "small", text: `${p.designCode} on ${p.productName.split("|")[0].trim()}: ${p.reasons[0]}` })))) : null);
      includeWarn.onchange = renderMatrix;
      usePlan.onchange = renderMatrix;
    }
    body.replaceChildren(h("div", { class: "stack" },
      h("p", { class: "hint", text: "Choose products from your Product Library. The Studio checks each design against each product's main print area (size, resolution, shape, background), its decoration methods and the design's license, then builds only the combinations you keep." }),
      planCard, products.length > 12 ? productFilter : null, picker, check, out));
  }

  // ---------- Licenses ----------
  async function renderLicenses(panel) {
    await loadLicenses();
    const formBox = h("div", { class: "panel-card stack" });
    const list = h("div", { class: "stack" });
    function form(existing = null) {
      const v = existing || {};
      const input = (key, attrs = {}) => h("input", { type: "text", value: v[key] ?? "", ...attrs });
      const fields = {
        name: input("name", { maxlength: "160", placeholder: "e.g. Coastal Bundle 2026 (Creative Market)" }),
        source: h("select", {}, [["licensed", "Commercially licensed"], ["public_domain", "Public domain"], ["ai_generated", "AI-generated (provider terms)"]].map(([val, t]) => h("option", { value: val, text: t }))),
        vendor: input("vendor", { placeholder: "Shop, marketplace or artist" }),
        licenseType: input("license_type", { placeholder: "e.g. Extended commercial, POD license" }),
        url: input("url", { placeholder: "License or product page link" }),
        orderRef: input("order_ref", { placeholder: "Order or invoice number" }),
        commercialUse: h("input", { type: "checkbox", checked: Boolean(v.commercial_use) }),
        podAllowed: h("input", { type: "checkbox", checked: Boolean(v.pod_allowed) }),
        maxUnits: h("input", { type: "number", min: "0", value: v.max_units ?? "", placeholder: "Unlimited" }),
        unitsSold: h("input", { type: "number", min: "0", value: v.units_sold ?? 0 }),
        purchasedAt: h("input", { type: "date", value: v.purchased_at ? String(v.purchased_at).slice(0, 10) : "" }),
        expiresAt: h("input", { type: "date", value: v.expires_at ? String(v.expires_at).slice(0, 10) : "" }),
        attribution: input("attribution", { placeholder: "Required credit line, if any" }),
        notes: input("notes", { placeholder: "Other restrictions (e.g. no digital resale, max 500 units)" })
      };
      fields.source.value = v.source || "licensed";
      const proof = h("input", { type: "file", accept: "application/pdf,image/png,image/jpeg,image/webp" });
      const save = h("button", { class: "btn btn-primary", type: "button", text: existing ? "Save license" : "Add license" });
      save.addEventListener("click", async () => {
        save.disabled = true;
        try {
          let proofAssetId = null;
          if (proof.files[0]) proofAssetId = (await S.uploadFile(proof.files[0], { kind: "license_proof", filename: proof.files[0].name, meta: { license: fields.name.value } })).id;
          const payload = {
            name: fields.name.value, source: fields.source.value, vendor: fields.vendor.value, licenseType: fields.licenseType.value, url: fields.url.value, orderRef: fields.orderRef.value,
            commercialUse: fields.commercialUse.checked, podAllowed: fields.podAllowed.checked, maxUnits: fields.maxUnits.value, unitsSold: fields.unitsSold.value,
            purchasedAt: fields.purchasedAt.value, expiresAt: fields.expiresAt.value, attribution: fields.attribution.value, notes: fields.notes.value, proofAssetId
          };
          await api(existing ? `/licenses/${existing.id}` : "/licenses", { method: existing ? "PUT" : "POST", body: JSON.stringify(payload) });
          toast(existing ? "License saved." : "License added.");
          renderLicenses(panel);
        } catch (error) { toast(error.message, true); save.disabled = false; }
      });
      put(formBox,
        h("h3", { text: existing ? `Edit: ${existing.name}` : "Add a license" }),
        h("div", { class: "form-grid" }, field("Name", fields.name), field("Type", fields.source), field("From", fields.vendor), field("License type", fields.licenseType), field("Link", fields.url), field("Order number", fields.orderRef)),
        h("label", { class: "check" }, fields.commercialUse, " Allows commercial use (selling products)"),
        h("label", { class: "check" }, fields.podAllowed, " Allows print-on-demand products"),
        h("div", { class: "form-grid" }, field("Unit limit", fields.maxUnits), field("Units sold so far", fields.unitsSold), field("Purchased", fields.purchasedAt), field("Expires", fields.expiresAt), field("Attribution", fields.attribution), field("Notes", fields.notes)),
        field(existing?.proof_url ? "Replace proof of purchase (PDF or image)" : "Proof of purchase (PDF or image)", proof),
        existing?.proof_url ? h("p", {}, h("a", { href: existing.proof_url, target: "_blank", rel: "noopener", text: "View saved proof ↗" })) : null,
        h("p", { class: "hint", text: "Units sold is updated by you for now (the Studio doesn't read orders yet). Designs on an expired, over-limit or non-commercial license can't be approved or turned into products." }),
        h("div", { class: "actions" }, save, existing ? h("button", { class: "btn", type: "button", text: "Cancel", onclick: () => form(null) }) : null));
    }
    const today = new Date().toISOString().slice(0, 10);
    const state = (l) => {
      const issues = [];
      if (!l.commercial_use) issues.push("no commercial use");
      if (!l.pod_allowed) issues.push("no print on demand");
      if (l.expires_at && String(l.expires_at).slice(0, 10) < today) issues.push("expired");
      if (l.max_units !== null && l.max_units !== undefined && l.units_sold >= l.max_units) issues.push("limit reached");
      if (l.source === "licensed" && !l.proof_asset_id) issues.push("no proof saved");
      return issues;
    };
    list.replaceChildren(...(local.licenses.length ? local.licenses.map((l) => {
      const issues = state(l);
      return h("div", { class: "panel-card row", style: "justify-content:space-between;align-items:flex-start;gap:12px" },
        h("div", { class: "stack", style: "gap:4px" },
          h("strong", { text: l.name }),
          h("span", { class: "small muted", text: [SOURCE_LABEL[l.source], l.vendor, l.license_type, l.expires_at ? `expires ${String(l.expires_at).slice(0, 10)}` : "no expiry", l.max_units !== null && l.max_units !== undefined ? `${l.units_sold} of ${l.max_units} units` : "no unit limit"].filter(Boolean).join(" · ") }),
          h("span", {}, issues.length ? h("span", { class: "status needs_review", text: issues.join(", ") }) : h("span", { class: "status approved", text: "OK for products" }))),
        h("div", { class: "actions" },
          h("button", { class: "btn", type: "button", text: `${l.design_count} design${l.design_count === 1 ? "" : "s"}`, onclick: () => { local.filters = { license: l.id }; showTab("library"); } }),
          h("button", { class: "btn", type: "button", text: "Edit", onclick: () => { form(l); formBox.scrollIntoView({ behavior: "smooth" }); } }),
          l.design_count ? null : h("button", { class: "btn", type: "button", text: "Delete", onclick: async () => {
            if (!window.confirm(`Delete the license "${l.name}"?`)) return;
            try { await api(`/licenses/${l.id}`, { method: "DELETE" }); renderLicenses(panel); } catch (error) { toast(error.message, true); }
          } })));
    }) : [h("p", { class: "hint", text: "No licenses yet. Add one for each bundle or purchase, then assign designs to it (in bulk from the Library, or with a spreadsheet)." })]));
    form(null);
    panel.replaceChildren(h("div", { class: "stack" },
      h("p", { class: "hint", text: "Keep a record for every design you didn't create from scratch: what you bought, where, the terms and the receipt. Your own originals need no license." }),
      list, formBox));
  }

  // ---------- Upload (files, folders, ZIPs and spreadsheets) ----------
  async function renderUpload(panel) {
    await loadLicenses().catch(() => { local.licenses = []; });
    const MAX_FILES = 2000;
    const CONCURRENCY = 3;
    const L = window.StudioLibrary;
    const input = h("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/svg+xml,.zip,application/zip,.csv,.tsv,.xlsx", multiple: true, hidden: true });
    const zone = h("div", { class: "dropzone", tabindex: "0", role: "button", "aria-label": "Choose artwork, ZIP files or a spreadsheet" },
      h("strong", { text: "Drop artwork, ZIP files or a spreadsheet here, or click to choose" }),
      h("span", { text: "PNG (transparent preferred), JPEG, WebP or SVG, up to 80 MB each, loose or in ZIPs. Add a CSV or Excel sheet to name, tag and license each file. Identical files already in your library are skipped." }));
    const tags = h("input", { type: "text", placeholder: "e.g. coastal, monogram, teacher gift" });
    const nameTags = h("input", { type: "checkbox", checked: true });
    const folderTags = h("input", { type: "checkbox", checked: true });
    const autoSuggest = h("input", { type: "checkbox", checked: true });
    const coll = collectionSelect();
    const source = sourceSelect("original");
    const license = licenseSelect("");
    const counter = h("p", { class: "result-count" });
    const log = h("div", { class: "stack" });
    let stop = false;
    const stopBtn = h("button", { class: "btn", type: "button", text: "Stop after current files", hidden: true, onclick: () => { stop = true; stopBtn.disabled = true; } });
    zone.addEventListener("click", () => input.click());
    zone.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); input.click(); } });
    zone.addEventListener("dragover", (event) => { event.preventDefault(); zone.classList.add("is-over"); });
    zone.addEventListener("dragleave", () => zone.classList.remove("is-over"));
    zone.addEventListener("drop", (event) => { event.preventDefault(); zone.classList.remove("is-over"); handle([...event.dataTransfer.files]); });
    input.addEventListener("change", () => handle([...input.files]));
    const template = h("a", { href: URL.createObjectURL(new Blob([L.templateCsv()], { type: "text/csv" })), download: "design-import-template.csv", text: "Download a spreadsheet template" });

    const sourceKey = (value) => {
      const v = String(value || "").toLowerCase().trim();
      return { original: "original", licensed: "licensed", license: "licensed", "public domain": "public_domain", public_domain: "public_domain", ai: "ai_generated", "ai-generated": "ai_generated", ai_generated: "ai_generated" }[v] || null;
    };
    async function collectionIdFor(nameText) {
      if (!nameText) return null;
      let match = local.collections.find((c) => c.name.toLowerCase() === nameText.toLowerCase());
      if (!match) {
        await api("/collections", { method: "POST", body: JSON.stringify({ name: nameText }) });
        await loadCollections();
        match = local.collections.find((c) => c.name.toLowerCase() === nameText.toLowerCase());
      }
      return match?.id || null;
    }

    async function uploadOne(item, base) {
      const file = item.file || await item.load();
      if (!["image/png", "image/jpeg", "image/webp", "image/svg+xml"].includes(file.type)) throw new Error("Unsupported file type.");
      if (file.size > 80 * 1024 * 1024) throw new Error("File is larger than 80 MB.");
      const url = URL.createObjectURL(file);
      let image;
      try { image = await T.loadImage(url); } finally { URL.revokeObjectURL(url); }
      const width = image.naturalWidth;
      const height = image.naturalHeight;
      const hasAlpha = file.type === "image/jpeg" ? false : T.hasTransparency(image);
      const row = item.row ? L.rowFields(item.row) : null;
      const fileName = file.name.replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ").trim().slice(0, 80) || "Artwork";
      const name = row?.name || fileName;
      const fromName = nameTags.checked ? fileName.toLowerCase().split(/\s+/).filter((w) => w.length > 2 && !/^\d+$/.test(w)).slice(0, 6) : [];
      const fromFolders = folderTags.checked ? L.folderTags(item.path) : [];
      const rowLicense = row?.license ? (local.licenses || []).find((l) => l.name.toLowerCase() === row.license.toLowerCase()) : null;
      if (row?.license && !rowLicense) throw new Error(`No license named "${row.license}". Add it in the Licenses tab first.`);
      const designSource = sourceKey(row?.source) || (rowLicense ? rowLicense.source : null) || base.source;
      const collectionId = row?.collection ? await collectionIdFor(row.collection) : base.collectionId;
      const design = await saveDesign({
        name, kind: "artwork", blob: file, filename: file.name, width, height, hasAlpha, image,
        tags: [...base.tags, ...(row?.tags || []), ...fromFolders, ...fromName], collectionId,
        source: designSource, licenseId: rowLicense?.id || base.licenseId || null, attributes: row?.attributes || {}
      });
      return { design, width, height, hasAlpha };
    }

    // A spreadsheet on its own updates existing designs (by code): preview first, then apply.
    async function updateExisting(rows) {
      const preview = await api("/designs/import-rows", { method: "POST", body: JSON.stringify({ rows, dryRun: true }) });
      const apply = h("button", { class: "btn btn-primary", type: "button", text: `Update ${preview.ok} design${preview.ok === 1 ? "" : "s"}`, disabled: !preview.ok });
      apply.addEventListener("click", async () => {
        apply.disabled = true;
        try { const r = await api("/designs/import-rows", { method: "POST", body: JSON.stringify({ rows, dryRun: false }) }); toast(`${r.ok} design(s) updated.`); log.prepend(h("p", { class: "ok-note", text: `${r.ok} design(s) updated from the spreadsheet.` })); }
        catch (error) { toast(error.message, true); apply.disabled = false; }
      });
      log.prepend(h("div", { class: "panel-card stack" },
        h("strong", { text: `Spreadsheet: ${preview.ok} row(s) ready, ${preview.failed} with problems` }),
        preview.failed ? h("ul", {}, preview.results.filter((r) => !r.ok).slice(0, 30).map((r) => h("li", { class: "small warn", text: `Row ${r.row}${r.code ? ` (${r.code})` : ""}: ${r.error}` }))) : null,
        apply));
    }

    // Spreadsheet rows with a "pattern" column create patterns with the Studio's own renderer (free).
    // Repeat artwork uses a motif uploaded in the same drop (by file name) or a library design code.
    async function createPatterns(patternRows, savedByStem, base, savedIds) {
      let made = 0;
      for (const row of patternRows) {
        const label = pickName(row);
        const line = h("p", { class: "progress", text: `Creating pattern ${label}…` });
        log.prepend(line);
        try {
          const f = L.patternFields(row);
          if (!f.name) throw new Error("Name the pattern (name column).");
          let spec;
          if (f.patternType === "motif") {
            if (!f.motif) throw new Error("Repeat artwork needs a motif: a file in this upload or a design code.");
            let motif = savedByStem.get(L.stem(f.motif));
            if (!motif) {
              const { designs } = await api(`/designs?limit=20&q=${encodeURIComponent(f.motif)}`);
              motif = designs.find((d) => d.code?.toLowerCase() === f.motif.toLowerCase());
            }
            if (!motif?.image_url) throw new Error(`Motif "${f.motif}" isn't in this upload or your library.`);
            spec = { patternType: "motif", motifDesignId: motif.id, motifUrl: motif.image_url, motifName: `${motif.code} ${motif.name}`, params: f.params };
          } else {
            if (!T.PATTERNS[f.patternType]) throw new Error(`Unknown pattern "${f.patternType}". Use ${Object.keys(T.PATTERNS).join(", ")} or repeat.`);
            spec = { patternType: f.patternType, params: { ...T.PATTERNS[f.patternType].defaults, ...f.params } };
          }
          const collectionId = f.collection ? await collectionIdFor(f.collection) : base.collectionId;
          const design = await designFromConcept({ kind: "pattern", name: f.name, spec }, {
            collectionId, tags: [...base.tags, ...f.tags], status: "draft", source: sourceKey(f.source) || base.source, attributes: f.attributes
          });
          if (!design.reused) { savedIds.push(design.id); made += 1; }
          line.className = design.reused ? "muted small" : "ok-note";
          line.textContent = design.reused ? `${label}: already in your library as ${design.code}.` : `${design.code} ${f.name}: pattern saved.`;
        } catch (error) {
          line.className = "warn";
          line.textContent = `${label}: ${error.message}`;
        }
      }
      return made;
    }
    const pickName = (row) => row.name || row.title || row.pattern || "Pattern";

    async function handle(dropped) {
      if (!dropped.length) return;
      let expanded;
      try { expanded = await L.expand(dropped); } catch (error) { toast(error.message, true); return; }
      const rows = [];
      for (const sheet of expanded.sheets) {
        try { rows.push(...await L.readSheet(sheet)); } catch (error) { toast(`${sheet.name}: ${error.message}`, true); }
      }
      const files = expanded.images;
      const { unmatchedRows, codeRows } = L.matchRows(files, rows);
      const patternRows = rows.filter((row) => (row.pattern || row.pattern_type) && !(row.file || row.filename || row.file_name || row.image || row.image_file));
      const savedByStem = new Map();
      if (expanded.skipped.length) log.prepend(h("p", { class: "muted small", text: `Skipped ${expanded.skipped.length} non-image file(s): ${expanded.skipped.slice(0, 5).join(", ")}${expanded.skipped.length > 5 ? " …" : ""}` }));
      if (unmatchedRows.length) log.prepend(h("p", { class: "warn", text: `${unmatchedRows.length} spreadsheet row(s) didn't match a file name: ${unmatchedRows.slice(0, 5).map((r) => r.file || r.filename || r.file_name || r.image).join(", ")}${unmatchedRows.length > 5 ? " …" : ""}` }));
      if (codeRows.length) await updateExisting(codeRows).catch((error) => toast(error.message, true));
      if (!files.length && !patternRows.length) return;
      if (files.length > MAX_FILES) { toast(`Up to ${MAX_FILES} images at a time (this drop has ${files.length}). Split the ZIP and try again.`, true); return; }
      await loadLicenses().catch(() => {});
      stop = false;
      stopBtn.hidden = false;
      stopBtn.disabled = false;
      const base = { tags: splitList(tags.value), source: source.value, licenseId: license.value || null, collectionId: coll.value || null };
      if (base.source === "licensed" && !base.licenseId && !files.every((f) => f.row && (L.rowFields(f.row).license))) {
        if (!window.confirm("These are marked as licensed but no license is chosen. They'll upload, but can't be approved until you assign a license. Continue?")) { stopBtn.hidden = true; return; }
      }
      const totals = { done: 0, saved: 0, skipped: 0, failed: 0 };
      const savedIds = [];
      const update = () => { counter.textContent = `${totals.done} of ${files.length} processed · ${totals.saved} saved · ${totals.skipped} already in library · ${totals.failed} failed`; };
      update();
      const queue = files.slice();
      const worker = async () => {
        while (queue.length && !stop) {
          const item = queue.shift();
          const label = item.path || item.file?.name;
          const row = h("p", { class: "progress", text: `Uploading ${label}…` });
          log.prepend(row);
          try {
            const { design, width, height, hasAlpha } = await uploadOne(item, base);
            savedByStem.set(L.stem(item.path || item.file?.name || ""), design);
            if (design.reused) { totals.skipped += 1; row.className = "muted small"; row.textContent = `${label}: already in your library as ${design.code}.`; }
            else {
              totals.saved += 1;
              savedIds.push(design.id);
              row.className = "ok-note";
              row.textContent = `${design.code} saved: ${width} × ${height} px (${width >= height * 1.1 ? "landscape" : height >= width * 1.1 ? "portrait" : "square"}, prints up to about ${(width / 300).toFixed(1)}" wide at 300 DPI)${hasAlpha ? ", transparent" : ""}.`;
            }
          } catch (error) {
            totals.failed += 1;
            row.className = "warn";
            row.textContent = `${label}: ${error.message}`;
          }
          totals.done += 1;
          update();
          while (log.childElementCount > 60) log.lastElementChild.remove();
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, files.length) }, worker));
      stopBtn.hidden = true;
      if (patternRows.length && !stop) totals.saved += await createPatterns(patternRows, savedByStem, base, savedIds);
      // Free, rule-based suggestions (themes, recipients, interests, occasions) for the new designs.
      if (autoSuggest.checked && savedIds.length) {
        for (let i = 0; i < savedIds.length; i += 500) await api("/designs/bulk", { method: "POST", body: JSON.stringify({ ids: savedIds.slice(i, i + 500), action: "apply_suggestions" }) }).catch(() => {});
      }
      toast(`${totals.saved} saved, ${totals.skipped} skipped${totals.failed ? `, ${totals.failed} failed` : ""}${stop ? " (stopped)" : ""}. New designs are drafts until you approve them.`, totals.failed > 0);
    }
    panel.replaceChildren(h("div", { class: "stack" },
      h("p", { class: "hint", text: "Only upload artwork you created, licensed for commercial use, or that is in the public domain. Large transparent PNGs (4500 px+) give the best print quality. Your library is permanent: designs are reused across products and collections." }),
      zone, input,
      h("div", { class: "form-grid" }, field("Source for this batch", source), field("License for this batch", license), field("Tags for this batch (optional)", tags), field("Add to collection", coll)),
      h("label", { class: "field check-field" }, nameTags, h("span", { text: "Tag each design with the words in its file name" })),
      h("label", { class: "field check-field" }, folderTags, h("span", { text: "Tag designs with their folder names inside ZIPs" })),
      h("label", { class: "field check-field" }, autoSuggest, h("span", { text: "Add suggested themes, recipients, interests and occasions" })),
      h("p", { class: "hint" }, "Spreadsheet columns: file, name, tags, source, license, collection, themes, recipients, interests, occasions. A row's values override the batch settings. A spreadsheet with a ", h("strong", { text: "code" }), " column (and no files) updates existing designs instead. Rows with a ", h("strong", { text: "pattern" }), " column and no file create patterns (pattern_settings; motif for repeat artwork). Tags like for-tote record the products a design is planned for. ", template, "."),
      counter, stopBtn, log));
  }

  // ---------- Pattern maker ----------
  function renderPatternMaker(panel) {
    const seed = local.editSpec?.patternType ? local.editSpec : null;
    local.editSpec = null;
    let type = seed?.patternType === "motif" || T.PATTERNS[seed?.patternType] ? seed.patternType : "pinstripe";
    const defaultsFor = (t) => (t === "motif" ? T.MOTIF_DEFAULTS : T.PATTERNS[t].defaults);
    let params = { ...defaultsFor(type), ...(seed?.params || {}) };
    // Repeat artwork: a transparent design from the library, repeated by the same seamless renderer.
    let motif = seed?.patternType === "motif" && seed.motifUrl ? { id: seed.motifDesignId || null, url: seed.motifUrl, name: seed.motifName || "Saved artwork" } : null;
    let motifSize = null;
    const typeSelect = h("select", {}, Object.entries(T.PATTERNS).map(([value, def]) => h("option", { value, text: def.label })), h("option", { value: "motif", text: "Repeat artwork" }));
    typeSelect.value = type;
    const fields = h("div", { class: "form-grid" });
    const preview = T.makeCanvas(720, 720);
    const tileInfo = h("p", { class: "hint" });
    const name = h("input", { type: "text", placeholder: "e.g. Navy & cream pinstripe" });
    const scaleInput = h("input", { type: "range", min: "0.25", max: "4", step: "0.05", value: "1" });
    const coll = collectionSelect();
    let renderToken = 0;

    async function draw() {
      const token = ++renderToken;
      const ctx = preview.getContext("2d");
      ctx.clearRect(0, 0, preview.width, preview.height);
      const across = `Preview shows about ${(720 / 1.5 / 60 / Number(scaleInput.value)).toFixed(1)} in across.`;
      if (type === "motif") {
        if (!motif) { tileInfo.textContent = "Choose the artwork to repeat (a transparent PNG works best)."; return; }
        const design = { spec: { patternType: "motif", motifUrl: motif.url, params } };
        try { await T.fillPattern(ctx, design, { width: preview.width, height: preview.height, scale: Number(scaleInput.value), pxPerUnit: 1.5 }); }
        catch (error) { if (token === renderToken) tileInfo.textContent = error.message; return; }
        if (token !== renderToken) return;
        const { width, height } = T.motifLayout(params);
        const inches = (u) => (u / 60).toFixed(2);
        const dpi = motifSize ? Math.round(motifSize / (Number(params.motifSize) / 60)) : null;
        tileInfo.textContent = `Repeat ${inches(width)} × ${inches(height)} in at 100%; motif ${inches(params.motifSize)} in${dpi ? `, prints at ≈${dpi} DPI${dpi < 250 ? " (use larger artwork or a smaller motif for 300)" : ""}` : ""}. Fills every print area edge to edge at any product size. ${across}`;
        return;
      }
      const design = { spec: { patternType: type, params } };
      await T.fillPattern(ctx, design, { width: preview.width, height: preview.height, scale: Number(scaleInput.value), pxPerUnit: 1.5 });
      if (token !== renderToken) return;
      const { width } = T.patternSvg(type, params);
      tileInfo.textContent = `Repeat size at 100%: ${(width * T.PATTERN_UNIT_PX / T.BASE_DPI).toFixed(2)} in. ${across}`;
    }

    async function chooseMotif(design) {
      motif = { id: design.id, url: design.image_url, name: `${design.code} ${design.name}` };
      motifSize = null;
      if (!name.value.trim()) name.value = `${design.name} repeat`;
      buildFields();
      draw();
      try { const image = await T.loadImage(design.image_url); motifSize = Math.max(image.naturalWidth, image.naturalHeight); draw(); } catch { /* DPI note only */ }
    }

    // Repeat-artwork controls. Sizes are shown in inches and stored in pattern units (60 = 1 in).
    function motifFields() {
      const picker = h("div", { class: "pick-grid", hidden: true });
      const search = h("input", { type: "search", placeholder: "Search your library…", hidden: true });
      const loadPicker = async () => {
        const { designs } = await api(`/designs?limit=60${search.value.trim() ? `&q=${encodeURIComponent(search.value.trim())}` : ""}`);
        picker.replaceChildren(...designs.filter((d) => d.kind !== "pattern" && d.status !== "rejected" && d.image_url).map((d) =>
          h("button", { type: "button", class: "pick", onclick: () => chooseMotif(d) }, h("div", { class: "checker" }, S.img(d.image_url, d.name)), h("span", { class: "small", text: `${d.code} ${d.name}` }))));
      };
      let timer;
      search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(loadPicker, 250); });
      const choose = h("button", { class: "btn", type: "button", text: motif ? "Change artwork" : "Choose artwork", onclick: () => { picker.hidden = !picker.hidden; search.hidden = picker.hidden; if (!picker.hidden) loadPicker(); } });
      const inchRange = (key, label, min, max) => {
        const control = h("input", { type: "range", min: String(min), max: String(max), step: "0.05", value: String((Number(params[key]) / 60).toFixed(2)) });
        const value = h("span", { class: "value", text: `${control.value} in` });
        control.addEventListener("input", () => { params[key] = Math.round(Number(control.value) * 60 * 100) / 100; value.textContent = `${control.value} in`; draw(); });
        return h("label", { class: "field" }, h("span", {}, label, " · ", value), control);
      };
      const layout = h("select", {}, Object.entries(T.MOTIF_LAYOUTS).map(([value, text]) => h("option", { value, text })));
      layout.value = T.motifLayout(params).layout;
      layout.addEventListener("input", () => { params.layout = layout.value; draw(); });
      const rotation = h("input", { type: "range", min: "-180", max: "180", step: "1", value: String(params.rotation || 0) });
      const rotationValue = h("span", { class: "value", text: `${rotation.value}°` });
      rotation.addEventListener("input", () => { params.rotation = Number(rotation.value); rotationValue.textContent = `${rotation.value}°`; draw(); });
      const alternate = h("input", { type: "checkbox", checked: Boolean(params.alternate) });
      alternate.addEventListener("change", () => { params.alternate = alternate.checked; draw(); });
      const transparent = h("input", { type: "checkbox", checked: Boolean(params.transparent) });
      const background = h("input", { type: "color", value: params.background || "#FBF8F3", disabled: Boolean(params.transparent) });
      transparent.addEventListener("change", () => { params.transparent = transparent.checked; background.disabled = transparent.checked; draw(); });
      background.addEventListener("input", () => { params.background = background.value; draw(); });
      return [
        h("div", { class: "field" }, h("span", { text: "Artwork" }), h("span", { class: "small", text: motif ? motif.name : "None chosen" }), choose, search, picker),
        field("Repeat", layout),
        inchRange("motifSize", "Motif size", 0.25, 10),
        inchRange("spacing", "Spacing", 0.5, 14),
        h("label", { class: "field" }, h("span", {}, "Rotation · ", rotationValue), rotation),
        h("label", { class: "field check-field" }, alternate, h("span", { text: "Mirror the rotation on alternate motifs" })),
        h("label", { class: "field check-field" }, transparent, h("span", { text: "Transparent background (the product color shows through)" })),
        field("Background", background)
      ];
    }

    function buildFields() {
      if (type === "motif") { fields.replaceChildren(...motifFields()); return; }
      const def = T.PATTERNS[type];
      fields.replaceChildren(...def.fields.map(([key, kind, label, a, b, c]) => {
        let control;
        if (kind === "color") control = h("input", { type: "color", value: params[key] || "#ffffff" });
        else if (kind === "range") control = h("input", { type: "range", min: String(a), max: String(b), step: String(c), value: String(params[key]) });
        else if (kind === "select") { control = h("select", {}, a.map((option) => h("option", { value: option, text: option }))); control.value = params[key]; }
        else control = h("input", { type: "checkbox", checked: Boolean(params[key]) });
        const valueLabel = kind === "range" ? h("span", { class: "value", text: String(params[key]) }) : null;
        control.addEventListener("input", () => {
          params[key] = kind === "checkbox" ? control.checked : kind === "range" ? Number(control.value) : control.value;
          if (valueLabel) valueLabel.textContent = String(params[key]);
          draw();
        });
        if (kind === "checkbox") return h("label", { class: "field check-field" }, control, h("span", { text: label }));
        return h("label", { class: "field" }, h("span", {}, label, valueLabel ? " · " : "", valueLabel), control);
      }));
    }

    const palettes = h("div", { class: "palette-row" }, Object.entries(T.PALETTES).map(([label, colors]) =>
      h("button", { type: "button", class: "palette-btn", onclick: () => applyPalette(colors) }, colors.map((c) => h("i", { style: `background:${c}` })), label)));
    function applyPalette(colors) {
      if (type === "motif") params.transparent = false;
      const colorKeys = type === "motif" ? ["background"] : T.PATTERNS[type].fields.filter(([, kind]) => kind === "color").map(([key]) => key);
      colorKeys.forEach((key, index) => { if (colors[index % colors.length]) params[key] = colors[index % colors.length]; });
      buildFields();
      draw();
    }

    typeSelect.addEventListener("change", () => { type = typeSelect.value; params = { ...defaultsFor(type) }; buildFields(); draw(); });
    scaleInput.addEventListener("input", draw);

    const save = h("button", { class: "btn btn-primary", type: "button", text: "Save pattern" });
    save.addEventListener("click", async () => {
      if (!name.value.trim()) { toast("Name the pattern first.", true); name.focus(); return; }
      if (type === "motif" && !motif) { toast("Choose the artwork to repeat first.", true); return; }
      save.disabled = true;
      save.textContent = "Saving…";
      try {
        if (type === "motif") {
          const design = await designFromConcept({ kind: "pattern", name: name.value.trim(), spec: { patternType: "motif", motifDesignId: motif.id, motifUrl: motif.url, motifName: motif.name, params: { ...params } } }, { collectionId: coll.value || null, status: "draft", tags: [T.motifLayout(params).layout] });
          toast(design.reused ? `This exact pattern is already in your library as ${design.code}.` : `${design.code} saved to your library`);
          name.value = "";
          return;
        }
        const { svg, width, height } = T.patternSvg(type, params);
        // Library tile: the SVG rendered at 300 DPI print scale (crisp swatch); the SVG is the master file.
        const tilePx = Math.max(64, Math.round(width * T.PATTERN_UNIT_PX));
        const swatch = T.makeCanvas(Math.max(600, tilePx * 2), Math.max(600, tilePx * 2));
        await T.fillPattern(swatch.getContext("2d"), { spec: { patternType: type, params } }, { width: swatch.width, height: swatch.height, pxPerUnit: T.PATTERN_UNIT_PX });
        const blob = await T.canvasToBlob(swatch, "image/png");
        const design = await saveDesign({
          name: name.value.trim(), kind: "pattern", blob, filename: name.value, width: swatch.width, height: swatch.height, hasAlpha: false,
          svgBlob: new Blob([svg], { type: "image/svg+xml" }),
          spec: { patternType: type, params, tileUnits: { width, height }, unitPx: T.PATTERN_UNIT_PX }, tags: ["pattern", type], collectionId: coll.value
        });
        toast(design.reused ? `This exact pattern is already in your library as ${design.code}.` : `${design.code} saved to your library`);
        name.value = "";
      } catch (error) {
        toast(error.message, true);
      } finally {
        save.disabled = false;
        save.textContent = "Save pattern";
      }
    });

    buildFields();
    panel.replaceChildren(h("div", { class: "split" },
      h("div", { class: "stack" },
        h("div", { class: "preview-box bg-light" }, preview), tileInfo,
        field("Preview scale", scaleInput)),
      h("div", { class: "stack panel-card" },
        h("h3", { text: "Seamless pattern" }),
        field("Pattern type", typeSelect),
        h("div", { class: "stack" }, h("span", { class: "hint", text: "Quick palettes" }), palettes),
        fields,
        field("Name", name),
        field("Add to collection", coll),
        h("p", { class: "hint", text: "Patterns repeat seamlessly and fill every print panel of any product size. Stripes, plaids and ginghams are vector tiles; Repeat artwork repeats a design from your library. Use Edit as new on a saved pattern to reuse its settings." }),
        save)));
    draw();
  }

  // ---------- Typography ----------
  function renderTypography(panel) {
    const seed = local.editSpec?.layout ? local.editSpec : null;
    local.editSpec = null;
    let spec = { ...T.TYPE_LAYOUTS[seed?.layout || "editorial"].defaults, ...(seed || {}), layout: seed?.layout || "editorial" };
    const layoutSelect = h("select", {}, Object.entries(T.TYPE_LAYOUTS).map(([value, def]) => h("option", { value, text: def.label })));
    layoutSelect.value = spec.layout;
    const fields = h("div", { class: "form-grid" });
    const preview = h("div", { class: "preview-box checker" });
    const name = h("input", { type: "text", placeholder: "e.g. Coastal Social Club" });
    const coll = collectionSelect();
    let token = 0;
    const fontOptions = () => Object.entries(T.FONTS).map(([family, info]) => h("option", { value: family, text: `${family} — ${info.category}` }));
    const TEXT_FIELDS = { top: "Small top line", title: "Main word", subtitle: "Subtitle", arc: "Arched text", bottom: "Bottom line", initials: "Initials (1–3)", ringTop: "Ring text (top)", ringBottom: "Ring text (bottom)" };

    async function draw() {
      const current = ++token;
      try {
        const canvas = await T.renderTypography(spec, { size: 1400 });
        if (current !== token) return;
        canvas.style.maxHeight = "460px";
        preview.replaceChildren(canvas);
      } catch (error) {
        preview.replaceChildren(h("p", { class: "warn", text: error.message }));
      }
    }

    function buildFields() {
      const defaults = T.TYPE_LAYOUTS[spec.layout].defaults;
      const controls = [];
      for (const key of Object.keys(defaults)) {
        if (TEXT_FIELDS[key]) {
          const input = h("input", { type: "text", value: spec[key] ?? "", maxlength: key === "initials" ? "3" : "40" });
          input.addEventListener("input", () => { spec[key] = input.value; draw(); });
          controls.push(field(TEXT_FIELDS[key], input));
        } else if (key === "titleFont" || key === "subFont") {
          const select = h("select", {}, fontOptions());
          select.value = spec[key];
          select.addEventListener("change", () => { spec[key] = select.value; draw(); });
          controls.push(field(key === "titleFont" ? "Main typeface" : "Secondary typeface", select));
        } else if (key === "color" || key === "accent") {
          const input = h("input", { type: "color", value: spec[key] });
          input.addEventListener("input", () => { spec[key] = input.value; draw(); });
          controls.push(field(key === "color" ? "Text color" : "Accent color", input));
        } else if (key === "frame") {
          const select = h("select", {}, ["circle", "diamond", "none"].map((value) => h("option", { value, text: value })));
          select.value = spec.frame;
          select.addEventListener("change", () => { spec.frame = select.value; draw(); });
          controls.push(field("Frame", select));
        } else if (typeof defaults[key] === "boolean") {
          const input = h("input", { type: "checkbox", checked: Boolean(spec[key]) });
          input.addEventListener("change", () => { spec[key] = input.checked; draw(); });
          controls.push(h("label", { class: "field check-field" }, input, h("span", { text: key === "rules" ? "Accent rules" : "Underline" })));
        }
      }
      fields.replaceChildren(...controls);
    }

    layoutSelect.addEventListener("change", () => { spec = { ...T.TYPE_LAYOUTS[layoutSelect.value].defaults, layout: layoutSelect.value }; buildFields(); draw(); });

    const save = h("button", { class: "btn btn-primary", type: "button", text: "Save typography design" });
    save.addEventListener("click", async () => {
      if (!name.value.trim()) { toast("Name the design first.", true); name.focus(); return; }
      save.disabled = true;
      save.textContent = "Rendering at print size…";
      try {
        const canvas = await T.renderTypography(spec, { size: 4800 });
        const blob = await T.canvasToBlob(canvas, "image/png");
        const design = await saveDesign({ name: name.value.trim(), kind: "typography", blob, filename: name.value, width: canvas.width, height: canvas.height, hasAlpha: true, spec, tags: ["typography", spec.layout], collectionId: coll.value });
        toast(design.reused ? `This exact design is already in your library as ${design.code}.` : `${design.code} saved: ${canvas.width} × ${canvas.height} px transparent PNG`);
        name.value = "";
      } catch (error) {
        toast(error.message, true);
      } finally {
        save.disabled = false;
        save.textContent = "Save typography design";
      }
    });

    buildFields();
    panel.replaceChildren(h("div", { class: "split" },
      h("div", { class: "stack" }, preview, bgToggle(preview), h("p", { class: "hint", text: "Rendered as a high-resolution transparent PNG (about 4,000+ px). Check spelling before saving; the Studio never alters your wording." })),
      h("div", { class: "stack panel-card" },
        h("h3", { text: "Typography design" }),
        field("Layout", layoutSelect),
        fields,
        field("Name", name),
        field("Add to collection", coll),
        save)));
    draw();
  }

  // ---------- AI artwork (Ideogram) ----------
  function renderAi(panel) {
    const activeProviders = (S.state.services?.imageProviders || []).filter((p) => p.active);
    const status = activeProviders.length > 0;
    const prompt = h("textarea", { maxlength: "1200", placeholder: "Describe an original design, e.g. \"A sailboat and pennant emblem with the words COASTAL CLUB\"" });
    const style = h("select", {}, h("option", { value: "", text: "No preset" }), Object.keys(AI_STYLES).map((label) => h("option", { value: label, text: label })));
    const transparent = h("input", { type: "checkbox", checked: true });
    const aspect = h("select", {}, ["1x1", "4x5", "3x4", "2x3", "5x4", "4x3", "3x2", "9x16", "16x9"].map((value) => h("option", { value, text: value.replace("x", ":") })));
    const speed = h("select", {}, [["turbo", "Turbo (fastest, lowest cost)"], ["default", "Default"], ["quality", "Quality (best, highest cost)"]].map(([value, label]) => h("option", { value, text: label })));
    speed.value = "default";
    const count = h("select", {}, [1, 2, 3, 4].map((n) => h("option", { value: String(n), text: `${n} image${n > 1 ? "s" : ""}` })));
    const quoteBox = h("div", { class: "stack" });
    const results = h("div", { class: "design-grid" });
    const body = () => ({
      prompt: [style.value ? AI_STYLES[style.value] : "", prompt.value.trim()].filter(Boolean).join(". "),
      transparent: transparent.checked, aspectRatio: aspect.value, speed: speed.value, count: Number(count.value), name: prompt.value.trim().slice(0, 60)
    });
    const quoteButton = h("button", { class: "btn btn-primary", type: "button", text: "Get price (free)", disabled: !status });
    quoteButton.addEventListener("click", async () => {
      if (prompt.value.trim().length < 3) { toast("Describe the design first.", true); return; }
      quoteButton.disabled = true;
      quoteBox.replaceChildren(h("p", { class: "progress", text: "Asking Ideogram for a price (nothing is generated or charged)…" }));
      try {
        const request = body();
        const { quote } = await api("/ai/quote", { method: "POST", body: JSON.stringify(request) });
        const go = h("button", { class: "btn btn-navy", type: "button", text: `Generate for $${quote.usd.toFixed(2)}` });
        go.addEventListener("click", async () => {
          go.disabled = true;
          go.textContent = "Generating…";
          try {
            const result = await api("/ai/generate", { method: "POST", body: JSON.stringify({ ...request, confirmedUsd: quote.usd }) });
            quoteBox.replaceChildren(h("p", { class: "ok-note", text: `Generated ${result.designs.length} design${result.designs.length === 1 ? "" : "s"} for $${result.costUsd.toFixed(2)}. They're in your library marked "Needs review".${result.skipped ? ` ${result.skipped} image(s) were withheld by Ideogram's safety check.` : ""}` }));
            results.replaceChildren(...result.designs.map(designCard));
            S.refreshServices();
          } catch (error) {
            quoteBox.replaceChildren(h("p", { class: "warn", text: error.message }));
          }
        });
        quoteBox.replaceChildren(
          h("p", { class: "ok-note", text: `${quote.providerLabel || "Provider"} ${quote.qualifier === "estimate" ? "estimate" : "quote"}: $${quote.usd.toFixed(2)} for ${quote.count} ${quote.transparent ? "transparent " : ""}image${quote.count > 1 ? "s" : ""}.` }),
          h("div", { class: "actions" }, go, h("button", { class: "btn", type: "button", onclick: () => quoteBox.replaceChildren(), text: "Cancel" })));
      } catch (error) {
        quoteBox.replaceChildren(h("p", { class: "warn", text: error.message }));
      } finally {
        quoteButton.disabled = !status;
      }
    });
    panel.replaceChildren(h("div", { class: "split" },
      h("div", { class: "stack" },
        !status ? h("p", { class: "warn", text: "No AI image provider is switched on. Connect Ideogram, Recraft or FLUX in Settings → AI image providers. Uploads, patterns, typography, monograms and workflows all work without one." }) : h("p", { class: "hint", text: `Using ${activeProviders.find((p) => p.isDefault)?.label || activeProviders[0].label}. Prices are shown before anything is generated.` }),
        h("div", { class: "panel-card stack" },
          h("h3", { text: "Describe your design" }),
          field("Prompt", prompt),
          h("div", { class: "form-grid" }, field("Style", style), field("Shape", aspect), field("Speed", speed), field("Images", count)),
          h("label", { class: "field check-field" }, transparent, h("span", { text: "Transparent background (recommended for apparel)" })),
          h("p", { class: "hint", text: "Every prompt automatically asks for original artwork and excludes brush-script lettering, paint swashes, clip art, logos, trademarks and watermarks." }),
          quoteButton, quoteBox)),
      h("div", { class: "stack" }, h("h3", { class: "eyebrow", text: "New designs" }), results)));
  }

  // ---------- Trend research (Perplexity) ----------
  async function renderResearch(panel) {
    const status = S.state.services?.perplexity?.configured;
    const topic = h("input", { type: "text", maxlength: "200", placeholder: "e.g. preppy pinstripe accessories, teacher gifts, coastal grandmother" });
    const focus = h("input", { type: "text", maxlength: "300", placeholder: "Optional focus, e.g. colors and patterns for handbags" });
    const depth = h("select", {}, h("option", { value: "quick", text: "Quick (about $0.01)" }), h("option", { value: "deep", text: "Deeper (a few cents, slower)" }));
    const output = h("div", { class: "stack" });
    const history = h("div", { class: "stack" });
    const run = h("button", { class: "btn btn-primary", type: "button", text: "Research", disabled: !status });
    run.addEventListener("click", async () => {
      if (topic.value.trim().length < 3) { toast("Enter a topic.", true); return; }
      run.disabled = true;
      output.replaceChildren(h("p", { class: "progress", text: "Researching with Perplexity… this can take up to a minute." }));
      try {
        const { report } = await api("/research", { method: "POST", body: JSON.stringify({ topic: topic.value, focus: focus.value, depth: depth.value }) });
        output.replaceChildren(reportView(report));
        S.refreshServices();
        loadHistory();
      } catch (error) {
        output.replaceChildren(h("p", { class: "warn", text: error.message }));
      } finally {
        run.disabled = !status;
      }
    });
    function reportView(report) {
      return h("article", { class: "panel-card stack" },
        h("h3", { text: report.topic }),
        h("p", { class: "hint", text: `Researched ${S.when(report.created_at)} · Perplexity (${report.preset}). VERIFIED claims cite a source; ESTIMATES are inferences. No sales data is invented.` }),
        h("div", { class: "research-answer", text: report.answer }),
        report.sources?.length ? h("div", {}, h("h3", { text: "Sources" }), h("ol", { class: "sources" }, report.sources.map((source) => h("li", {}, h("a", { href: source.url, target: "_blank", rel: "noopener noreferrer", text: source.title || source.url }))))) : null,
        h("div", { class: "actions" }, h("button", { class: "btn", type: "button", onclick: () => { showTab("ai"); setTimeout(() => { const box = document.querySelector("#design-panel textarea"); if (box) box.value = `Original design inspired by: ${report.topic}`; }, 50); }, text: "Turn into an AI design" })));
    }
    async function loadHistory() {
      const { reports } = await api("/research");
      history.replaceChildren(...(reports.length ? reports.map((report) => h("details", { class: "region" }, h("summary", { text: `${report.topic} — ${S.when(report.created_at)}` }), h("div", { style: "padding:0 14px 14px" }, reportView(report)))) : [h("p", { class: "hint", text: "No research saved yet." })]));
    }
    panel.replaceChildren(h("div", { class: "stack" },
      !status ? h("p", { class: "warn", text: "Perplexity isn't connected to the Studio yet. Add PERPLEXITY_API_KEY in Vercel (and in .env on this computer)." }) : null,
      h("div", { class: "panel-card stack" },
        h("h3", { text: "Research a niche" }),
        h("div", { class: "form-grid" }, field("Topic", topic), field("Focus", focus), field("Depth", depth)),
        run),
      output,
      h("h3", { class: "eyebrow", text: "Saved research" }),
      history));
    loadHistory();
  }

  // ---------- Settings ----------
  async function renderSettings() {
    const root = $("#settings-root");
    root.replaceChildren(h("div", { class: "loading", text: "Loading settings…" }));
    try {
      const services = await S.refreshServices();
      const { yoycolTemplatesAllowed } = await api("/settings").catch(() => ({ yoycolTemplatesAllowed: false }));
      const toggle = h("input", { type: "checkbox", checked: yoycolTemplatesAllowed });
      toggle.addEventListener("change", async () => {
        if (toggle.checked && !window.confirm("Allow the Studio to create designs (product templates) in your live Yoycol account? Each one still asks for confirmation. This never creates orders or charges.")) {
          toggle.checked = false;
          return;
        }
        try {
          await api("/settings", { method: "PUT", body: JSON.stringify({ yoycolTemplatesAllowed: toggle.checked }) });
          toast(toggle.checked ? "Yoycol design creation allowed" : "Yoycol design creation turned off");
          S.refreshServices();
        } catch (error) {
          toggle.checked = !toggle.checked;
          toast(error.message, true);
        }
      });
      const usage = services.usage || [];
      // Each card loads independently so one failing service can't blank the page.
      const providersCard = await aiProvidersCard().catch((error) => h("div", { class: "panel-card" }, h("p", { class: "warn", text: `AI providers couldn't load: ${error.message}` })));
      const pricingCard = await pricingSettingsCard().catch((error) => h("div", { class: "panel-card stack" }, h("h3", { text: "Pricing & Shopify" }), h("p", { class: "warn", text: `This section couldn't load: ${error.message}` })));
      root.replaceChildren(shopifyConnectionCard(), productionChecksCard(), storePoliciesCard(), pricingCard, providersCard, h("div", { class: "cards", style: "margin-top:20px" },
        h("article", { class: "card" },
          h("h2", { text: "Yoycol design creation" }),
          h("p", { text: "Creating a design in Yoycol uploads your print files to your Yoycol account and returns real product mockups. It does not publish, order or charge anything." }),
          h("label", { class: "check" }, toggle, " Allow creating designs in my Yoycol account"),
          h("p", { class: "hint", text: "Off by default. Even when on, every request shows a confirmation first." })),
        h("article", { class: "card" },
          h("h2", { text: "Product costs" }),
          h("p", { text: "Prices from Yoycol's catalog are stored as unverified costs (field: salesPrice). Profit numbers are shown with an “unverified” warning, and your unit cost isn't sent to Shopify, until you confirm (per product or for all products above) that salesPrice matches what Yoycol charges you." })),
        h("article", { class: "card" },
          h("h2", { text: "Usage this month" }),
          usage.length ? h("ul", { class: "plain-list" }, usage.map((item) => h("li", {}, h("strong", { text: `${item.provider} · ${item.operation.replace(/_/g, " ")}` }), h("div", { class: "muted small", text: `${item.calls} call${item.calls === 1 ? "" : "s"} · ${S.money(item.cost)}` })))) : h("p", { class: "muted", text: "No paid API usage yet." })),
        h("article", { class: "card" },
          h("h2", { text: "Connections" }),
          h("ul", { class: "plain-list" },
            h("li", { text: `Database: ${services.database?.kind === "neon" ? "Neon" : "local (this computer)"}` }),
            h("li", { text: `File storage: ${services.storage?.mode === "blob" ? "Vercel Blob" : services.storage?.mode === "local" ? "local (this computer)" : "not connected"}` }),
            h("li", { text: `Ideogram: ${services.ideogram?.configured ? "connected" : "not connected"}` }),
            h("li", { text: `Perplexity: ${services.perplexity?.configured ? "connected" : "not connected"}` })))));
    } catch (error) {
      root.replaceChildren(h("div", { class: "empty", text: error.message }));
    }
  }

  // ---------- Production checks (owner-run, each confirmed) ----------
  function productionChecksCard() {
    const out = h("div", { class: "stack" });
    const showSteps = (title, result) => {
      const failed = (result.steps || []).find((s) => !s.ok);
      out.replaceChildren(...[
        h("p", { class: result.ok ? "ok-note" : "bad", text: `${title}: ${result.ok ? "passed" : `failed at “${failed?.name || "unknown step"}”`}${result.access ? ` (store access: ${result.access})` : ""}` }),
        failed ? h("pre", { class: "small", style: "white-space:pre-wrap;margin:0", text: failed.detail }) : null,
        h("ul", { class: "plain-list" }, (result.steps || []).map((s) => h("li", {},
          h("strong", { text: `${s.warning ? "!" : s.ok ? "✓" : "✗"} ${s.name}` }),
          h("div", { class: s.ok && !s.warning ? "muted small" : "warn small", text: `${s.detail}${s.ms != null ? ` · ${s.ms} ms` : ""}` })))),
        result.adminUrl ? h("p", {}, h("a", { href: result.adminUrl, target: "_blank", rel: "noopener", text: "Open the draft test product in Shopify" })) : null].filter(Boolean));
    };
    const run = async (button, path, question, title, extra = null) => {
      if (!window.confirm(question)) return;
      button.disabled = true;
      out.replaceChildren(h("div", { class: "loading", text: "Running…" }));
      try {
        const result = await api(path, { method: "POST", body: JSON.stringify({ confirm: true, ...(extra ? await extra() : {}) }) });
        if (path.endsWith("/remove")) out.replaceChildren(h("p", { class: "ok-note", text: result.removed ? "Test product deleted." : result.detail }));
        else showSteps(title, result);
      } catch (error) {
        out.replaceChildren(h("p", { class: "bad", text: error.message }));
      } finally {
        button.disabled = false;
      }
    };
    const blobBtn = h("button", { class: "btn btn-sm", type: "button", text: "Test file storage" });
    blobBtn.addEventListener("click", () => run(blobBtn, "/checks/blob",
      "Upload a 70-byte test file to Vercel Blob, read it back and delete it? This uses about 6 storage operations (1 upload, 2 reads, 1 delete, 1 lookup, 1 link signing); Vercel only bills if your plan's included usage is already used up.", "File storage"));
    const shopBtn = h("button", { class: "btn btn-sm", type: "button", text: "Test product & variant images" });
    shopBtn.addEventListener("click", () => run(shopBtn, "/checks/shopify-images",
      "Create (or update) ONE draft test product in Shopify, \"Iconic Studio test: image check\", with two colors and one image each? It stays a draft and is never published.", "Shopify images"));
    const removeBtn = h("button", { class: "btn btn-sm", type: "button", text: "Delete the test product" });
    removeBtn.addEventListener("click", () => run(removeBtn, "/checks/shopify-images/remove",
      "Delete the draft test product from Shopify? Only the tagged, untouched draft test product can be deleted.", "Remove"));
    // Personalization checks. Step names say what each step really touched: [Simulated] sample data only,
    // [Studio data] your database, [Live, read-only] reads Shopify/storage, [Live] writes a test item and deletes it.
    const pz = (label, path, question, extra) => {
      const b = h("button", { class: "btn btn-sm", type: "button", text: label });
      b.addEventListener("click", () => run(b, path, question, label, extra));
      return b;
    };
    const sampleProductionFiles = async () => {
      const PZ = window.IconicPersonalize;
      if (!PZ) throw new Error("Reload the Studio: the personalization tools didn't load.");
      const area = { id: "front", label: "Front", layout: "stack", widthIn: 1.5, heightIn: 1, dpi: 300, defaults: { font: "Playfair Display", color: "#1B3F66" } };
      const t = { fields: [{ id: "name", type: "custom_text", area: "front" }], areas: [area] };
      const canvas = await PZ.renderArea(t, area, { name: "Iconic 2026" }, {}, { pxPerInch: 300 });
      const b64 = async (blob) => { const bytes = new Uint8Array(await blob.arrayBuffer()); let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
      return { widthIn: 1.5, heightIn: 1, dpi: 300, png: await b64(await PZ.pngWithDpi(canvas, 300)), pdf: await b64(await PZ.pdfFromCanvas(canvas, 1.5, 1)) };
    };
    const personalization = h("div", { class: "chips" },
      pz("Personalization pricing", "/checks/personalization/pricing", "Check personalization pricing? Uses sample data, your Studio data, and reads (only) the prices of personalized Shopify drafts. Nothing is changed."),
      pz("Encrypted file storage", "/checks/personalization/files", "Upload a 2 KB encrypted test file to private storage, confirm it can't be read without a signed link, read and decrypt it, then delete it? About 5 storage operations."),
      pz("Production file generation", "/checks/personalization/production-files", "Render a sample production file (PNG and PDF at 300 DPI) in this browser and verify it? Nothing is stored.", sampleProductionFiles),
      pz("Shopify order validation", "/checks/personalization/orders", "Run the order check on sample orders (simulated, nothing saved) and confirm the Studio can read orders in Shopify (read-only)?"),
      pz("Quote draft orders (simulated)", "/checks/personalization/draft-order", "Check what a quote's draft order would contain? Simulated: nothing is sent to Shopify."),
      pz("Test quote draft order in Shopify", "/checks/personalization/draft-order/live", "LIVE: create one $1.00 test draft order in Shopify (no customer, never invoiced) and delete it immediately? Needs write_draft_orders."));
    return h("div", { class: "panel-card stack", style: "margin-top:20px" },
      h("h3", { text: "Production checks" }),
      h("p", { class: "hint", text: "Run these after a deploy. Each one asks first. Nothing is published, ordered or charged by the Studio." }),
      h("div", { class: "chips" }, blobBtn, shopBtn, removeBtn),
      h("h4", { text: "Personalization" }),
      h("p", { class: "small muted", text: "Each step is labeled: [Simulated] = sample data only · [Studio data] = your database · [Live, read-only] = reads Shopify or storage · [Live] = writes a test item and deletes it." }),
      personalization, out);
  }

  // ---------- AI image providers ----------
  async function aiProvidersCard() {
    const { providers } = await api("/ai/providers");
    const rows = providers.map((p) => {
      const toggle = h("input", { type: "checkbox", checked: p.enabled, disabled: !p.keyPresent && !p.enabled });
      const isDefault = h("input", { type: "radio", name: "default-provider", checked: p.isDefault, disabled: !p.keyPresent });
      toggle.addEventListener("change", async () => {
        if (toggle.checked && !window.confirm(`Switch on ${p.label}? Images are only generated when you confirm a price; nothing runs automatically.`)) { toggle.checked = false; return; }
        await api("/ai/providers", { method: "PUT", body: JSON.stringify({ enabled: { [p.id]: toggle.checked } }) });
        toast(`${p.label} ${toggle.checked ? "switched on" : "switched off"}`);
        S.refreshServices();
      });
      isDefault.addEventListener("change", async () => { await api("/ai/providers", { method: "PUT", body: JSON.stringify({ defaultProvider: p.id }) }); toast(`${p.label} is the default`); });
      return h("tr", {},
        h("td", {}, h("strong", { text: p.label }), h("div", { class: "muted small", text: p.strengths })),
        h("td", {}, p.keyPresent ? h("span", { class: "status approved", text: "key present" }) : h("span", { class: "status", text: `add ${p.envKey}` })),
        h("td", {}, h("label", { class: "check" }, toggle, " On")),
        h("td", {}, h("label", { class: "check" }, isDefault, " Default")));
    });
    return h("div", { class: "panel-card stack", style: "margin-top:20px" },
      h("h3", { text: "AI image providers (optional)" }),
      h("p", { class: "hint", text: "Everything else in the Studio works without these. To connect one: add its key in Vercel → Environment Variables (IDEOGRAM_API_KEY, RECRAFT_API_KEY or BFL_API_KEY), redeploy, then switch it on here. Every generation shows its price first." }),
      h("div", { class: "table-wrap stack-mobile plain wrap-cells" }, h("table", {}, h("thead", {}, h("tr", {}, ["Provider", "Key", "Enabled", ""].map((t) => h("th", { text: t })))), h("tbody", {}, rows))));
  }

  // ---------- Shopify connection diagnostics ----------
  function shopifyConnectionCard() {
    const fill = (node, ...children) => node.replaceChildren(...children.flat().filter((n) => n !== null && n !== undefined && n !== false));
    const out = h("div", { class: "stack" });
    const STATUS = {
      ok: ["ok-note", "Connected. All permissions the Studio uses are granted."],
      missing_permissions: ["warn", "Connected, but some permissions are missing (see below)."],
      store_unknown: ["bad", "Shopify didn't identify the store behind the configured domain."],
      error: ["bad", "The connection check failed."],
      not_configured: ["warn", "Shopify Admin access isn't set up."]
    };
    const list = (items) => items && items.length ? items.join(", ") : "none";
    const show = (d) => {
      const [cls, text] = STATUS[d.status] || ["warn", d.status];
      const facts = h("dl", { class: "facts" },
        h("dt", { text: "Store" }), h("dd", { text: d.store ? `${d.storeName || ""} (${d.store})${d.configuredIsAlias ? ` · reached through ${d.configuredStore}, an alias of the same store` : ""}${d.storeId ? ` · store ID ${d.storeId.split("/").pop()}` : ""}` : d.configuredStore || "—" }),
        h("dt", { text: "App" }), h("dd", { text: d.app ? `${d.app}${d.appHandle ? ` (${d.appHandle})` : ""}` : "—" }),
        h("dt", { text: "API version" }), h("dd", { text: d.apiVersion || "—" }),
        h("dt", { text: "Connection" }), h("dd", { text: d.connected ? `Connected${d.latencyMs != null ? ` · ${d.latencyMs} ms` : ""}${d.refreshed ? " · fresh token" : ""}` : `Not connected${d.error ? `: ${d.error}` : ""}` }),
        h("dt", { text: "Checked" }), h("dd", { text: S.when(d.checkedAt) }),
        h("dt", { text: "Last successful check" }), h("dd", { text: d.lastSuccess ? `${S.when(d.lastSuccess.at)}${d.lastSuccess.store ? ` · ${d.lastSuccess.store}` : ""}` : "never" }));
      const perms = d.permissions ? h("div", { class: "table-wrap" }, h("table", {},
        h("thead", {}, h("tr", {}, ["Permission", "Used for", "Installation", "Fresh token"].map((t) => h("th", { text: t })))),
        h("tbody", {}, d.permissions.map((p) => h("tr", {},
          h("td", { text: p.scope }), h("td", { text: p.purpose }),
          h("td", { text: p.granted ? `granted${p.note ? ` (${p.note})` : ""}` : "missing" }),
          h("td", { text: p.onToken == null ? "not reported" : p.onToken ? "yes" : "no" })))))) : null;
      fill(out,
        h("p", { class: cls, text }),
        facts,
        d.connected ? h("ul", { class: "plain-list" },
          h("li", { class: "small", text: `Granted to this store's installation: ${list(d.installationScopes)}` }),
          h("li", { class: "small", text: `Carried by a freshly issued token: ${d.tokenScopes?.length ? d.tokenScopes.join(", ") : "(Shopify didn't report scopes)"}` }),
          h("li", { class: "small", text: `Missing: ${list(d.missing)}` }),
          d.onlyInstalled?.length ? h("li", { class: "small", text: `Installed but not on the token: ${d.onlyInstalled.join(", ")}` }) : null,
          d.onlyInToken?.length ? h("li", { class: "small", text: `On the token but not installed: ${d.onlyInToken.join(", ")}` }) : null,
          d.locationTest ? h("li", { class: "small", text: `Location access test: ${d.locationTest.message}` }) : null) : null,
        perms,
        d.missing?.length ? h("p", { class: "hint", text: "A permission added to an app version is granted only after the store accepts that version. In Shopify admin → Settings → Apps, open the app and approve its updated permissions, then press Refresh connection." }) : null);
    };
    const load = async (refresh) => {
      button.disabled = true;
      out.prepend(h("p", { class: "loading", text: refresh ? "Requesting a fresh token from Shopify…" : "Checking Shopify…" }));
      try { show(await api("/shopify/diagnostics", refresh ? { method: "POST", body: "{}" } : {})); if (refresh) toast("Shopify connection refreshed"); }
      catch (error) { fill(out, h("p", { class: "bad", text: error.message })); }
      finally { button.disabled = false; }
    };
    const button = h("button", { class: "btn", type: "button", text: "Refresh connection", onclick: () => load(true) });
    load(false);
    return h("div", { class: "panel-card stack" },
      h("h3", { text: "Shopify connection" }),
      h("p", { class: "hint", text: "Read-only. Refresh connection asks Shopify for a new access token and re-reads the app's permissions, so permission changes show up without a redeploy. No keys or tokens are shown." }),
      button, out);
  }

  // ---------- Store policies ----------
  function storePoliciesCard() {
    const fill = (node, ...children) => node.replaceChildren(...children.flat().filter((n) => n !== null && n !== undefined && n !== false));
    const out = h("div", { class: "stack" });
    const STATUS = { draft: ["Draft", "chip"], approved: ["Approved, not sent", "chip navy"], sent: ["Live in Shopify", "chip ok"] };
    const call = async (path, options, message) => {
      try { const result = await api(path, options); if (message) toast(message); await load(); return result; }
      catch (error) { toast(error.message, true); return null; }
    };
    // One editor for a policy (or the privacy additions): save, reset, preview, approve, and send when allowed.
    const editor = (policy, d, { sendable }) => {
      const text = h("textarea", { rows: "12", style: "width:100%;font-family:monospace;font-size:12px" });
      text.value = policy.draft;
      const preview = h("div", { class: "panel-card policy-preview", hidden: true });
      const changed = () => text.value.trim() !== policy.draft.trim();
      const save = h("button", { class: "btn", type: "button", text: "Save draft", onclick: () => call(`/policies/drafts/${policy.type}`, { method: "PUT", body: JSON.stringify({ body: text.value }) }, "Draft saved.") });
      const reset = policy.edited ? h("button", { class: "btn", type: "button", text: "Reset to template", onclick: () => {
        if (window.confirm(`Discard your edits to "${policy.title}" and go back to the Studio's template?`)) call(`/policies/drafts/${policy.type}`, { method: "DELETE" }, "Back to the template.");
      } }) : null;
      const showPreview = h("button", { class: "btn", type: "button", text: "Preview", onclick: () => { preview.innerHTML = text.value.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, ""); preview.hidden = !preview.hidden; } });
      const approve = policy.status === "draft"
        ? h("button", { class: "btn", type: "button", text: "Approve this text", onclick: async () => {
          if (changed()) { toast("Save your edits first, then approve.", true); return; }
          if (!window.confirm(`Approve "${policy.title}" exactly as written?\n\nApproving doesn't send it anywhere. Editing it later returns it to draft.`)) return;
          call("/policies/approve", { method: "POST", body: JSON.stringify({ type: policy.type, approved: true }) }, "Approved.");
        } })
        : h("button", { class: "btn", type: "button", text: "Withdraw approval", onclick: () => call("/policies/approve", { method: "POST", body: JSON.stringify({ type: policy.type, approved: false }) }, "Back to draft.") });
      const send = sendable && policy.status === "approved" ? h("button", { class: "btn btn-primary", type: "button", text: "Send to Shopify", disabled: d.missingPermissions.includes("write_legal_policies"), onclick: () => {
        if (!window.confirm(`Replace your Shopify "${policy.title}" with the approved text?\n\nCustomers see it on your store and at checkout. Nothing else changes.`)) return;
        call("/policies/apply", { method: "POST", body: JSON.stringify({ confirm: true, type: policy.type }) }, `${policy.title} is live in Shopify.`);
      } }) : null;
      const copy = !sendable && policy.status === "approved" ? h("button", { class: "btn btn-primary", type: "button", text: "Copy for Shopify", onclick: async () => {
        try { await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([policy.draft], { type: "text/html" }), "text/plain": new Blob([preview.textContent || policy.draft], { type: "text/plain" }) })]); toast("Copied. Paste it at the end of your privacy policy in Shopify."); }
        catch { await navigator.clipboard.writeText(policy.draft); toast("Copied as HTML."); }
      } }) : null;
      text.addEventListener("input", () => { save.classList.toggle("btn-primary", changed()); });
      return [text, h("div", { class: "row" }, save, reset, showPreview, approve, send, copy), preview];
    };
    const chip = (status) => h("span", { class: STATUS[status][1], text: STATUS[status][0] });
    async function load() {
      fill(out, h("p", { class: "loading", text: "Reading your Shopify policies…" }));
      let d;
      try { d = await api("/policies"); } catch (error) { fill(out, h("p", { class: "warn", text: error.message })); return; }
      const inputs = {};
      const detailRows = Object.entries(d.detailFields).map(([key, f]) => {
        inputs[key] = h("input", { type: "text", maxlength: "300", value: d.details[key] || "" });
        return h("label", { class: "field" }, h("span", { text: f.label }), inputs[key], h("small", { class: "hint", text: f.hint }));
      });
      const saveDetails = h("button", { class: "btn", type: "button", text: "Save details", onclick: () =>
        call("/policies/details", { method: "PUT", body: JSON.stringify(Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value]))) }, "Details saved. Policies you haven't edited use them right away.") });
      const cards = d.policies.map((policy) => h("details", { class: "panel-card stack" },
        h("summary", {}, h("strong", { text: policy.title }), " ", chip(policy.status),
          policy.shopify?.exists && policy.status !== "sent" ? h("span", { class: "small muted", text: ` Shopify has a different version (updated ${S.when(policy.shopify.updatedAt)}).` }) : null,
          policy.edited ? h("span", { class: "small muted", text: ` Edited ${S.when(policy.savedAt)}.` }) : null),
        editor(policy, d, { sendable: true })));
      const add = d.privacy.additions;
      fill(out,
        d.error ? h("p", { class: "warn", text: d.error }) : null,
        d.missingPermissions.length ? h("p", { class: "warn", text: `Reading and sending policies needs ${d.missingPermissions.join(" and ")} (checked against what Shopify granted). You can still edit, save and approve drafts now.` }) : null,
        h("p", { class: "hint", text: `Each policy stays a draft in the Studio until you approve it, and only approved text can be sent to Shopify, one policy at a time. Support email: ${d.supportEmail}. These drafts aren't legal advice: consider an attorney's review.` }),
        h("h4", { text: "Business details (all optional)" }),
        h("p", { class: "hint", text: "No LLC, EIN or registered name is needed. Leave these blank and the policies use Iconic Design Studios and your email. Your home address is never required." }),
        h("div", { class: "form-grid" }, detailRows), saveDetails,
        cards,
        h("details", { class: "panel-card stack" },
          h("summary", {}, h("strong", { text: "Privacy policy" }), " ", h("span", { class: "chip", text: d.privacy.exists ? "Managed by Shopify" : "Not found" }), " ",
            h("span", { class: add.status === "approved" ? "chip navy" : "chip", text: add.status === "approved" ? (add.includedInShopify ? "Additions live" : "Additions approved") : "Additions: draft" })),
          h("p", { class: "hint", text: "Shopify writes and updates this policy automatically, so the Studio doesn't send it. Below are proposed additions covering how your own storefront works. Every statement was checked against the site; nothing is said about selling or sharing data. Approve them, then copy and paste them at the end of the policy in Shopify." }),
          h("ul", {}, d.privacy.gaps.map((gap) => h("li", { class: "small", text: gap }))),
          editor(add, d, { sendable: false }),
          h("p", {}, h("a", { href: d.privacy.url || "#", target: "_blank", rel: "noopener", text: d.privacy.url ? "View your current privacy policy" : "" }))),
        h("p", { class: "hint", text: d.legalNotice }));
    }
    load();
    return h("div", { class: "panel-card stack" }, h("h3", { text: "Store policies" }), out);
  }

  // ---------- Pricing & Shopify settings ----------
  async function pricingSettingsCard() {
    const [pricingResult, shopifyResult] = await Promise.allSettled([api("/pricing/settings"), api("/shopify/status")]);
    if (pricingResult.status === "rejected") throw new Error(`Pricing settings: ${pricingResult.reason.message}`);
    const { defaults, categoryMargins, salesPriceVerified } = pricingResult.value;
    const shopifyStatus = shopifyResult.status === "fulfilled" ? shopifyResult.value : { configured: true, connected: false, error: shopifyResult.reason.message };
    const num = (value, step = "0.01") => h("input", { type: "number", step, value: String(value) });
    const f = {
      targetMargin: num(Math.round(defaults.targetMargin * 100), "1"), minMargin: num(Math.round(defaults.minMargin * 100), "1"),
      paymentPct: num(+(defaults.paymentPct * 100).toFixed(2)), paymentFixed: num(defaults.paymentFixed),
      returnPct: num(+(defaults.returnPct * 100).toFixed(1), "0.5"), promoPct: num(Math.round(defaults.promoPct * 100), "1"),
      adCostPerSale: num(defaults.adCostPerSale, "0.25"), priceEnding: num(defaults.priceEnding),
      supplierExtraPerUnit: num(defaults.supplierExtraPerUnit, "0.25"), costBufferPct: num(+(defaults.costBufferPct * 100).toFixed(1), "0.5")
    };
    const shippingMode = h("select", {}, h("option", { value: "free", text: "Free shipping" }), h("option", { value: "customer_paid", text: "Customer pays shipping" }));
    shippingMode.value = defaults.shippingMode;
    const shippingLevel = h("select", {}, ["Standard Shipping", "Express Shipping", "Fast Shipping", "US Fast Shipping", "USPS", "US USPS Shipping", "YunExpress"].map((v) => h("option", { value: v, text: v })));
    shippingLevel.value = defaults.shippingLevel;
    const groups = [...new Set(S.selections().flatMap((item) => [item.group, `${item.group} › ${item.subcategory}`]).filter((k) => k && !k.includes("undefined")))];
    for (const key of Object.keys(categoryMargins || {})) if (!groups.includes(key)) groups.push(key);
    const marginInputs = new Map(groups.sort().map((key) => [key, h("input", { type: "number", step: "1", min: "0", max: "90", placeholder: "default", value: categoryMargins?.[key] !== undefined ? String(Math.round(categoryMargins[key] * 100)) : "" })]));
    const verified = h("input", { type: "checkbox", checked: salesPriceVerified });
    // Market-based pricing strategy (used when comparable prices have been researched for a product).
    const strategy = h("select", {}, h("option", { value: "balanced", text: "Balanced: between the market median and my target margin" }),
      h("option", { value: "market", text: "Match the market median" }), h("option", { value: "margin", text: "Target margin only (ignore market)" }));
    api("/pricing/strategy").then((r) => { strategy.value = r.strategy; }).catch(() => {});
    const save = h("button", { class: "btn btn-primary", type: "button", text: "Save pricing settings" });
    save.addEventListener("click", async () => {
      if (verified.checked && !salesPriceVerified && !window.confirm("Trust Yoycol's salesPrice as your production cost for all products? Any later price change will be flagged and need your re-confirmation.")) { verified.checked = false; return; }
      try {
        await api("/pricing/settings", { method: "PUT", body: JSON.stringify({
          defaults: {
            targetMargin: f.targetMargin.value / 100, minMargin: f.minMargin.value / 100, paymentPct: f.paymentPct.value / 100, paymentFixed: f.paymentFixed.value,
            returnPct: f.returnPct.value / 100, promoPct: f.promoPct.value / 100, adCostPerSale: f.adCostPerSale.value, priceEnding: f.priceEnding.value,
            supplierExtraPerUnit: f.supplierExtraPerUnit.value, costBufferPct: f.costBufferPct.value / 100,
            shippingMode: shippingMode.value, shippingLevel: shippingLevel.value, shippingRegion: "US"
          },
          categoryMargins: Object.fromEntries([...marginInputs.entries()].filter(([, input]) => input.value !== "").map(([key, input]) => [key, Number(input.value) / 100])),
          salesPriceVerified: verified.checked
        }) });
        await api("/pricing/strategy", { method: "PUT", body: JSON.stringify({ strategy: strategy.value }) });
        toast("Pricing settings saved");
      } catch (error) { toast(error.message, true); }
    });
    const shop = shopifyStatus.shop;
    const planRates = { Basic: [2.9, 0.3], Grow: [2.7, 0.3], Shopify: [2.7, 0.3], Advanced: [2.5, 0.3], "Shopify Plus": [2.25, 0.3], Plus: [2.25, 0.3] };
    const rate = shop?.plan?.displayName && Object.entries(planRates).find(([name]) => shop.plan.displayName.includes(name))?.[1];
    return h("div", { class: "stack" },
      h("div", { class: "panel-card stack" },
        h("h3", { text: "Pricing defaults (global)" }),
        h("div", { class: "form-grid" },
          field("Target margin %", f.targetMargin), field("Flag margins below %", f.minMargin),
          field("Payment fee %", f.paymentPct), field("Payment fee per order $", f.paymentFixed),
          field("Return allowance %", f.returnPct), field("Average promo discount %", f.promoPct),
          field("Ad cost per sale $", f.adCostPerSale), field("Price ending (.95 → $x.95)", f.priceEnding),
          field("Shipping", shippingMode), field("Supplier shipping service (US)", shippingLevel),
          field("Extra supplier charges per unit $", f.supplierExtraPerUnit), field("Supplier cost buffer %", f.costBufferPct)),
        rate ? h("p", { class: "hint", text: `Your Shopify plan is ${shop.plan.displayName}: Shopify Payments charges about ${rate[0]}% + $${rate[1].toFixed(2)} for standard US online cards (premium and international cards cost more).` }) : h("p", { class: "hint", text: "Payment fees default to Shopify Payments Basic (2.9% + $0.30). Grow 2.7%, Advanced 2.5%, Plus 2.25% (each + $0.30)." }),
        groups.length ? h("div", { class: "stack" }, h("h3", { text: "Target margin by category (%)" }),
          h("div", { class: "form-grid" }, [...marginInputs.entries()].map(([key, input]) => field(key, input)))) : null,
        field("Market-based pricing", strategy),
        h("p", { class: "hint", text: "When comparable retail prices have been researched for a product (about 1¢ each, always asked first), prices balance what similar products sell for against your margins. Prices never go below your minimum margin." }),
        h("label", { class: "check" }, verified, " Trust Yoycol's salesPrice as my production cost"),
        h("p", { class: "hint", text: "When on, a product's salesPrice counts as verified until Yoycol changes that price. A changed price is flagged and stays unverified (and isn't sent to Shopify) until you re-confirm it. Extra charges and the buffer are added to every cost in price and profit calculations. Products can override margins individually." }),
        save),
      h("div", { class: "panel-card stack" },
        h("h3", { text: "Shopify drafts" }),
        !shopifyStatus.configured
          ? h("div", { class: "stack" },
            h("p", { class: "warn", text: "Not connected. Create a Shopify app to let the Studio create DRAFT products." }),
            h("ol", { class: "hint" },
              h("li", { text: "Shopify admin → Settings → Apps → Develop apps → Build apps in Dev Dashboard → Create app." }),
              h("li", { text: "Give it Admin API access: read_products, write_products, read_files, write_files. Release a version and install it on your store." }),
              h("li", { text: "Copy the Client ID and Client secret into Vercel as SHOPIFY_ADMIN_CLIENT_ID and SHOPIFY_ADMIN_CLIENT_SECRET, then redeploy." })))
          : shopifyStatus.connected
            ? h("div", { class: "stack" },
              h("p", { class: "ok-note", text: `Connected to ${shop.name} (${shop.myshopifyDomain}) through ${shopifyStatus.app || "your app"}, plan: ${shop.plan?.displayName || "unknown"}. The Studio only creates drafts.` }),
              shopifyStatus.embedded ? h("p", { class: "warn", text: "This app is set to be embedded in Shopify admin. Turn embedding off in the Dev Dashboard (the Studio is hosted on Vercel and can't load inside Shopify)." }) : null,
              shopifyStatus.missingScopes?.length
                ? h("p", { class: "warn", text: `Missing access: ${shopifyStatus.missingScopes.join(", ")}. Add them to the app version, release it and approve the update in Shopify.` })
                : h("p", { class: "hint", text: `Granted access: ${(shopifyStatus.grantedScopes || []).join(", ")}` }))
            : h("p", { class: "warn", text: `Credentials found but connection failed: ${shopifyStatus.error}` })));
  }

  // ---------- Registration ----------
  document.querySelectorAll("#design-tabs .tab").forEach((button) => button.addEventListener("click", () => showTab(button.dataset.tab)));
  S.registerView("designs", () => showTab(local.tab));
  S.registerView("settings", renderSettings);
  window.StudioDesigns = { openDesign, designCard, applyToProducts, loadCollections, statusChip, KIND_LABEL, saveDesign, designFromConcept };
})();
