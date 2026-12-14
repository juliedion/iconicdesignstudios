"use strict";

// Mockup Generator: Mockup Library → reusable templates → bulk jobs → quality review → listings.
// Images are drawn in this browser (window.StudioMockup): free, and nothing goes to an outside service.
// Mockups are product images only, never print files. Approved images go to Shopify only as part of a DRAFT.

(function () {
  const S = window.Studio;
  const { h, api, toast } = S;
  const E = () => window.StudioMockup;
  const T = window.StudioTools;
  const $ = (selector) => document.querySelector(selector);
  const fill = (node, ...kids) => { node.replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false)); return node; };
  const field = (label, control, hint) => h("label", { class: "field" }, h("span", { text: label }), control, hint ? h("small", { class: "hint", text: hint }) : null);
  const input = (value, attrs = {}) => h("input", { type: "text", value: value ?? "", ...attrs });
  const select = (options, value, attrs = {}) => { const el = h("select", attrs, options.map(([v, t]) => h("option", { value: v, text: t }))); el.value = value ?? ""; return el; };
  const checkbox = (checked, attrs = {}) => { const el = h("input", { type: "checkbox", ...attrs }); el.checked = Boolean(checked); return el; };
  const range = (value, min, max, step, attrs = {}) => { const el = h("input", { type: "range", min, max, step, ...attrs }); el.value = value; return el; };
  const entries = (obj) => Object.entries(obj || {});
  const mb = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${(bytes / 1e6).toFixed(1)} MB`);
  const MODE_LABEL = { overlay: "Basic overlay", enhanced: "Enhanced", simulated: "Simulated effect" };
  const MODE_HINT = {
    overlay: "Artwork placed flat on the photo.",
    enhanced: "Warped to the surface and shaded with the photo's folds and lighting.",
    simulated: "A stylized approximation of the decoration (stitches, stones, etching): good for browsing, not a production proof."
  };

  const local = { tab: "library", options: null, assets: [], templates: [], products: null, filters: { kind: "", type: "", view: "", q: "" }, runners: new Map(), reviewJob: "", reviewStatus: "rendered", selected: new Set() };

  function openDrawer(eyebrow, title, ...content) {
    $("#drawer-eyebrow").textContent = eyebrow;
    $("#drawer-title").textContent = title;
    fill($("#drawer-body"), ...content);
    $("#overlay").hidden = false;
    $("#drawer").hidden = false;
  }
  function closeDrawer() { $("#overlay").hidden = true; $("#drawer").hidden = true; }
  const tabs = (names, current, onPick) => h("div", { class: "tabs", role: "tablist" }, names.map(([key, label]) => h("button", { class: "tab", type: "button", role: "tab", "aria-selected": String(key === current), text: label, onclick: () => onPick(key) })));
  const chip = (text, cls = "") => h("span", { class: `chip ${cls}`.trim(), text });
  const modeChip = (mode) => (mode ? h("span", { class: `chip mode-${mode}`, title: MODE_HINT[mode], text: MODE_LABEL[mode] }) : null);
  const qualityChip = (q) => (!q?.status ? null : q.status === "pass" ? chip("checks pass", "ok") : q.status === "warn" ? chip("check warnings") : chip("check failed", "off"));

  async function options() {
    if (!local.options) local.options = await api("/mockups/options");
    return local.options;
  }
  async function libraryProducts() {
    if (!local.products) local.products = (await api("/library/products?limit=500")).products;
    return local.products;
  }
  const productTypeInput = (value, id) => {
    const list = h("datalist", { id }, local.options.productTypes.map((t) => h("option", { value: t })));
    return [h("input", { type: "text", list: id, value: value || "", placeholder: "e.g. Sweatshirts" }), list];
  };

  // ============================== view ==============================
  async function render() {
    const root = $("#mockups-root");
    if (!root) return;
    fill(root, h("p", { class: "loading", text: "Loading the Mockup Generator…" }));
    if (!E()) { fill(root, h("p", { class: "warn", text: "The mockup engine didn't load. Reload the page." })); return; }
    try { await options(); } catch (error) { fill(root, h("p", { class: "warn", text: error.message })); return; }
    const panel = h("div");
    const draw = () => {
      fill(root,
        h("p", { class: "hint", text: "Mockups are product images for your listings, never print files. They're drawn in this browser for free; finished images are saved to your Studio storage. Every image is labeled basic overlay, enhanced or simulated effect: none are presented as photographs." }),
        tabs([["library", "Mockup Library"], ["templates", "Templates"], ["generate", "Generate"], ["review", "Review"], ["storage", "Storage & settings"]], local.tab, (t) => { local.tab = t; draw(); }),
        panel);
      ({ library: drawLibrary, templates: drawTemplates, generate: drawGenerate, review: drawReview, storage: drawStorage })[local.tab](panel);
    };
    local.redraw = draw;
    draw();
  }

  // ============================== library ==============================
  async function drawLibrary(panel) {
    const o = local.options;
    const f = local.filters;
    const kind = select([["", "All kinds"], ...entries(o.assetKinds)], f.kind, { "aria-label": "Kind" });
    const view = select([["", "All views"], ...entries(o.views)], f.view, { "aria-label": "View" });
    const type = select([["", "All product types"], ...o.productTypes.map((t) => [t, t])], f.type, { "aria-label": "Product type" });
    const q = h("input", { type: "search", placeholder: "Search names and tags…", value: f.q, "aria-label": "Search mockups" });
    const grid = h("div", { class: "mock-grid" });
    const load = async () => {
      Object.assign(f, { kind: kind.value, view: view.value, type: type.value, q: q.value.trim() });
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(f)) if (v) params.set(k, v);
      fill(grid, h("p", { class: "loading", text: "Loading…" }));
      try {
        local.assets = (await api(`/mockups/assets?${params}`)).assets;
        fill(grid, local.assets.length ? local.assets.map(assetCard) : h("div", { class: "empty" }, h("p", { text: "No mockups yet." }), h("p", { class: "small", text: "Upload blank product photos, transparent PNG mockups, PSD mockups (flattened), licensed mockups or supplier photos." })));
      } catch (error) { fill(grid, h("p", { class: "warn", text: error.message })); }
    };
    for (const el of [kind, view, type]) el.addEventListener("change", load);
    let timer;
    q.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(load, 300); });
    fill(panel, h("div", { class: "stack" },
      h("div", { class: "actions" }, h("button", { class: "btn btn-primary", type: "button", text: "Upload mockups…", onclick: () => uploadDrawer(load) }), kind, type, view, q),
      grid));
    await load();
  }

  function assetCard(a) {
    const rights = a.rights || { ok: true };
    return h("button", { class: "mock-card", type: "button", onclick: () => assetDrawer(a) },
      h("div", { class: "mock-thumb" + (a.has_alpha ? " checker" : "") }, S.img(a.thumb_url || a.url, a.name)),
      h("div", { class: "mock-card-body" },
        h("strong", { text: a.name }),
        h("div", { class: "small muted", text: [local.options.assetKinds[a.kind], a.product_type, local.options.views[a.view], a.color].filter(Boolean).join(" · ") }),
        h("div", { class: "chips" }, rights.ok ? chip(a.license?.source === "own" || !a.license?.source ? "your photo" : "rights ok", "ok") : chip("rights needed", "off"), a.template_count ? chip(`${a.template_count} template${a.template_count === 1 ? "" : "s"}`) : null)));
  }

  function licenseFields(license = {}) {
    const source = select([["own", "My own photo"], ["licensed", "Licensed mockup (purchased / subscription)"], ["supplier", "Supplier's photo"], ["public_domain", "Public domain / CC0"]], license.source || "own");
    const commercial = checkbox(license.commercialUse);
    const permission = checkbox(license.supplierPermission);
    const vendor = input(license.vendor, { placeholder: "e.g. Creative Market, Placeit, the supplier" });
    const url = input(license.url, { placeholder: "license or listing URL" });
    const notes = input(license.notes, { placeholder: "license terms, order number…" });
    const box = h("fieldset", { class: "stack" }, h("legend", { text: "Rights" }), field("Source", source),
      h("label", { class: "check lic-licensed" }, commercial, " The license allows commercial use in product listings"),
      h("label", { class: "check lic-supplier" }, permission, " The supplier allows me to use their photos to sell their products"),
      field("From", vendor), field("License link", url), field("Notes", notes));
    const sync = () => { box.querySelector(".lic-licensed").hidden = source.value !== "licensed"; box.querySelector(".lic-supplier").hidden = source.value !== "supplier"; };
    source.addEventListener("change", sync);
    sync();
    return { el: box, value: () => ({ source: source.value, commercialUse: commercial.checked, supplierPermission: permission.checked, vendor: vendor.value, url: url.value, notes: notes.value }) };
  }

  async function uploadDrawer(after) {
    const o = local.options;
    const products = await libraryProducts().catch(() => []);
    const files = h("input", { type: "file", multiple: true, accept: "image/png,image/jpeg,image/webp,.psd" });
    const kind = select([["auto", "Detect (photo / transparent PNG / PSD)"], ...entries(o.assetKinds)], "auto");
    const [typeEl, typeList] = productTypeInput("", "mock-types-up");
    const product = select([["", "Not linked to a product"], ...products.map((p) => [String(p.id), p.name])], "");
    const view = select([["", "—"], ...entries(o.views)], "front");
    const color = input("", { placeholder: "e.g. White" });
    const colorHex = h("input", { type: "color", value: "#ffffff" });
    const tags = input("", { placeholder: "comma separated" });
    const lic = licenseFields({});
    const status = h("div", { class: "stack small" });
    const go = h("button", { class: "btn btn-primary", type: "button", text: "Upload", onclick: async () => {
      if (!files.files.length) { toast("Choose files to upload.", true); return; }
      go.disabled = true;
      let added = 0, dupes = 0;
      for (const file of files.files) {
        const line = h("div", { text: `${file.name}: reading…` });
        status.append(line);
        try {
          const result = await addAsset(file, { kind: kind.value, productType: typeEl.value.trim(), supplierProductId: product.value || null, supplierId: products.find((p) => String(p.id) === product.value)?.supplier_id || null, view: view.value, color: color.value.trim(), colorHex: color.value.trim() ? colorHex.value : null, tags: tags.value.split(",").map((t) => t.trim()).filter(Boolean), license: lic.value() }, (msg) => { line.textContent = `${file.name}: ${msg}`; });
          line.textContent = `${file.name}: ${result.duplicate ? "already in the library (not uploaded again)" : "added"}${result.note ? ` — ${result.note}` : ""}`;
          result.duplicate ? dupes++ : added++;
        } catch (error) { line.className = "warn"; line.textContent = `${file.name}: ${error.message}`; }
      }
      go.disabled = false;
      toast(`${added} added${dupes ? `, ${dupes} already in the library` : ""}.`);
      after?.();
    } });
    openDrawer("Mockup Library", "Upload mockups", h("div", { class: "stack" },
      h("p", { class: "hint", text: "PNG, JPEG, WebP or PSD. PSDs are read as their flattened image (as saved with “Maximize compatibility”): layers and smart objects aren't editable here, so place artwork with a template instead." }),
      field("Files", files), field("Kind", kind), field("Product type", h("span", {}, typeEl, typeList)), field("Product", product, "Link to a Product Library product so its listings can use these mockups."),
      h("div", { class: "form-grid" }, field("View", view), field("Color shown", h("span", { class: "actions" }, color, colorHex))), field("Tags", tags), lic.el, go, status));
  }

  // Reads, de-duplicates (by content hash), thumbnails and uploads one file to the library.
  async function addAsset(file, meta, progress = () => {}) {
    let blob = file;
    let note = null;
    let kind = meta.kind;
    if (/\.psd$/i.test(file.name) || file.type === "image/vnd.adobe.photoshop") {
      progress("reading the PSD…");
      const psd = E().readPsd(await file.arrayBuffer());
      blob = await T.canvasToBlob(psd.canvas, "image/png");
      note = psd.note;
      if (kind === "auto") kind = "psd";
    } else if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error("Use PNG, JPEG, WebP or PSD.");
    const hash = await T.sha256Hex(blob);
    const found = (await api(`/mockups/assets?hash=${hash}`)).assets[0];
    if (found) return { duplicate: true, asset: found, note };
    const url = URL.createObjectURL(blob);
    let image;
    try { image = await T.loadImage(url); } finally { setTimeout(() => URL.revokeObjectURL(url), 2000); }
    const hasAlpha = blob.type === "image/png" && T.hasTransparency(image);
    if (kind === "auto") kind = hasAlpha ? "transparent_png" : "photo";
    progress("uploading…");
    const thumbCanvas = T.makeCanvas(image.width, image.height);
    thumbCanvas.getContext("2d").drawImage(image, 0, 0);
    const thumb = await E().thumbnail(thumbCanvas);
    const name = file.name.replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ").slice(0, 120);
    const asset = await S.uploadFile(blob, { kind: "mockup_base", filename: name, width: image.width, height: image.height, hasAlpha });
    const thumbAsset = await S.uploadFile(thumb.blob, { kind: "thumbnail", filename: `${name}-thumb`, width: thumb.width, height: thumb.height });
    const result = await api("/mockups/assets", { method: "POST", body: JSON.stringify({ ...meta, kind, name, assetId: asset.id, thumbAssetId: thumbAsset.id, contentHash: hash, width: image.width, height: image.height, hasAlpha }) });
    return { ...result, note };
  }

  async function assetDrawer(a) {
    const o = local.options;
    const products = await libraryProducts().catch(() => []);
    const name = input(a.name);
    const kind = select(entries(o.assetKinds), a.kind);
    const [typeEl, typeList] = productTypeInput(a.product_type, "mock-types-ed");
    const product = select([["", "Not linked"], ...products.map((p) => [String(p.id), p.name])], a.supplier_product_id ? String(a.supplier_product_id) : "");
    const view = select([["", "—"], ...entries(o.views)], a.view || "");
    const color = input(a.color);
    const colorHex = h("input", { type: "color", value: (a.color_hex || "#ffffff").toLowerCase() });
    const tags = input((a.tags || []).join(", "));
    const lic = licenseFields(a.license || {});
    openDrawer(o.assetKinds[a.kind] || "Mockup", a.name, h("div", { class: "stack" },
      h("div", { class: "mock-preview" + (a.has_alpha ? " checker" : "") }, S.img(a.url, a.name)),
      h("p", { class: "small muted", text: `${a.width}×${a.height} px · ${a.orientation || ""} · ${a.bytes ? mb(a.bytes) : ""}` }),
      a.rights && !a.rights.ok ? h("p", { class: "warn", text: a.rights.reason }) : null,
      field("Name", name), field("Kind", kind), field("Product type", h("span", {}, typeEl, typeList)), field("Product", product),
      h("div", { class: "form-grid" }, field("View", view), field("Color shown", h("span", { class: "actions" }, color, colorHex))), field("Tags", tags), lic.el,
      h("div", { class: "actions" },
        h("button", { class: "btn btn-primary", type: "button", text: "Save", onclick: async () => {
          try {
            await api(`/mockups/assets/${a.id}`, { method: "PUT", body: JSON.stringify({ name: name.value, kind: kind.value, productType: typeEl.value.trim(), supplierProductId: product.value || null, supplierId: products.find((p) => String(p.id) === product.value)?.supplier_id || null, view: view.value, color: color.value.trim(), colorHex: color.value.trim() ? colorHex.value : null, tags: tags.value.split(",").map((t) => t.trim()).filter(Boolean), license: lic.value() }) });
            toast("Saved."); closeDrawer(); local.redraw();
          } catch (error) { toast(error.message, true); }
        } }),
        o.baseKinds.includes(a.kind) ? h("button", { class: "btn btn-navy", type: "button", text: "Make a template", onclick: () => { closeDrawer(); local.tab = "templates"; local.redraw(); openEditor(null, a); } }) : null,
        h("button", { class: "btn", type: "button", text: "Remove from library", onclick: async () => {
          if (!window.confirm("Remove this mockup from the library? The original file is kept, and templates and images already made aren't changed.")) return;
          await api(`/mockups/assets/${a.id}`, { method: "DELETE" }); closeDrawer(); local.redraw();
        } }))));
  }

  // ============================== templates ==============================
  async function drawTemplates(panel) {
    const list = h("div", { class: "mock-grid" });
    fill(panel, h("div", { class: "stack" },
      h("div", { class: "actions" }, h("button", { class: "btn btn-primary", type: "button", text: "New template…", onclick: () => chooseBase() }),
        h("span", { class: "small muted", text: "A template is a mockup photo plus where (and how) artwork sits on it. Reuse it for every design." })),
      list));
    try {
      local.templates = (await api("/mockups/templates")).templates;
      fill(list, local.templates.length ? local.templates.map((t) => h("button", { class: "mock-card", type: "button", onclick: () => openEditor(t.id) },
        h("div", { class: "mock-thumb" }, S.img(t.base_thumb_url || t.base_url, t.name)),
        h("div", { class: "mock-card-body" }, h("strong", { text: t.name }),
          h("div", { class: "small muted", text: [t.product_type, local.options.views[t.view], t.product_name].filter(Boolean).join(" · ") }),
          h("div", { class: "chips" }, chip(t.status === "ready" ? "ready" : "draft", t.status === "ready" ? "ok" : ""), chip(`v${t.version}`), t.render_count ? chip(`${t.render_count} images`) : null,
            ...(t.settings.layers || []).map((l) => chip(local.options.warps[l.warp]?.split(" ")[0] || l.warp)))))) : h("div", { class: "empty" }, h("p", { text: "No templates yet." }), h("p", { class: "small", text: "Upload a mockup photo to the library, then make a template from it." })));
    } catch (error) { fill(list, h("p", { class: "warn", text: error.message })); }
  }

  async function chooseBase() {
    openDrawer("New template", "Choose the mockup photo", h("p", { class: "loading", text: "Loading…" }));
    const { assets } = await api("/mockups/assets?base=1");
    fill($("#drawer-body"), assets.length ? h("div", { class: "pick-grid" }, assets.map((a) => h("button", { class: "pick", type: "button", onclick: () => { closeDrawer(); openEditor(null, a); } }, S.img(a.thumb_url || a.url, a.name), h("span", { text: a.name }))))
      : h("p", { text: "Upload a product photo or mockup to the library first." }));
  }

  // The template editor: drag the print area's corners on the photo, adjust the surface, preview with a real design.
  async function openEditor(templateId, baseAsset = null) {
    const root = $("#mockups-root");
    fill(root, h("p", { class: "loading", text: "Opening the template…" }));
    const o = local.options;
    let t;
    try {
      t = templateId ? (await api(`/mockups/templates/${templateId}`)).template : null;
    } catch (error) { fill(root, h("p", { class: "warn", text: error.message })); return; }
    const products = await libraryProducts().catch(() => []);
    const helpers = (await api("/mockups/assets")).assets.filter((a) => ["mask", "texture", "displacement", "background", "scene"].includes(a.kind));
    const designs = (await api("/designs?status=approved&limit=200")).designs;
    const settings = structuredClone(t?.settings || { layers: [{}], background: { mode: "original" }, productColor: { enabled: false }, colors: [] });
    settings.layers = (settings.layers?.length ? settings.layers : [{}]).map((l, i) => ({ ...defaultsLayer(i), ...l }));
    settings.background = { mode: "original", color: "#FFFFFF", tolerance: 28, shadow: 0, reflection: 0, ...settings.background };
    settings.productColor = { enabled: false, strength: 0.9, ...settings.productColor };
    settings.colors = settings.colors || [];
    const base = t ? { id: t.base_id, url: t.base_url, name: t.base_name, width: t.base_width, height: t.base_height, color: t.base_color, color_hex: t.base_color_hex, license: t.base_license, has_alpha: t.base_has_alpha } : baseAsset;
    const refsFor = () => Object.fromEntries(helpers.map((a) => [a.id, a.url]));
    let active = 0;

    const name = input(t?.name || base.name);
    const [typeEl, typeList] = productTypeInput(t?.product_type || baseAsset?.product_type, "mock-types-tpl");
    const product = select([["", "Not linked"], ...products.map((p) => [String(p.id), p.name])], String(t?.supplier_product_id || baseAsset?.supplier_product_id || ""));
    const view = select(entries(o.views), t?.view || baseAsset?.view || "front");
    const status = select([["draft", "Draft"], ["ready", "Ready for bulk jobs"]], t?.status || "draft");
    const sample = select([["", "No design (product photo only)"], ...designs.map((d) => [d.id, `${d.code} ${d.name}`])], settings.sampleDesignId || designs[0]?.id || "");
    const decoration = select(entries(o.decorationLabels).filter(([k]) => k !== "none"), "dtf");
    const sampleColor = select([["", base.color ? `Photo color (${base.color})` : "Photo color"]], "");

    // ---- stage: photo + draggable corners ----
    const stage = h("div", { class: "mock-tpl-stage" });
    const photo = h("img", { src: base.url, alt: base.name, draggable: "false" });
    const svgNS = "http://www.w3.org/2000/svg";
    const overlay = document.createElementNS(svgNS, "svg");
    overlay.setAttribute("viewBox", "0 0 1000 1000");
    overlay.setAttribute("preserveAspectRatio", "none");
    overlay.classList.add("mock-overlay");
    stage.append(photo, overlay);
    const preview = h("div", { class: "mock-preview-out" }, h("p", { class: "small muted", text: "Preview appears here." }));
    const checksBox = h("div", { class: "stack small" });

    function drawOverlay() {
      overlay.replaceChildren();
      settings.layers.forEach((l, i) => {
        const poly = document.createElementNS(svgNS, "polygon");
        poly.setAttribute("points", l.quad.map((p) => `${p.x * 1000},${p.y * 1000}`).join(" "));
        poly.setAttribute("class", i === active ? "q active" : "q");
        poly.addEventListener("pointerdown", () => { active = i; drawControls(); drawOverlay(); });
        overlay.append(poly);
        if (i !== active) return;
        l.quad.forEach((p, k) => {
          const c = document.createElementNS(svgNS, "circle");
          c.setAttribute("cx", p.x * 1000); c.setAttribute("cy", p.y * 1000); c.setAttribute("r", 14);
          c.setAttribute("class", "handle");
          c.addEventListener("pointerdown", (ev) => {
            ev.preventDefault();
            c.setPointerCapture(ev.pointerId);
            const move = (e) => {
              const r = overlay.getBoundingClientRect();
              const x = Math.min(1.2, Math.max(-0.2, (e.clientX - r.left) / r.width));
              const y = Math.min(1.2, Math.max(-0.2, (e.clientY - r.top) / r.height));
              if (e.shiftKey || l.warp === "flat") {
                // Keep a rectangle: move the neighbouring corners with this one.
                l.quad[k] = { x, y };
                const nx = [1, 0, 3, 2][k], ny = [3, 2, 1, 0][k];
                l.quad[ny] = { x, y: l.quad[ny].y }; l.quad[nx] = { x: l.quad[nx].x, y };
              } else l.quad[k] = { x, y };
              drawOverlay();
            };
            const up = () => { c.removeEventListener("pointermove", move); c.removeEventListener("pointerup", up); schedule(); };
            c.addEventListener("pointermove", move);
            c.addEventListener("pointerup", up);
          });
          overlay.append(c);
        });
      });
    }

    // ---- controls ----
    const layerBox = h("div", { class: "stack" });
    const helperOptions = (kinds, value) => select([["", "None"], ...helpers.filter((a) => kinds.includes(a.kind)).map((a) => [a.id, a.name])], value || "");
    const slider = (label, key, min, max, step, l, hint) => {
      const out = h("output", { text: String(l[key]) });
      const el = range(l[key], min, max, step, { "aria-label": label });
      el.addEventListener("input", () => { l[key] = Number(el.value); out.textContent = el.value; schedule(); });
      return field(label, h("span", { class: "range-row" }, el, out), hint);
    };
    function drawControls() {
      const l = settings.layers[active];
      const pick = (key, el, parse = (v) => v) => { el.addEventListener("change", () => { l[key] = parse(el.value) || null; schedule(); drawOverlay(); }); return el; };
      fill(layerBox,
        h("div", { class: "actions" }, settings.layers.map((x, i) => h("button", { class: `btn btn-sm${i === active ? " btn-navy" : ""}`, type: "button", text: x.label, onclick: () => { active = i; drawControls(); drawOverlay(); } })),
          settings.layers.length < 6 ? h("button", { class: "link-btn", type: "button", text: "+ area", onclick: () => { settings.layers.push(defaultsLayer(settings.layers.length)); active = settings.layers.length - 1; drawControls(); drawOverlay(); schedule(); } }) : null,
          settings.layers.length > 1 ? h("button", { class: "link-btn", type: "button", text: "remove this area", onclick: () => { settings.layers.splice(active, 1); active = 0; drawControls(); drawOverlay(); schedule(); } }) : null),
        h("div", { class: "form-grid" },
          field("Area name", (() => { const el = input(l.label); el.addEventListener("change", () => { l.label = el.value; drawControls(); }); return el; })()),
          field("Placement", (() => { const el = input(l.placement || "", { placeholder: "e.g. front, back, wrap" }); el.addEventListener("change", () => { l.placement = el.value || null; }); return el; })(), "Matches the product's print area")),
        field("Surface", pick("warp", select(entries(o.warps), l.warp)), "Drag the four corners on the photo. Hold Shift to keep a rectangle."),
        l.warp === "cylinder" ? h("div", { class: "form-grid" }, slider("Curve", "curvature", 0, 1, 0.05, l), slider("Wrap angle °", "wrapAngle", 30, 300, 5, l, "How far around the product the artwork reaches")) : null,
        l.warp === "arc" ? slider("Bend", "bend", -0.5, 0.5, 0.01, l) : null,
        h("div", { class: "form-grid" }, field("Fit", pick("fit", select([["contain", "Fit inside"], ["cover", "Fill"], ["width", "Full width"]], l.fit))), field("Align", pick("anchor", select([["center", "Center"], ["top", "Top"]], l.anchor)))),
        h("div", { class: "form-grid" }, slider("Scale", "scale", 0.1, 2, 0.01, l), slider("Rotation", "rotation", -180, 180, 1, l)),
        h("div", { class: "form-grid" }, slider("Move ↔", "offsetX", -0.5, 0.5, 0.01, l), slider("Move ↕", "offsetY", -0.5, 0.5, 0.01, l)),
        h("div", { class: "form-grid" }, slider("Opacity", "opacity", 0, 1, 0.01, l), field("Blend", pick("blend", select(o.blends.map((b) => [b, b]), l.blend)))),
        h("div", { class: "form-grid" }, slider("Shadows from photo", "shadows", 0, 1.5, 0.05, l, "1 = the print shades exactly like the fabric"), slider("Highlights", "highlights", 0, 1.5, 0.05, l)),
        slider("Fold displacement", "displacement", 0, 30, 1, l, "Bends the artwork along the folds and seams in the photo"),
        h("div", { class: "form-grid" }, field("Mask", pick("maskId", helperOptions(["mask"], l.maskId)), "White = artwork shows"), field("Displacement map", pick("displacementMapId", helperOptions(["displacement"], l.displacementMapId)))),
        h("div", { class: "form-grid" }, field("Texture", pick("textureId", helperOptions(["texture"], l.textureId))), slider("Texture strength", "textureStrength", 0, 1, 0.05, l)));
    }
    const bgMode = select([["original", "Keep the photo's background"], ["remove", "Remove (transparent PNG)"], ["color", "Solid color"], ["image", "Background / scene image"]], settings.background.mode);
    const bgColor = h("input", { type: "color", value: settings.background.color.toLowerCase() });
    const bgImage = helperOptions(["background", "scene"], settings.background.imageId);
    const pcOn = checkbox(settings.productColor.enabled);
    const pcMask = helperOptions(["mask"], settings.productColor.maskId);
    const colorsBox = h("div", { class: "stack" });
    const drawColors = () => {
      fill(colorsBox, settings.colors.map((c, i) => h("div", { class: "actions" },
        (() => { const el = input(c.name, { placeholder: "Color name", "aria-label": "Color name" }); el.addEventListener("change", () => { c.name = el.value.trim(); refreshSampleColors(); }); return el; })(),
        (() => { const el = h("input", { type: "color", value: (c.hex || "#ffffff").toLowerCase(), "aria-label": "Color" }); el.addEventListener("change", () => { c.hex = el.value.toUpperCase(); schedule(); }); return el; })(),
        h("button", { class: "link-btn", type: "button", text: "remove", onclick: () => { settings.colors.splice(i, 1); drawColors(); refreshSampleColors(); } }))),
      h("button", { class: "link-btn", type: "button", text: "+ color", onclick: () => { settings.colors.push({ name: "", hex: "#FFFFFF" }); drawColors(); } }),
      product.value ? h("button", { class: "link-btn", type: "button", text: "Use the product's colors", onclick: async () => {
        const { product: p } = await api(`/library/products/${product.value}`);
        const names = [...new Set((p.variants || []).map((v) => v.color).filter(Boolean))];
        for (const n of names) if (!settings.colors.some((c) => c.name.toLowerCase() === n.toLowerCase())) settings.colors.push({ name: n, hex: guessHex(n) });
        drawColors(); refreshSampleColors();
      } }) : null);
    };
    const refreshSampleColors = () => {
      const keep = sampleColor.value;
      fill(sampleColor, h("option", { value: "", text: base.color ? `Photo color (${base.color})` : "Photo color" }), settings.colors.filter((c) => c.name).map((c) => h("option", { value: c.name, text: c.name })));
      sampleColor.value = settings.colors.some((c) => c.name === keep) ? keep : "";
    };
    for (const el of [bgMode, bgColor, bgImage, pcOn, pcMask, sample, decoration, sampleColor]) el.addEventListener("change", () => schedule());

    function collect() {
      settings.background.mode = bgMode.value;
      settings.background.color = bgColor.value.toUpperCase();
      settings.background.imageId = bgImage.value || null;
      settings.productColor.enabled = pcOn.checked;
      settings.productColor.maskId = pcMask.value || null;
      settings.sampleDesignId = sample.value || null;
      return settings;
    }

    let timer = null;
    let busy = false;
    let again = false;
    function schedule() { clearTimeout(timer); timer = setTimeout(runPreview, 450); }
    async function runPreview() {
      if (busy) { again = true; return; }
      busy = true;
      try {
        const s = collect();
        const design = sample.value ? designs.find((d) => d.id === sample.value) : null;
        const c = settings.colors.find((x) => x.name === sampleColor.value);
        const result = await E().render({
          template: { settings: s, base_url: base.url, refs: refsFor(), base_color: base.color, base_color_hex: base.color_hex },
          design, color: c?.name || base.color || null, colorHex: c?.hex || base.color_hex || null, decoration: design ? decoration.value : "none",
          effect: design ? o.decorations[decoration.value] : o.decorations.none, export: null
        }, { maxSide: 1000, preview: true });
        result.canvas.classList.add(result.transparent ? "checker" : "x");
        fill(preview, result.canvas, h("div", { class: "chips" }, modeChip(result.mode), design ? h("span", { class: "small muted", text: o.decorations[decoration.value]?.note }) : null));
        fill(checksBox, result.checks.map((ch) => h("div", { class: `check-row ${ch.status}` }, h("strong", { text: ch.label }), " ", ch.detail)));
      } catch (error) { fill(preview, h("p", { class: "warn", text: error.message })); }
      busy = false;
      if (again) { again = false; schedule(); }
    }

    async function save(asStatus) {
      const body = { name: name.value.trim(), productType: typeEl.value.trim(), supplierProductId: product.value || null, view: view.value, status: asStatus || status.value, settings: collect() };
      try {
        const res = t ? await api(`/mockups/templates/${t.id}`, { method: "PUT", body: JSON.stringify(body) }) : await api("/mockups/templates", { method: "POST", body: JSON.stringify({ ...body, baseId: base.id }) });
        t = res.template;
        toast(`Template saved (version ${t.version}).`);
      } catch (error) { toast(error.message, true); }
    }

    fill(root, h("div", { class: "stack" },
      h("div", { class: "actions" }, h("button", { class: "link-btn", type: "button", text: "← Templates", onclick: () => { local.tab = "templates"; local.redraw(); } }), h("h2", { text: t ? t.name : "New template" })),
      base.license && base.license.source && base.license.source !== "own" && base.license.source !== "public_domain" && !(base.license.commercialUse || base.license.supplierPermission)
        ? h("p", { class: "warn", text: "This mockup's rights aren't confirmed: images made from it can't be approved until the license allows commercial use (Mockup Library → the mockup → Rights)." }) : null,
      h("div", { class: "mock-editor" },
        h("div", { class: "stack" }, stage, h("h3", { text: "Preview" }), preview, checksBox),
        h("div", { class: "stack mock-controls" },
          h("div", { class: "form-grid" }, field("Template name", name), field("View", view)),
          h("div", { class: "form-grid" }, field("Product type", h("span", {}, typeEl, typeList)), field("Product", product)),
          h("h3", { text: "Print areas" }), layerBox,
          h("h3", { text: "Background" }), field("Background", bgMode), h("div", { class: "form-grid" }, field("Color", bgColor), field("Image", bgImage)),
          h("div", { class: "form-grid" }, slider("Shadow", "shadow", 0, 1, 0.05, settings.background), slider("Reflection", "reflection", 0, 1, 0.05, settings.background)),
          slider("Removal tolerance", "tolerance", 2, 120, 1, settings.background, "For removing a plain backdrop. Transparent PNGs don't need it."),
          h("h3", { text: "Product colors" }),
          h("label", { class: "check" }, pcOn, " Recolor this photo for each color (works on white or light blanks)"),
          h("div", { class: "form-grid" }, field("Product mask", pcMask, "White = product. Strongly recommended for white or light products on a light backdrop"), slider("Strength", "strength", 0, 1, 0.05, settings.productColor)),
          colorsBox,
          h("h3", { text: "Sample" }), field("Design", sample), h("div", { class: "form-grid" }, field("Decoration", decoration), field("Color", sampleColor)),
          h("div", { class: "actions" }, field("Status", status),
            h("button", { class: "btn btn-primary", type: "button", text: "Save template", onclick: () => save() }),
            h("button", { class: "btn", type: "button", text: "Refresh preview", onclick: runPreview }),
            t ? h("button", { class: "btn", type: "button", text: "Duplicate", onclick: async () => { const r = await api(`/mockups/templates/${t.id}/duplicate`, { method: "POST", body: "{}" }); toast("Duplicated."); openEditor(r.template.id); } }) : null,
            t ? h("button", { class: "link-btn", type: "button", text: "Archive", onclick: async () => { if (!window.confirm("Archive this template? Images already made from it are kept.")) return; await api(`/mockups/templates/${t.id}`, { method: "DELETE" }); local.tab = "templates"; local.redraw(); } }) : null),
          h("p", { class: "small muted", text: "Changing a saved template makes a new version: images already made stay as they are, and the next job makes new ones." })))));
    product.addEventListener("change", drawColors);
    drawControls();
    drawColors();
    refreshSampleColors();
    photo.addEventListener("load", drawOverlay);
    drawOverlay();
    runPreview();
  }

  function defaultsLayer(i) {
    return { key: `area-${i + 1}`, label: i ? `Area ${i + 1}` : "Front", placement: i ? null : "front", quad: [{ x: 0.32, y: 0.28 }, { x: 0.68, y: 0.28 }, { x: 0.68, y: 0.62 }, { x: 0.32, y: 0.62 }], warp: "perspective", fit: "contain", anchor: "center",
      scale: 1, rotation: 0, offsetX: 0, offsetY: 0, curvature: 0.35, bend: 0, wrapAngle: 120, opacity: 0.96, blend: "source-over", shadows: 0.85, highlights: 0.5, displacement: 4, textureStrength: 0.25, textureBlend: "overlay" };
  }
  const NAMED = { white: "#FFFFFF", black: "#111111", navy: "#1F2A44", "navy blue": "#1F2A44", red: "#B3202A", royal: "#2B4FA3", "royal blue": "#2B4FA3", blue: "#2F5DA8", "light blue": "#9CC3E6", gray: "#8E9196", grey: "#8E9196", "heather gray": "#A7A9AC", "sport grey": "#A7A9AC", charcoal: "#3C3F44", pink: "#F2A7BB", "light pink": "#F6C9D4", green: "#2E7D4F", "forest green": "#24452F", "military green": "#4B5320", maroon: "#5B1A24", purple: "#5B3A8C", yellow: "#F4D03F", orange: "#E67E22", sand: "#D8C8A8", natural: "#EFE6D2", cream: "#F3EBD8", brown: "#5C4033", tan: "#C8A27C", olive: "#6B6B3A", beige: "#E3D5B8", silver: "#C0C0C0", gold: "#C9A227", teal: "#2A8C8C" };
  const guessHex = (name) => NAMED[String(name).toLowerCase().trim()] || "#CCCCCC";

  // ============================== generate ==============================
  async function drawGenerate(panel) {
    const o = local.options;
    fill(panel, h("p", { class: "loading", text: "Loading templates and designs…" }));
    let templates, collections;
    try {
      [templates, { collections }] = await Promise.all([api("/mockups/templates?ready=1").then((r) => r.templates), api("/collections")]);
    } catch (error) { fill(panel, h("p", { class: "warn", text: error.message })); return; }
    const chosen = new Set();
    const designCount = h("strong", { text: "0 designs" });
    const collection = select([["", "Or a whole collection…"], ...collections.map((c) => [c.id, c.name])], "");
    const noArt = checkbox(false);
    const tplBoxes = templates.map((t) => ({ t, box: checkbox(false) }));
    const colorsIn = input("", { placeholder: "all colors set up on the templates" });
    const decoration = select([["", "Each listing's own method (or the product's first)"], ...entries(o.decorationLabels).filter(([k]) => k !== "none")], "");
    const preset = select(entries(o.exportPresets).map(([k, v]) => [k, v.label]), "shopify_square");
    const format = select([["jpeg", "JPEG"], ["webp", "WebP"], ["png", "PNG (needed for transparency)"]], "jpeg");
    const fit = select([["contain", "Fit (no cropping)"], ["cover", "Fill (crop edges)"]], "contain");
    const name = input("", { placeholder: "e.g. Fall sweatshirts — front & back" });
    const out = h("div", { class: "stack" });
    const jobsBox = h("div", { class: "stack" });

    const body = (extra = {}) => ({
      name: name.value.trim(), designIds: [...chosen], collectionId: collection.value || null, noArtwork: noArt.checked,
      templateIds: tplBoxes.filter((x) => x.box.checked).map((x) => x.t.id), colors: colorsIn.value.split(",").map((c) => c.trim()).filter(Boolean),
      decoration: decoration.value || null, export: { preset: preset.value, format: format.value, fit: fit.value }, ...extra
    });

    const estimateBtn = h("button", { class: "btn btn-navy", type: "button", text: "Estimate", onclick: async () => {
      try {
        const r = await api("/mockups/jobs", { method: "POST", body: JSON.stringify(body({ dryRun: true })) });
        const e = r.estimate;
        const confirm = checkbox(false);
        fill(out,
          h("div", { class: "panel-card stack" },
            h("h3", { text: `${e.renders.toLocaleString()} image${e.renders === 1 ? "" : "s"}` }),
            h("p", { text: `${e.toRender.toLocaleString()} to make, ${e.alreadyMade.toLocaleString()} already made (reused, not stored twice). About ${mb(e.bytes)} of storage; roughly ${e.minutes} minute${e.minutes === 1 ? "" : "s"} with this tab open.` }),
            h("p", { class: "hint", text: e.note }),
            r.skipped.length ? h("details", {}, h("summary", { text: `${r.skipped.length} skipped` }), h("ul", { class: "small" }, r.skipped.map((s) => h("li", { text: `${[s.design, s.template].filter(Boolean).join(" · ")}: ${s.reason}` })))) : null,
            h("div", { class: "actions" },
              h("button", { class: "btn", type: "button", text: "Preview a sample", onclick: () => sampleRender(r.sample?.[0]) }),
              h("label", { class: "check" }, confirm, " I understand the images are stored in my Vercel Blob store"),
              h("button", { class: "btn btn-primary", type: "button", text: "Start job", onclick: async () => {
                if (!confirm.checked) { toast("Tick the storage confirmation first.", true); return; }
                try {
                  const created = await api("/mockups/jobs", { method: "POST", body: JSON.stringify(body({ dryRun: false, confirm: true })) });
                  toast(`Job started: ${created.estimate.toRender} images to make.`);
                  fill(out);
                  await setJob(created.job.id, "run");
                  loadJobs();
                } catch (error) { toast(error.message, true); }
              } })),
            h("div", { class: "sample-out" })));
      } catch (error) { fill(out, h("p", { class: "warn", text: error.message })); }
    } });

    async function sampleRender(plan) {
      const box = out.querySelector(".sample-out");
      if (!plan) { toast("Nothing to preview.", true); return; }
      fill(box, h("p", { class: "loading", text: "Rendering a sample…" }));
      try {
        const { template } = await api(`/mockups/templates/${plan.templateId}`);
        const design = plan.designId ? (await api(`/designs/${plan.designId}`)).design : null;
        const r = await E().render({ template, design, color: plan.color, colorHex: plan.colorHex, decoration: plan.decoration, effect: o.decorations[plan.decoration] || o.decorations.dtf, export: { preset: preset.value, ...o.exportPresets[preset.value] } }, { maxSide: 1200 });
        fill(box, r.canvas, h("div", { class: "chips" }, modeChip(r.mode), qualityChip({ status: r.checks.some((c) => c.status === "fail") ? "fail" : r.checks.some((c) => c.status === "warn") ? "warn" : "pass" })),
          h("div", { class: "stack small" }, r.checks.map((ch) => h("div", { class: `check-row ${ch.status}` }, h("strong", { text: ch.label }), " ", ch.detail))));
      } catch (error) { fill(box, h("p", { class: "warn", text: error.message })); }
    }

    async function loadJobs() {
      try {
        const { jobs } = await api("/mockups/jobs");
        fill(jobsBox, jobs.length ? jobs.map(jobRow) : h("p", { class: "small muted", text: "No jobs yet." }));
      } catch (error) { fill(jobsBox, h("p", { class: "warn", text: error.message })); }
    }
    function jobRow(job) {
      const c = job.counts || {};
      const total = Object.values(c).reduce((a, b) => a + b, 0);
      const done = (c.rendered || 0) + (c.approved || 0) + (c.rejected || 0);
      const running = local.runners.has(job.id);
      const bar = h("progress", { max: String(total || 1), value: String(done) });
      return h("div", { class: "panel-card job-row" },
        h("div", {}, h("strong", { text: job.name }), h("div", { class: "small muted", text: `${job.status}${running ? " (rendering in this tab)" : ""} · ${done}/${total} made · ${c.failed || 0} failed · ${c.approved || 0} approved` }), bar),
        h("div", { class: "actions" },
          ["ready", "paused", "running"].includes(job.status) && !running ? h("button", { class: "btn btn-sm btn-primary", type: "button", text: job.status === "running" ? "Continue here" : job.status === "paused" ? "Resume" : "Run", onclick: () => setJob(job.id, "run").then(loadJobs) }) : null,
          job.status === "running" ? h("button", { class: "btn btn-sm", type: "button", text: "Pause", onclick: () => setJob(job.id, "pause").then(loadJobs) }) : null,
          !["cancelled", "completed"].includes(job.status) ? h("button", { class: "btn btn-sm", type: "button", text: "Cancel", onclick: () => { if (window.confirm("Cancel this job? Finished images are kept.")) setJob(job.id, "cancel").then(loadJobs); } }) : null,
          h("button", { class: "btn btn-sm btn-navy", type: "button", text: "Review", onclick: () => { local.reviewJob = job.id; local.tab = "review"; local.redraw(); } })));
    }
    local.reloadJobs = loadJobs;

    const designGrid = h("div", { class: "pick-grid" });
    const search = h("input", { type: "search", placeholder: "Search approved designs…", "aria-label": "Search designs" });
    const loadDesigns = async () => {
      const params = new URLSearchParams({ status: "approved", limit: "300" });
      if (search.value.trim()) params.set("q", search.value.trim());
      const { designs } = await api(`/designs?${params}`);
      fill(designGrid, designs.length ? designs.map((d) => {
        const box = checkbox(chosen.has(d.id));
        const label = h("label", { class: `pick${box.checked ? " is-checked" : ""}` }, box, d.image_url ? S.img(d.image_url, d.name) : h("span", { class: "pick-ph", text: d.kind }), h("span", { text: `${d.code} ${d.name}` }));
        box.addEventListener("change", () => { box.checked ? chosen.add(d.id) : chosen.delete(d.id); label.classList.toggle("is-checked", box.checked); designCount.textContent = `${chosen.size} designs`; });
        return label;
      }) : h("p", { class: "small muted", text: "No approved designs." }));
    };
    let timer;
    search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(loadDesigns, 300); });

    fill(panel, h("div", { class: "stack" },
      h("div", { class: "panel-card stack" }, h("h3", { text: "1. Designs" }),
        h("div", { class: "actions" }, search, designCount, h("button", { class: "link-btn", type: "button", text: "Select all shown", onclick: () => designGrid.querySelectorAll("input[type=checkbox]").forEach((b) => { if (!b.checked) { b.checked = true; b.dispatchEvent(new Event("change")); } }) }), collection),
        designGrid,
        h("label", { class: "check" }, noArt, " Product photos only (no artwork): for products sold as is")),
      h("div", { class: "panel-card stack" }, h("h3", { text: "2. Templates (products × views)" }),
        templates.length ? h("div", { class: "tpl-pick" }, tplBoxes.map(({ t, box }) => h("label", { class: "check" }, box, ` ${t.name}`, h("span", { class: "small muted", text: ` · ${[t.product_type, o.views[t.view], t.settings.productColor?.enabled ? `${t.settings.colors.length} colors` : t.base_color].filter(Boolean).join(" · ")}` }))))
          : h("p", { class: "small muted", text: "No templates are marked ready. Open a template and set its status to “Ready for bulk jobs”." })),
      h("div", { class: "panel-card stack" }, h("h3", { text: "3. Colors, decoration and size" }),
        h("div", { class: "form-grid" }, field("Only these colors", colorsIn, "Comma separated; blank = every color on the templates"), field("Decoration", decoration)),
        h("div", { class: "form-grid" }, field("Size", preset), field("Format", format)), h("div", { class: "form-grid" }, field("Fit", fit), field("Job name", name)),
        h("div", { class: "actions" }, estimateBtn)),
      out,
      h("h3", { text: "Jobs" }), jobsBox));
    await Promise.all([loadDesigns(), loadJobs()]);
  }

  // ---- the browser runner: claim a few, draw, upload, report; repeat until done or paused ----
  async function setJob(jobId, action) {
    await api(`/mockups/jobs/${jobId}`, { method: "PUT", body: JSON.stringify({ action }) });
    if (action === "run") runJob(jobId);
    else local.runners.delete(jobId);
  }
  async function runJob(jobId) {
    if (local.runners.has(jobId)) return;
    const state = { made: 0, failed: 0 };
    local.runners.set(jobId, state);
    try {
      while (local.runners.get(jobId) === state) {
        const r = await api(`/mockups/jobs/${jobId}/claim`, { method: "POST", body: JSON.stringify({ limit: 3 }) });
        if (!r.renders.length) {
          if (r.status === "completed") toast(`Job finished: ${state.made} images made${state.failed ? `, ${state.failed} failed` : ""}.`);
          break;
        }
        for (const [i, payload] of r.renders.entries()) {
          if (local.runners.get(jobId) !== state) {
            // Paused or cancelled: hand back the images claimed but not started.
            for (const left of r.renders.slice(i)) await api(`/mockups/renders/${left.id}`, { method: "PUT", body: JSON.stringify({ status: "released" }) }).catch(() => {});
            break;
          }
          try { await renderAndReport(payload); state.made++; } catch { state.failed++; }
        }
        local.reloadJobs?.();
      }
    } catch (error) { toast(error.message, true); }
    if (local.runners.get(jobId) === state) local.runners.delete(jobId);
    local.reloadJobs?.();
  }
  async function renderAndReport(payload) {
    try {
      const o = local.options;
      const result = await E().render({ ...payload, effect: payload.effect || o.decorations[payload.decoration] }, { maxSide: Math.min(3000, Math.max(1600, payload.export?.width || 2048)) });
      const exp = payload.export || {};
      const outCanvas = E().exportCanvas(result.canvas, exp, { transparent: result.transparent && exp.format !== "jpeg" });
      const blob = await E().toBlob(outCanvas, exp.format);
      const thumb = await E().thumbnail(outCanvas);
      const label = [payload.design?.code || "product", payload.template.name, payload.color].filter(Boolean).join("-");
      const asset = await S.uploadFile(blob, { kind: "mockup_render", filename: label, width: outCanvas.width, height: outCanvas.height, hasAlpha: result.transparent && exp.format !== "jpeg", meta: { render: payload.id, mockupOnly: true } });
      const thumbAsset = await S.uploadFile(thumb.blob, { kind: "thumbnail", filename: `${label}-thumb`, width: thumb.width, height: thumb.height });
      await api(`/mockups/renders/${payload.id}`, { method: "PUT", body: JSON.stringify({ assetId: asset.id, thumbAssetId: thumbAsset.id, renderMode: result.mode, quality: { checks: result.checks, hash: result.hash } }) });
    } catch (error) {
      await api(`/mockups/renders/${payload.id}`, { method: "PUT", body: JSON.stringify({ status: "failed", error: error.message }) }).catch(() => {});
      throw error;
    }
  }

  // ============================== review ==============================
  async function drawReview(panel) {
    const o = local.options;
    let jobs = [];
    try { jobs = (await api("/mockups/jobs")).jobs; } catch { jobs = []; }
    const job = select([["", "All jobs"], ...jobs.map((j) => [j.id, j.name])], local.reviewJob);
    const status = select([["rendered", "To review"], ["approved", "Approved"], ["rejected", "Rejected"], ["failed", "Failed"], ["", "Everything"]], local.reviewStatus);
    const quality = select([["", "Any check result"], ["fail", "Failed checks"], ["warn", "Warnings"], ["pass", "Passed"]], "");
    const grid = h("div", { class: "mock-grid review" });
    const bulk = h("div", { class: "actions" });
    const summary = h("div", { class: "small" });
    let renders = [];
    const sel = local.selected;
    const load = async () => {
      local.reviewJob = job.value; local.reviewStatus = status.value;
      sel.clear();
      fill(grid, h("p", { class: "loading", text: "Loading…" }));
      try {
        if (job.value) {
          const params = new URLSearchParams({ limit: "200" });
          if (status.value) params.set("status", status.value);
          const r = await api(`/mockups/jobs/${job.value}?${params}`);
          renders = r.renders;
          fill(summary, `${Object.entries(r.counts).map(([k, v]) => `${v} ${k}`).join(" · ")}`, missingViews(r.renders));
        } else {
          const params = new URLSearchParams();
          if (status.value) params.set("status", status.value);
          renders = (await api(`/mockups/renders?${params}`)).renders;
          fill(summary);
        }
        if (quality.value) renders = renders.filter((r) => r.quality?.status === quality.value);
        drawGrid();
      } catch (error) { fill(grid, h("p", { class: "warn", text: error.message })); }
    };
    const drawBulk = () => {
      const ids = [...sel];
      fill(bulk, h("strong", { text: `${ids.length} selected` }),
        h("button", { class: "link-btn", type: "button", text: "Select all", onclick: () => { renders.forEach((r) => sel.add(r.id)); drawGrid(); } }),
        ids.length ? [
          h("button", { class: "btn btn-sm btn-primary", type: "button", text: "Approve", onclick: () => review(ids, "approved") }),
          h("button", { class: "btn btn-sm", type: "button", text: "Approve despite warnings/failures", title: "Rights failures can't be overridden", onclick: () => { if (window.confirm("Approve even where an image check failed? (Rights checks can't be overridden.)")) review(ids, "approved", true); } }),
          h("button", { class: "btn btn-sm", type: "button", text: "Reject", onclick: () => review(ids, "rejected") }),
          h("button", { class: "btn btn-sm", type: "button", text: "Regenerate", onclick: () => regenerate(ids) }),
          h("button", { class: "btn btn-sm btn-navy", type: "button", text: "Add to listings…", onclick: () => attachDrawer(ids) }),
          h("button", { class: "btn btn-sm", type: "button", text: "Download ZIP…", onclick: () => exportDrawer(renders.filter((r) => sel.has(r.id) && r.url)) })
        ] : null);
    };
    const drawGrid = () => {
      drawBulk();
      fill(grid, renders.length ? renders.map((r) => {
        const box = checkbox(sel.has(r.id), { "aria-label": "Select" });
        box.addEventListener("change", () => { box.checked ? sel.add(r.id) : sel.delete(r.id); drawBulk(); });
        return h("div", { class: `mock-card${r.mockup_id ? " on-listing" : ""}` },
          h("label", { class: "mock-select" }, box),
          h("button", { class: "mock-thumb", type: "button", onclick: () => renderDrawer(r, load) }, r.thumb_url || r.url ? S.img(r.thumb_url || r.url, r.design_name || "mockup") : h("span", { class: "pick-ph", text: r.status })),
          h("div", { class: "mock-card-body" },
            h("strong", { text: [r.design_code, r.product_name].filter(Boolean).join(" · ") || r.template_name }),
            h("div", { class: "small muted", text: [o.views[r.view], r.color, o.decorationLabels[r.decoration]].filter(Boolean).join(" · ") }),
            h("div", { class: "chips" }, chip(r.status, r.status === "approved" ? "ok" : r.status === "failed" || r.status === "rejected" ? "off" : ""), modeChip(r.render_mode), qualityChip(r.quality), r.mockup_id ? chip("on listing", "ok") : null),
            r.error ? h("div", { class: "small warn", text: r.error }) : null));
      }) : h("p", { class: "small muted", text: "Nothing here." }));
    };
    async function review(ids, s, override = false) {
      try {
        const r = await api("/mockups/renders/review", { method: "POST", body: JSON.stringify({ ids, status: s, override }) });
        toast(`${r.updated} ${s}.${r.refused.length ? ` ${r.refused.length} not changed: ${r.refused[0].reason}` : ""}`, Boolean(r.refused.length));
        load();
      } catch (error) { toast(error.message, true); }
    }
    for (const el of [job, status, quality]) el.addEventListener("change", load);
    fill(panel, h("div", { class: "stack" }, h("div", { class: "actions" }, job, status, quality), summary, bulk, grid));
    await load();
  }

  // Which views are missing for each design × product in this batch (compared with the product's ready templates).
  function missingViews(renders) {
    const groups = new Map();
    for (const r of renders) {
      const key = `${r.design_code || "—"}|${r.product_name || r.template_name}`;
      if (!groups.has(key)) groups.set(key, new Set());
      groups.get(key).add(r.view);
    }
    const lines = [];
    for (const [key, views] of groups) {
      if (!views.has("front") && !views.has("flat_lay") && !views.has("lifestyle")) lines.push(`${key.replace("|", " on ")}: no front, flat-lay or lifestyle view`);
    }
    return lines.length ? h("details", {}, h("summary", { class: "warn", text: `${lines.length} listing${lines.length === 1 ? "" : "s"} missing a main view` }), h("ul", {}, lines.slice(0, 50).map((l) => h("li", { text: l })))) : null;
  }

  async function regenerate(ids) {
    let ok = 0, bad = 0;
    for (const id of ids) {
      try {
        const { render: payload } = await api(`/mockups/renders/${id}/regenerate`, { method: "POST", body: "{}" });
        await renderAndReport(payload);
        ok++;
      } catch (error) { bad++; toast(error.message, true); }
    }
    toast(`${ok} regenerated${bad ? `, ${bad} failed` : ""}.`);
    local.redraw();
  }

  function renderDrawer(r, after) {
    const o = local.options;
    const checks = r.quality?.checks || [];
    openDrawer(r.status, [r.design_code, r.product_name, o.views[r.view]].filter(Boolean).join(" · "), h("div", { class: "stack" },
      r.url ? h("div", { class: "mock-preview" }, S.img(r.url, "Mockup")) : h("p", { class: "warn", text: r.error || "Not rendered yet." }),
      h("div", { class: "chips" }, modeChip(r.render_mode), qualityChip(r.quality), chip(o.decorationLabels[r.decoration] || r.decoration || "")),
      r.render_mode ? h("p", { class: "small muted", text: MODE_HINT[r.render_mode] }) : null,
      h("p", { class: "small", text: "This is a mockup for listings, not a print file. Print files are made separately from the original artwork." }),
      h("div", { class: "stack small" }, checks.map((ch) => h("div", { class: `check-row ${ch.status}` }, h("strong", { text: ch.label }), " ", ch.detail))),
      h("div", { class: "actions" },
        h("button", { class: "btn btn-primary", type: "button", text: "Approve", onclick: async () => { const x = await api("/mockups/renders/review", { method: "POST", body: JSON.stringify({ ids: [r.id], status: "approved" }) }); x.refused.length ? toast(x.refused[0].reason, true) : (toast("Approved."), closeDrawer(), after()); } }),
        h("button", { class: "btn", type: "button", text: "Reject", onclick: async () => { const x = await api("/mockups/renders/review", { method: "POST", body: JSON.stringify({ ids: [r.id], status: "rejected" }) }); x.refused.length ? toast(x.refused[0].reason, true) : (closeDrawer(), after()); } }),
        h("button", { class: "btn", type: "button", text: "Regenerate", onclick: () => { closeDrawer(); regenerate([r.id]); } }),
        r.url ? h("button", { class: "btn", type: "button", text: "Download…", onclick: () => exportDrawer([r]) }) : null)));
  }

  async function attachDrawer(ids) {
    const primary = checkbox(false);
    const yoycol = checkbox(false);
    openDrawer(`${ids.length} images`, "Add to listings", h("div", { class: "stack" },
      h("p", { text: "Approved images are added to the matching listing (same design and product) and selected for its Shopify draft, in this order. Nothing is published." }),
      h("label", { class: "check" }, primary, " Make the first image the listing's main image"),
      h("label", { class: "check" }, yoycol, " Also add to Yoycol products (normally their real Yoycol mockups are kept on their own)"),
      h("button", { class: "btn btn-primary", type: "button", text: "Add to listings", onclick: async () => {
        try {
          const r = await api("/mockups/renders/attach", { method: "POST", body: JSON.stringify({ ids, primary: primary.checked, includeOnYoycol: yoycol.checked }) });
          fill($("#drawer-body"), h("div", { class: "stack" }, h("p", { text: `${r.attached.length} added to ${new Set(r.attached.map((a) => a.code)).size} listing(s).` }),
            r.skipped.length ? h("ul", { class: "small" }, r.skipped.map((s) => h("li", { text: s.reason }))) : null,
            h("p", { class: "small muted", text: "Update or create each listing's Shopify draft (Products) to send the images. The draft stays a draft." })));
          local.redraw();
        } catch (error) { toast(error.message, true); }
      } })));
  }

  // Downloads: re-exported in the browser at the chosen size and format (the stored images are untouched).
  function exportDrawer(list) {
    const o = local.options;
    const preset = select(entries(o.exportPresets).map(([k, v]) => [k, v.label]), "original");
    const format = select([["jpeg", "JPEG"], ["png", "PNG"], ["webp", "WebP"]], "jpeg");
    const w = h("input", { type: "number", min: "200", max: "6000", placeholder: "custom width" });
    const hgt = h("input", { type: "number", min: "200", max: "6000", placeholder: "custom height" });
    const status = h("p", { class: "small" });
    openDrawer(`${list.length} image${list.length === 1 ? "" : "s"}`, "Download", h("div", { class: "stack" },
      h("p", { class: "hint", text: "Mockups only: the files are named “mockup” so they're never confused with print files." }),
      h("div", { class: "form-grid" }, field("Size", preset), field("Format", format)), h("div", { class: "form-grid" }, field("Custom width", w), field("Custom height", hgt)),
      h("button", { class: "btn btn-primary", type: "button", text: list.length > 1 ? "Download ZIP" : "Download", onclick: async () => {
        const p = o.exportPresets[preset.value];
        const exp = { format: format.value, width: Number(w.value) || p.width, height: Number(hgt.value) || p.height, fit: "contain", background: "#FFFFFF" };
        const files = [];
        for (const [i, r] of list.entries()) {
          status.textContent = `Preparing ${i + 1} of ${list.length}…`;
          try {
            const img = await E().load(r.url);
            const c = T.makeCanvas(img.width, img.height);
            c.getContext("2d").drawImage(img, 0, 0);
            const out = E().exportCanvas(c, exp, { transparent: format.value !== "jpeg" });
            const ext = format.value === "jpeg" ? "jpg" : format.value;
            files.push({ name: `mockup-${[r.design_code, r.product_name, r.view, r.color].filter(Boolean).join("-").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.${ext}`, blob: await E().toBlob(out, format.value) });
          } catch (error) { status.textContent = `${r.design_code || ""}: ${error.message}`; }
        }
        if (!files.length) return;
        const blob = files.length === 1 ? files[0].blob : await E().zip(files);
        const a = h("a", { href: URL.createObjectURL(blob), download: files.length === 1 ? files[0].name : `iconic-mockups-${new Date().toISOString().slice(0, 10)}.zip` });
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        status.textContent = `${files.length} file${files.length === 1 ? "" : "s"} ready.`;
      } }), status));
  }

  // ============================== storage & settings ==============================
  async function drawStorage(panel) {
    const o = local.options;
    fill(panel, h("p", { class: "loading", text: "Loading…" }));
    let s;
    try { s = await api("/mockups/storage"); } catch (error) { fill(panel, h("p", { class: "warn", text: error.message })); return; }
    const types = h("textarea", { rows: "6" });
    types.value = o.productTypes.join("\n");
    const cleanOut = h("div", { class: "small" });
    const incRendered = checkbox(false);
    fill(panel, h("div", { class: "stack" },
      h("div", { class: "panel-card stack" }, h("h3", { text: "Storage" }),
        h("p", { text: `${mb(s.totalBytes)} saved by the Studio (${s.storageMode === "blob" ? "Vercel Blob" : s.storageMode}).` }),
        h("table", { class: "data-table small" }, h("tbody", {}, s.byKind.map((k) => h("tr", {}, h("td", { text: k.kind }), h("td", { text: `${k.files} files` }), h("td", { text: mb(k.bytes) }))))),
        h("p", { class: "hint", text: s.note }),
        h("p", { text: `Unused generated images (rejected or failed, not on any listing): ${s.unused.count} · ${mb(s.unused.bytes)}` }),
        h("label", { class: "check" }, incRendered, " Also include images never reviewed"),
        h("div", { class: "actions" },
          h("button", { class: "btn", type: "button", text: "Check what would be deleted", onclick: async () => {
            const r = await api("/mockups/cleanup", { method: "POST", body: JSON.stringify({ include: ["rejected", "failed", ...(incRendered.checked ? ["rendered"] : [])] }) });
            cleanOut.textContent = `${r.count} images (${mb(r.bytes)}) would be deleted. Originals, approved images and anything on a listing are never deleted.`;
          } }),
          h("button", { class: "btn", type: "button", text: "Delete unused images", onclick: async () => {
            if (!window.confirm("Delete unused generated images? Originals, approved images and images on listings are kept.")) return;
            const r = await api("/mockups/cleanup", { method: "POST", body: JSON.stringify({ confirm: true, include: ["rejected", "failed", ...(incRendered.checked ? ["rendered"] : [])] }) });
            toast(`${r.deleted} deleted (${mb(r.bytes)}).`); drawStorage(panel);
          } })), cleanOut),
      h("div", { class: "panel-card stack" }, h("h3", { text: "Product types" }),
        h("p", { class: "hint", text: "One per line. Templates can use any of these, and you can add your own." }), types,
        h("button", { class: "btn", type: "button", text: "Save product types", onclick: async () => {
          try { const r = await api("/mockups/product-types", { method: "PUT", body: JSON.stringify({ types: types.value.split("\n") }) }); o.productTypes = r.productTypes; toast("Saved."); } catch (error) { toast(error.message, true); }
        } })),
      h("div", { class: "panel-card stack is-disabled" }, h("h3", { text: "AI lifestyle & on-model images" }),
        h("p", { text: o.ai.note }),
        h("p", { class: "small muted", text: "When you approve a provider, it will use the same quote-and-confirm steps as AI design generation. Until then the Studio makes lifestyle images only from lifestyle scene templates you upload." }),
        h("button", { class: "btn", type: "button", disabled: true, text: "Generate lifestyle images (off)" }))));
  }

  S.registerView("mockups", render);
  window.StudioMockups = { render, addAsset, runJob, renderAndReport, openEditor };
})();
