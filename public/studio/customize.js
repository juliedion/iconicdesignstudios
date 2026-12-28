"use strict";

// Product Customizer (placement editor, print files, Yoycol mockups) and Collection builder.

(function () {
  const S = window.Studio;
  const T = window.StudioTools;
  const { h, api, toast } = S;
  const $ = (selector) => document.querySelector(selector);
  const PREVIEW = 560;

  const cz = {
    product: null, variants: [], designs: [], designsById: new Map(), images: new Map(),
    placements: {}, active: null, customizedId: null, name: "", collectionId: null, saved: [], dirty: false, record: null,
    panel: "canvas", artQuery: "", artKind: "",
    // Live product preview: view mode, overlays, zoom, preview color, calibration in progress.
    lp: { mode: "product", showBounds: true, showSafe: false, zoom: 1, color: null, templateByArea: {}, calibrating: null, addingPhoto: null }
  };
  // Below this width the three panels become Products / Canvas / Artwork tabs (matches studio.css).
  const stacked = () => window.matchMedia("(max-width: 1279px)").matches;

  // ---------- shared helpers ----------
  const fillNode = (node, ...children) => { node.replaceChildren(...children.flat().filter(Boolean)); return node; };
  async function loadDesigns() {
    const { designs } = await api("/designs?limit=500");
    cz.designs = designs.filter((design) => design.status !== "rejected");
    cz.designsById = new Map(cz.designs.map((design) => [design.id, design]));
    return cz.designs;
  }

  async function ensureDesigns(placements) {
    const missing = [...new Set((placements || []).map((p) => p.designId).filter((id) => id && !cz.designsById.has(id)))];
    for (const id of missing) {
      try { const { design } = await api(`/designs/${id}`); cz.designs.push(design); cz.designsById.set(design.id, design); } catch { /* deleted design: placement shows empty */ }
    }
  }

  async function designImage(design) {
    if (!design?.image_url) return null;
    if (!cz.images.has(design.id)) cz.images.set(design.id, T.loadImage(design.image_url));
    return cz.images.get(design.id);
  }

  function areaOf(product, name) {
    return (product.print_areas || []).find((area) => area.placement === name);
  }

  function emptyPlacement(area) {
    return {
      placement: area.placement, label: area.label || area.placement, mode: "none", designId: null,
      transform: { x: area.printAreaWidth / 2, y: area.printAreaHeight / 2, scale: 1, rotation: 0 },
      pattern: { scale: 1, rotation: 0, offsetX: 0, offsetY: 0 }, dpiEstimate: null, printFile: null
    };
  }

  function primaryArea(product) {
    const areas = product.print_areas || [];
    return areas.find((area) => /front/i.test(area.placement)) || areas.slice().sort((a, b) => b.printAreaWidth * b.printAreaHeight - a.printAreaWidth * a.printAreaHeight)[0];
  }

  // Draws one print area (canvas, print area outline and content) at scale k.
  // printOnly: just the print area on a transparent background (what the print file holds), for the live preview.
  async function drawArea(canvas, area, placement, k, { outline = true, printOnly = false } = {}) {
    const ctx = canvas.getContext("2d");
    const cw = printOnly ? area.printAreaWidth * k : (area.canvasWidth || area.printAreaWidth) * k;
    const ch = printOnly ? area.printAreaHeight * k : (area.canvasHeight || area.printAreaHeight) * k;
    canvas.width = Math.max(1, Math.round(cw));
    canvas.height = Math.max(1, Math.round(ch));
    const left = printOnly ? 0 : (area.printAreaLeft || 0) * k;
    const top = printOnly ? 0 : (area.printAreaTop || 0) * k;
    const w = area.printAreaWidth * k;
    const hgt = area.printAreaHeight * k;
    if (!printOnly) {
      ctx.fillStyle = "#EFE9E1";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(left, top, w, hgt);
    }
    const design = placement?.designId ? cz.designsById.get(placement.designId) : null;
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, w, hgt);
    ctx.clip();
    ctx.translate(left, top);
    if (placement?.mode === "pattern" && design) {
      await T.fillPattern(ctx, design, {
        width: w, height: hgt, scale: placement.pattern.scale, rotation: placement.pattern.rotation,
        // Same phase as the print file (aligned to the product canvas), so the preview repeats exactly like the print.
        phaseX: ((area.printAreaLeft || 0) - (placement.pattern.offsetX || 0)) * k, phaseY: ((area.printAreaTop || 0) - (placement.pattern.offsetY || 0)) * k, pxPerUnit: T.PATTERN_UNIT_PX * k
      });
    } else if (placement?.mode === "artwork" && design) {
      const image = await designImage(design);
      if (image) {
        const t = placement.transform;
        ctx.translate(t.x * k, t.y * k);
        ctx.rotate((t.rotation * Math.PI) / 180);
        const dw = image.naturalWidth * t.scale * k;
        const dh = image.naturalHeight * t.scale * k;
        ctx.drawImage(image, -dw / 2, -dh / 2, dw, dh);
        if (outline) {
          ctx.strokeStyle = "rgba(27,63,102,.55)";
          ctx.setLineDash([6, 4]);
          ctx.lineWidth = 1;
          ctx.strokeRect(-dw / 2, -dh / 2, dw, dh);
        }
      }
    }
    ctx.restore();
    if (outline) {
      ctx.save();
      ctx.strokeStyle = "#E0097A";
      ctx.setLineDash([8, 6]);
      ctx.lineWidth = 1.5;
      ctx.strokeRect(left + 0.5, top + 0.5, w - 1, hgt - 1);
      ctx.restore();
    }
    return { left, top, k };
  }

  function dpiFor(placement) {
    if (placement.mode === "pattern") {
      const design = cz.designsById.get(placement.designId);
      return design?.spec?.patternType && T.PATTERNS[design.spec.patternType] ? { dpi: 300, label: "Vector pattern: sharp at any size", level: "good" } : { dpi: null, label: "Depends on the motif image", level: "unknown" };
    }
    if (placement.mode === "artwork") {
      const dpi = T.estimateDpi(placement.transform.scale);
      const rating = T.dpiRating(dpi);
      return { dpi, label: `≈${dpi} DPI · ${rating.label}`, level: rating.level };
    }
    return { dpi: null, label: "Empty", level: "unknown" };
  }

  // ---------- Customizer ----------
  async function renderCustomizer() {
    const root = $("#customize-root");
    root.replaceChildren(h("div", { class: "loading", text: "Loading customizer…" }));
    try {
      await loadDesigns();
      cz.saved = (await api("/customized")).products;
    } catch (error) {
      root.replaceChildren(h("div", { class: "empty", text: error.message }));
      return;
    }
    const selections = S.selections();
    const requestedCustomized = S.state.customizeCustomizedId;
    S.state.customizeCustomizedId = null;
    if (!selections.length && !requestedCustomized && !cz.product) {
      root.replaceChildren(h("div", { class: "empty" }, h("p", { text: "Select products from the Yoycol catalog first, then customize them here." }), h("a", { class: "btn btn-primary", href: "/studio/catalog", "data-view": "catalog", text: "Browse the catalog" })));
      return;
    }
    const requestedProduct = S.state.customizeProductId;
    const requestedDesign = S.state.customizeDesignId;
    S.state.customizeProductId = null;
    S.state.customizeDesignId = null;
    if (requestedCustomized) {
      // "Open in Customizer" on an existing product: load its saved artwork and placements, and save back to it.
      try {
        const { product: existing } = await api(`/customized/${requestedCustomized}`);
        await loadProduct(existing.supplier_product_id, existing);
        cz.panel = "canvas";
      } catch (error) {
        root.replaceChildren(h("div", { class: "empty", text: error.message }));
        return;
      }
    } else if (requestedProduct) await loadProduct(Number(requestedProduct));
    else if (!cz.product) await loadProduct(selections[0].supplierProductId);
    if (requestedDesign && cz.active) applyDesign(requestedDesign);
    layout();
  }

  async function loadProduct(supplierProductId, existing = null) {
    const { product, variants } = await api(`/products/${supplierProductId}`);
    if (cz.product?.id !== product.id) Object.assign(cz.lp, { mode: "product", color: null, templateByArea: {}, calibrating: null, addingPhoto: null, zoom: 1 });
    cz.product = product;
    cz.variants = variants;
    cz.placements = {};
    for (const area of product.print_areas || []) cz.placements[area.placement] = emptyPlacement(area);
    if (existing) {
      await ensureDesigns(existing.placements);
      for (const saved of existing.placements || []) if (cz.placements[saved.placement]) cz.placements[saved.placement] = { ...cz.placements[saved.placement], ...saved };
      cz.customizedId = existing.id;
      cz.record = existing;
      cz.name = existing.name;
      cz.collectionId = existing.collection_id;
    } else {
      cz.customizedId = null;
      cz.record = null;
      cz.name = product.name;
      cz.collectionId = null;
    }
    const used = existing && Object.values(cz.placements).find((p) => p.mode !== "none" && p.designId);
    cz.active = used?.placement || primaryArea(product)?.placement || null;
    cz.dirty = false;
  }

  function applyDesign(designId) {
    const design = cz.designsById.get(designId);
    const placement = cz.placements[cz.active];
    if (!design || !placement) return;
    if (cz.lp.mode === "finished") cz.lp.mode = "product";
    placement.designId = designId;
    placement.printFile = null;
    if (design.kind === "pattern") {
      placement.mode = "pattern";
    } else {
      placement.mode = "artwork";
      designImage(design).then((image) => {
        if (image) Object.assign(placement.transform, T.autoPlace(image, areaOf(cz.product, placement.placement), 0.9, T.zoneFor(cz.product, areaOf(cz.product, placement.placement))));
        placement.dpiEstimate = T.estimateDpi(placement.transform.scale);
        layout();
      });
    }
    cz.dirty = true;
  }

  function layout() {
    const root = $("#customize-root");
    const product = cz.product;
    if (!product) return;
    const area = areaOf(product, cz.active);
    const placement = cz.placements[cz.active];

    // Left: products and saved work.
    const productList = h("div", { class: "cz-list" }, S.selections().map((item) =>
      h("button", { type: "button", class: `cz-item${item.supplierProductId === product.id && !cz.customizedId ? " is-active" : ""}`, onclick: async () => { await loadProduct(item.supplierProductId); cz.panel = "canvas"; layout(); } },
        S.img(item.image, item.name), h("span", { text: item.name }))));
    const savedList = h("div", { class: "cz-list" }, cz.saved.length ? cz.saved.map((item) =>
      h("button", { type: "button", class: `cz-item${item.id === cz.customizedId ? " is-active" : ""}`, onclick: async () => { try { const { product: full } = await api(`/customized/${item.id}`); await loadProduct(full.supplier_product_id, full); cz.panel = "canvas"; layout(); } catch (error) { toast(error.message, true); } } },
        S.img(item.mockups?.[0]?.url || item.product_image, item.name),
        h("span", {}, h("strong", { text: item.code }), " ", item.name, h("br"), h("span", { class: `status ${item.status}`, text: item.status.replace(/_/g, " ") })))) : [h("p", { class: "hint", text: "Saved products appear here." })]);

    // Center: placement tabs + canvas + controls.
    const tabs = h("div", { class: "tabs", role: "tablist" }, (product.print_areas || []).map((a) => {
      const p = cz.placements[a.placement];
      return h("button", { type: "button", class: "tab", role: "tab", "aria-selected": String(a.placement === cz.active), onclick: () => { cz.active = a.placement; layout(); } },
        a.label || a.placement, p?.mode !== "none" ? " •" : "");
    }));
    const canvas = h("canvas", { width: PREVIEW, height: PREVIEW, "aria-label": `${area?.label || ""} print area preview` });
    const k = area ? PREVIEW / Math.max(area.canvasWidth || area.printAreaWidth, area.canvasHeight || area.printAreaHeight) : 1;
    let drawing = Promise.resolve();
    let live = null;
    const productView = cz.lp.mode === "product" && area && window.StudioLivePreview && window.StudioMockup;
    const redraw = () => {
      if (productView) { live?.refresh(); return; }
      drawing = drawing.then(() => area && drawArea(canvas, area, placement, k)).catch(() => {});
    };
    redraw();
    const liveBox = h("div", { class: "lp-box" });
    if (productView) {
      window.StudioLivePreview.mount(liveBox, {
        product, variants: cz.variants, area, placements: cz.placements, state: cz.lp,
        artFor: async (a, pl, maxPx) => { const c = T.makeCanvas(1, 1); await drawArea(c, a, pl, maxPx / Math.max(a.printAreaWidth, a.printAreaHeight), { outline: false, printOnly: true }); return c; },
        zoneFor: (a) => T.zoneFor(product, a),
        onMove: (dx, dy) => {
          if (placement.mode === "artwork") { placement.transform.x += dx; placement.transform.y += dy; }
          else if (placement.mode === "pattern") { placement.pattern.offsetX = (placement.pattern.offsetX || 0) + dx; placement.pattern.offsetY = (placement.pattern.offsetY || 0) + dy; }
          else return;
          placement.printFile = null;
          cz.dirty = true;
        },
        onEnd: () => layoutControlsOnly(),
        onTemplatesChanged: () => layout()
      }).then((controller) => { live = controller; }).catch((error) => liveBox.replaceChildren(h("p", { class: "warn", text: error.message })));
    }
    const viewSwitch = h("div", { class: "mode-switch", role: "group", "aria-label": "Preview" }, [["product", "Live placement"], ["print", "Print area"], ["finished", "Finished product"]].map(([value, label]) =>
      h("button", { type: "button", "aria-pressed": String(cz.lp.mode === value), onclick: () => { cz.lp.mode = value; layout(); } }, label)));

    // Drag to move artwork.
    let drag = null;
    canvas.addEventListener("pointerdown", (event) => {
      if (placement?.mode !== "artwork") return;
      canvas.setPointerCapture(event.pointerId);
      canvas.classList.add("dragging");
      const rect = canvas.getBoundingClientRect();
      drag = { x: event.clientX, y: event.clientY, ratio: canvas.width / rect.width, start: { ...placement.transform } };
    });
    canvas.addEventListener("pointermove", (event) => {
      if (!drag) return;
      placement.transform.x = drag.start.x + ((event.clientX - drag.x) * drag.ratio) / k;
      placement.transform.y = drag.start.y + ((event.clientY - drag.y) * drag.ratio) / k;
      placement.printFile = null;
      cz.dirty = true;
      redraw();
    });
    const endDrag = () => { if (drag) { drag = null; canvas.classList.remove("dragging"); layoutControlsOnly(); } };
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);

    const controls = h("div", { class: "stack" });
    function layoutControlsOnly() { controls.replaceChildren(...controlChildren()); }
    function controlChildren() {
      if (!placement) return [h("p", { class: "hint", text: "This product has no print areas." })];
      const modeSwitch = h("div", { class: "mode-switch", role: "group", "aria-label": "Print area content" }, [["none", "Empty"], ["artwork", "Artwork"], ["pattern", "Pattern"]].map(([value, label]) =>
        h("button", { type: "button", "aria-pressed": String(placement.mode === value), onclick: () => { placement.mode = value; if (value === "none") placement.designId = null; placement.printFile = null; cz.dirty = true; layout(); } }, label)));
      const quality = dpiFor(placement);
      const items = [h("div", { class: "actions" }, modeSwitch, h("span", { class: `dpi ${quality.level}`, text: quality.label }))];
      if (placement.mode === "artwork") {
        const design = cz.designsById.get(placement.designId);
        const t = placement.transform;
        const slider = (label, value, min, max, step, onInput, format) => {
          const out = h("span", { class: "value", text: format(value) });
          const input = h("input", { type: "range", min: String(min), max: String(max), step: String(step), value: String(value) });
          input.addEventListener("input", () => { onInput(Number(input.value)); out.textContent = format(Number(input.value)); placement.printFile = null; cz.dirty = true; redraw(); });
          input.addEventListener("change", layoutControlsOnly);
          return h("label", { class: "field" }, h("span", {}, label, " · ", out), input);
        };
        items.push(
          design ? h("p", { class: "hint", text: `Artwork: ${design.code} ${design.name} (${design.image_width || "?"} × ${design.image_height || "?"} px). Drag on the preview to move it.` }) : h("p", { class: "hint", text: "Pick a design from the Artwork library." }),
          slider("Size", Math.round(t.scale * 1000) / 10, 1, 400, 0.5, (v) => { t.scale = v / 100; }, (v) => `${v}%`),
          slider("Rotation", t.rotation, -180, 180, 1, (v) => { t.rotation = v; }, (v) => `${v}°`),
          h("div", { class: "actions" },
            h("button", { class: "btn", type: "button", onclick: async () => { const image = await designImage(design); if (image) { Object.assign(t, T.autoPlace(image, area, 0.9, T.zoneFor(cz.product, area))); placement.printFile = null; cz.dirty = true; layout(); } }, text: "Auto-position" }),
            h("button", { class: "btn", type: "button", onclick: () => { t.x = area.printAreaWidth / 2; t.y = area.printAreaHeight / 2; placement.printFile = null; cz.dirty = true; layout(); }, text: "Center" }),
            h("button", { class: "btn", type: "button", onclick: () => { t.rotation = 0; placement.printFile = null; cz.dirty = true; layout(); }, text: "Reset rotation" })));
      } else if (placement.mode === "pattern") {
        const p = placement.pattern;
        const slider = (label, value, min, max, step, key, format) => {
          const out = h("span", { class: "value", text: format(value) });
          const input = h("input", { type: "range", min: String(min), max: String(max), step: String(step), value: String(value) });
          input.addEventListener("input", () => { p[key] = Number(input.value); out.textContent = format(Number(input.value)); placement.printFile = null; cz.dirty = true; redraw(); });
          return h("label", { class: "field" }, h("span", {}, label, " · ", out), input);
        };
        items.push(
          slider("Pattern size", p.scale, 0.25, 4, 0.05, "scale", (v) => `${Math.round(v * 100)}%`),
          slider("Pattern angle", p.rotation, -90, 90, 1, "rotation", (v) => `${v}°`),
          h("div", { class: "actions" }, h("button", { class: "btn btn-navy", type: "button", onclick: () => applyPatternEverywhere(placement), text: "Apply to all print areas" })),
          h("p", { class: "hint", text: "The pattern stays aligned to the product canvas, so it lines up from panel to panel at the same size." }));
      }
      return items;
    }
    layoutControlsOnly();

    // Right: designs + product info + actions.
    const designFilter = h("select", { "aria-label": "Design type" }, h("option", { value: "", text: "All designs" }), h("option", { value: "pattern", text: "Patterns" }), h("option", { value: "art", text: "Artwork & typography" }));
    designFilter.value = cz.artKind;
    const designSearch = h("input", { type: "search", placeholder: "Search artwork…", "aria-label": "Search artwork", value: cz.artQuery });
    const designGrid = h("div", { class: "cz-art-grid" });
    const designCount = h("p", { class: "hint" });
    const fillDesigns = () => {
      const q = designSearch.value.trim().toLowerCase();
      const shown = cz.designs.filter((design) => (!designFilter.value || (designFilter.value === "pattern" ? design.kind === "pattern" : design.kind !== "pattern"))
        && (!q || `${design.code} ${design.name} ${(design.tags || []).join(" ")}`.toLowerCase().includes(q)));
      designCount.textContent = `${shown.length} of ${cz.designs.length} designs${placement ? ` · tap one to place it on ${placement.label}` : ""}`;
      designGrid.replaceChildren(...shown.map((design) =>
        h("button", { type: "button", class: `cz-art${placement?.designId === design.id ? " is-checked" : ""}`, title: `${design.code} ${design.name}`, "aria-pressed": String(placement?.designId === design.id),
          onclick: () => { applyDesign(design.id); if (stacked()) cz.panel = "canvas"; layout(); } },
          h("div", { class: `cz-art-thumb${design.kind === "pattern" ? "" : " checker"}` }, S.img(design.image_url, "")),
          h("span", { class: "cz-art-name", text: design.name }), window.StudioDesigns?.statusChip(design.status))));
    };
    designFilter.addEventListener("change", () => { cz.artKind = designFilter.value; fillDesigns(); });
    designSearch.addEventListener("input", () => { cz.artQuery = designSearch.value; fillDesigns(); });
    fillDesigns();

    const colors = [...new Map(cz.variants.map((v) => [v.color, v.color_hex])).entries()].filter(([name]) => name);
    const sizes = [...new Set(cz.variants.map((v) => v.size).filter(Boolean))];
    const costs = cz.variants.map((v) => Number(v.base_cost)).filter(Number.isFinite);
    const nameInput = h("input", { type: "text", value: cz.name, maxlength: "160" });
    nameInput.addEventListener("input", () => { cz.name = nameInput.value; cz.dirty = true; });
    const status = h("div", { class: "stack" });
    const record = cz.record;
    const services = S.state.services || {};

    const saveBtn = h("button", { class: "btn btn-navy", type: "button", text: cz.customizedId ? "Save changes" : "Save as new draft", onclick: () => saveProduct(status) });
    const renderBtn = h("button", { class: "btn btn-primary", type: "button", text: "Render print files", onclick: () => renderPrintFiles(status) });
    const canMockup = record && ["print_files_ready", "mockup_failed", "mockup_ready"].includes(record.status) && !cz.dirty;
    const mockBtn = h("button", { class: "btn btn-navy", type: "button", text: "Create Yoycol mockups", disabled: !canMockup || !services.yoycol?.templatesAllowed || services.storage?.mode !== "blob", onclick: () => requestMockups(status) });
    const mockNote = !services.yoycol?.templatesAllowed ? "Creating designs in Yoycol is off until you allow it in Settings."
      : services.storage?.mode !== "blob" ? "Yoycol needs public file links: connect Vercel Blob first."
      : !canMockup ? "Save and render print files first." : "Uploads this design to your Yoycol account for real mockups (asks to confirm; no order or charge).";

    const hasArtwork = Object.values(cz.placements).some((p) => p.mode !== "none" && p.designId);
    const previewBtn = h("button", { class: "btn btn-primary", type: "button", disabled: !hasArtwork, text: "Preview finished product", onclick: async () => {
      root.inert = true;
      try { await previewFinished(status); } finally { root.inert = false; }
    } });
    const personalizeBtn = h("button", { class: "btn btn-navy", type: "button", disabled: !hasArtwork, text: "Add personalization", onclick: async () => {
      if (!window.StudioPersonalization) { toast("Reload Studio to load the personalization editor.", true); return; }
      if (cz.dirty || !cz.customizedId) {
        if (!window.confirm("Save the current base design as a private draft before adding personalization?")) return;
        if (!await saveProduct(status, { quiet: true })) return;
        layout();
      }
      await window.StudioPersonalization.openProductSetup(cz.customizedId);
    } });
    const reviewProduct = () => { const id = cz.customizedId; S.showView("products"); setTimeout(() => window.StudioProducts?.renderDetail(id), 50); };
    const next = !hasArtwork
      ? { title: "Choose artwork", detail: "Select a pattern or artwork from the library. Adjust it on the product preview.", label: "Choose artwork", action: () => { cz.panel = "artwork"; layout(); if (!stacked()) root.querySelector(".cz-library")?.scrollIntoView({ behavior: "smooth", block: "nearest" }); } }
      : record?.status === "mockup_requested" && !cz.dirty
        ? { title: "Your mockups are processing", detail: "Check whether the supplier has finished generating your product images.", label: "Check mockup status", action: () => pollMockups(status, true) }
        : record?.status === "mockup_ready" && !cz.dirty
          ? { title: "Your product is ready for review", detail: "Check the mockup images, pricing, quality and listing details before creating a Shopify draft.", label: "Review product", action: () => cz.dirty ? renderPrintFiles(status) : reviewProduct }
          : canMockup && cz.product.supplier_id === "yoycol" && services.yoycol?.templatesAllowed && services.storage?.mode === "blob"
            ? { title: "Preview your finished product", detail: "Create official Yoycol mockups from the saved print files. You will be asked to confirm; no order or charge.", label: "Create product mockups", action: () => cz.dirty ? renderPrintFiles(status) : requestMockups(status) }
            : canMockup
              ? { title: "Print files are ready", detail: cz.product.supplier_id === "yoycol" ? "Official mockups require Yoycol and storage settings. You can review your saved product now." : "Review your saved product and use the Mockup Generator for product images.", label: "Review saved product", action: () => cz.dirty ? renderPrintFiles(status) : reviewProduct }
              : { title: "Happy with your design?", detail: "Name your product, then save the design and prepare production-ready print files. Nothing is published.", label: "Save & prepare product", action: () => renderPrintFiles(status) };
    const nextButton = h("button", { class: "btn btn-primary", type: "button", text: next.label });
    nextButton.addEventListener("click", async () => { nextButton.disabled = true; try { await next.action(); } finally { nextButton.disabled = false; } });

    const switcher = h("div", { class: "cz-switch", role: "tablist", "aria-label": "Customizer panels" }, [["products", "Products"], ["canvas", "Canvas"], ["artwork", "Artwork"]].map(([key, label]) =>
      h("button", { type: "button", role: "tab", "data-panel": key, "aria-selected": String(cz.panel === key), onclick: () => { cz.panel = key; layout(); } }, label)));

    root.replaceChildren(switcher, h("div", { class: "cz-layout", "data-show": cz.panel },
      h("section", { class: "cz-panel stack", "data-panel": "products", "aria-label": "Products" },
        h("h3", { class: "eyebrow", text: "Saved customized products" }), savedList,
        h("h3", { class: "eyebrow", text: "Start new from a selected product" }), productList),
      h("section", { class: "cz-panel stack", "data-panel": "canvas", "aria-label": "Canvas" },
        h("div", {}, h("p", { class: "eyebrow", text: product.category_group ? `${product.category_group} · SPU ${product.product_code}` : `SPU ${product.product_code}` }), h("h2", { class: "cz-title", text: cz.customizedId && record ? `${record.code} · ${cz.name}` : product.name })),
        record ? h("p", { class: "hint" }, "Editing saved product ", h("strong", { text: record.code }), " · ", h("span", { class: `status ${record.status}`, text: record.status.replace(/_/g, " ") }), " · changes save to this product.") : h("p", { class: "hint", text: "New product: saving creates a new draft." }),
        tabs,
        h("div", { class: "actions" }, viewSwitch),
        h("div", { class: "panel-card stack" }, h("div", { class: "actions" }, previewBtn, personalizeBtn), h("p", { class: "hint", text: "See finished mockups of your placed design before approval. This saves a private draft, not a live listing." }), status),
        cz.lp.mode === "finished" ? finishedGallery(record) : productView ? liveBox : h("div", { class: "cz-canvas-wrap" }, canvas),
        productView || cz.lp.mode === "finished" ? null : h("p", { class: "hint", text: area ? `${area.label || area.placement}: print area ${area.printAreaWidth} × ${area.printAreaHeight} px (≈ ${(area.printAreaWidth / 300).toFixed(1)} × ${(area.printAreaHeight / 300).toFixed(1)} in at 300 DPI). Pink dashes mark the printable area.` : "" }),
        cz.lp.mode === "finished" ? null : controls,
        h("div", { class: "panel-card stack cz-save" },
          h("h3", { text: next.title }), h("p", { class: "hint", text: next.detail }),
          field("Product name", nameInput),
          h("div", { class: "actions" }, nextButton),
          h("details", { class: "region" }, h("summary", { text: "Advanced save and print controls" }), h("div", { class: "actions", style: "padding:12px" }, saveBtn, renderBtn)))),
      h("section", { class: "cz-panel stack", "data-panel": "artwork", "aria-label": "Artwork" },
        h("div", { class: "panel-card stack cz-library" }, h("h3", { text: "Artwork library" }),
          h("div", { class: "cz-art-tools" }, designSearch, designFilter), designCount, designGrid,
          h("a", { class: "btn", href: "/studio/designs", "data-view": "designs", text: "Create a new design" })),
        h("div", { class: "panel-card stack" }, h("h3", { text: "Product" }),
          h("dl", { class: "facts" },
            h("dt", { text: "Colors" }), h("dd", {}, colors.length ? h("div", { class: "swatches" }, colors.slice(0, 12).map(([name, hex]) => h("span", { class: "swatch" }, h("i", { style: /^#?[0-9a-f]{3,8}$/i.test(hex || "") ? `background:${hex.startsWith("#") ? "" : "#"}${hex}` : null }), name))) : "—"),
            h("dt", { text: "Sizes" }), h("dd", { text: sizes.join(", ") || "—" }),
            h("dt", { text: "Cost" }), h("dd", { text: costs.length ? `${S.money(Math.min(...costs))}–${S.money(Math.max(...costs))} (unverified salesPrice)` : "—" }))),
        h("div", { class: "panel-card stack" }, h("h3", { text: "Official Yoycol mockups" }),
          h("p", { class: "hint", text: "Made by Yoycol from your print files: use them for final verification and Shopify listing images. The live product preview is a simulation drawn in this browser." }),
          mockBtn, h("p", { class: "hint", text: mockNote }),
          record?.status === "mockup_requested" ? h("button", { class: "btn", type: "button", onclick: () => pollMockups(status, true), text: "Check mockup status" }) : null,
          record?.mockups?.length ? h("div", { class: "mockups" }, record.mockups.slice(0, 12).map((m) => h("figure", {}, S.img(m.url, `${m.view_name || ""} mockup`), h("figcaption", { text: `${m.view_name || ""} ${m.variant_sku || ""}` })))) : null,
          record?.quality?.yoycolDpi?.length ? h("p", { class: "hint", text: `Yoycol DPI check: ${record.quality.yoycolDpi.map((p) => `${p.placement} ${p.layers?.map((l) => l.dpi).join("/")}`).join(", ")}` }) : null))));
  }

  function field(label, control) {
    return h("label", { class: "field" }, h("span", { text: label }), control);
  }

  function applyPatternEverywhere(source) {
    for (const placement of Object.values(cz.placements)) {
      placement.mode = "pattern";
      placement.designId = source.designId;
      placement.pattern = { ...source.pattern };
      placement.printFile = null;
    }
    cz.dirty = true;
    toast("Pattern applied to every print area");
    layout();
  }

  function placementsPayload() {
    return Object.values(cz.placements).map((placement) => ({ ...placement, dpiEstimate: dpiFor(placement).dpi }));
  }

  async function saveProduct(statusBox, { quiet = false } = {}) {
    const placements = placementsPayload();
    if (!placements.some((placement) => placement.mode !== "none")) { toast("Add a design to at least one print area.", true); return null; }
    const primaryDesign = placements.find((placement) => placement.designId)?.designId || null;
    const quality = { estimates: placements.filter((p) => p.mode !== "none").map((p) => ({ placement: p.placement, dpi: p.dpiEstimate, mode: p.mode })) };
    try {
      const body = JSON.stringify({ name: cz.name || cz.product.name, supplierProductId: cz.product.id, designId: primaryDesign, collectionId: cz.collectionId, placements, quality });
      const result = cz.customizedId
        ? await api(`/customized/${cz.customizedId}`, { method: "PUT", body })
        : await api("/customized", { method: "POST", body });
      cz.customizedId = result.product.id;
      cz.record = result.product;
      cz.dirty = false;
      cz.saved = (await api("/customized")).products;
      if (!quiet) { toast(`${result.product.code} saved`); layout(); }
      return result.product;
    } catch (error) {
      statusBox?.replaceChildren(h("p", { class: "warn", text: error.message }));
      return null;
    }
  }

  async function renderPrintFiles(statusBox, { deferLayout = false } = {}) {
    const active = Object.values(cz.placements).filter((placement) => placement.mode !== "none" && placement.designId);
    if (!active.length) { toast("Add a design to at least one print area.", true); return; }
    const saved = await saveProduct(statusBox, { quiet: true });
    if (!saved) return;
    const progress = h("p", { class: "progress" });
    statusBox.replaceChildren(progress);
    try {
      for (const [index, placement] of active.entries()) {
        const area = areaOf(cz.product, placement.placement);
        const design = cz.designsById.get(placement.designId);
        progress.textContent = `Rendering ${placement.label} (${index + 1} of ${active.length}) at ${area.printAreaWidth} × ${area.printAreaHeight} px…`;
        const image = placement.mode === "artwork" ? await designImage(design) : null;
        const canvas = await T.renderPrintFile({ area, mode: placement.mode, design, image, transform: placement.transform, pattern: placement.pattern, phase: { x: area.printAreaLeft || 0, y: area.printAreaTop || 0 } });
        const opaque = placement.mode === "pattern" && !T.hasTransparency(canvas);
        const blob = await T.canvasToBlob(canvas, opaque ? "image/jpeg" : "image/png", 0.93);
        progress.textContent = `Uploading ${placement.label} (${(blob.size / 1048576).toFixed(1)} MB)…`;
        const asset = await S.uploadFile(blob, { kind: "print_file", filename: `${saved.code}-${placement.placement}`, width: canvas.width, height: canvas.height, hasAlpha: !opaque, meta: { customizedId: saved.id, placement: placement.placement } });
        placement.printFile = { assetId: asset.id, url: asset.url, width: canvas.width, height: canvas.height, left: area.printAreaLeft || 0, top: area.printAreaTop || 0 };
        canvas.width = 1;
        canvas.height = 1;
      }
      const result = await api(`/customized/${saved.id}`, { method: "PUT", body: JSON.stringify({ placements: placementsPayload() }) });
      cz.record = result.product;
      cz.dirty = false;
      cz.saved = (await api("/customized")).products;
      toast(`Print files ready for ${result.product.code}`);
      if (!deferLayout) layout();
      return result.product;
    } catch (error) {
      statusBox.replaceChildren(h("p", { class: "warn", text: `${error.message} (Try Chrome on a computer: very large print files need lots of memory.)` }));
    }
  }

  async function requestMockups(statusBox, { confirmed = false } = {}) {
    const record = cz.record;
    const areas = Object.values(cz.placements).filter((placement) => placement.mode !== "none").map((placement) => placement.label).join(", ");
    if (!confirmed && !window.confirm(`Create this design in your Yoycol account?\n\n${record.code} · ${cz.product.name}\nPrint areas: ${areas}\n\nYoycol will store the print files and return product mockups. Nothing is published, ordered or charged.`)) return;
    statusBox.replaceChildren(h("p", { class: "progress", text: "Sending to Yoycol…" }));
    try {
      const result = await api(`/customized/${record.id}/yoycol-template`, { method: "POST", body: JSON.stringify({ confirm: true }) });
      cz.record = result.product;
      await pollMockups(statusBox);
    } catch (error) {
      statusBox.replaceChildren(h("p", { class: "warn", text: error.message }));
    }
  }

  async function pollMockups(statusBox, once = false) {
    const progress = h("p", { class: "progress", text: "Yoycol is generating mockups…" });
    statusBox.replaceChildren(progress);
    for (let attempt = 0; attempt < (once ? 1 : 24); attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 5000));
      try {
        const result = await api(`/customized/${cz.record.id}/yoycol-template/refresh`, { method: "POST", body: "{}" });
        cz.record = result.product;
        if (!result.pending) {
          cz.saved = (await api("/customized")).products;
          toast(result.product.status === "mockup_ready" ? "Mockups ready" : "Yoycol couldn't create the design");
          if (result.product.status === "mockup_ready") { cz.lp.mode = "finished"; cz.panel = "canvas"; }
          layout();
          return;
        }
        progress.textContent = `Yoycol is generating mockups… (${(attempt + 1) * 5}s)`;
      } catch (error) {
        statusBox.replaceChildren(h("p", { class: "warn", text: error.message }));
        return;
      }
    }
    cz.lp.mode = "finished"; cz.panel = "canvas"; layout();
  }


  function finishedGallery(record) {
    const box = h("div", { class: "panel-card stack" });
    const images = record?.mockups || [];
    if (cz.dirty || record?.status !== "mockup_ready" || !images.length) {
      box.append(h("h3", { text: "Finished product" }), h("p", { class: "hint", text: record?.status === "mockup_requested" && !cz.dirty ? "Mockups are still processing. Click Preview finished product again to check the result." : "No current finished mockup yet. Click Preview finished product to generate one from your latest artwork." }));
      return box;
    }
    const main = h("div", { style: "display:grid;place-items:center;background:#f7f5f2;border-radius:8px;overflow:hidden" });
    const caption = h("p", { class: "muted small", "aria-live": "polite" });
    const thumbs = h("div", { class: "actions", style: "flex-wrap:wrap;gap:8px" });
    const btns = [];
    const show = index => {
      const m = images[index];
      const im = S.img(m.url, m.view_name || "Finished product mockup");
      im.style.cssText = "display:block;width:100%;max-height:560px;object-fit:contain";
      main.replaceChildren(im);
      caption.textContent = [m.view_name, m.variant_sku].filter(Boolean).join(" · ");
      btns.forEach((b,i) => b.setAttribute("aria-pressed", String(i === index)));
    };
    images.forEach((m,i) => {
      const im = S.img(m.url, m.view_name || "Mockup");
      im.style.cssText = "display:block;width:68px;height:68px;object-fit:contain";
      const btn = h("button", { class: "btn", type: "button", style: "padding:4px", "aria-label": `View ${m.view_name || "mockup"} ${i+1}`, "aria-pressed": "false", onclick: () => show(i) }, im);
      btns.push(btn); thumbs.append(btn);
    });
    box.append(h("h3", { text: "Finished product" }), h("p", { class: "hint", text: cz.product.supplier_id === "yoycol" ? "Supplier-generated mockups of your saved design. Check each available view before approval." : "Studio mockups of your saved design. Check against a physical sample before approval." }), main, caption, thumbs,
      h("button", { class: "btn", type: "button", text: "Edit design", onclick: () => { cz.lp.mode = "product"; layout(); } }));
    show(0);
    return box;
  }

  async function previewFinished(statusBox) {
    if (!Object.values(cz.placements).some(p => p.mode !== "none" && p.designId)) { toast("Place artwork on the product first.", true); return; }
    if (!cz.dirty && cz.record?.status === "mockup_ready" && cz.record.mockups?.length) { cz.lp.mode = "finished"; cz.panel = "canvas"; layout(); return; }
    if (!cz.dirty && cz.record?.status === "mockup_requested") { await pollMockups(statusBox, true); return; }
    const services = S.state.services || {};
    if (cz.product.supplier_id !== "yoycol") {
      const p = cz.product, mock = p.details?.mockup || {};
      const photo = mock.photo || p.details?.photos?.[0]?.url || p.image_url;
      const active = Object.values(cz.placements).filter(a => a.mode !== "none" && a.designId);
      if (!photo || active.some(a => !mock.zones?.[a.placement]) || !window.StudioProductLibrary?.composeMockup) {
        statusBox.replaceChildren(h("p", { class: "warn", text: "This product needs a clean product photo with its print area marked. Add one in Product Library → Mockup area, or use Live placement to calibrate a preview." }));
        return;
      }
      if (!window.confirm("Save a private draft and create a Studio mockup using the product photo? Nothing is published.")) return;
      if (!await renderPrintFiles(statusBox, { deferLayout: true })) return;
      try {
        statusBox.replaceChildren(h("p", { class: "progress", text: "Creating finished product mockup…" }));
        const canvas = await window.StudioProductLibrary.composeMockup(photo, active.map(a => ({ url: a.printFile.url, zone: mock.zones[a.placement] })));
        const blob = await T.canvasToBlob(canvas, "image/jpeg", 0.9);
        const asset = await S.uploadFile(blob, { kind: "mockup", filename: cz.record.code + "-studio-preview", width: canvas.width, height: canvas.height, hasAlpha: false, meta: { studioPreview: true } });
        await api(`/library/customized/${cz.record.id}/mockups`, { method: "POST", body: JSON.stringify({ replace: true, mockups: [{ assetId: asset.id, viewName: "Studio preview" }] }) });
        cz.record = (await api(`/customized/${cz.record.id}`)).product;
        cz.lp.mode = "finished"; cz.panel = "canvas"; layout();
      } catch (error) { statusBox.replaceChildren(h("p", { class: "warn", text: error.message })); }
      return;
    }
    if (!services.yoycol?.templatesAllowed || services.storage?.mode !== "blob") {
      statusBox.replaceChildren(h("p", { class: "warn", text: "Official mockups need Yoycol template creation enabled and Vercel Blob storage connected in Settings." }));
      return;
    }
    if (!window.confirm("Generate finished Yoycol mockups from this design? Studio saves a private draft, prepares the print files and asks Yoycol for the product images. Nothing is published, ordered or charged.")) return;
    if (cz.dirty || !["print_files_ready", "mockup_failed"].includes(cz.record?.status)) {
      if (!await renderPrintFiles(statusBox, { deferLayout: true })) return;
    }
    await requestMockups(statusBox, { confirmed: true });
  }

  // ---------- Collections ----------
  // Shopify's collections, renamed in place. Only the title changes: the handle (and any link to it) stays.
  function shopifyCollectionsCard() {
    const body = h("div", { class: "stack" }, h("p", { class: "loading", text: "Reading Shopify collections…" }));
    api("/shopify/collections").then(({ collections }) => {
      if (!collections.length) { fillNode(body, h("p", { class: "hint", text: "No collections in Shopify yet. The Studio creates them when it makes drafts." })); return; }
      fillNode(body, h("p", { class: "hint", text: "Rename a collection here and press Save. Its web address (handle) doesn't change, so existing links keep working. Products and storefront categories aren't affected." }),
        h("div", { class: "stack" }, collections.map((c) => {
          const input = h("input", { type: "text", maxlength: "255", value: c.title, "aria-label": `Name of ${c.title}` });
          const save = h("button", { class: "btn", type: "button", text: "Save" });
          save.addEventListener("click", async () => {
            const title = input.value.trim();
            if (!title || title === c.title) { toast(title ? "No change." : "Give the collection a name.", !title); return; }
            if (!window.confirm(`Rename the Shopify collection "${c.title}" to "${title}"?`)) return;
            try { const r = await api(`/shopify/collections/${c.numericId}`, { method: "PUT", body: JSON.stringify({ title }) }); c.title = r.collection.title; toast("Renamed in Shopify."); }
            catch (error) { toast(error.message, true); }
          });
          return h("div", { class: "row", style: "align-items:center;gap:10px" }, h("div", { style: "flex:1" }, input), h("span", { class: "small muted", text: `${c.products ?? "?"} product${c.products === 1 ? "" : "s"} · /${c.handle}` }), save);
        })));
    }).catch((error) => fillNode(body, h("p", { class: "warn", text: `Shopify collections: ${error.message}` })));
    return h("div", { class: "panel-card stack" }, h("h3", { text: "Shopify collections" }), body);
  }

  async function renderCollections(selectedId = null) {
    const root = $("#collections-root");
    root.replaceChildren(h("div", { class: "loading", text: "Loading collections…" }));
    try {
      if (selectedId) return renderCollectionDetail(root, selectedId);
      const { collections } = await api("/collections");
      const name = h("input", { type: "text", placeholder: "e.g. Coastal Pinstripe", maxlength: "120" });
      const description = h("input", { type: "text", placeholder: "Optional description", maxlength: "300" });
      const create = h("button", { class: "btn btn-primary", type: "button", text: "Create collection" });
      create.addEventListener("click", async () => {
        if (!name.value.trim()) { toast("Name the collection.", true); return; }
        await api("/collections", { method: "POST", body: JSON.stringify({ name: name.value.trim(), description: description.value.trim() }) });
        renderCollections();
      });
      root.replaceChildren(h("div", { class: "stack" },
        h("div", { class: "panel-card stack" }, h("h3", { text: "New collection" }), h("div", { class: "form-grid" }, field("Name", name), field("Description", description)), create),
        collections.length ? h("div", { class: "coll-grid" }, collections.map((collection) =>
          h("button", { type: "button", class: "coll-card", onclick: () => renderCollections(collection.id) },
            h("div", { class: "thumb" }, S.img(collection.cover_url, collection.name)),
            h("div", { class: "meta" }, h("strong", { text: collection.name }), h("div", { class: "muted small", text: `${collection.design_count} design${collection.design_count === 1 ? "" : "s"} · ${collection.product_count} product${collection.product_count === 1 ? "" : "s"}` })))))
          : h("div", { class: "empty", text: "No collections yet. Create one, add a design or pattern to it, then build coordinated products." }),
        shopifyCollectionsCard()));
    } catch (error) {
      root.replaceChildren(h("div", { class: "empty", text: error.message }));
    }
  }

  async function renderCollectionDetail(root, id) {
    await loadDesigns();
    const { collection, designs, products } = await api(`/collections/${id}`);
    let chosenDesign = designs[0]?.id || null;
    const chosenProducts = new Set();
    const designPicker = h("div", { class: "pick-grid" });
    const fillDesignPicker = () => designPicker.replaceChildren(...designs.map((design) =>
      h("label", { class: `pick${chosenDesign === design.id ? " is-checked" : ""}` },
        h("input", { type: "radio", name: "coll-design", checked: chosenDesign === design.id, onchange: () => { chosenDesign = design.id; fillDesignPicker(); } }),
        h("div", { class: design.kind === "pattern" ? "" : "checker" }, S.img(design.image_url, design.name)), h("span", { text: `${design.code} ${design.name}` }))));
    fillDesignPicker();
    const productPicker = h("div", { class: "pick-grid" }, S.selections().map((item) => {
      const box = h("input", { type: "checkbox" });
      const label = h("label", { class: "pick" }, box, S.img(item.image, item.name), h("span", { text: item.name }), item.allOverPrint ? h("span", { class: "chip pink", text: "All-over print" }) : null);
      box.addEventListener("change", () => { if (box.checked) chosenProducts.add(item.supplierProductId); else chosenProducts.delete(item.supplierProductId); label.classList.toggle("is-checked", box.checked); });
      return label;
    }));
    const addDesign = h("select", {}, h("option", { value: "", text: "Add a design to this collection…" }), cz.designs.filter((d) => !designs.some((x) => x.id === d.id)).map((d) => h("option", { value: d.id, text: `${d.code} ${d.name}` })));
    addDesign.addEventListener("change", async () => {
      if (!addDesign.value) return;
      await api(`/collections/${id}/designs`, { method: "POST", body: JSON.stringify({ designId: addDesign.value }) });
      renderCollections(id);
    });
    const progress = h("div", { class: "stack" });
    const build = h("button", { class: "btn btn-primary", type: "button", text: "Create coordinated drafts" });
    build.addEventListener("click", async () => {
      if (!chosenDesign) { toast("Add a design to the collection first.", true); return; }
      if (!chosenProducts.size) { toast("Choose at least one product.", true); return; }
      build.disabled = true;
      const design = cz.designsById.get(chosenDesign) || designs.find((d) => d.id === chosenDesign);
      const image = design.kind === "pattern" ? null : await T.loadImage(design.image_url).catch(() => null);
      let made = 0;
      for (const supplierProductId of chosenProducts) {
        const row = h("p", { class: "progress", text: "Preparing…" });
        progress.prepend(row);
        try {
          const { product } = await api(`/products/${supplierProductId}`);
          row.textContent = `Placing ${design.name} on ${product.name}…`;
          const areas = product.print_areas || [];
          const placements = areas.map((area) => {
            const base = emptyPlacement(area);
            if (design.kind === "pattern") return { ...base, mode: "pattern", designId: design.id, dpiEstimate: 300 };
            if (area === primaryArea(product) && image) {
              const transform = T.autoPlace(image, area, 0.9, T.zoneFor(product, area));
              return { ...base, mode: "artwork", designId: design.id, transform, dpiEstimate: T.estimateDpi(transform.scale) };
            }
            return base;
          });
          await api("/customized", { method: "POST", body: JSON.stringify({ name: `${collection.name} — ${product.name}`, supplierProductId, designId: design.id, collectionId: id, placements, quality: {} }) });
          made += 1;
          row.className = "ok-note";
          row.textContent = `Draft created: ${product.name}`;
        } catch (error) {
          row.className = "warn";
          row.textContent = error.message;
        }
      }
      build.disabled = false;
      toast(`Created ${made} coordinated draft${made === 1 ? "" : "s"}`);
      renderCollections(id);
    });

    const productGrid = h("div", { class: "pick-grid" }, products.map((item) => {
      const canvas = h("canvas", { width: 220, height: 220 });
      const product = { print_areas: [] };
      api(`/products/${item.supplier_product_id}`).then(({ product: p }) => {
        product.print_areas = p.print_areas || [];
        const area = primaryArea(product);
        const placement = (item.placements || []).find((pl) => pl.placement === area?.placement);
        if (area) drawArea(canvas, area, placement, 220 / Math.max(area.canvasWidth || area.printAreaWidth, area.canvasHeight || area.printAreaHeight), { outline: false });
      }).catch(() => {});
      return h("button", { type: "button", class: "pick", onclick: async () => { await loadProduct(item.supplier_product_id, item); S.showView("customize"); setTimeout(layout, 0); } },
        item.mockups?.[0]?.url ? S.img(item.mockups[0].url, item.name) : canvas,
        h("span", { text: item.name }), h("span", { class: `status ${item.status}`, text: item.status.replace(/_/g, " ") }));
    }));

    // ---- Visual identity (Collection Builder) ----
    const PATTERN_CHOICES = ["pinstripe", "stripes", "gingham", "tartan", "polka", "checkerboard", "chevron", "argyle"].filter((k) => T.PATTERNS[k]);
    const LAYOUT_CHOICES = ["editorial", "varsity", "badge", "minimal"];
    const idn = collection.identity || {};
    const palette = (idn.palette?.length ? idn.palette : ["#1B3F66", "#F4EFE6", "#8FB9A8"]).slice();
    const paletteRow = h("div", { class: "actions" });
    const drawPalette = () => fillNode(paletteRow, palette.map((color, index) => {
      const input = h("input", { type: "color", value: color, title: ["Ink (lettering)", "Ground (background)", "Accent"][index] || "Extra color" });
      input.addEventListener("input", () => { palette[index] = input.value.toUpperCase(); });
      return h("label", { class: "field", style: "min-width:auto" }, h("span", { class: "small", text: ["Ink", "Ground", "Accent"][index] || `Color ${index + 1}` }), input);
    }), palette.length < 6 ? h("button", { class: "link-btn", type: "button", text: "+ color", onclick: () => { palette.push("#C9A96E"); drawPalette(); } }) : null,
    palette.length > 2 ? h("button", { class: "link-btn", type: "button", text: "− color", onclick: () => { palette.pop(); drawPalette(); } }) : null);
    drawPalette();
    const fontSelect = (value) => { const sel = h("select", {}, Object.keys(T.FONTS).map((f) => h("option", { value: f, text: f }))); sel.value = value; return sel; };
    const titleFont = fontSelect(idn.fonts?.title || "Playfair Display");
    const subFont = fontSelect(idn.fonts?.sub || "Raleway");
    const checks = (choices, chosen, label) => {
      const boxes = new Map(choices.map((c) => [c, h("input", { type: "checkbox", checked: chosen.includes(c) })]));
      return { boxes, node: h("div", { class: "actions" }, [...boxes.entries()].map(([c, box]) => h("label", { class: "check" }, box, ` ${label(c)}`))) };
    };
    const layoutChecks = checks(LAYOUT_CHOICES, idn.layouts?.length ? idn.layouts : ["editorial", "badge"], (c) => T.TYPE_LAYOUTS[c]?.label || c);
    const patternChecks = checks(PATTERN_CHOICES, (idn.patterns || []).map((p) => p.patternType), (c) => T.PATTERNS[c]?.label || c);
    const wording = h("textarea", { rows: "4", placeholder: "One design per line: Title | Subtitle | Small top line | Bottom line\nHarbor House | Est. 2026\nSoundside Social | Coastal Club" });
    wording.value = (idn.wording || []).map((w) => [w.title, w.subtitle, w.top, w.bottom].join(" | ").replace(/( \| )+$/, "")).join("\n");
    const initials = h("input", { type: "text", maxlength: "3", placeholder: "e.g. HHC", value: idn.initials || "" });
    const frame = h("select", {}, ["circle", "diamond", "none"].map((f) => h("option", { value: f, text: f })));
    frame.value = idn.monogramFrame || "circle";
    const identityValue = () => ({
      palette, fonts: { title: titleFont.value, sub: subFont.value },
      layouts: [...layoutChecks.boxes.entries()].filter(([, b]) => b.checked).map(([c]) => c),
      patterns: [...patternChecks.boxes.entries()].filter(([, b]) => b.checked).map(([c]) => ({ patternType: c })),
      wording: wording.value.split(/\n+/).map((line) => line.split("|").map((x) => x.trim())).filter((parts) => parts[0]).map(([title, subtitle, top, bottom]) => ({ title, subtitle, top, bottom })),
      initials: initials.value, monogramFrame: frame.value
    });
    const idPreview = h("div", { class: "pick-grid" });
    const idLog = h("div", { class: "stack" });
    const saveIdentity = async () => {
      const { collection: saved } = await api(`/collections/${id}`, { method: "PUT", body: JSON.stringify({ identity: identityValue() }) });
      collection.identity = saved.identity;
      return saved.identity;
    };
    const previewBtn = h("button", { class: "btn", type: "button", text: "Save & preview", onclick: async () => {
      try {
        await saveIdentity();
        const { concepts } = await api(`/collections/${id}/identity-concepts`, { method: "POST", body: "{}" });
        fillNode(idPreview, concepts.map((concept) => {
          const canvas = h("canvas", { width: 200, height: 200, style: "background:#fff" });
          (async () => {
            const ctx = canvas.getContext("2d");
            if (concept.kind === "pattern") await T.fillPattern(ctx, { spec: concept.spec }, { width: 200, height: 200, pxPerUnit: 1.2 });
            else { const art = await T.renderTypography(concept.spec, { size: 800 }); ctx.drawImage(art, 0, 0, 200, 200); }
          })().catch(() => {});
          return h("div", { class: "pick" }, canvas, h("span", { class: "small", text: concept.name }));
        }));
        toast(`${concepts.length} coordinated designs in this identity.`);
      } catch (error) { toast(error.message, true); }
    } });
    const generateBtn = h("button", { class: "btn btn-primary", type: "button", text: "Create these designs in the library (free)", onclick: async () => {
      generateBtn.disabled = true;
      try {
        await saveIdentity();
        const { concepts } = await api(`/collections/${id}/identity-concepts`, { method: "POST", body: "{}" });
        let created = 0;
        let reused = 0;
        for (const concept of concepts) {
          const row = h("p", { class: "progress", text: `Rendering ${concept.name}…` });
          idLog.prepend(row);
          try {
            const design = await window.StudioDesigns.designFromConcept(concept, { collectionId: id, tags: ["collection", collection.name.toLowerCase().slice(0, 40)], status: "needs_review" });
            if (design.reused) reused += 1; else created += 1;
            row.className = "ok-note";
            row.textContent = `${design.code} ${design.name}${design.reused ? " (already in library)" : ""}`;
          } catch (error) { row.className = "warn"; row.textContent = `${concept.name}: ${error.message}`; }
        }
        toast(`${created} designs created, ${reused} reused.`);
        renderCollections(id);
      } catch (error) { toast(error.message, true); generateBtn.disabled = false; }
    } });
    const identityCard = h("div", { class: "panel-card stack" }, h("h3", { text: "Visual identity" }),
      h("p", { class: "hint", text: "One palette, type pairing, pattern set and wording for the whole collection. Every design is rendered with the Studio's own tools (no AI cost) and saved to your library for reuse." }),
      h("div", { class: "stack" }, h("strong", { class: "small", text: "Palette" }), paletteRow),
      h("div", { class: "form-grid" }, field("Headline font", titleFont), field("Supporting font", subFont), field("Monogram initials", initials), field("Monogram frame", frame)),
      h("div", { class: "stack" }, h("strong", { class: "small", text: "Typography layouts" }), layoutChecks.node),
      h("div", { class: "stack" }, h("strong", { class: "small", text: "Coordinating patterns (colored from the palette)" }), patternChecks.node),
      field("Wording", wording),
      h("div", { class: "actions" }, previewBtn, generateBtn), idPreview, idLog);

    // ---- Build every collection design on the chosen products through a workflow ----
    const workflowBtn = h("button", { class: "btn btn-navy", type: "button", text: "Build all designs on these products in a workflow", onclick: async () => {
      if (!designs.length) { toast("Create or add designs first.", true); return; }
      if (!chosenProducts.size) { toast("Choose at least one product above.", true); return; }
      try {
        const { run } = await api("/workflows", { method: "POST", body: JSON.stringify({ topic: collection.name, name: collection.name, collectionId: id, supplierProductIds: [...chosenProducts], assignment: "all", mix: { typography: 0, pattern: 0, monogram: 0 } }) });
        await api(`/workflows/${run.id}/concepts/import`, { method: "POST", body: JSON.stringify({ designIds: designs.map((d) => d.id) }) });
        S.showView("workflows");
        setTimeout(() => window.StudioWorkflows?.renderRun(run.id), 50);
      } catch (error) { toast(error.message, true); }
    } });

    // Rename the collection (and, if you choose, the Shopify collection with the same name).
    const newName = h("input", { type: "text", maxlength: "120", value: collection.name });
    const newDescription = h("input", { type: "text", maxlength: "300", value: collection.description || "" });
    const alsoShopify = h("input", { type: "checkbox", checked: true });
    const saveName = h("button", { class: "btn", type: "button", text: "Save name" });
    saveName.addEventListener("click", async () => {
      const name = newName.value.trim();
      if (!name) { toast("Name the collection.", true); return; }
      try {
        const r = await api(`/collections/${id}`, { method: "PUT", body: JSON.stringify({ name, description: newDescription.value.trim(), renameInShopify: alsoShopify.checked && name !== collection.name }) });
        toast(r.shopifyRename ? (r.shopifyRename.renamed ? "Renamed here and in Shopify." : `Renamed here. Shopify: ${r.shopifyRename.reason}`) : "Saved.");
        renderCollections(id);
      } catch (error) { toast(error.message, true); }
    });
    const renameCard = h("details", { class: "panel-card stack" }, h("summary", {}, h("strong", { text: "Rename or describe this collection" })),
      h("div", { class: "form-grid" }, field("Name", newName), field("Description", newDescription)),
      h("label", { class: "check" }, alsoShopify, " Also rename the Shopify collection with the current name (its web address stays the same)"),
      saveName);
    root.replaceChildren(h("div", { class: "stack" },
      h("div", { class: "actions" }, h("button", { class: "btn", type: "button", onclick: () => renderCollections(), text: "← All collections" })),
      h("div", {}, h("h2", { style: "margin:0;font-family:var(--serif);font-weight:500;font-size:30px;color:var(--navy)", text: collection.name }), collection.description ? h("p", { class: "muted", text: collection.description }) : null),
      renameCard,
      identityCard,
      h("div", { class: "panel-card stack" }, h("h3", { text: "1. Collection design" }),
        designs.length ? designPicker : h("p", { class: "hint", text: "No designs in this collection yet." }), addDesign),
      h("div", { class: "panel-card stack" }, h("h3", { text: "2. Products to coordinate" }),
        S.selections().length ? productPicker : h("p", { class: "hint", text: "Select products from the Yoycol catalog first." }),
        h("p", { class: "hint", text: "Patterns cover every print panel at the same scale; artwork and typography go on the front (or largest) print area. Fine-tune each one in the Customizer." }),
        h("div", { class: "actions" }, build, workflowBtn),
        h("p", { class: "hint", text: "The workflow places every collection design on every compatible product, then gets Yoycol mockups, prices, quality review and approval before any Shopify draft." }),
        progress),
      h("div", { class: "panel-card stack" }, h("h3", { text: `3. Collection products (${products.length})` }),
        products.length ? productGrid : h("p", { class: "hint", text: "Coordinated drafts appear here." }),
        h("p", { class: "hint", text: "For bulk print files, Yoycol mockups, pricing and Shopify drafts, use \u201cBuild all designs on these products in a workflow\u201d above: it runs every product in this collection through the same steps." }))));
  }

  S.registerView("customize", renderCustomizer);
  S.registerView("collections", () => renderCollections());
})();
