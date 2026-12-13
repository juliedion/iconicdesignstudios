"use strict";

// Design Studio (library, upload, pattern maker, typography, AI artwork, research) and Settings.

(function () {
  const S = window.Studio;
  const T = window.StudioTools;
  const { h, api, toast } = S;
  const $ = (selector) => document.querySelector(selector);

  const local = { tab: "library", designs: [], collections: [], filters: { q: "", kind: "", status: "" } };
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
  async function saveDesign({ name, kind, blob, filename, width, height, hasAlpha, spec, tags, collectionId, svgBlob, status, image, allowDuplicate = false }) {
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
      body: JSON.stringify({ name, kind, assetId: asset.id, svgAssetId: svgAsset?.id, spec: spec || {}, tags: tags || [], collectionId: collectionId || null, status: status || "draft", contentHash, visualHash, allowDuplicate })
    });
    return design;
  }

  // Renders a concept (typography, monogram or seamless pattern spec) with the Studio's own tools and
  // saves it to the library. Free: no AI provider. Identical artwork already in the library is reused.
  async function designFromConcept(concept, { collectionId = null, tags = [], status = "needs_review", extraSpec = {} } = {}) {
    if (concept.kind === "pattern") {
      const { svg, width, height } = T.patternSvg(concept.spec.patternType, concept.spec.params || {});
      const tilePx = Math.max(64, Math.round(width * T.PATTERN_UNIT_PX));
      const swatch = T.makeCanvas(Math.max(600, tilePx * 2), Math.max(600, tilePx * 2));
      await T.fillPattern(swatch.getContext("2d"), { spec: concept.spec }, { width: swatch.width, height: swatch.height, pxPerUnit: T.PATTERN_UNIT_PX });
      const blob = await T.canvasToBlob(swatch, "image/png");
      return saveDesign({
        name: concept.name, kind: "pattern", blob, filename: concept.name, width: swatch.width, height: swatch.height, hasAlpha: false, image: swatch,
        svgBlob: new Blob([svg], { type: "image/svg+xml" }), spec: { ...concept.spec, tileUnits: { width, height }, unitPx: T.PATTERN_UNIT_PX, ...extraSpec },
        tags: ["pattern", concept.spec.patternType, ...tags], collectionId, status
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
    const render = { library: renderLibrary, upload: renderUpload, pattern: renderPatternMaker, typography: renderTypography, ai: renderAi, research: renderResearch }[tab];
    Promise.resolve(render(panel)).catch((error) => panel.replaceChildren(h("div", { class: "empty", text: error.message })));
  }

  // ---------- Library ----------
  async function renderLibrary(panel) {
    await loadCollections();
    const search = h("input", { type: "search", placeholder: "Search designs…", value: local.filters.q });
    const kind = h("select", {}, h("option", { value: "", text: "All types" }), Object.entries(KIND_LABEL).map(([value, label]) => h("option", { value, text: label })));
    const status = h("select", {}, h("option", { value: "", text: "All statuses" }), Object.entries(STATUS_LABEL).map(([value, label]) => h("option", { value, text: label })));
    const collection = h("select", {}, h("option", { value: "", text: "All collections" }), local.collections.map((c) => h("option", { value: c.id, text: c.name })));
    kind.value = local.filters.kind;
    status.value = local.filters.status;
    const grid = h("div", { class: "design-grid" });
    const count = h("p", { class: "result-count" });
    const PAGE = 120;
    const more = h("button", { class: "btn", type: "button", text: "Load more", hidden: true });
    let total = 0;
    const query = (offset) => {
      const params = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
      if (local.filters.q) params.set("q", local.filters.q);
      if (local.filters.kind) params.set("kind", local.filters.kind);
      if (local.filters.status) params.set("status", local.filters.status);
      if (collection.value) params.set("collection", collection.value);
      return api(`/designs?${params}`);
    };
    const showCount = (hasMore) => {
      const filtered = local.filters.q || local.filters.kind || local.filters.status || collection.value;
      count.textContent = `${local.designs.length}${hasMore ? "+" : ""} ${local.designs.length === 1 ? "design" : "designs"}${filtered ? " match" : ""} · ${total} in your library`;
      more.hidden = !hasMore;
    };
    async function refresh() {
      local.filters = { q: search.value.trim(), kind: kind.value, status: status.value };
      const result = await query(0);
      local.designs = result.designs;
      total = result.total;
      showCount(result.hasMore);
      if (!local.designs.length) {
        grid.replaceChildren(h("div", { class: "empty" }, h("p", { text: total ? "No designs match. Search looks at names, codes, tags and wording." : "No designs yet. Upload artwork or create a pattern, typography or AI design to start your library." })));
        return;
      }
      grid.replaceChildren(...local.designs.map(designCard));
    }
    more.addEventListener("click", async () => {
      more.disabled = true;
      const result = await query(local.designs.length);
      local.designs.push(...result.designs);
      grid.append(...result.designs.map(designCard));
      showCount(result.hasMore);
      more.disabled = false;
    });
    let timer;
    search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(refresh, 200); });
    for (const select of [kind, status, collection]) select.addEventListener("change", refresh);
    search.placeholder = "Search names, codes, tags and wording…";
    panel.replaceChildren(h("div", { class: "lib-toolbar" }, h("label", { class: "search" }, search), kind, status, collection), count, grid, more);
    await refresh();
  }

  function designCard(design) {
    const isPattern = design.kind === "pattern";
    return h("button", { type: "button", class: "design-card", onclick: () => openDesign(design.id) },
      h("div", { class: `thumb ${isPattern ? "cover" : "checker"}` }, S.img(design.image_url, design.name)),
      h("div", { class: "meta" },
        h("span", { class: "product-cat", text: `${design.code} · ${KIND_LABEL[design.kind] || design.kind}` }),
        h("span", { class: "name", text: design.name }),
        statusChip(design.status)));
  }

  async function openDesign(id) {
    const drawer = $("#drawer");
    $("#drawer-eyebrow").textContent = "Design";
    $("#drawer-title").textContent = "Loading…";
    $("#drawer-body").replaceChildren(h("div", { class: "loading", text: "Loading design…" }));
    $("#overlay").hidden = false;
    drawer.hidden = false;
    const { design } = await api(`/designs/${id}`);
    await loadCollections();
    renderDesignDetail(design);
  }

  function renderDesignDetail(design) {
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
    const addTo = collectionSelect(false);
    const reload = async (promise, message) => {
      try {
        const result = await promise;
        if (message) toast(message);
        renderDesignDetail(result.design || design);
        if (local.tab === "library") renderLibrary($("#design-panel"));
      } catch (error) {
        toast(error.message, true);
      }
    };
    const facts = h("dl", { class: "facts" },
      h("dt", { text: "Status" }), h("dd", {}, statusChip(design.status)),
      h("dt", { text: "Size" }), h("dd", { text: design.image_width ? `${design.image_width} × ${design.image_height} px` : "—" }),
      h("dt", { text: "Background" }), h("dd", { text: design.image_has_alpha === true ? "Transparent" : design.image_has_alpha === false ? "Solid" : "—" }),
      h("dt", { text: "Collections" }), h("dd", { text: (design.collections || []).map((c) => c.name).join(", ") || "None" }),
      h("dt", { text: "Created" }), h("dd", { text: S.when(design.created_at) }),
      design.review_note ? h("dt", { text: "Review note" }) : null, design.review_note ? h("dd", { text: design.review_note }) : null);
    const downloads = h("div", { class: "actions" },
      design.image_url ? h("a", { class: "btn", href: design.image_url, download: `${design.code}.png`, target: "_blank", rel: "noopener", text: "Download PNG" }) : null,
      design.svg_url ? h("a", { class: "btn", href: design.svg_url, download: `${design.code}-tile.svg`, target: "_blank", rel: "noopener", text: "Download SVG tile" }) : null);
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
          h("button", { class: "btn", type: "button", onclick: () => reload(api(`/designs/${design.id}`, { method: "PUT", body: JSON.stringify({ name: name.value.trim(), tags: tags.value.split(",").map((t) => t.trim()).filter(Boolean) }) }), "Saved"), text: "Save details" }),
          local.collections.length ? h("div", { class: "actions" }, addTo, h("button", { class: "btn", type: "button", onclick: () => reload(api(`/collections/${addTo.value}/designs`, { method: "POST", body: JSON.stringify({ designId: design.id }) }).then(() => api(`/designs/${design.id}`)), "Added to collection"), text: "Add to collection" })) : h("p", { class: "hint", text: "Create a collection in Collections to group designs." }),
          h("div", { class: "actions" },
            h("button", { class: "btn", type: "button", onclick: () => reload(api(`/designs/${design.id}/duplicate`, { method: "POST", body: "{}" }), "Duplicated as a new draft"), text: "Duplicate" }),
            (design.kind === "pattern" && design.spec?.patternType) || design.kind === "typography" ? h("button", { class: "btn", type: "button", onclick: () => editAsNew(design), text: "Edit as new" }) : null,
            h("button", { class: "btn btn-navy", type: "button", onclick: () => { S.state.customizeDesignId = design.id; closeDrawer(); S.showView("customize"); }, text: "Use on products" })),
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

  // ---------- Upload ----------
  function renderUpload(panel) {
    const MAX_FILES = 1000;
    const CONCURRENCY = 3;
    const input = h("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/svg+xml", multiple: true, hidden: true });
    const zone = h("div", { class: "dropzone", tabindex: "0", role: "button", "aria-label": "Choose artwork files" },
      h("strong", { text: "Drop artwork here or click to choose: one file or hundreds" }),
      h("span", { text: "PNG (transparent preferred), JPEG, WebP or SVG, up to 80 MB each. Identical files already in your library are skipped." }));
    const tags = h("input", { type: "text", placeholder: "e.g. coastal, monogram, teacher gift" });
    const nameTags = h("input", { type: "checkbox", checked: true });
    const coll = collectionSelect();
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

    async function uploadOne(file, baseTags) {
      if (!["image/png", "image/jpeg", "image/webp", "image/svg+xml"].includes(file.type)) throw new Error("Unsupported file type.");
      if (file.size > 80 * 1024 * 1024) throw new Error("File is larger than 80 MB.");
      const url = URL.createObjectURL(file);
      let image;
      try { image = await T.loadImage(url); } finally { URL.revokeObjectURL(url); }
      const width = image.naturalWidth;
      const height = image.naturalHeight;
      const hasAlpha = file.type === "image/jpeg" ? false : T.hasTransparency(image);
      const name = file.name.replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ").trim().slice(0, 80) || "Artwork";
      // Optional: words in the file name become tags, so "teacher-apple-badge.png" is searchable by each word.
      const fromName = nameTags.checked ? name.toLowerCase().split(/\s+/).filter((w) => w.length > 2 && !/^\d+$/.test(w)).slice(0, 6) : [];
      const design = await saveDesign({ name, kind: "artwork", blob: file, filename: file.name, width, height, hasAlpha, image, tags: [...baseTags, ...fromName], collectionId: coll.value });
      return { design, width, height, hasAlpha };
    }

    async function handle(files) {
      if (!files.length) return;
      if (files.length > MAX_FILES) { toast(`Choose up to ${MAX_FILES} files at a time.`, true); return; }
      stop = false;
      stopBtn.hidden = false;
      stopBtn.disabled = false;
      const baseTags = tags.value.split(",").map((t) => t.trim()).filter(Boolean);
      const totals = { done: 0, saved: 0, skipped: 0, failed: 0 };
      const update = () => { counter.textContent = `${totals.done} of ${files.length} processed · ${totals.saved} saved · ${totals.skipped} already in library · ${totals.failed} failed`; };
      update();
      const queue = files.slice();
      const worker = async () => {
        while (queue.length && !stop) {
          const file = queue.shift();
          const row = h("p", { class: "progress", text: `Uploading ${file.name}…` });
          log.prepend(row);
          try {
            const { design, width, height, hasAlpha } = await uploadOne(file, baseTags);
            if (design.reused) { totals.skipped += 1; row.className = "muted small"; row.textContent = `${file.name}: already in your library as ${design.code}.`; }
            else {
              totals.saved += 1;
              row.className = "ok-note";
              row.textContent = `${design.code} saved: ${width} × ${height} px (prints up to about ${(width / 300).toFixed(1)}" wide at 300 DPI)${hasAlpha ? ", transparent" : ""}.`;
            }
          } catch (error) {
            totals.failed += 1;
            row.className = "warn";
            row.textContent = `${file.name}: ${error.message}`;
          }
          totals.done += 1;
          update();
          // Keep the on-screen log short for very large batches.
          while (log.childElementCount > 60) log.lastElementChild.remove();
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, files.length) }, worker));
      stopBtn.hidden = true;
      toast(`${totals.saved} saved, ${totals.skipped} skipped${totals.failed ? `, ${totals.failed} failed` : ""}${stop ? " (stopped)" : ""}.`, totals.failed > 0);
    }
    panel.replaceChildren(h("div", { class: "stack" },
      h("p", { class: "hint", text: "Only upload artwork you created or have the rights to sell. Large transparent PNGs (4500 px+) give the best print quality. Your library is permanent: designs are reused across products and collections without being regenerated." }),
      zone, input,
      h("div", { class: "form-grid" }, field("Tags for this batch (optional)", tags), field("Add to collection", coll)),
      h("label", { class: "field check-field" }, nameTags, h("span", { text: "Also tag each design with the words in its file name" })),
      counter, stopBtn, log));
  }

  // ---------- Pattern maker ----------
  function renderPatternMaker(panel) {
    const seed = local.editSpec?.patternType ? local.editSpec : null;
    local.editSpec = null;
    let type = seed?.patternType || "pinstripe";
    let params = { ...T.PATTERNS[type].defaults, ...(seed?.params || {}) };
    const typeSelect = h("select", {}, Object.entries(T.PATTERNS).map(([value, def]) => h("option", { value, text: def.label })));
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
      const design = { spec: { patternType: type, params } };
      await T.fillPattern(ctx, design, { width: preview.width, height: preview.height, scale: Number(scaleInput.value), pxPerUnit: 1.5 });
      if (token !== renderToken) return;
      const { width } = T.patternSvg(type, params);
      tileInfo.textContent = `Repeat size at 100%: ${(width * T.PATTERN_UNIT_PX / T.BASE_DPI).toFixed(2)} in. Preview shows about ${(720 / 1.5 / 60 / Number(scaleInput.value)).toFixed(1)} in across.`;
    }

    function buildFields() {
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
      const colorKeys = T.PATTERNS[type].fields.filter(([, kind]) => kind === "color").map(([key]) => key);
      colorKeys.forEach((key, index) => { if (colors[index % colors.length]) params[key] = colors[index % colors.length]; });
      buildFields();
      draw();
    }

    typeSelect.addEventListener("change", () => { type = typeSelect.value; params = { ...T.PATTERNS[type].defaults }; buildFields(); draw(); });
    scaleInput.addEventListener("input", draw);

    const save = h("button", { class: "btn btn-primary", type: "button", text: "Save pattern" });
    save.addEventListener("click", async () => {
      if (!name.value.trim()) { toast("Name the pattern first.", true); name.focus(); return; }
      save.disabled = true;
      save.textContent = "Saving…";
      try {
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
        h("p", { class: "hint", text: "Patterns are vector tiles, so they stay sharp and seamless at any print size and can be applied across every print panel." }),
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
      root.replaceChildren(shopifyConnectionCard(), storePoliciesCard(), pricingCard, providersCard, h("div", { class: "cards", style: "margin-top:20px" },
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
      h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, h("tr", {}, ["Provider", "Key", "Enabled", ""].map((t) => h("th", { text: t })))), h("tbody", {}, rows))));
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
  window.StudioDesigns = { openDesign, designCard, loadCollections, statusChip, KIND_LABEL, saveDesign, designFromConcept };
})();
