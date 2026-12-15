"use strict";

// Iconic Studio — live product preview for the Product Customizer (window.StudioLivePreview).
// Draws the print area onto a real product photo in this browser with the Mockup Generator's engine (perspective,
// curved surfaces, the photo's own shading and fabric texture, masks). Nothing is sent to Yoycol while you adjust
// artwork: official Yoycol mockups stay a separate, deliberate step for final checks and listing images.
//
// Preview templates are ordinary Mockup Generator templates: one photo (by product, view and variant color) with one
// layer per print area ({ placement, quad }). Once calibrated they work for every design on that product.
(() => {
  const S = window.Studio;
  const T = window.StudioTools;
  const E = () => window.StudioMockup;
  const { h, api, toast } = S;
  const SVG = "http://www.w3.org/2000/svg";
  const VIEWS = { front: "Front", back: "Back", left: "Left side", right: "Right side", angled: "Angled", detail: "Close-up", flat_lay: "Flat lay", lifestyle: "Lifestyle" };

  const templateCache = new Map();
  const listCache = new Map();
  const norm = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  async function templatesFor(productId, { fresh = false } = {}) {
    if (fresh || !listCache.has(productId)) listCache.set(productId, api(`/mockups/templates?product=${productId}`).then((r) => r.templates).catch((e) => { listCache.delete(productId); throw e; }));
    return listCache.get(productId);
  }
  function fullTemplate(id) {
    if (!templateCache.has(id)) templateCache.set(id, api(`/mockups/templates/${id}`).then((r) => r.template).catch((e) => { templateCache.delete(id); throw e; }));
    return templateCache.get(id);
  }
  function forget(productId, templateId) { listCache.delete(productId); if (templateId) templateCache.delete(templateId); }

  // Which layer of a template shows this print area (matched by placement key or label).
  function layerFor(template, area) {
    const keys = [norm(area.placement), norm(area.label)];
    return (template?.settings?.layers || []).find((l) => l.placement && keys.includes(norm(l.placement))) || null;
  }
  // Supplier listing photos usually carry sample artwork and "Add your design" text: they are never the default.
  // A photo is promotional when tagged so, or when it is a supplier photo nobody has marked blank.
  function isPromo(item) {
    const tags = item?.base_tags || item?.tags || [];
    const kind = item?.base_kind || item?.kind;
    return tags.includes("promotional") || (kind === "supplier_photo" && !tags.includes("blank"));
  }
  // Prefer clean photos, then the chosen variant color, then templates marked ready.
  function rank(list, color) {
    const c = norm(color);
    return list.slice().sort((a, b) => isPromo(a) - isPromo(b) || (c ? (norm(b.base_color) === c) - (norm(a.base_color) === c) : 0) || (b.status === "ready") - (a.status === "ready"));
  }
  const hexOf = (hex) => (hex ? (hex.startsWith("#") ? hex : `#${hex}`) : null);

  // Yoycol products: request Yoycol's own photos of the blank product (one artwork-free design, free, no order),
  // then import them as clean preview photos. onImported() reloads the photo list.
  function blankPhotosPanel(product, onImported) {
    const box = h("div", { class: "lp-blank", role: "group", "aria-label": "Official blank photos from Yoycol" });
    const show = (state, note) => {
      const status = h("span", { class: "small" });
      const check = async (btn) => {
        btn.disabled = true; status.textContent = "Checking with Yoycol…";
        try {
          const r = await api("/mockups/blank-photos/refresh", { method: "POST", body: JSON.stringify({ supplierProductId: product.id }) });
          if (r.imported) { toast(`${r.imported} blank Yoycol photo${r.imported === 1 ? "" : "s"} added to the Mockup Library.`); onImported(); return; }
          show(r.blank, r.note || (r.pending ? "Yoycol is still preparing the photos. Check again in a minute." : r.blank?.status === "failed" ? "" : "No new photos."));
        } catch (error) { btn.disabled = false; status.textContent = ""; toast(error.message, true); }
      };
      if (!state || state.status === "failed") {
        const btn = h("button", { class: "btn btn-sm", type: "button", text: "Get blank official photos from Yoycol" });
        btn.addEventListener("click", async () => {
          if (!window.confirm("Create one artwork-free design for this product in your Yoycol account?\n\nYoycol then makes its official photos of the blank product (each color and view), and they're added here as clean preview photos.\n\nFree: Yoycol's API charges only for orders, and no order is placed.")) return;
          btn.disabled = true; status.textContent = "Asking Yoycol…";
          try {
            const r = await api("/mockups/blank-photos", { method: "POST", body: JSON.stringify({ supplierProductId: product.id, confirm: true }) });
            show(r.blank, "Requested. Yoycol usually needs a minute or two: then choose Check now.");
          } catch (error) { btn.disabled = false; status.textContent = ""; toast(error.message, true); }
        });
        box.replaceChildren(h("strong", { text: "Official blank photos" }),
          h("span", { class: "small", text: state?.status === "failed" ? ` Yoycol couldn't make them last time${state.failure?.length ? ` (${state.failure.join("; ")})` : ""}. You can try again.` : " Yoycol can supply its own photos of this product with no artwork: free, no order." }),
          h("span", { class: "actions" }, btn, status));
        return;
      }
      const btn = h("button", { class: "btn btn-sm", type: "button", text: state.photos ? "Check for more" : "Check now" });
      btn.addEventListener("click", () => check(btn));
      status.textContent = note || "";
      box.replaceChildren(h("strong", { text: "Official blank photos" }),
        h("span", { class: "small", text: state.photos ? ` ${state.photos} Yoycol blank photo${state.photos === 1 ? "" : "s"} in the Mockup Library (listed under clean photos).` : " Requested from Yoycol (artwork-free design, no order)." }),
        h("span", { class: "actions" }, btn, status));
    };
    api(`/mockups/blank-photos?product=${product.id}`).then((r) => show(r.blank)).catch(() => box.remove());
    return box;
  }

  // Uploads a clean product photo to the Mockup Library (tagged blank, your own photo).
  async function uploadClean(file, product, meta, onStatus) {
    return (await window.StudioMockups.addAsset(file, { kind: "auto", supplierProductId: product.id, supplierId: product.supplier_id || null, view: meta.view, color: meta.color || null, colorHex: hexOf(meta.colorHex), tags: ["live-preview", "blank"], license: { source: "own" } }, onStatus)).asset;
  }
  // Calibration for a replacement photo: every print area's corners, surface and shading carry over from the old
  // template (photo-specific masks and displacement maps do not). Saved as a new template; the old one is kept.
  function replacementCalibration(from, asset, area) {
    const settings = structuredClone(from.settings || {});
    settings.layers = (settings.layers || []).map((l) => ({ ...l, maskId: null, displacementMapId: null }));
    if (settings.productColor) settings.productColor = { ...settings.productColor, maskId: null };
    const template = { id: null, base_id: asset.id, base_url: asset.url, base_name: asset.name, base_color: asset.color || from.base_color, base_kind: asset.kind, base_tags: asset.tags, view: from.view, name: from.name, settings };
    const layer = structuredClone(layerFor(template, area));
    return { area: area.placement, template, templateId: null, baseId: asset.id, view: from.view, color: asset.color || from.base_color || null, layer, isNew: true, replaces: from.id };
  }
  function areaOf(product, layer) {
    const k = norm(layer.placement);
    return (product.print_areas || []).find((a) => norm(a.placement) === k || norm(a.label) === k) || null;
  }
  const curved = (product) => /tumbler|mug|bottle|\bcan\b|cup|candle|glass/i.test(product.name || "");
  const fullCoverage = (product, area) => product.all_over_print || ((area.canvasWidth || area.printAreaWidth) === area.printAreaWidth && (area.canvasHeight || area.printAreaHeight) === area.printAreaHeight && /surface|wrap|all|full/i.test(`${area.placement} ${area.label}`));
  function guessView(area) {
    const t = `${area.placement} ${area.label}`.toLowerCase();
    if (/back/.test(t)) return "back";
    if (/left/.test(t)) return "left";
    if (/right/.test(t)) return "right";
    return "front";
  }

  // A first guess at where the print area sits on the photo: centred on the product (found from the photo's own
  // backdrop), proportioned like the print area. Calibration fixes anything the guess gets wrong.
  async function autoQuad(baseUrl, product, area) {
    const img = await E().load(baseUrl);
    const k = Math.min(1, 480 / Math.max(img.width, img.height));
    const W = Math.round(img.width * k), H = Math.round(img.height * k);
    const c = T.makeCanvas(W, H);
    c.getContext("2d", { willReadFrequently: true }).drawImage(img, 0, 0, W, H);
    let box = { x0: 0.08, y0: 0.08, x1: 0.92, y1: 0.92 };
    try {
      const pm = E().productOutline(c);
      if (pm.removed > 0.03 && pm.removed < 0.9) {
        let x0 = W, y0 = H, x1 = 0, y1 = 0;
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (pm.mask[y * W + x] > 128) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        if (x1 > x0 && y1 > y0) box = { x0: x0 / W, y0: y0 / H, x1: x1 / W, y1: y1 / H };
      }
    } catch { /* photo unreadable: keep the centred default */ }
    const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
    const aspect = (area.printAreaWidth / area.printAreaHeight) * (H / W); // print area aspect in normalized photo units
    let w, hh, cx = box.x0 + bw / 2, cy;
    if (fullCoverage(product, area)) { w = bw * 0.94; hh = bh * 0.94; cy = box.y0 + bh / 2; }
    else {
      const maxW = bw * (curved(product) ? 0.7 : 0.5), maxH = bh * 0.5;
      w = Math.min(maxW, maxH * aspect); hh = w / aspect;
      cy = box.y0 + bh * (curved(product) ? 0.5 : 0.55);
    }
    const q = [{ x: cx - w / 2, y: cy - hh / 2 }, { x: cx + w / 2, y: cy - hh / 2 }, { x: cx + w / 2, y: cy + hh / 2 }, { x: cx - w / 2, y: cy + hh / 2 }];
    return q.map((p) => ({ x: +clamp(p.x, -0.2, 1.2).toFixed(4), y: +clamp(p.y, -0.2, 1.2).toFixed(4) }));
  }

  function newLayer(product, area, quad) {
    const cyl = curved(product);
    return {
      key: `pa-${norm(area.placement) || "area"}`, label: area.label || area.placement, placement: area.placement, quad,
      warp: cyl ? "cylinder" : "perspective", fit: "stretch", anchor: "center", scale: 1, rotation: 0, offsetX: 0, offsetY: 0,
      curvature: cyl ? 0.35 : 0, bend: 0, wrapAngle: cyl ? 150 : 120, opacity: 0.96, blend: "source-over",
      shadows: 0.85, highlights: 0.5, displacement: cyl ? 0 : 4, textureStrength: 0.25, textureBlend: "overlay",
      clipToProduct: true
    };
  }

  // ---------- the preview ----------
  // ctx: { product, variants, area, placements, state, artFor(area, placement, maxPx), zoneFor(area), onMove(dx, dy, mode), onEnd(), onTemplatesChanged() }
  async function mount(container, ctx) {
    const { product, area, state } = ctx;
    state.zoom = state.zoom || 1;
    let templates = [];
    try { templates = await templatesFor(product.id); } catch (error) { container.replaceChildren(h("p", { class: "warn", text: error.message })); return { refresh() {} }; }
    const forArea = rank(templates.filter((t) => layerFor(t, area)), state.color?.name);
    const chosenId = state.templateByArea?.[area.placement];
    const chosen = forArea.find((t) => t.id === chosenId) || null;
    const listed = chosen || forArea[0] || null;
    if (state.calibrating && state.calibrating.area !== area.placement) state.calibrating = null;
    if (state.addingPhoto && state.addingPhoto !== area.placement) state.addingPhoto = null;
    if ((!listed || state.addingPhoto) && !state.calibrating) return setup(container, ctx, templates);
    // Only a promotional photo so far: ask for a clean one instead of showing sample artwork by default.
    if (!state.calibrating && !chosen && isPromo(listed)) return setup(container, ctx, templates, { promo: listed });

    let template = state.calibrating ? state.calibrating.template : await fullTemplate(listed.id);
    let work = structuredClone(template);
    let active = state.calibrating ? state.calibrating.layer : layerFor(work, area);
    if (state.calibrating) {
      const i = work.settings.layers.findIndex((l) => l.key === active.key);
      if (i >= 0) work.settings.layers[i] = active; else work.settings.layers.push(active);
    }

    // Stage: rendered product + overlay (bounds, safe zone, calibration handles).
    const out = h("canvas", { class: "lp-out", width: 10, height: 10, role: "img", "aria-label": `Live preview of ${area.label || area.placement} on ${product.name}` });
    const overlay = document.createElementNS(SVG, "svg");
    overlay.classList.add("lp-overlay");
    overlay.setAttribute("preserveAspectRatio", "none");
    const zoomBox = h("div", { class: "lp-zoom" }, out, overlay);
    const stage = h("div", { class: "lp-stage", tabindex: "0", "aria-label": "Product preview. Drag to move the artwork; Ctrl or ⌘ + scroll to zoom." }, zoomBox);
    const busyNote = h("span", { class: "lp-busy", text: "" });
    const badge = h("span", { class: "lp-badge", title: "Drawn in this browser from the product photo. It is a simulation for placement: use official Yoycol mockups for final verification and listing images.", text: "Simulated live preview · not an official Yoycol mockup" });

    let W = 0, H = 0;
    let busy = false, again = false;
    const artCache = new Map();
    function fitWidth() {
      const maxH = Math.max(260, Math.min(window.innerHeight * 0.62, 760));
      const cs = getComputedStyle(stage);
      const avail = (stage.clientWidth || 600) - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
      return H ? Math.min(avail, maxH * (W / H)) : avail;
    }
    function applyZoom() {
      zoomBox.style.width = `${Math.round(fitWidth() * state.zoom)}px`;
      zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
    }
    async function renderOnce() {
      const layerArt = {};
      for (const layer of work.settings.layers) {
        const a = areaOf(product, layer);
        const pl = a && ctx.placements[a.placement];
        if (!a || !pl || pl.mode === "none" || !pl.designId) { layerArt[layer.key] = null; continue; }
        // The active area is redrawn every time; the others only once per view.
        if (a.placement === area.placement || !artCache.has(layer.key)) artCache.set(layer.key, await ctx.artFor(a, pl, 1000));
        layerArt[layer.key] = artCache.get(layer.key);
      }
      // The art is the print area itself, so every layer maps it edge to edge onto its calibrated corners.
      const tpl = { ...work, settings: { ...work.settings, layers: work.settings.layers.map((l) => ({ ...l, fit: "stretch", scale: 1, rotation: 0, offsetX: 0, offsetY: 0 })) } };
      const result = await E().render({ template: tpl, layerArt, color: state.color?.name || null, colorHex: state.color?.hex || null, effect: { effect: product.all_over_print ? "dye" : "print" } }, { maxSide: 1100, preview: true, live: true });
      if (out.width !== result.width || out.height !== result.height) { out.width = result.width; out.height = result.height; }
      out.getContext("2d").clearRect(0, 0, out.width, out.height);
      out.getContext("2d").drawImage(result.canvas, 0, 0);
      const resized = W !== result.width || H !== result.height;
      W = result.width; H = result.height;
      overlay.setAttribute("viewBox", `0 0 ${W} ${H}`);
      if (resized) applyZoom();
      drawOverlay();
    }
    async function refresh() {
      if (busy) { again = true; return; }
      busy = true;
      busyNote.textContent = "Updating…";
      try { do { again = false; await renderOnce(); } while (again); busyNote.textContent = ""; }
      catch (error) { busyNote.textContent = ""; stage.replaceChildren(h("p", { class: "warn", text: `Preview unavailable: ${error.message}` })); }
      finally { busy = false; }
    }

    // ---- overlay ----
    const quadPx = () => active.quad.map((p) => ({ x: p.x * W, y: p.y * H }));
    const poly = (pts, cls) => { const el = document.createElementNS(SVG, "polygon"); el.setAttribute("points", pts.map((p) => `${p.x},${p.y}`).join(" ")); el.setAttribute("class", cls); return el; };
    function zoneQuad() {
      const z = ctx.zoneFor(area);
      const aw = area.printAreaWidth, ah = area.printAreaHeight;
      const r = z && z.maxWidth > 0 ? { u0: (z.x - z.maxWidth / 2) / aw, v0: (z.y - z.maxHeight / 2) / ah, u1: (z.x + z.maxWidth / 2) / aw, v1: (z.y + z.maxHeight / 2) / ah } : { u0: 0.06, v0: 0.06, u1: 0.94, v1: 0.94 };
      const Hm = E().homography(quadPx());
      return [Hm(r.u0, r.v0), Hm(r.u1, r.v0), Hm(r.u1, r.v1), Hm(r.u0, r.v1)];
    }
    function drawOverlay() {
      overlay.replaceChildren();
      if (!W) return;
      if (state.showBounds || state.calibrating) overlay.append(poly(quadPx(), "lp-bound"));
      if (state.showSafe && !state.calibrating) overlay.append(poly(zoneQuad(), "lp-safe"));
      if (!state.calibrating) return;
      const r = Math.max(8, Math.round(Math.max(W, H) / 90));
      quadPx().forEach((p, k) => {
        const c = document.createElementNS(SVG, "circle");
        c.setAttribute("cx", p.x); c.setAttribute("cy", p.y); c.setAttribute("r", r);
        c.setAttribute("class", "lp-handle"); c.dataset.corner = String(k);
        overlay.append(c);
      });
      const q = quadPx();
      const center = document.createElementNS(SVG, "circle");
      center.setAttribute("cx", (q[0].x + q[2].x) / 2); center.setAttribute("cy", (q[0].y + q[2].y) / 2); center.setAttribute("r", r * 1.2);
      center.setAttribute("class", "lp-handle lp-move"); center.dataset.corner = "move";
      overlay.append(center);
    }

    // ---- pointer: drag artwork on the product, or calibration handles ----
    const toImage = (e) => { const b = overlay.getBoundingClientRect(); return { x: ((e.clientX - b.left) / b.width) * W, y: ((e.clientY - b.top) / b.height) * H }; };
    // Image-pixel movement → print-area pixels, through the local slope of the print area's mapping.
    function toPrint(dx, dy) {
      const pl = ctx.placements[area.placement];
      const Hm = E().homography(quadPx());
      const u = pl?.mode === "artwork" ? clamp(pl.transform.x / area.printAreaWidth, 0, 1) : 0.5;
      const v = pl?.mode === "artwork" ? clamp(pl.transform.y / area.printAreaHeight, 0, 1) : 0.5;
      const e = 0.01, p0 = Hm(u, v), pu = Hm(u + e, v), pv = Hm(u, v + e);
      const a = (pu.x - p0.x) / e, c = (pu.y - p0.y) / e, b = (pv.x - p0.x) / e, d = (pv.y - p0.y) / e;
      const det = a * d - b * c || 1e-9;
      return { du: ((d * dx - b * dy) / det) * area.printAreaWidth, dv: ((-c * dx + a * dy) / det) * area.printAreaHeight };
    }
    let drag = null;
    overlay.addEventListener("pointerdown", (e) => {
      if (!W) return;
      const corner = e.target?.dataset?.corner;
      const pl = ctx.placements[area.placement];
      if (state.calibrating ? corner === undefined : !pl || pl.mode === "none") return;
      e.preventDefault();
      overlay.setPointerCapture(e.pointerId);
      drag = { corner, last: toImage(e), start: toImage(e), quad: active.quad.map((p) => ({ ...p })) };
      stage.classList.add("is-dragging");
    });
    overlay.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const p = toImage(e);
      if (state.calibrating) {
        const dx = (p.x - drag.start.x) / W, dy = (p.y - drag.start.y) / H;
        if (drag.corner === "move") active.quad = drag.quad.map((q) => ({ x: q.x + dx, y: q.y + dy }));
        else {
          const k = Number(drag.corner);
          const q = drag.quad.map((x) => ({ ...x }));
          q[k] = { x: clamp(p.x / W, -0.2, 1.2), y: clamp(p.y / H, -0.2, 1.2) };
          if (e.shiftKey || active.warp === "flat") { const nx = [1, 0, 3, 2][k], ny = [3, 2, 1, 0][k]; q[ny] = { x: q[k].x, y: q[ny].y }; q[nx] = { x: q[nx].x, y: q[k].y }; }
          active.quad = q;
        }
        drawOverlay(); refresh();
        return;
      }
      const { du, dv } = toPrint(p.x - drag.last.x, p.y - drag.last.y);
      drag.last = p;
      ctx.onMove(du, dv);
      refresh();
    });
    const end = () => { if (!drag) return; drag = null; stage.classList.remove("is-dragging"); if (!state.calibrating) ctx.onEnd?.(); };
    overlay.addEventListener("pointerup", end);
    overlay.addEventListener("pointercancel", end);
    stage.addEventListener("wheel", (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      setZoom(state.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
    }, { passive: false });
    stage.addEventListener("keydown", (e) => {
      const pl = ctx.placements[area.placement];
      const step = e.shiftKey ? 50 : 10;
      const keys = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (!keys[e.key] || state.calibrating || !pl || pl.mode === "none") return;
      e.preventDefault();
      ctx.onMove(...keys[e.key]); refresh(); ctx.onEnd?.();
    });

    // ---- toolbar ----
    const zoomLabel = h("span", { class: "lp-zoom-label", text: "100%" });
    function setZoom(z) { state.zoom = clamp(Math.round(z * 100) / 100, 1, 4); applyZoom(); }
    const toggle = (key, label) => {
      const box = h("input", { type: "checkbox", checked: Boolean(state[key]) });
      box.addEventListener("change", () => { state[key] = box.checked; drawOverlay(); });
      return h("label", { class: "check" }, box, ` ${label}`);
    };
    const colors = [...new Map((ctx.variants || []).filter((v) => v.color).map((v) => [v.color, v.color_hex])).entries()];
    const colorPick = colors.length > 1 ? h("select", { "aria-label": "Preview color" }, h("option", { value: "", text: "Photo color" }), colors.map(([name]) => h("option", { value: name, text: name }))) : null;
    if (colorPick) {
      colorPick.value = state.color?.name || "";
      colorPick.addEventListener("change", () => { const hex = colors.find(([n]) => n === colorPick.value)?.[1]; state.color = colorPick.value ? { name: colorPick.value, hex: hex ? (hex.startsWith("#") ? hex : `#${hex}`) : null } : null; ctx.onTemplatesChanged(); });
    }
    const photoPick = forArea.length > 1 && !state.calibrating ? h("select", { "aria-label": "Product photo" }, forArea.map((t) => h("option", { value: t.id, text: `${VIEWS[t.view] || t.view || "Photo"}${t.base_color ? ` · ${t.base_color}` : ""} · ${t.name}${isPromo(t) ? " · promotional" : ""}` }))) : null;
    if (photoPick) {
      photoPick.value = listed.id;
      photoPick.addEventListener("change", () => { state.templateByArea = { ...(state.templateByArea || {}), [area.placement]: photoPick.value }; ctx.onTemplatesChanged(); });
    }
    const colorNote = state.color && template.base_color && norm(template.base_color) !== norm(state.color.name) && !template.settings?.productColor?.enabled
      ? h("p", { class: "hint", text: `This photo shows ${template.base_color}. For a ${state.color.name} preview, add a ${state.color.name} photo for this print area (Add photo) or turn on recoloring in the Mockup Generator.` }) : null;

    const toolbar = h("div", { class: "lp-toolbar" },
      h("div", { class: "lp-zoom-ctl", role: "group", "aria-label": "Zoom" },
        h("button", { type: "button", class: "btn btn-sm", "aria-label": "Zoom out", text: "−", onclick: () => setZoom(state.zoom / 1.25) }), zoomLabel,
        h("button", { type: "button", class: "btn btn-sm", "aria-label": "Zoom in", text: "+", onclick: () => setZoom(state.zoom * 1.25) }),
        h("button", { type: "button", class: "btn btn-sm", text: "Fit", onclick: () => setZoom(1) })),
      state.calibrating ? null : toggle("showBounds", "Print boundary"), state.calibrating ? null : toggle("showSafe", "Safe zone"),
      colorPick, photoPick, busyNote);

    // ---- calibration panel ----
    function calibrationPanel() {
      const c = state.calibrating;
      const l = active;
      const warp = h("select", {}, Object.entries({ flat: "Flat", perspective: "Perspective (four corners)", cylinder: "Curved (tumbler, mug, bottle)", arc: "Arc / bend" }).map(([v, t]) => h("option", { value: v, text: t })));
      warp.value = l.warp;
      const slider = (label, key, min, max, step) => {
        const outEl = h("output", { text: String(l[key]) });
        const el = h("input", { type: "range", min: String(min), max: String(max), step: String(step), value: String(l[key]), "aria-label": label });
        el.addEventListener("input", () => { l[key] = Number(el.value); outEl.textContent = el.value; refresh(); });
        return h("label", { class: "field" }, h("span", { text: label }), h("span", { class: "range-row" }, el, outEl));
      };
      const extra = h("div", { class: "form-grid" });
      const fillExtra = () => extra.replaceChildren(...[
        l.warp === "cylinder" ? slider("Curvature", "curvature", 0, 1, 0.05) : null,
        l.warp === "cylinder" ? slider("Wrap angle °", "wrapAngle", 30, 300, 5) : null,
        l.warp === "arc" ? slider("Bend", "bend", -0.5, 0.5, 0.01) : null,
        slider("Photo shading", "shadows", 0, 1.5, 0.05),
        slider("Fold displacement", "displacement", 0, 30, 1)
      ].filter(Boolean));
      const clip = h("input", { type: "checkbox", checked: l.clipToProduct !== false });
      clip.addEventListener("change", () => { l.clipToProduct = clip.checked; refresh(); });
      warp.addEventListener("change", () => { l.warp = warp.value; if (l.warp === "cylinder" && !l.curvature) l.curvature = 0.35; fillExtra(); drawOverlay(); refresh(); });
      fillExtra();
      const save = h("button", { class: "btn btn-primary", type: "button", text: c.isNew ? "Save preview template" : "Save calibration", onclick: async () => {
        save.disabled = true;
        try {
          const layers = work.settings.layers.map((x) => (x.key === l.key ? { ...l } : x));
          let saved;
          if (c.templateId) saved = (await api(`/mockups/templates/${c.templateId}`, { method: "PUT", body: JSON.stringify({ settings: { ...work.settings, layers }, status: "ready" }) })).template;
          else saved = (await api("/mockups/templates", { method: "POST", body: JSON.stringify({ name: `${product.name} · ${VIEWS[c.view] || c.view}${c.color ? ` · ${c.color}` : ""}`, baseId: c.baseId, supplierProductId: product.id, view: c.view, status: "ready", settings: { background: { mode: "original" }, productColor: { enabled: false }, ...work.settings, layers } }) })).template;
          forget(product.id, saved.id);
          state.templateByArea = { ...(state.templateByArea || {}), [area.placement]: saved.id };
          state.calibrating = null;
          toast(c.replaces ? "Clean preview photo saved with your calibration. The previous photo is still in the Mockup Library." : `Preview saved for ${area.label || area.placement}: it works for every design on this product.`);
          ctx.onTemplatesChanged();
        } catch (error) { save.disabled = false; toast(error.message, true); }
      } });
      return h("div", { class: "panel-card stack lp-calibrate" },
        h("h3", { text: `Calibrate ${area.label || area.placement}` }),
        c.replaces ? h("p", { class: "hint", text: "New photo, same calibration: the corners, surface and shading from the previous photo are applied. If the new photo is framed differently, drag the corners or use Auto-fit, then save." }) : null,
        h("p", { class: "hint", text: "Drag the four corners onto the printable area of the product (hold Shift to keep a rectangle) or drag the middle handle to move it. The preview updates as you go. This is saved once per product photo and reused for every design." }),
        h("label", { class: "field" }, h("span", { text: "Surface" }), warp), extra,
        h("label", { class: "check" }, clip, " Keep artwork on the product (clip to its outline; needs a plain or transparent backdrop)"),
        h("div", { class: "actions" }, save,
          h("button", { class: "btn", type: "button", text: "Auto-fit to product", onclick: async () => { active.quad = await autoQuad(work.base_url, product, area); drawOverlay(); refresh(); } }),
          h("button", { class: "btn", type: "button", text: "Cancel", onclick: () => { state.calibrating = null; ctx.onTemplatesChanged(); } })),
        c.templateId ? h("button", { class: "link-btn", type: "button", text: "Masks, textures and recoloring: open in the Mockup Generator", onclick: () => { state.calibrating = null; S.showView("mockups"); setTimeout(() => window.StudioMockups?.openEditor?.(c.templateId), 60); } }) : null);
    }

    const replaceInput = h("input", { type: "file", accept: "image/png,image/jpeg,image/webp", class: "sr-only", "aria-label": "Replace preview photo", tabindex: "-1" });
    const replaceBtn = h("button", { class: "btn btn-sm", type: "button", text: "Replace preview photo", title: "Upload a clean, blank photo of this product. Your calibration is kept.", onclick: () => replaceInput.click() });
    replaceInput.addEventListener("change", async () => {
      const f = replaceInput.files[0];
      if (!f) return;
      replaceBtn.disabled = true;
      busyNote.textContent = "Uploading…";
      try {
        const asset = await uploadClean(f, product, { view: template.view, color: template.base_color, colorHex: template.base_color_hex }, (m) => { busyNote.textContent = m; });
        state.calibrating = replacementCalibration(template, asset, area);
        ctx.onTemplatesChanged();
      } catch (error) { busyNote.textContent = ""; replaceBtn.disabled = false; toast(error.message, true); }
    });
    const promo = !state.calibrating && isPromo(template);
    const markBlank = async () => {
      try {
        await api(`/mockups/assets/${template.base_id}`, { method: "PUT", body: JSON.stringify({ tags: [...new Set([...(template.base_tags || []).filter((t) => t !== "promotional"), "blank"])] }) });
        forget(product.id, template.id);
        toast("Marked as a clean product photo.");
        ctx.onTemplatesChanged();
      } catch (error) { toast(error.message, true); }
    };
    const promoNote = promo ? h("div", { class: "lp-promo", role: "note" },
      h("strong", { text: "Promotional supplier photo." }),
      h("span", { text: " It may show sample artwork or “Add your design” text, so it isn't used by default. Upload a clean, blank photo to replace it: your calibration is kept." }),
      h("span", { class: "actions" }, h("button", { class: "btn btn-sm btn-primary", type: "button", text: "Replace preview photo", onclick: () => replaceInput.click() }),
        product.supplier_id === "yoycol" ? h("button", { class: "link-btn", type: "button", text: "Get blank official photos from Yoycol", onclick: () => { state.addingPhoto = area.placement; ctx.onTemplatesChanged(); } }) : null,
        h("button", { class: "link-btn", type: "button", text: "This photo is actually blank", onclick: markBlank }))) : null;

    const footer = state.calibrating ? calibrationPanel() : h("div", { class: "lp-foot" },
      h("span", { class: "hint", text: `Photo: ${template.base_name || template.name}${template.base_color ? ` · ${template.base_color}` : ""} · ${VIEWS[template.view] || template.view || ""}${promo ? " · promotional" : ""}` }),
      replaceBtn, replaceInput,
      h("button", { class: "link-btn", type: "button", text: "Calibrate", onclick: () => { state.calibrating = { area: area.placement, template, templateId: template.id, layer: structuredClone(layerFor(template, area)), isNew: false }; ctx.onTemplatesChanged(); } }),
      h("button", { class: "link-btn", type: "button", text: "Add photo (other view or color)", onclick: () => { state.addingPhoto = area.placement; ctx.onTemplatesChanged(); } }));

    container.replaceChildren(...[h("div", { class: "lp-head" }, badge), promoNote, toolbar, stage, colorNote, footer].filter(Boolean));
    applyZoom();
    new ResizeObserver(() => applyZoom()).observe(stage);
    await refresh();
    return { refresh: () => { artCache.delete(layerFor(work, area)?.key); return refresh(); } };
  }

  // ---------- first-time setup: choose a product photo for this print area ----------
  // opts.promo: the best saved template for this area is on a promotional photo. A clean upload then replaces it
  // and keeps its calibration; the promotional one can still be chosen deliberately.
  async function setup(container, ctx, templates, opts = {}) {
    const { product, area, state } = ctx;
    container.replaceChildren(h("p", { class: "loading", text: "Looking for product photos…" }));
    let assets = [];
    try { assets = (await api(`/mockups/assets?product=${product.id}&base=1`)).assets; } catch { /* library unavailable: photos and upload still work */ }
    const photoUrls = [...new Set([product.image_url, ...((product.details?.photos || []).map((p) => (typeof p === "string" ? p : p?.url)))].filter((u) => S.img(u, "").tagName === "IMG"))];
    const view = h("select", { "aria-label": "View" }, Object.entries(VIEWS).map(([v, t]) => h("option", { value: v, text: t })));
    view.value = guessView(area);
    const colors = [...new Map((ctx.variants || []).filter((v) => v.color).map((v) => [v.color, v.color_hex])).entries()];
    const color = h("select", { "aria-label": "Variant color shown" }, h("option", { value: "", text: "Any color" }), colors.map(([n]) => h("option", { value: n, text: n })));
    color.value = state.color?.name || "";
    const status = h("div", { class: "small" });

    async function begin(asset) {
      const base = asset;
      const existing = templates.find((t) => t.base_id === base.id);
      const template = existing ? await fullTemplate(existing.id) : { id: null, base_id: base.id, base_url: base.url, base_name: base.name, base_color: base.color, view: base.view || view.value, name: base.name, settings: { layers: [], background: { mode: "original" }, productColor: { enabled: false } } };
      const quad = await autoQuad(base.url, product, area);
      const layer = existing && layerFor(template, area) ? structuredClone(layerFor(template, area)) : newLayer(product, area, quad);
      state.addingPhoto = null;
      state.calibrating = { area: area.placement, template, templateId: existing?.id || null, baseId: base.id, view: base.view || view.value, color: base.color || color.value || null, layer, isNew: !existing };
      ctx.onTemplatesChanged();
    }
    async function importPhoto(url) {
      status.textContent = "Copying the photo into the Mockup Library…";
      try {
        const img = await T.loadImage(url).catch(() => null);
        const colorName = color.value || null;
        const hex = colors.find(([n]) => n === colorName)?.[1];
        const { asset } = await api("/mockups/assets/import-product-photo", { method: "POST", body: JSON.stringify({ supplierProductId: product.id, url, view: view.value, color: colorName, colorHex: hex ? (hex.startsWith("#") ? hex : `#${hex}`) : null, width: img?.naturalWidth, height: img?.naturalHeight }) });
        await begin(asset);
      } catch (error) { status.textContent = ""; toast(error.message, true); }
    }
    const promoTpl = opts.promo ? await fullTemplate(opts.promo.id).catch(() => null) : null;
    if (promoTpl) { view.value = promoTpl.view || view.value; if (!color.value && colors.some(([n]) => n === promoTpl.base_color)) color.value = promoTpl.base_color; }
    const file = h("input", { type: "file", accept: "image/png,image/jpeg,image/webp", "aria-label": "Upload a clean product photo" });
    file.addEventListener("change", async () => {
      if (!file.files[0]) return;
      status.textContent = "Uploading…";
      try {
        const colorName = color.value || promoTpl?.base_color || null;
        const asset = await uploadClean(file.files[0], product, { view: view.value, color: colorName, colorHex: colors.find(([n]) => n === colorName)?.[1] || (colorName === promoTpl?.base_color ? promoTpl?.base_color_hex : null) }, (m) => { status.textContent = m; });
        if (promoTpl && layerFor(promoTpl, area)) { state.addingPhoto = null; state.calibrating = replacementCalibration(promoTpl, asset, area); ctx.onTemplatesChanged(); }
        else await begin(asset);
      } catch (error) { status.textContent = ""; toast(error.message, true); }
    });
    // Clean photos first; supplier listing photos (often promotional) are tucked away and labelled.
    const cleanAssets = assets.filter((a) => !isPromo(a));
    const promoAssets = assets.filter(isPromo);
    const card = (src, label, onclick) => h("button", { type: "button", class: "cz-art lp-photo", onclick }, h("div", { class: "cz-art-thumb" }, S.img(src, "")), h("span", { class: "cz-art-name", text: label }));
    const promoCount = promoAssets.length + photoUrls.length;
    const promoSection = promoCount ? h("details", { class: "lp-promo-photos", ...(cleanAssets.length || opts.promo ? {} : { open: "" }) },
      h("summary", { text: `Supplier listing photos (${promoCount}): may show sample artwork or “Add your design” text` }),
      h("p", { class: "hint", text: "Use one only if nothing cleaner is available. You can mark a photo blank later if it has no sample artwork." }),
      promoAssets.length ? h("div", { class: "lp-photos" }, promoAssets.map((a) => card(a.thumb_url || a.url, `${a.name}${a.color ? ` · ${a.color}` : ""} · in library`, () => begin(a)))) : null,
      photoUrls.length ? h("div", { class: "lp-photos" }, photoUrls.map((u, i) => card(u, i ? `Listing photo ${i + 1}` : "Supplier display photo", () => importPhoto(u)))) : null) : null;
    container.replaceChildren(h("div", { class: "panel-card stack lp-setup" },
      h("h3", { text: `Product preview for ${area.label || area.placement}` }),
      opts.promo ? h("div", { class: "lp-promo", role: "note" },
        h("strong", { text: "This preview needs a clean product photo." }),
        h("span", { text: " The only photo calibrated for this print area is the supplier's promotional image, which shows sample artwork. Upload a clean, blank photo below: your saved calibration is applied to it automatically." }),
        h("span", { class: "actions" }, h("button", { class: "link-btn", type: "button", text: "Use the promotional photo for now", onclick: () => { state.templateByArea = { ...(state.templateByArea || {}), [area.placement]: opts.promo.id }; ctx.onTemplatesChanged(); } })))
        : h("p", { class: "hint", text: "Choose a clean, blank product photo for this print area. You'll line the print area up with the photo once; after that every design shows on the real product as you adjust it. Nothing is sent to Yoycol." }),
      h("div", { class: "form-grid" }, h("label", { class: "field" }, h("span", { text: "View" }), view), colors.length ? h("label", { class: "field" }, h("span", { text: "Variant color in the photo" }), color) : null),
      product.supplier_id === "yoycol" ? blankPhotosPanel(product, () => ctx.onTemplatesChanged()) : null,
      h("label", { class: "field lp-upload" }, h("span", { text: opts.promo ? "Upload a clean product photo (replaces the promotional one)" : "Upload a clean, blank product photo (recommended)" }), file),
      status,
      cleanAssets.length ? h("p", { class: "eyebrow", text: "Clean photos in the Mockup Library" }) : null,
      cleanAssets.length ? h("div", { class: "lp-photos" }, cleanAssets.map((a) => card(a.thumb_url || a.url, `${a.name}${a.color ? ` · ${a.color}` : ""}`, () => (promoTpl && layerFor(promoTpl, area) ? (state.calibrating = replacementCalibration(promoTpl, a, area), ctx.onTemplatesChanged()) : begin(a))))) : null,
      promoSection,
      state.addingPhoto ? h("button", { class: "btn", type: "button", text: "Cancel", onclick: () => { state.addingPhoto = null; ctx.onTemplatesChanged(); } }) : null,
      !assets.length && !photoUrls.length ? h("p", { class: "hint", text: "This product has no photo yet: upload a blank photo, or add one in the Product Library." }) : null));
    return { refresh() {} };
  }

  window.StudioLivePreview = { mount, templatesFor, layerFor, autoQuad, forget };
})();
