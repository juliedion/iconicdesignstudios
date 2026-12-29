"use strict";

// Personalization (Studio): templates & field builder, product setup and price levels, orders, production files,
// proofs, quotes, team orders, messages and file retention. Customer files are decrypted only in this browser.

(function () {
  const S = window.Studio;
  const { h, api, toast } = S;
  const PZ = () => window.IconicPersonalize;
  const BASE = "/api/studio/personalization";
  const $ = (selector) => document.querySelector(selector);
  const fill = (node, ...kids) => { node.replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false)); return node; };
  const field = (label, control, hint) => h("label", { class: "field" }, h("span", { text: label }), control, hint ? h("small", { class: "hint", text: hint }) : null);
  const input = (value, attrs = {}) => h("input", { type: "text", value: value ?? "", ...attrs });
  const numberInput = (value, attrs = {}) => h("input", { type: "number", value: value ?? "", step: "any", ...attrs });
  const select = (options, value, attrs = {}) => { const el = h("select", attrs, options.map(([v, t]) => h("option", { value: v, text: t }))); el.value = value ?? ""; return el; };
  function fontSelect(fonts,value) {
    const groups=PZ().groupFontOptions(fonts);
    const el=h("select",{"aria-label":"Font"},groups.map(([label,items])=>h("optgroup",{label},items.map(f=>h("option",{value:f.value,text:f.label})))));
    el.value=value??"";return el;
  }
  const checkbox = (checked, attrs = {}) => { const el = h("input", { type: "checkbox", ...attrs }); el.checked = Boolean(checked); return el; };
  const chip = (text, cls = "") => h("span", { class: `chip ${cls}`.trim(), text });
  const when = (d) => (d ? new Date(d).toLocaleString() : "—");
  const usd = (n) => `$${Number(n || 0).toFixed(2)}`;
  const tabs = (names, current, onPick) => h("div", { class: "tabs", role: "tablist" }, names.map(([key, label]) => h("button", { class: "tab", type: "button", role: "tab", "aria-selected": String(key === current), text: label, onclick: () => onPick(key) })));
  const card = (title, ...kids) => h("section", { class: "panel-card" }, title ? h("h3", { text: title }) : null, ...kids);
  const btn = (text, onclick, cls = "btn") => h("button", { class: cls, type: "button", text, onclick });
  const STATUS_CLASS = { held: "off", cancelled: "off", expired: "off", completed: "ok", ready: "ok", proof_approved: "ok", in_production: "ok" };

  const local = { tab: "overview", overview: null, templates: [], editing: null, itemsFilter: { status: "", q: "" } };

  function openDrawer(eyebrow, title, ...content) {
    $("#drawer-eyebrow").textContent = eyebrow;
    $("#drawer-title").textContent = title;
    fill($("#drawer-body"), ...content);
    $("#overlay").hidden = false;
    $("#drawer").hidden = false;
  }
  function closeDrawer() { $("#overlay").hidden = true; $("#drawer").hidden = true; }

  async function overview(force = false) {
    if (!local.overview || force) local.overview = await api("/personalization/overview");
    return local.overview;
  }

  // ============================== view ==============================
  async function render() {
    const root = $("#personalization-root");
    if (!root) return;
    fill(root, h("p", { class: "loading", text: "Loading personalization…" }));
    if (!PZ()) { fill(root, h("p", { class: "warn", text: "The personalization tools didn't load. Reload the page." })); return; }
    try { await overview(true); } catch (error) { fill(root, h("p", { class: "warn", text: error.message })); return; }
    const panel = h("div");
    const draw = () => {
      const o = local.overview;
      fill(root,
        o.settings.enabled ? null : h("p", { class: "note", text: "Personalization is OFF for customers. Only you (signed in) can see and test it on the storefront." }),
        tabs([["overview", "Overview & settings"], ["templates", "Templates"], ["products", "Products"], ["orders", "Orders"], ["quotes", "Quotes"], ["bulk", "Team orders"], ["outbox", "Messages"], ["retention", "File retention"]], local.tab, (t) => { local.tab = t; draw(); }),
        panel);
      fill(panel, h("p", { class: "loading", text: "Loading…" }));
      ({ overview: drawOverview, templates: drawTemplates, products: drawProducts, orders: drawOrders, quotes: drawQuotes, bulk: drawBulk, outbox: drawOutbox, retention: drawRetention })[local.tab](panel)
        .catch((error) => fill(panel, h("p", { class: "warn", text: error.message })));
    };
    local.redraw = draw;
    draw();
  }

  // ============================== overview ==============================
  async function drawOverview(panel) {
    const o = await overview(true);
    const s = o.settings;
    const keyText = { configured: "Set (customer files are encrypted with your key)", development: "Development key (local testing only)", missing: "Missing — add CUSTOMER_FILES_KEY in Vercel before switching on", invalid: "Invalid — must be 32 random bytes, base64" }[o.keyStatus] || o.keyStatus;
    const toggle = (label, key, hint) => {
      const box = checkbox(s[key]);
      box.addEventListener("change", async () => {
        const on = box.checked;
        if (on && !confirm(`${label}: switch ON for customers? Customers will see it on the live storefront.`)) { box.checked = false; return; }
        try { await api("/personalization/settings", { method: "PUT", body: JSON.stringify({ [key]: on, confirm: on }) }); toast(`${label} ${on ? "on" : "off"}`); local.redraw(); } catch (error) { box.checked = !on; toast(error.message, true); }
      });
      return h("label", { class: "check-row" }, box, h("span", {}, h("strong", { text: label }), h("small", { class: "hint", text: ` ${hint}` })));
    };
    const unordered = numberInput(s.retention.unorderedDays, { min: 1, max: 365 });
    const completed = numberInput(s.retention.completedDays, { min: 30, max: 3650 });
    const yoycol = checkbox((s.verifiedSuppliers || []).includes("yoycol"));
    const saveRetention = btn("Save", async () => {
      try { await api("/personalization/settings", { method: "PUT", body: JSON.stringify({ retention: { unorderedDays: unordered.value, completedDays: completed.value }, verifiedSuppliers: yoycol.checked ? ["yoycol"] : [] }) }); toast("Saved"); } catch (error) { toast(error.message, true); }
    }, "btn btn-primary btn-sm");
    const counts = Object.entries(o.statuses).filter(([k]) => o.counts[k]).map(([k, label]) => h("li", {}, chip(String(o.counts[k]), STATUS_CLASS[k] || ""), ` ${label}`));
    const check = btn("Check Shopify orders now", async () => {
      check.disabled = true;
      try { const r = await api("/personalization/orders/check", { method: "POST", body: "{}" }); toast(`Checked ${r.orders ?? 0} orders: ${r.matched ?? 0} personalizations matched, ${r.held ?? 0} held`); local.redraw(); } catch (error) { toast(error.message, true); check.disabled = false; }
    }, "btn btn-sm");
    fill(panel, h("div", { class: "stack" },
      card("Storefront",
        toggle("Personalization", "enabled", "Customizer on personalizable products."),
        toggle("Quote requests", "quotes", "The /quote form for corporate, school, team and large orders."),
        h("p", { class: "small muted", text: "Both stay off until you approve them. Turning them off again hides them immediately; orders already placed are unaffected." })),
      card("Customer file encryption",
        h("p", {}, h("strong", { text: "CUSTOMER_FILES_KEY: " }), keyText),
        o.keys ? h("p", { class: "small" }, `Files under the current key: ${o.keys.files.current}`, o.keys.files.previous ? ` · under the previous key: ${o.keys.files.previous}` : "", o.keys.files.unknown ? h("strong", { class: "warn", text: ` · under an unknown key: ${o.keys.files.unknown} (restore that key as CUSTOMER_FILES_KEY_PREVIOUS)` }) : "") : null,
        o.keys?.files.previous ? btn(`Re-wrap ${o.keys.files.previous} files with the current key`, async () => {
          if (!confirm("Re-wrap the file keys of files still under the previous key? The files themselves aren't touched. Remove CUSTOMER_FILES_KEY_PREVIOUS only after this shows 0 remaining.")) return;
          try { const r = await api("/personalization/keys/rewrap", { method: "POST", body: JSON.stringify({ confirm: true }) }); toast(`Re-wrapped ${r.moved}${r.failed ? `, ${r.failed} failed` : ""}`); local.redraw(); } catch (error) { toast(error.message, true); }
        }, "btn btn-sm") : null,
        h("p", { class: "small muted", text: "Uploads are encrypted in the shopper's browser before upload and stored only in private storage. The key never leaves the server; it is never shown here." })),
      card("Orders",
        counts.length ? h("ul", { class: "plain-list" }, counts) : h("p", { class: "muted", text: "No personalized orders yet." }),
        h("p", { class: "small muted", text: `Last Shopify order check: ${o.lastOrderCheck ? when(o.lastOrderCheck.at) : "never"}. Orders are only read (read_orders); nothing in Shopify is changed.` }),
        check,
        o.orderIssues.length ? h("div", {}, h("h4", { text: "Held for review" }), h("ul", { class: "plain-list" }, o.orderIssues.slice(0, 12).map((i) => h("li", { class: "warn", text: `${i.order || ""} ${i.ref || ""}: ${i.message}` })))) : null),
      card("File retention & suppliers",
        h("div", { class: "form-grid" }, field("Delete unordered uploads after (days)", unordered), field("Delete files of completed orders after (days)", completed)),
        h("label", { class: "check-row" }, yoycol, h("span", { text: " Yoycol personalization verified (leave off until the Iconic storefront order handoff and per-order production artwork have been tested)" })),
        saveRetention),
      card("Shopify permissions this phase needs",
        h("ul", { class: "plain-list" },
          h("li", {}, h("strong", { text: "read_orders" }), " — match orders to personalizations and hold mismatches (read only)."),
          h("li", {}, h("strong", { text: "write_draft_orders" }), " — quotes and custom bulk orders only (never sends invoices).")),
        h("p", { class: "small muted", text: "Check Settings → Shopify connection for what's granted. Reading orders may also need Shopify's protected customer data access request (name/email are not read by the Studio)." }))));
  }

  // ============================== templates ==============================
  async function drawTemplates(panel) {
    const o = local.overview;
    if (local.editing) return drawEditor(panel);
    const { templates } = await api("/personalization/templates");
    local.templates = templates;
    const starter = select([["", "Start from…"], ["blank", "Blank template"], ...o.starters.map((s) => [s.key, `${s.name} (${s.category})`])], "", { "aria-label": "New template" });
    const create = btn("Create template", async () => {
      if (!starter.value) { toast("Choose a starter first", true); return; }
      try {
        const body = starter.value === "blank" ? { name: "New template", fields: [{ type: "custom_text", label: "Your text", required: true }] } : { starter: starter.value };
        const { template } = await api("/personalization/templates", { method: "POST", body: JSON.stringify(body) });
        local.editing = template;
        local.redraw();
      } catch (error) { toast(error.message, true); }
    }, "btn btn-primary btn-sm");
    const rows = templates.map((t) => h("tr", {},
      h("td", {}, h("strong", { text: t.name }), h("div", { class: "small muted", text: t.category || "" })),
      h("td", {}, chip(t.status, t.status === "ready" ? "ok" : t.status === "archived" ? "off" : "")),
      h("td", { text: `${t.fields.length} fields · ${t.areas.length} area${t.areas.length === 1 ? "" : "s"}` }),
      h("td", { text: t.pricing.rules.some((r) => r.amount > 0) ? "Paid options" : "Free" }),
      h("td", { text: `${t.products} products · ${t.assignments} assignments` }),
      h("td", { text: `v${t.version}` }),
      h("td", {}, btn("Edit", () => { local.editing = t; local.redraw(); }, "btn btn-sm"), " ",
        btn("Duplicate", async () => { try { await api(`/personalization/templates/${t.id}/duplicate`, { method: "POST", body: "{}" }); local.redraw(); } catch (error) { toast(error.message, true); } }, "btn btn-sm"))));
    fill(panel, h("div", { class: "stack" },
      h("div", { class: "row" }, starter, create),
      h("p", { class: "hint", text: "Starters cover family names, monograms, wedding, baby, teacher, pet, team jerseys, school spiritwear, business logos, photo gifts, anniversary, holiday, memorial and graduation. All charges start at $0 — you set prices." }),
      templates.length ? h("div", { class: "table-wrap" }, h("table", { class: "data-table" }, h("thead", {}, h("tr", {}, ["Template", "Status", "Fields", "Pricing", "Used by", "Version", ""].map((x) => h("th", { text: x })))), h("tbody", {}, rows)))
        : h("p", { class: "empty", text: "No templates yet." })));
  }

  const SAMPLE = { first_name: "Avery", last_name: "Hamilton", initials: "AHM", monogram: "AHM", custom_text: "Iconic", jersey_number: "23", birth_year: "2024", date: "2026-06-20", message: "Made with love" };
  function sampleValues(t) {
    const v = {};
    for (const f of t.fields) {
      const kind = PZ().kindOf(f);
      if (SAMPLE[f.type]) v[f.id] = f.type === "custom_text" ? (f.placeholder || SAMPLE.custom_text) : SAMPLE[f.type];
      else if (["font", "color", "choice"].includes(kind) && f.options?.length) v[f.id] = f.default || f.options[0].value;
      else if (kind === "upload") v[f.id] = "sample";
    }
    return v;
  }
  function placeholderImage(label) {
    const c = document.createElement("canvas");
    c.width = 600; c.height = 450;
    const g = c.getContext("2d");
    const grad = g.createLinearGradient(0, 0, 600, 450); grad.addColorStop(0, "#D6E6F5"); grad.addColorStop(1, "#F7C6DE");
    g.fillStyle = grad; g.fillRect(0, 0, 600, 450);
    g.fillStyle = "#1B3F66"; g.font = "600 40px Raleway, sans-serif"; g.textAlign = "center"; g.fillText(label, 300, 235);
    return c;
  }

  function optionsToText(options) { return (options || []).map((o) => [o.value, o.label !== o.value ? o.label : "", o.price || "", o.hex || ""].join(" | ").replace(/( \| )+$/, "")).join("\n"); }
  function textToOptions(text) {
    return String(text || "").split("\n").map((line) => line.split("|").map((x) => x.trim())).filter((p) => p[0]).map(([value, label, price, hex]) => ({ value, label: label || value, price: Number(price) || 0, ...(hex ? { hex } : {}) }));
  }

  async function drawEditor(panel) {
    const o = local.overview;
    const t = structuredClone(local.editing);
    const methods = Object.entries(o.decorations);
    const preview = h("div", { class: "pz-studio-preview" });
    const check = h("div");
    let method = "";
    const name = input(t.name, { maxlength: 80 });
    const category = input(t.category || "", { maxlength: 40 });
    const description = h("textarea", { rows: 2, maxlength: 500 }); description.value = t.description || "";
    const status = select([["draft", "Draft"], ["ready", "Ready (can be enabled on products)"], ["archived", "Archived"]], t.status);
    const intro = input(t.settings?.intro || "", { maxlength: 300 });
    const rights = h("textarea", { rows: 2, maxlength: 400 }); rights.value = t.settings?.rightsText || "";
    const maxQty = numberInput(t.settings?.maxQuantity || 50, { min: 1, max: 500 });
    const proof = select([["off", "No proof"], ["optional", "Customer can ask for a proof"], ["required", "Always send a proof"]], t.pricing.proof);
    const areasBox = h("div", { class: "stack" });
    const fieldsBox = h("div", { class: "stack" });
    const rulesBox = h("div", { class: "stack" });
    const tiersBox = h("div", { class: "stack" });
    const methodPick = select([["", "Decoration method for the preview: product's own"], ...methods], "");
    methodPick.addEventListener("change", () => { method = methodPick.value; refresh(); });

    const collect = () => ({
      name: name.value, category: category.value, description: description.value, status: status.value,
      fields: t.fields, areas: t.areas, pricing: { rules: t.pricing.rules, tiers: t.pricing.tiers, proof: proof.value },
      settings: { intro: intro.value, rightsText: rights.value, maxQuantity: maxQty.value }
    });

    // ---- areas ----
    function drawAreas() {
      fill(areasBox, t.areas.map((a, i) => {
        const set = (key, value) => { a[key] = value; refresh(); };
        const n = (key, attrs) => { const el = numberInput(a[key], attrs); el.addEventListener("change", () => set(key, Number(el.value))); return el; };
        const box = (key) => { const el = numberInput(a.box[key], { min: 0, max: 1, step: 0.01 }); el.addEventListener("change", () => { a.box[key] = Number(el.value); delete a.photoQuad; delete a.photoMockupId; refresh(); }); return el; };
        const label = input(a.label, { maxlength: 40 }); label.addEventListener("change", () => set("label", label.value));
        const id = input(a.id, { maxlength: 40 }); id.addEventListener("change", () => { const old = a.id; a.id = id.value; t.fields.forEach((f) => { if (f.area === old) f.area = a.id; }); refresh(); drawFields(); });
        const placement = input(a.placement, { maxlength: 40 }); placement.addEventListener("change", () => set("placement", placement.value));
        const view = select([["front", "Front"], ["back", "Back"], ["left", "Left"], ["right", "Right"], ["detail", "Detail"], ["wrap", "Wrap"]], a.view); view.addEventListener("change", () => set("view", view.value));
        const layout = select([["stack", "Stacked lines"], ["arc", "Arched first line"], ["monogram", "Monogram"], ["jersey", "Jersey (name + number)"], ["photo", "Photo + caption"], ["free", "Free"]], a.layout); layout.addEventListener("change", () => set("layout", layout.value));
        const transform = checkbox(a.allowTransform); transform.addEventListener("change", () => set("allowTransform", transform.checked));
        const font = fontSelect(o.fonts,a.defaults?.font || "Montserrat"); font.addEventListener("change", () => { a.defaults = { ...a.defaults, font: font.value }; refresh(); });
        const color = h("input", { type: "color", value: a.defaults?.color || "#1B3F66" }); color.addEventListener("change", () => { a.defaults = { ...a.defaults, color: color.value }; refresh(); });
        const typography=typographyControls(a,v=>{Object.assign(a,v);refresh();},()=>layout.value==="monogram",()=>({font:font.value,color:color.value,sample:"JDA"}),recommended=>{if(o.fonts.includes(recommended)){font.value=recommended;a.defaults={...a.defaults,font:recommended};}});
        font.addEventListener("change",typography.sync);color.addEventListener("change",typography.sync);
        layout.addEventListener("change",typography.sync);
        return h("div", { class: "card" },
          h("div", { class: "row" }, h("strong", { text: `Area ${i + 1}` }), t.areas.length > 1 ? btn("Remove", () => { t.areas.splice(i, 1); drawAreas(); refresh(); }, "btn btn-sm") : null),
          h("div", { class: "form-grid" }, field("Label", label), field("ID", id), field("Placement", placement, "Matches the product's print area / mockup layer"), field("View", view), field("Layout", layout),
            field("Width (in)", n("widthIn", { min: 0.25, max: 60 })), field("Height (in)", n("heightIn", { min: 0.25, max: 60 })), field("Production DPI", n("dpi", { min: 72, max: 1200 })),
            field("Default font", font), field("Default color", color)),
          typography.root,
          h("details", {}, h("summary", { text: "Position on the product photo (used when there's no mockup template)" }),
            h("div", { class: "form-grid" }, field("Left (0–1)", box("x")), field("Top (0–1)", box("y")), field("Width (0–1)", box("w")), field("Height (0–1)", box("h")))),
          h("label", { class: "check-row" }, transform, h("span", { text: " Customers may move, resize and rotate uploads here" })));
      }), btn("Add area", () => { t.areas.push({ id: `area_${t.areas.length + 1}`, label: "Back", placement: "back", view: "back", layout: "stack", widthIn: 10, heightIn: 4, dpi: 300, box: { x: 0.3, y: 0.3, w: 0.4, h: 0.3 }, allowTransform: false, defaults: { font: "Montserrat", color: "#1B3F66" } }); drawAreas(); drawFields(); refresh(); }, "btn btn-sm"));
    }

    // ---- fields ----
    function drawFields() {
      const areaOptions = [["", "All areas (style)"], ...t.areas.map((a) => [a.id, a.label])];
      fill(fieldsBox, t.fields.map((f, i) => {
        const spec = o.fieldTypes[f.type];
        const set = (key, value) => { f[key] = value; refresh(); };
        const type = select(Object.entries(o.fieldTypes).map(([k, v]) => [k, v.label]), f.type);
        type.addEventListener("change", () => { const keep = { id: f.id, label: f.label, required: f.required, area: f.area }; t.fields[i] = { ...keep, type: type.value }; drawFields(); refresh(); });
        const label = input(f.label, { maxlength: 60 }); label.addEventListener("change", () => set("label", label.value));
        const id = input(f.id, { maxlength: 40 }); id.addEventListener("change", () => set("id", id.value));
        const required = checkbox(f.required); required.addEventListener("change", () => set("required", required.checked));
        const area = select(areaOptions, f.area || ""); area.addEventListener("change", () => set("area", area.value || null));
        const instructions = input(f.instructions || "", { maxlength: 300 }); instructions.addEventListener("change", () => set("instructions", instructions.value));
        const extras = [];
        if (spec.kind === "text") {
          const max = numberInput(f.maxLength, { min: 1, max: 500 }); max.addEventListener("change", () => set("maxLength", Number(max.value)));
          const lines = numberInput(f.lines || 1, { min: 1, max: 6 }); lines.addEventListener("change", () => set("lines", Number(lines.value)));
          const upper = checkbox(f.uppercase); upper.addEventListener("change", () => set("uppercase", upper.checked));
          const ph = input(f.placeholder || "", { maxlength: 60 }); ph.addEventListener("change", () => set("placeholder", ph.value));
          extras.push(field("Max characters", max), field("Lines", lines), field("Placeholder", ph), h("label", { class: "check-row" }, upper, h("span", { text: " ALL CAPS" })));
        }
        if (spec.kind === "number" || spec.kind === "year") {
          const min = numberInput(f.min, {}); min.addEventListener("change", () => set("min", Number(min.value)));
          const max = numberInput(f.max, {}); max.addEventListener("change", () => set("max", Number(max.value)));
          extras.push(field("Lowest", min), field("Highest", max));
        }
        if (["choice", "font", "color"].includes(spec.kind)) {
          const opts = h("textarea", { rows: 4 }); opts.value = optionsToText(f.options);
          opts.addEventListener("change", () => set("options", textToOptions(opts.value)));
          const hintText = spec.kind === "font" ? `One font per line (choose from: ${PZ().groupFontOptions(o.fonts).map(([category,items])=>category+": "+items.map(f=>f.value).join(", ")).join("; ")}). Add “| label | price” for premium fonts.` : spec.kind === "color" ? "value | label | price | #hex — one per line." : "value | label | price — one per line. Prices here count as premium options.";
          extras.push(field("Choices", opts, hintText));
        }
        if (spec.kind === "upload") {
          const allowed = input((f.allowed || spec.allowed).join(", ")); allowed.addEventListener("change", () => set("allowed", allowed.value.split(/[ ,]+/).filter(Boolean)));
          const minDpi = numberInput(f.minDpi || 150, { min: 72, max: 600 }); minDpi.addEventListener("change", () => set("minDpi", Number(minDpi.value)));
          const maxMB = numberInput(f.maxMB || 20, { min: 1, max: 25 }); maxMB.addEventListener("change", () => set("maxMB", Number(maxMB.value)));
          const tr = checkbox(f.allowTransform !== false); tr.addEventListener("change", () => set("allowTransform", tr.checked));
          extras.push(field("File types", allowed, "png, jpg, svg, pdf"), field("Minimum DPI", minDpi), field("Max size (MB)", maxMB), h("label", { class: "check-row" }, tr, h("span", { text: " Allow position/size/rotation (if the area allows it)" })));
        }
        if (spec.kind === "boolean") { const price = numberInput(f.price || 0, { min: 0 }); price.addEventListener("change", () => set("price", Number(price.value))); extras.push(field("Charge when checked ($ per item)", price)); }
        const condField = select([["", "Always shown"], ...t.fields.filter((x) => x !== f).map((x) => [x.id, `Only if “${x.label}”…`])], f.condition?.field || "");
        const condOp = select([["equals", "is"], ["not_equals", "is not"], ["filled", "is filled in"], ["empty", "is empty"]], f.condition?.op || "equals");
        const condValue = input(Array.isArray(f.condition?.value) ? f.condition.value.join(",") : f.condition?.value || "", { placeholder: "value (e.g. true, back)" });
        const setCond = () => { f.condition = condField.value ? { field: condField.value, op: condOp.value, value: condValue.value } : null; refresh(); };
        [condField, condOp, condValue].forEach((x) => x.addEventListener("change", setCond));
        const move = (d) => { const j = i + d; if (j < 0 || j >= t.fields.length) return; [t.fields[i], t.fields[j]] = [t.fields[j], t.fields[i]]; drawFields(); refresh(); };
        return h("div", { class: "card" },
          h("div", { class: "row" }, h("strong", { text: `${i + 1}. ${spec.label}` }), btn("↑", () => move(-1), "btn btn-sm"), btn("↓", () => move(1), "btn btn-sm"), btn("Remove", () => { t.fields.splice(i, 1); drawFields(); refresh(); }, "btn btn-sm")),
          h("div", { class: "form-grid" }, field("Type", type), field("Label", label), field("ID", id, "Used for spreadsheet columns"), field("Area", area), field("Instructions", instructions), ...extras),
          h("label", { class: "check-row" }, required, h("span", { text: " Required" })),
          h("div", { class: "row" }, condField, condOp, condValue));
      }), btn("Add field", () => { t.fields.push({ type: "custom_text", label: "Custom text", id: `text_${t.fields.length + 1}`, area: t.areas[0].id }); drawFields(); refresh(); }, "btn btn-sm"));
    }

    // ---- pricing ----
    function drawRules() {
      fill(rulesBox, t.pricing.rules.map((r, i) => {
        const kind = select(Object.entries(o.ruleKinds), r.kind); kind.addEventListener("change", () => { r.kind = kind.value; drawRules(); refresh(); });
        const label = input(r.label, { maxlength: 60 }); label.addEventListener("change", () => { r.label = label.value; refresh(); });
        const amount = numberInput(r.amount, { min: 0 }); amount.addEventListener("change", () => { r.amount = Number(amount.value); refresh(); });
        const basis = select([["per_item", "Per item"], ["per_order", "Once per order (setup fee)"]], r.basis); basis.addEventListener("change", () => { r.basis = basis.value; refresh(); });
        const methodPrices = r.kind === "method" ? h("div", { class: "form-grid" }, methods.map(([k, label2]) => {
          const x = numberInput(r.methods?.[k] ?? "", { min: 0, placeholder: "—" }); x.addEventListener("change", () => { r.methods = { ...(r.methods || {}) }; if (x.value === "") delete r.methods[k]; else r.methods[k] = Number(x.value); refresh(); });
          return field(label2, x);
        })) : null;
        return h("div", { class: "card" }, h("div", { class: "form-grid" }, field("Charge for", kind), field("Label customers see", label), r.kind === "method" ? null : field("Amount ($)", amount), field("Basis", basis)), methodPrices,
          h("small", { class: "hint", text: `Rule ID “${r.id || "(new)"}” — products can override the amount.` }), " ", btn("Remove", () => { t.pricing.rules.splice(i, 1); drawRules(); refresh(); }, "btn btn-sm"));
      }), btn("Add charge", () => { t.pricing.rules.push({ kind: "text", label: "Personalization", amount: 0, basis: "per_item" }); drawRules(); refresh(); }, "btn btn-sm"),
      h("p", { class: "small muted", text: "No charges (or all $0) = free personalization: no price levels are added to Shopify." }));
    }
    function drawTiers() {
      fill(tiersBox, t.pricing.tiers.map((tier, i) => {
        const min = numberInput(tier.minQty, { min: 2 }); min.addEventListener("change", () => { tier.minQty = Number(min.value); refresh(); });
        const off = numberInput(tier.percentOff, { min: 0, max: 100 }); off.addEventListener("change", () => { tier.percentOff = Number(off.value); refresh(); });
        return h("div", { class: "row" }, field("From quantity", min), field("% off personalization", off), btn("Remove", () => { t.pricing.tiers.splice(i, 1); drawTiers(); refresh(); }, "btn btn-sm"));
      }), btn("Add quantity tier", () => { t.pricing.tiers.push({ minQty: 12, percentOff: 10 }); drawTiers(); refresh(); }, "btn btn-sm"),
      h("p", { class: "small muted", text: "Tiers apply to team/spreadsheet orders (the whole list counts) and to single personalizations ordered in that quantity." }));
    }

    // ---- live preview ----
    let timer = null, previewRevision=0;
    function refresh() {
      const revision=++previewRevision;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        let result;
        try {
          result = await api("/personalization/templates/preview", { method: "POST", body: JSON.stringify({ template: collect(), values: sampleValues(t), method: method || null, quantity: 1, variantCount: 12 }) });
        } catch (error) { fill(check, h("p", { class: "warn", text: error.message })); return; }
        if(revision!==previewRevision)return;
        const clean = result.template;
        const values = sampleValues(clean);
        const images = Object.fromEntries(clean.fields.filter((f) => PZ().kindOf(f) === "upload").map((f) => [f.id, placeholderImage(f.label)]));
        const canvases = [];
        for (const area of clean.areas) {
          const c = await PZ().renderArea(clean, area, values, images, { pxPerInch: Math.min(60, 360 / Math.max(area.widthIn, area.heightIn)), guides: true });
          canvases.push(h("figure", { class: "card" }, c, h("figcaption", { class: "small muted", text: `${area.label} · ${area.widthIn}×${area.heightIn} in at ${area.dpi} DPI = ${Math.round(area.widthIn * area.dpi)}×${Math.round(area.heightIn * area.dpi)} px` })));
        }
        if(revision!==previewRevision)return;
        fill(preview, canvases);
        const lv = result.levels;
        fill(check,
          h("p", {}, h("strong", { text: "Sample: " }), result.summary || "—"),
          result.check.errors.length ? h("ul", { class: "plain-list" }, result.check.errors.map((e) => h("li", { class: "warn", text: e.message }))) : h("p", { class: "ok-note", text: "Sample values pass validation." }),
          result.check.warnings.map((w) => h("p", { class: "warn", text: w.message })),
          h("p", {}, h("strong", { text: "Charges for one item: " }), result.charges.free ? "Free" : `${usd(result.charges.perItem)} per item${result.charges.perOrder ? ` + ${usd(result.charges.perOrder)} per order` : ""}`),
          h("ul", { class: "plain-list small" }, result.charges.lines.map((l) => h("li", { text: `${l.label}: ${usd(l.amount)} ${l.basis === "per_order" ? "once" : "each"}` }))),
          lv ? h("p", { class: "small" }, h("strong", { text: "Shopify price levels: " }), lv.levels?.length ? lv.levels.map((l) => l.label).join(", ") : "none (free)", lv.variantCount ? ` · ${lv.variantCount} variants for a 12-variant product (limit 2048)` : "") : null,
          (lv?.problems || []).map((p) => h("p", { class: "warn", text: p })), (lv?.warnings || []).map((p) => h("p", { class: "small muted", text: p })));
      }, 300);
    }

    const save = btn("Save template", async () => {
      try {
        const r = await api(`/personalization/templates/${t.id}`, { method: "PUT", body: JSON.stringify(collect()) });
        local.editing = r.template;
        toast(r.versionChanged ? `Saved as version ${r.template.version} (existing orders keep their version)` : "Saved");
        local.redraw();
      } catch (error) { toast(error.message, true); }
    }, "btn btn-primary");
    const archive = btn("Archive", async () => { if (!confirm("Archive this template? Products using it stop offering personalization.")) return; try { await api(`/personalization/templates/${t.id}`, { method: "DELETE" }); local.editing = null; local.redraw(); } catch (error) { toast(error.message, true); } }, "btn");
    fill(panel, h("div", { class: "stack" },
      h("div", { class: "row" }, btn("← All templates", () => { local.editing = null; local.redraw(); }, "btn btn-sm"), save, archive),
      h("div", { class: "split" },
        h("div", { class: "stack" },
          card("Template", h("div", { class: "form-grid" }, field("Name", name), field("Category", category), field("Status", status), field("Max quantity per personalization", maxQty)), field("Description (Studio only)", description), field("Intro shown to customers", intro), field("Artwork permission text", rights)),
          card("Decoration areas", areasBox),
          card("Fields", fieldsBox),
          card("Pricing", rulesBox, h("h4", { text: "Quantity tiers" }), tiersBox, field("Proofs", proof))),
        h("div", { class: "stack pz-template-preview" }, card("Live preview (sample values)", methodPick, preview, check)))));
    drawAreas(); drawFields(); drawRules(); drawTiers(); refresh();
  }

  // Product-level setup: edit a sample layer over a current finished mockup without touching base artwork.
  // The designer owns these settings; the same artwork renderer is used for customer previews and production.
  function typographyControls(initial,onChange,isMonogram=()=>true,previewOptions=()=>({}),applyFont=()=>{}) {
    const state={letterSpacing:initial?.letterSpacing||0,monogramStyle:PZ().premiumMonogramStyle?.(initial?.monogramStyle||"heirloom_tall")||(initial?.monogramStyle||"classic"),
      ornaments:{top:"none",bottom:"none",left:"none",right:"none",size:1,weight:1,...initial?.ornaments}};
    const value=()=>({...state,ornaments:{...state.ornaments}});
    const notify=()=>{onChange(value());renderStyleChoices();};
    const range=(label,min,max,step,val,apply,display)=>{
      const out=h("span",{class:"hint",text:display(val)});
      const el=h("input",{type:"range",min,max,step,value:val,"aria-label":label});
      el.addEventListener("input",()=>{const v=Number(el.value);out.textContent=display(v);apply(v);notify();});
      return field(label,h("div",{class:"stack"},el,out));
    };
    const groups=PZ().MONOGRAM_GROUPS||[["All styles",PZ().MONOGRAM_STYLES.map(([id])=>id)]];
    const stylesById=new Map(PZ().MONOGRAM_STYLES);
    const ordered=groups.flatMap(([label,ids])=>ids.map(id=>[id,stylesById.get(id)]));
    const retired=stylesById.has(state.monogramStyle)&&!ordered.some(([id])=>id===state.monogramStyle);
    const style=h("select",{"aria-label":"Monogram style"},
      retired?h("option",{value:state.monogramStyle,disabled:true,text:"Previously saved style (retired)"}):null,
      groups.map(([label,ids])=>h("optgroup",{label},ids.map(id=>h("option",{value:id,text:stylesById.get(id)})))));

    style.value=state.monogramStyle;
    const choices=ordered.map(([id,label])=>{
      const canvas=h("canvas",{width:160,height:104,"aria-hidden":"true"});
      const button=h("button",{type:"button",class:"pz-style-choice","aria-label":label,"aria-pressed":String(id===state.monogramStyle)},canvas,h("span",{text:label.split(" — ")[0]}));
      button.addEventListener("click",()=>chooseStyle(id));
      return {id,canvas,button};
    });
    const chooseStyle=id=>{
      if(!choices.some(c=>c.id===id))return;
      state.monogramStyle=id;style.value=id;
      const recommended=PZ().MONOGRAM_FONTS?.[id];if(recommended&&!PZ().usesFixedMonogramFont?.(id))applyFont(recommended);
      choices.forEach(c=>c.button.setAttribute("aria-pressed",String(c.id===id)));
      notify();
    };
    style.addEventListener("change",()=>chooseStyle(style.value));
    const category=select([["all","All styles"],...groups.map(([label])=>[label,label])],"all",{"aria-label":"Monogram collection"});
    const filterChoices=()=>{const group=groups.find(([label])=>label===category.value);choices.forEach(c=>{c.button.hidden=!!group&&!group[1].includes(c.id);});};
    category.addEventListener("change",filterChoices);
    const approvedHint=h("p",{class:"hint",text:""});
    const styleField=h("div",{class:"pz-style-picker stack"},field("Monogram collection",category),field("Monogram style",style),
      h("div",{class:"pz-style-grid"},choices.map(c=>c.button)),approvedHint,
      h("p",{class:"hint",text:"All previews use your exact sample initials. Signature presets have professionally matched letterforms; choose your own font for the custom layouts."}));
    let previewKey="",previewVersion=0;
    async function renderStyleChoices(){
      const p=previewOptions(),font=p.font||"Bodoni Moda",color=p.color||"#102941";
      const sample=String(p.sample||"").replace(/\s/g,"").slice(0,3).toUpperCase()||"JDA";
      const selectedApproved=state.monogramStyle.startsWith("cipher_");
      approvedHint.hidden=!selectedApproved&&sample==="JDA";
      approvedHint.textContent=sample==="JDA"
        ?"The five Bespoke Heirloom JDA designs use the original approved artwork; their built-in letter spacing is fixed."
        :"Bespoke Heirloom uses the approved JDA artwork for those exact initials. Other initials are adaptive versions — review the actual preview before offering them.";
      const key=JSON.stringify([font,color,sample,state.letterSpacing,state.monogramStyle]);
      if(key===previewKey)return;previewKey=key;const n=++previewVersion;
      const f={id:"sample",type:"monogram",area:"sample"};
      try {
        await Promise.all(choices.map(async c=>{
          const preset=c.id===state.monogramStyle?font:(PZ().MONOGRAM_FONTS?.[c.id]||font);
          const a={id:"sample",layout:"monogram",monogramStyle:c.id,widthIn:3,heightIn:2,letterSpacing:state.letterSpacing,defaults:{font:preset,color}};
          const art=await PZ().renderArea({fields:[f]},a,{sample},{},{pxPerInch:52});
          if(n!==previewVersion)return;
          const rgb=/^#[0-9a-f]{6}$/i.test(color)?[1,3,5].map(i=>parseInt(color.slice(i,i+2),16)):[16,41,65];
          if(c.canvas.style)c.canvas.style.background=(rgb[0]*.299+rgb[1]*.587+rgb[2]*.114)>155?"#283546":"#fff";
          const ctx=c.canvas.getContext("2d");ctx.clearRect(0,0,c.canvas.width,c.canvas.height);ctx.drawImage(art,2,0);
        }));
      } catch(error){if(n===previewVersion)previewKey="";}
    }
    const sides=["top","bottom","left","right"].map(side=>{
      const el=select(PZ().ORNAMENT_STYLES,state.ornaments[side]);
      el.addEventListener("change",()=>{state.ornaments[side]=el.value;notify();});
      return field(side[0].toUpperCase()+side.slice(1),el);
    });
    const spacing=range("Letter spacing",-.15,.4,.01,state.letterSpacing,v=>state.letterSpacing=v,v=>v===0?"Default":(v>0?"+":"")+Math.round(v*100)+"% of letter size");
    const size=range("Flourish size",.5,1.25,.05,state.ornaments.size,v=>state.ornaments.size=v,v=>Math.round(v*100)+"%");
    const weight=range("Flourish thickness",.5,2,.05,state.ornaments.weight,v=>state.ornaments.weight=v,v=>Math.round(v*100)+"%");
    const root=h("div",{class:"stack"},h("h3",{text:"Typography & flourishes"}),styleField,spacing,
      h("div",{class:"form-grid"},...sides,size,weight),
      h("p",{class:"hint",text:"Choose an ornament independently for each side. All ornaments use the selected personalization color."}));
    const sync=()=>{styleField.hidden=!isMonogram();if(!styleField.hidden)renderStyleChoices();};
    sync();return {root,value,sync};
  }

  async function openProductSetup(id, onSaved = null) {
    openDrawer("Product personalization", "Add personalization", h("p", { class: "loading", text: "Loading product…" }));
    const body = $("#drawer-body");
    const loading = body.firstChild;
    try {
      const [data, o] = await Promise.all([api(`/personalization/products/${id}`), overview(true)]);
      if (body.firstChild !== loading || $("#drawer").hidden) return;
      const p = data.product, previous = data.template;
      $("#drawer-title").textContent = p.name;
      const old = previous?.areas?.[0], oldField = previous?.fields?.[0];
      const fontOptions = o.fonts.filter(f => f===old?.defaults?.font || !/brush|yellowtail/i.test(f));
      const types = [["first_name", "Name"], ["monogram", "Monogram"], ["custom_text", "Custom text"], ["logo_upload", "Logo upload"], ["photo_upload", "Photo upload"]];
      const simple = previous?.fields?.length === 1 && previous?.areas?.length === 1 && types.some(([v]) => v === oldField?.type) && !oldField?.condition && !previous.pricing?.tiers?.length && (previous.pricing?.rules || []).length <= 1;
      const kind = select(types, simple ? oldField.type : "monogram");
      const placement = select((p.printAreas.length ? p.printAreas : [{ placement: "front", label: "Front" }]).map(a => [a.placement, a.label || a.placement]), old?.placement || p.printAreas[0]?.placement || "front");
      if (!placement.value) placement.selectedIndex = 0;
      const view = select([["front","Front"], ["back","Back"], ["left","Left"], ["right","Right"], ["wrap","Wrap"], ["detail","Detail"]], old?.view || (/back/i.test(placement.value) ? "back" : "front"));
      const font = fontSelect(fontOptions, fontOptions.includes(old?.defaults?.font) ? old.defaults.font : fontOptions.includes("Bodoni Moda") ? "Bodoni Moda" : fontOptions[0]);
      const color = input(old?.defaults?.color || "#102941", { type: "color" });
      const sample = input(kind.value === "monogram" ? "JDA" : "Avery", { maxlength: kind.value==="monogram"?3:40 });
      const file = h("input", { type: "file", accept: "image/png,image/jpeg,image/webp" });
      const firstRule = simple ? previous.pricing?.rules?.[0] : null;
      const fee = numberInput(firstRule?.amount ?? 0, { min: 0, max: 10000, step: "0.01" });
      const widthIn = numberInput(old?.widthIn || 3, { min: .25, max: 60, step: .001 });
      const heightIn = numberInput(old?.heightIn || 2, { min: .25, max: 60, step: .001 });
      const lockPrint = checkbox(true);
      let lastPrint={w:Number(widthIn.value),h:Number(heightIn.value)};
      const required = checkbox(simple ? oldField.required : true);
      const box = { ...(old?.box || { x: .3, y: .3, w: .4, h: .25 }) };
      const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
      const savedPhotoIndex=p.mockups.findIndex(m=>String(m.id)===String(old?.photoMockupId));
      const photo = select(p.mockups.map((m,i) => [String(i), m.view_name || `Mockup ${i+1}`]), String(Math.max(0,savedPhotoIndex)));
      const rectQuad=b=>[{x:b.x,y:b.y},{x:clamp(b.x+b.w,0,1),y:b.y},{x:clamp(b.x+b.w,0,1),y:clamp(b.y+b.h,0,1)},{x:b.x,y:clamp(b.y+b.h,0,1)}];
      box.w=clamp(box.w,.05,1);box.h=clamp(box.h,.05,1);box.x=clamp(box.x,0,1-box.w);box.y=clamp(box.y,0,1-box.h);
      const hasSavedQuad=(savedPhotoIndex>=0 || (!p.mockups.length && !old?.photoMockupId)) && PZ().validPhotoQuad(old?.photoQuad);
      let quad=hasSavedQuad ? old.photoQuad.map(p=>({...p})) : rectQuad(box);
      const lockPhoto=checkbox(true);
      let autoFitPending=!hasSavedQuad, artworkReady=false, manualPerspective=hasSavedQuad;
      const stage = h("div", { class: "pz-quick-stage", "aria-label": "Sample personalization placement preview" });
      const stageWrap=h("div",{class:"pz-preview-stage-wrap"},stage);
      const layer = h("canvas", { class: "pz-quick-layer pz-perspective-art", "aria-label": "Sample customization layer" });
      const corners=["Top left","Top right","Bottom right","Bottom left"];
      const handles=corners.map((name,i)=>h("button",{type:"button",class:"pz-perspective-handle","aria-label":`${name} perspective corner`,title:`Drag ${name.toLowerCase()} corner`,text:String(i+1)}));
      const outline=h("div",{class:"pz-perspective-outline","aria-hidden":"true"});
      const stageNote = h("p", { class: "hint" });
      const previewError = h("p",{class:"warn",role:"status",hidden:true});
      const status = h("p", { class: "hint", "aria-live": "polite" });
      let previewImage = null, seq = 0, busy = false, saved = false, current = data;
      let editVersion = 0;
      const slider = (key, label, min, max) => {
        const el = h("input", { type:"range", min, max, step:.01, value:box[key], "aria-label":label });
        el.addEventListener("input", () => { resizeQuad(key,Number(el.value)); geometryChanged(); });
        return el;
      };
      const sx = slider("x","Horizontal position",0,1), sy=slider("y","Vertical position",0,1), sw=slider("w","Layer width",.01,1), sh=slider("h","Layer height",.01,1);
      const upload = () => /_upload$/.test(kind.value);
      const sampleField = field("Sample text (preview only)", sample);
      const uploadField = field("Sample image (preview only; not uploaded)", file);
      const typography=typographyControls(old,()=>changed(),()=>kind.value==="monogram",()=>({font:font.value,color:color.value,sample:sample.value}),recommended=>{if(fontOptions.includes(recommended))font.value=recommended;});
      function template() {
        const fieldType = kind.value;
        const label = types.find(([v]) => v === fieldType)?.[1] || "Your text";
        return { name: `${p.name.slice(0,58)} — personalization`, category: "Product personalization",
          areas: [{ id: "personalization", label, placement:placement.value, view:view.value,
            layout: fieldType === "monogram" ? "monogram" : upload() ? "photo" : "stack",
            widthIn:Number(widthIn.value), heightIn:Number(heightIn.value), dpi:300, box:{...box}, photoQuad:quad.map(p=>({...p})), photoMockupId:p.mockups[Number(photo.value)]?.id ?? null, allowTransform:false,
            ...typography.value(), defaults:{font:font.value,color:color.value} }],
          fields:[{id:"customer_value", type:fieldType, label:fieldType === "monogram" ? "Initials (first, LAST, middle)" : label,
            required:required.checked, area:"personalization", maxLength:fieldType === "monogram" ? 3 : 40,
            allowed:upload() ? ["png","jpg"] : undefined, allowTransform:false}],
          pricing:{rules:[{id:"personalization",kind:upload() ? fieldType : "text", label:"Personalization",amount:Number(fee.value),basis:"per_item"}],tiers:[],proof:"optional"} };
      }
      function bounds() {
        const xs=quad.map(p=>p.x),ys=quad.map(p=>p.y);
        const x=Math.min(...xs),y=Math.min(...ys);
        return {x,y,w:Math.max(...xs)-x,h:Math.max(...ys)-y};
      }
      function resizeQuad(key,value) {
        const candidate=PZ().resizePhotoQuad(quad,key,value,lockPhoto.checked);
        if(candidate)quad=candidate;
      }
      function fitWhenReady() {
        if(!autoFitPending||!artworkReady)return false;
        const image=stage.querySelector("img");
        if(image&&(!image.complete||!image.naturalWidth))return false;
        const r=stage.getBoundingClientRect();
        const next=PZ().fitPhotoQuad(quad,r.width,r.height,layer.width,layer.height);
        if(!next)return false;
        quad=next;autoFitPending=false;manualPerspective=false;
        status.textContent="Artwork fitted with its original proportions.";
        saved=false;editVersion++;if(!busy)save.disabled=false;enable.disabled=true;
        return true;
      }
      function resetToArtwork() {
        autoFitPending=true;manualPerspective=false;
        if(fitWhenReady()) { position();status.textContent="Perspective reset to the artwork's original proportions."; }
        else status.textContent="Waiting for the artwork and photo to load before resetting.";
      }
      function sizePreviewStage(){
        const img=stage.querySelector("img");
        const available=stageWrap.clientWidth;
        if(!available)return;
        if(!img||!img.naturalWidth||!img.naturalHeight){stage.style.width="100%";return;}
        const panel=stageWrap.closest(".pz-quick-preview");
        const chrome=panel?Math.max(0,panel.offsetHeight-stageWrap.offsetHeight):220;
        const cap=window.matchMedia("(max-width:700px)").matches?440:Math.max(120,(body.clientHeight||window.innerHeight-100)-chrome-22);
        const width=Math.min(available,cap*img.naturalWidth/img.naturalHeight);
        const next=`${Math.floor(width)}px`;
        if(stage.style.width!==next)stage.style.width=next;
      }
      function position() {
        sizePreviewStage();
        fitWhenReady();
        Object.assign(box,bounds());
        [sx.value,sy.value,sw.value,sh.value]=[box.x,box.y,box.w,box.h];
        const r=stage.getBoundingClientRect(), matrix=PZ().perspectiveMatrix(quad,r.width,r.height,layer.width,layer.height);
        if(matrix)Object.assign(layer.style,{width:`${layer.width}px`,height:`${layer.height}px`,transform:`matrix3d(${matrix.join(",")})`});
        handles.forEach((el,i)=>Object.assign(el.style,{left:`${100*quad[i].x}%`,top:`${100*quad[i].y}%`}));
        outline.style.clipPath=`polygon(${quad.map(p=>`${100*p.x}% ${100*p.y}%`).join(",")})`;
      }
      function geometryChanged() { autoFitPending=false;manualPerspective=true;saved=false;editVersion++;if(!busy)save.disabled=false;enable.disabled=true;position(); }
      async function refresh() {
        artworkReady=false;
        position(); sampleField.hidden=upload(); uploadField.hidden=!upload();
        font.disabled=upload()||(kind.value==="monogram"&&!!PZ().usesFixedMonogramFont?.(typography.value().monogramStyle)); color.disabled=false; typography.sync();
        const n=++seq, t=template(), a=t.areas[0];
        try {
          const value=upload() ? (previewImage ? "sample" : "") : (kind.value==="monogram" ? sample.value.replace(/\s/g,"").slice(0,3).toUpperCase() : sample.value);
          const art = await PZ().renderArea(t,a,{customer_value:value},previewImage ? {customer_value:previewImage}: {},{pxPerInch:Math.min(100,600/Math.max(a.widthIn||1,a.heightIn||1)),guides:false});
          if (n!==seq) return;
          layer.width=art.width; layer.height=art.height; layer.getContext("2d").drawImage(art,0,0);artworkReady=true;position();previewError.hidden=true;
        } catch (e) { if(n===seq){previewError.hidden=false;previewError.textContent="Preview could not update: "+e.message;status.textContent=e.message;artworkReady=layer.width>0&&layer.height>0;} }
      }
      function changed() { saved=false; editVersion++; if(!busy)save.disabled=false; enable.disabled=true; refresh(); }
      function setPhoto() {
        const m=p.mockups[Number(photo.value)];
        const img=m ? S.img(m.url,m.view_name || "Finished product") : null;
        const missing = () => h("div",{class:"pz-quick-placeholder",text:"No finished mockup available"});
        fill(stage,img?.tagName==="IMG" ? img : missing(),outline,layer,...handles);
        if(img?.tagName==="IMG")img.addEventListener("load",position,{once:true});
        if(img?.tagName==="IMG") img.addEventListener("error",()=>{if(stage.contains(img)){img.replaceWith(missing());stageNote.textContent="Mockup could not load. This shows the sample layer only.";}});
        stageNote.textContent=m ? "Drag the artwork or its four corners to align it with the photo. Print artwork stays unwarped." : "Sample layer only — return to the Customizer and generate finished mockups to see it over the patterned product.";
        position();
      }
      let drag=null;
      function startDrag(e,index=null) {
        if(busy || e.button!==0)return;
        e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);
        const r=stage.getBoundingClientRect();if(!r.width||!r.height)return;
        drag={index,x:e.clientX,y:e.clientY,w:r.width,h:r.height,quad:quad.map(p=>({...p})),bounds:bounds()};
      }
      function dragMove(e) {
        if(!drag)return;
        let dx=(e.clientX-drag.x)/drag.w,dy=(e.clientY-drag.y)/drag.h;
        let candidate;
        if(drag.index===null) {
          const b=drag.bounds;dx=clamp(dx,-b.x,1-b.x-b.w);dy=clamp(dy,-b.y,1-b.y-b.h);
          candidate=drag.quad.map(p=>({x:clamp(p.x+dx,0,1),y:clamp(p.y+dy,0,1)}));
        }else candidate=drag.quad.map((p,i)=>i===drag.index?{x:clamp(p.x+dx,0,1),y:clamp(p.y+dy,0,1)}:p);
        if(PZ().validPhotoQuad(candidate)){quad=candidate;geometryChanged();}
      }
      [layer,...handles].forEach((el,i)=>{
        el.addEventListener("pointerdown",e=>startDrag(e,i===0?null:i-1));
        el.addEventListener("pointermove",dragMove);
        ["pointerup","pointercancel","lostpointercapture"].forEach(event=>el.addEventListener(event,()=>{drag=null;}));
      });
      handles.forEach((el,i)=>el.addEventListener("keydown",e=>{
        if(busy||!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key))return;
        e.preventDefault();const step=e.shiftKey?.05:.01;
        const q=quad.map(p=>({...p})),p=q[i];
        p.x=clamp(p.x+(e.key==="ArrowRight"?step:e.key==="ArrowLeft"?-step:0),0,1);
        p.y=clamp(p.y+(e.key==="ArrowDown"?step:e.key==="ArrowUp"?-step:0),0,1);
        if(PZ().validPhotoQuad(q)){quad=q;geometryChanged();}
      }));
      const guides=checkbox(true);guides.addEventListener("change",()=>{stage.classList.toggle("pz-guides-hidden",!guides.checked);});
      const resetPerspective=btn("Reset perspective",resetToArtwork,"btn btn-sm");
      const rotate=(degrees)=>{
        const r=stage.getBoundingClientRect(),b=bounds(),cx=b.x+b.w/2,cy=b.y+b.h/2,angle=degrees*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
        if(!r.width||!r.height)return;
        const q=quad.map(p=>{const x=(p.x-cx)*r.width,y=(p.y-cy)*r.height;return{x:cx+(x*c-y*s)/r.width,y:cy+(x*s+y*c)/r.height};});
        if(PZ().validPhotoQuad(q)){quad=q;geometryChanged();}else status.textContent="Move or shrink the layer before rotating further.";
      };
      // Respond to image loading, drawer resizing and the mobile layout.
      const onResize=()=>{if(stage.isConnected)position();else {ro.disconnect();window.removeEventListener("resize",onResize);}};
      const ro=new ResizeObserver(onResize);ro.observe(stage);ro.observe(stageWrap);window.addEventListener("resize",onResize);
      kind.addEventListener("change",()=>{sample.value=kind.value==="monogram"?"JDA":"Avery";sample.maxLength=kind.value==="monogram"?3:40;changed();});
      placement.addEventListener("change",()=>{const match=["back","left","right","wrap","front"].find(v=>placement.value.toLowerCase().includes(v));if(match)view.value=match;changed();});
      for(const el of [view,font,color,fee,required])el.addEventListener("input",changed);
      function updatePrint(key,el) {
        const value=Number(el.value);
        if(!el.value||!Number.isFinite(value)||value<.25||value>60){saved=false;editVersion++;if(!busy)save.disabled=false;enable.disabled=true;return;}
        const size=PZ().linkedPrintSize(lastPrint.w,lastPrint.h,key,value,lockPrint.checked);
        if(!size)return;
        if(key!=="w"||Math.abs(size.w-value)>.0005)widthIn.value=String(size.w);
        if(key!=="h"||Math.abs(size.h-value)>.0005)heightIn.value=String(size.h);
        lastPrint=size;
        if(!manualPerspective)autoFitPending=true;
        changed();
      }
      widthIn.addEventListener("input",()=>updatePrint("w",widthIn));
      heightIn.addEventListener("input",()=>updatePrint("h",heightIn));
      sample.addEventListener("input",refresh);
      photo.addEventListener("change",()=>{autoFitPending=true;manualPerspective=false;setPhoto();saved=false;editVersion++;if(!busy)save.disabled=false;enable.disabled=true;status.textContent="New mockup angle selected. The artwork fits automatically; align its corners if needed.";});
      file.addEventListener("change",()=>{const picked=file.files?.[0];previewImage=null;if(!picked){refresh();return;}if(picked.size>10*1024*1024){status.textContent="Choose a sample image under 10 MB.";refresh();return;}const url=URL.createObjectURL(picked);const img=new Image();img.onload=()=>{URL.revokeObjectURL(url);if(file.files?.[0]===picked){previewImage=img;if(!manualPerspective)autoFitPending=true;refresh();}};img.onerror=()=>{URL.revokeObjectURL(url);status.textContent="Could not read the sample image.";};img.src=url;});
      const availability=h("p",{class:current.capability.status==="supported"?"ok-note":"note",text:current.capability.status==="supported"?"Production route supported. Review the layout and price before enabling.":"Supplier handoff is not verified. You can save and preview, but customers cannot order this personalization yet."});
      const save=btn("Save personalization setup",async()=>{
        if(busy)return;
        if(!Number.isFinite(Number(fee.value))||Number(fee.value)<0||Number(fee.value)>10000||[widthIn,heightIn].some(e=>!e.value||Number(e.value)<.25||Number(e.value)>60)){status.textContent="Enter valid dimensions and a fee from $0 to $10,000.";return;}
        if(previous&&!saved&&!confirm("Save a new product-specific setup? The previous template is preserved, and this product's customer personalization will remain off until you enable it."))return;
        busy=true;save.disabled=true;enable.disabled=true;status.textContent="Saving product-specific setup…";
        const revision=editVersion;
        try {
          const payload=template();
          const {template:t}=await api("/personalization/templates",{method:"POST",body:JSON.stringify(payload)});
          await api(`/personalization/templates/${t.id}`,{method:"PUT",body:JSON.stringify({status:"ready"})});
          await api(`/personalization/products/${id}`,{method:"PUT",body:JSON.stringify({templateId:t.id,overrides:{},enabled:false})});
          current=await api(`/personalization/products/${id}`);
          saved=revision===editVersion;
          status.textContent=saved?"Saved. Pattern unchanged; customer personalization is off.":"Saved an earlier version. Save again to apply your latest edits.";
          toast("Personalization setup saved"); onSaved?.();
        }catch(e){status.textContent=e.message;}
        finally{busy=false;save.disabled=saved;enable.disabled=!saved||current.capability.status!=="supported"||!current.plan?.ok;}
      },"btn btn-primary");
      const enable=btn("Enable for customers",async()=>{
        if(!saved||busy||current.capability.status!=="supported"||!current.plan?.ok)return;
        if(!confirm("Enable this product's personalization? If storefront personalization is on, customers may see it. Verify production placement and update the Shopify draft for any paid options first."))return;
        busy=true;enable.disabled=true;save.disabled=true;
        try{const r=await api(`/personalization/products/${id}`,{method:"PUT",body:JSON.stringify({enabled:true})});status.textContent=r.note||"Enabled for this product.";toast("Personalization enabled");onSaved?.();}
        catch(e){status.textContent=e.message;enable.disabled=false;}
        finally{busy=false;save.disabled=saved;}
      },"btn btn-navy");
      enable.disabled=true;
      fill(body, h("div",{class:"stack"},
        availability, previous && !simple ? h("p",{class:"note",text:"This product already uses an advanced template. Saving here creates a new simple setup; the old template is retained. Use Templates for multi-area or multi-field editing."}):null,
        h("div",{class:"pz-quick-grid"},
          h("section",{class:"stack pz-quick-preview"},h("h3",{text:"Finished product preview"}),p.mockups.length?field("Mockup angle",photo):null,
            stageWrap,previewError,stageNote,
            h("label",{class:"check-row"},guides," Show placement guides"),
            !p.mockups.length ? btn("Open Customizer to generate mockups",()=>{closeDrawer();S.state.customizeCustomizedId=id;S.showView("customize");},"btn") : null),
          h("section",{class:"stack pz-quick-controls"},field("Customer customization",kind),sampleField,uploadField,
            h("div",{class:"form-grid"},field("Print area",placement),field("Product view",view),field(`Font (${fontOptions.length} choices)`,font),field("Color",color),field("Print width (in)",widthIn),field("Print height (in)",heightIn),field("Fee per item ($)",fee)),
            typography.root,
            h("h3",{text:"Placement & perspective"}),
            h("div",{class:"form-grid"},field("Horizontal",sx),field("Vertical",sy),field("Width on photo",sw),field("Height on photo",sh)),
            h("label",{class:"check-row"},lockPhoto," Keep photo aspect ratio"),
            h("div",{class:"actions"},btn("Rotate −5°",()=>rotate(-5),"btn btn-sm"),btn("Rotate +5°",()=>rotate(5),"btn btn-sm"),resetPerspective),
            h("p",{class:"hint",text:"Drag the artwork or its corners on the preview to adjust placement. Arrow keys move a focused corner."}),
            h("label",{class:"check-row"},lockPrint," Keep print width and height proportional"),
            h("label",{class:"check-row"},required," Customer must provide personalization"),
            h("p",{class:"hint",text:"The original pattern and print files are not modified. Personalized production files must be combined with the base art and checked before fulfillment."}),
            h("div",{class:"actions"},save,enable),status))));
      setPhoto();refresh();
    } catch(error) { if(body.firstChild===loading)fill(body,h("p",{class:"warn",text:error.message})); }
  }

  // ============================== products ==============================
  async function drawProducts(panel) {
    const [{ products }, { assignments }, { templates }] = await Promise.all([api("/personalization/products"), api("/personalization/assignments"), api("/personalization/templates")]);
    const ready = templates.filter((t) => t.status !== "archived");
    const tplOptions = [["", "Automatic (assignment / Product Library)"], ...ready.map((t) => [t.id, `${t.name}${t.status === "ready" ? "" : " (draft)"}`])];
    const search = input("", { type:"search", placeholder:"Search products…", "aria-label":"Search products" });
    const cards = h("div", {class:"pz-product-list"});
    const drawCards = () => {
      const q=search.value.trim().toLowerCase();
      const visible=products.filter(p=>[p.name,p.code,p.supplier].some(v=>String(v||"").toLowerCase().includes(q)));
      fill(cards,...visible.map(p=>{
        const tpl=select(tplOptions,p.source==="product setting"?p.template?.id||"":"");
        tpl.addEventListener("change",async()=>{try{await api(`/personalization/products/${p.id}`,{method:"PUT",body:JSON.stringify({templateId:tpl.value||null})});local.redraw();}catch(e){toast(e.message,true);}});
        const cap=p.capability, plan=p.plan;
        const on=checkbox(p.enabled);
        on.disabled=!p.enabled&&(cap?.status!=="supported"||p.template?.status!=="ready"||!plan?.ok);
        on.addEventListener("change",async()=>{try{const r=await api(`/personalization/products/${p.id}`,{method:"PUT",body:JSON.stringify({enabled:on.checked})});if(r.note)toast(r.note);local.redraw();}catch(e){on.checked=!on.checked;toast(e.message,true);}});
        return h("article",{class:"panel-card pz-product-card"},
          h("div",{class:"stack"},h("strong",{text:p.name}),h("p",{class:"small muted",text:[p.code,p.supplier,p.methodLabel].filter(Boolean).join(" · ")}),
            chip(cap?.status==="supported"?cap.label:"Supplier verification required",cap?.status==="supported"?"ok":"off"),
            cap?.status!=="supported"?h("p",{class:"hint",text:"Preview and save now; customer orders stay off until verified."}):null),
          h("div",{class:"stack"},field("Template",tpl),h("p",{class:"small muted",text:p.template?`Using: ${p.template.name}`:"No template"})),
          h("div",{class:"stack"},h("p",{class:"small muted",text:plan?(plan.paid?`${plan.levels.length} price levels · ${plan.variantCount} variants`:"Free personalization"):"Not configured"}),
            ...(plan?.problems||[]).map(x=>h("p",{class:"small warn",text:x})),p.needsShopifyUpdate?h("p",{class:"small warn",text:"Update the Shopify draft."}):null,
            h("label",{class:"check-row"},on," Enabled for customers"),
            btn(p.template?"Edit personalization":"Add personalization",()=>openProductSetup(p.id,()=>local.redraw()),"btn btn-primary btn-sm"),
            btn("Prices",()=>overridesDrawer(p),"btn btn-sm")));
      }), visible.length?null:h("p",{class:"empty",text:"No matching products."}));
    };
    search.addEventListener("input",drawCards);drawCards();
    const scope = select([["category", "Category"], ["collection", "Collection ID"], ["product", "Product ID"]], "category");
    const target = input("", { placeholder: "e.g. tumblers" });
    const tplPick = select(ready.map((t) => [t.id, t.name]), ready[0]?.id || "");
    const assign = btn("Assign", async () => { try { await api("/personalization/assignments", { method: "POST", body: JSON.stringify({ templateId: tplPick.value, scope: scope.value, target: target.value }) }); local.redraw(); } catch (error) { toast(error.message, true); } }, "btn btn-sm btn-primary");
    fill(panel, h("div", { class: "stack" },
      h("p", { class: "hint", text: "A product uses its own template, else a product / collection / category assignment, else the personalization fields from the Product Library. Enabling needs a “ready” template, a decoration method that can produce it, and price levels within Shopify's limits (3 options, 2048 variants). Personalization price levels are made to order and never add inventory." }),
      card("Assignments",
        assignments.length ? h("ul", { class: "plain-list" }, assignments.map((a) => h("li", {}, `${a.scope}: ${a.product_name || a.collection_name || a.target} → ${a.template_name} `, btn("Remove", async () => { await api(`/personalization/assignments/${a.id}`, { method: "DELETE" }); local.redraw(); }, "btn btn-sm")))) : h("p", { class: "muted", text: "None yet." }),
        h("div", { class: "row" }, scope, target, tplPick, assign)),
      search,cards));
  }
  function overridesDrawer(p) {
    const tpl = local.templates.find((t) => t.id === p.template?.id);
    const rules = tpl?.pricing.rules || [];
    const inputs = rules.map((r) => [r, numberInput(p.overrides[r.id] ?? "", { min: 0, placeholder: String(r.amount) })]);
    openDrawer("Personalization prices", p.name,
      h("p", { class: "hint", text: "Leave blank to use the template's price. Different products (and decoration methods) can charge differently." }),
      rules.length ? inputs.map(([r, el]) => field(`${r.label} (${r.basis === "per_order" ? "per order" : "per item"})`, el)) : h("p", { class: "muted", text: "Open the Templates tab once, then try again — or this template has no charges." }),
      btn("Save prices", async () => {
        try {
          const overrides = Object.fromEntries(inputs.map(([r, el]) => [r.id, el.value === "" ? null : Number(el.value)]));
          const r = await api(`/personalization/products/${p.id}`, { method: "PUT", body: JSON.stringify({ overrides }) });
          toast(r.note || "Saved"); closeDrawer(); local.redraw();
        } catch (error) { toast(error.message, true); }
      }, "btn btn-primary"));
  }

  // ============================== orders ==============================
  async function drawOrders(panel) {
    const o = local.overview;
    const f = local.itemsFilter;
    const status = select([["", "Active orders"], ["all", "Everything (incl. not ordered)"], ...Object.entries(o.statuses)], f.status);
    const search = input(f.q, { placeholder: "Search reference, order, name or text", type: "search" });
    const go = () => { f.status = status.value; f.q = search.value; local.redraw(); };
    status.addEventListener("change", go);
    search.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    const qs = new URLSearchParams();
    if (f.status === "all") qs.set("include", "all"); else if (f.status) qs.set("status", f.status);
    if (f.q) qs.set("q", f.q);
    if (local.bulkFilter) qs.set("bulk", local.bulkFilter);
    const { items } = await api(`/personalization/items?${qs}`);
    fill(panel, h("div", { class: "stack" },
      h("div", { class: "row" }, status, search, btn("Search", go, "btn btn-sm"), local.bulkFilter ? btn("Clear team order filter", () => { local.bulkFilter = null; local.redraw(); }, "btn btn-sm") : null),
      items.length ? h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
        h("thead", {}, h("tr", {}, ["Reference", "Order", "Product", "Personalization", "Qty", "Status", "Files", ""].map((x) => h("th", { text: x })))),
        h("tbody", {}, items.map((i) => h("tr", {},
          h("td", { text: i.ref }), h("td", { text: i.order_name || "—" }), h("td", { text: i.product_name || "—" }),
          h("td", {}, i.summary || "", i.hold_reason ? h("div", { class: "small warn", text: i.hold_reason }) : null),
          h("td", { text: String(i.quantity) }), h("td", {}, chip(o.statuses[i.status] || i.status, STATUS_CLASS[i.status] || "")),
          h("td", { text: `${i.uploads} upload${i.uploads === 1 ? "" : "s"} · ${i.production_files} production` }),
          h("td", {}, btn("Open", () => openItem(i.id), "btn btn-sm")))))))
        : h("p", { class: "empty", text: "No personalized orders match." })));
  }

  async function fetchDecrypted(fileId) {
    const k = await api(`/personalization/files/${fileId}/key`);
    const res = await fetch(k.url, { credentials: "same-origin", cache: "no-store" });
    if (!res.ok) throw new Error("Couldn't read the file.");
    const plain = await PZ().decrypt(new Uint8Array(await res.arrayBuffer()), k.key, k.iv);
    return { blob: new Blob([plain], { type: k.contentType }), name: k.fileName || "file", contentType: k.contentType };
  }
  async function imageFor(fileId) {
    const { blob, contentType } = await fetchDecrypted(fileId);
    if (contentType === "application/pdf") return null;
    const url = URL.createObjectURL(blob);
    return new Promise((resolve) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = () => resolve(null); img.src = url; });
  }

  async function openItem(id, flash = null) {
    const d = await api(`/personalization/items/${id}`);
    const p = d.item;
    const t = d.template;
    const o = local.overview;
    const values = p.values || {};
    const fileRow = (f) => {
      const out = h("div", { class: "small" });
      const view = btn("View / download", async () => {
        try {
          const file = await fetchDecrypted(f.id);
          const url = URL.createObjectURL(file.blob);
          fill(out, /^image\/(png|jpeg|svg\+xml)$/.test(file.contentType) ? h("img", { src: url, alt: f.file_name || f.role, style: "max-width:100%;background:#eee" }) : null,
            h("a", { href: url, download: file.name, class: "btn btn-sm", text: `Download ${file.name}` }));
        } catch (error) { toast(error.message, true); }
      }, "btn btn-sm");
      const warnings = f.role === "original" ? [...(f.checks?.errors || []), ...(f.checks?.warnings || [])] : [];
      const usePdf = f.role === "original" && f.content_type === "application/pdf" && !f.deleted_at && !f.meta?.productionApproved
        ? btn("Use as production file", async () => {
          try { await api(`/personalization/items/${p.id}/files/${f.id}/production`, { method: "POST", body: "{}" }); toast("PDF approved as the production file"); openItem(p.id); }
          catch (error) { fill(out, h("p", { class: "warn", text: error.message })); }
        }, "btn btn-sm") : null;
      const pdfState = f.meta?.productionApproved ? chip("print-ready: production file", "ok") : f.meta?.production && !f.meta.production.suitable ? chip("not print-ready", "off") : null;
      return h("li", {}, chip(f.role, f.role === "production" ? "ok" : ""), pdfState, usePdf, ` ${f.file_name || ""} · ${f.content_type} · ${Math.round(f.bytes / 1024)} KB${f.width ? ` · ${f.width}×${f.height}` : ""}${f.meta?.area ? ` · ${f.meta.area}` : ""}${f.meta?.dpi ? ` · ${f.meta.dpi} DPI` : ""} `, f.deleted_at ? chip("deleted (retention)", "off") : view, warnings.map((w) => h("div", { class: "warn", text: w })), out);
    };
    const note = input("", { placeholder: "Note (optional)" });
    const nextButtons = d.next.map((s) => btn(o.statuses[s] || s, async () => {
      try { await api(`/personalization/items/${p.id}/status`, { method: "POST", body: JSON.stringify({ status: s, note: note.value }) }); toast("Updated"); openItem(p.id); local.redraw(); } catch (error) { toast(error.message, true); }
    }, s === "held" || s === "cancelled" ? "btn btn-sm" : "btn btn-sm btn-primary"));
    const prodOut = h("div", { class: "small" });
    const proofOut = h("div", { class: "small" });
    const prodBtn = btn("Generate production files", () => generateProduction(p, t, prodOut, prodBtn), "btn btn-primary");
    const proofNote = input("", { placeholder: "Message for the customer (optional)" });
    const proofBtn = btn("Create proof link", () => createProof(p, t, proofNote.value, proofOut, proofBtn), "btn");
    openDrawer(`Personalization ${p.ref}`, d.product?.name || "Personalized item",
      flash ? h("p", { class: "ok-note", text: flash }) : null,
      h("p", {}, chip(o.statuses[p.status] || p.status, STATUS_CLASS[p.status] || ""), p.order_name ? ` Order ${p.order_name}` : " Not ordered yet", p.hold_reason ? h("div", { class: "warn", text: `Held: ${p.hold_reason}` }) : null),
      h("ul", { class: "plain-list" },
        h("li", { text: `Personalization: ${p.summary || "—"}` }),
        h("li", { text: `Color / size: ${[p.color, p.size].filter(Boolean).join(" / ") || "—"} · Qty ${p.quantity}` }),
        h("li", { text: `Decoration: ${o.decorations[p.decoration] || p.decoration || "—"} · Template ${t?.name || "—"} v${p.template_version}` }),
        h("li", { text: `Price level: ${p.level?.label || p.level?.code || "Standard"} · personalization ${usd(p.pricing?.perItem)} per item${p.pricing?.perOrder ? ` + ${usd(p.pricing.perOrder)} once` : ""}` }),
        h("li", { text: `Fulfillment: ${String(p.fulfillment?.route || "in_house").replace(/_/g, " ")}${p.fulfillment?.capability === "unverified" ? " (supplier unverified — manual)" : ""}` }),
        h("li", { text: `Proof: ${p.proof_required ? "required" : "not required"} · Artwork permission confirmed: ${p.rights_confirmed ? "yes" : "n/a"}` })),
      t ? h("details", { open: true }, h("summary", { text: "Values" }), h("ul", { class: "plain-list" }, t.fields.filter((f) => values[f.id] !== undefined && values[f.id] !== "").map((f) => h("li", { text: `${f.label}: ${PZ().kindOf(f) === "upload" ? "uploaded file" : values[f.id]}` })))) : null,
      p.status === "held" ? h("p", { class: "warn", text: p.fulfillment?.placeholder
        ? "Blocked: this order line has no valid personalization, so nothing can be produced. Resolve it with the customer (a corrected personalization or a refund in Shopify), then close this hold."
        : "Blocked from production: proofs, production files and production are locked until you release the hold with a note explaining the fix." }) : null,
      h("h4", { text: "Status" }), h("div", { class: "row" }, note), h("div", { class: "row" }, nextButtons.length ? nextButtons : h("span", { class: "muted", text: "No further steps." })),
      h("h4", { text: "Files" }), d.files.length ? h("ul", { class: "plain-list" }, d.files.map(fileRow)) : h("p", { class: "muted", text: "No files." }),
      h("h4", { text: "Production files" }),
      h("p", { class: "small muted", text: "Made in this browser at each area's real size and DPI: PNG (transparent, DPI tagged) + PDF for every area, and SVG for text-only areas. They're encrypted before upload and are separate from customer previews." }),
      prodBtn, prodOut,
      h("h4", { text: "Proof" }),
      d.proofs.length ? h("ul", { class: "plain-list" }, d.proofs.map((x) => h("li", { text: `v${x.version}: ${x.status}${x.response ? ` — “${x.response}”` : ""} · ${when(x.created_at)}` }))) : null,
      h("p", { class: "small muted", text: "Creates a private link (valid 30 days) and a message in Messages. Nothing is emailed: copy the link to the customer yourself." }),
      proofNote, proofBtn, proofOut,
      h("h4", { text: "History" }), h("ul", { class: "plain-list small" }, d.events.map((e) => h("li", { text: `${when(e.created_at)} · ${o.statuses[e.status] || e.status}${e.note ? ` — ${e.note}` : ""} (${e.actor})` }))));
  }

  async function loadUploads(p, t) {
    const images = {};
    for (const f of t.fields) {
      if (PZ().kindOf(f) !== "upload" || !p.values?.[f.id]) continue;
      images[f.id] = await imageFor(p.values[f.id]);
    }
    return images;
  }
  async function uploadStudioFile(p, blob, body) {
    const storage = (await PZ().status()).storage === "blob" ? "blob" : "local";
    return PZ().secureUpload(blob, { base: BASE, storage, prefix: "studio", finalize: `${BASE}/items/${p.id}/files`, body });
  }
  async function generateProduction(p, t, out, button) {
    if (!t) { toast("This order's template is missing.", true); return; }
    button.disabled = true;
    fill(out, h("p", { text: "Rendering at full size…" }));
    try {
      const images = await loadUploads(p, t);
      const pdfOnly = t.fields.filter((f) => PZ().kindOf(f) === "upload" && p.values?.[f.id] && images[f.id] === null);
      const made = [];
      for (const area of t.areas) {
        const { texts, pictures } = PZ().areaContent(t, area, p.values, images);
        if (!texts.length && !pictures.length) continue;
        const canvas = await PZ().renderArea(t, area, p.values, images, { pxPerInch: area.dpi, layout: p.layout?.[area.id] || null });
        const base = `${p.ref}-${area.id}`;
        const meta = { area: area.id, dpi: area.dpi, widthIn: area.widthIn, heightIn: area.heightIn };
        const png = await PZ().pngWithDpi(canvas, area.dpi);
        await uploadStudioFile(p, png, { role: "production", fileName: `${base}.png`, kind: "png", ...meta });
        made.push(`${base}.png`);
        const pdf = await PZ().pdfFromCanvas(canvas, area.widthIn, area.heightIn, { title: `${p.ref} ${area.label}` });
        await uploadStudioFile(p, pdf, { role: "production", fileName: `${base}.pdf`, kind: "pdf", ...meta });
        made.push(`${base}.pdf`);
        const svgBlob = PZ().svgForArea(t, area, p.values);
        if (svgBlob) { await uploadStudioFile(p, svgBlob, { role: "production", fileName: `${base}.svg`, kind: "svg", ...meta }); made.push(`${base}.svg`); }
      }
      toast("Production files saved");
      const pdfNote = pdfOnly.length ? ` PDF uploads (${pdfOnly.map((f) => f.label).join(", ")}) can't be drawn in the browser: use the customer's original PDF as the production file for that artwork.` : "";
      await openItem(p.id, `Saved ${made.length} production files: ${made.join(", ")}.${pdfNote}`);
    } catch (error) { fill(out, h("p", { class: "warn", text: error.message })); }
    finally { button.disabled = false; }
  }
  async function createProof(p, t, message, out, button) {
    button.disabled = true;
    try {
      // The proof image: the customer's own preview if there is one, else the rendered areas side by side.
      let fileId = null;
      if (t) {
        const images = await loadUploads(p, t);
        const canvases = [];
        for (const area of t.areas) {
          const { texts, pictures } = PZ().areaContent(t, area, p.values, images);
          if (texts.length || pictures.length) canvases.push([area, await PZ().renderArea(t, area, p.values, images, { pxPerInch: Math.min(150, 1400 / Math.max(area.widthIn, area.heightIn)), layout: p.layout?.[area.id] || null, guides: true })]);
        }
        if (canvases.length) {
          const pad = 40;
          const W = canvases.reduce((n, [, c]) => n + c.width + pad, pad);
          const H = Math.max(...canvases.map(([, c]) => c.height)) + pad * 2 + 30;
          const sheet = document.createElement("canvas");
          sheet.width = W; sheet.height = H;
          const g = sheet.getContext("2d");
          g.fillStyle = "#FBF8F3"; g.fillRect(0, 0, W, H);
          let x = pad;
          for (const [area, c] of canvases) {
            g.fillStyle = "#fff"; g.fillRect(x, pad, c.width, c.height); g.drawImage(c, x, pad);
            g.fillStyle = "#1B3F66"; g.font = "600 18px Raleway, sans-serif"; g.fillText(`${area.label} — ${area.widthIn}×${area.heightIn} in`, x, pad + c.height + 24);
            x += c.width + pad;
          }
          const jpg = await PZ().canvasBlob(sheet, "image/jpeg", 0.9);
          const { file } = await uploadStudioFile(p, jpg, { role: "proof", fileName: `${p.ref}-proof.jpg` });
          fileId = file.id;
        }
      }
      const r = await api(`/personalization/items/${p.id}/proof`, { method: "POST", body: JSON.stringify({ fileId, note: message }) });
      const link = input(r.link, { readonly: true });
      fill(out, h("p", { class: "ok-note", text: `Proof v${r.version} ready. Copy this private link to the customer:` }), link, btn("Copy link", () => navigator.clipboard?.writeText(r.link).then(() => toast("Copied")), "btn btn-sm"));
      local.redraw();
    } catch (error) { fill(out, h("p", { class: "warn", text: error.message })); }
    finally { button.disabled = false; }
  }

  // ============================== quotes ==============================
  async function drawQuotes(panel) {
    const o = local.overview;
    const { quotes } = await api("/personalization/quotes");
    fill(panel, h("div", { class: "stack" },
      h("p", { class: "hint", text: `Quote requests from the /quote page (${o.settings.quotes ? "on for customers" : "off for customers; you can test it while signed in"}). Draft orders are created only when you confirm, and Shopify never emails the customer until you send the invoice yourself.` }),
      quotes.length ? h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
        h("thead", {}, h("tr", {}, ["Reference", "Type", "Contact", "Quantity", "Status", "Draft order", ""].map((x) => h("th", { text: x })))),
        h("tbody", {}, quotes.map((q) => h("tr", {}, h("td", { text: q.ref }), h("td", { text: o.quoteKinds[q.kind] || q.kind }), h("td", { text: `${q.contact.name}${q.contact.organization ? ` · ${q.contact.organization}` : ""}` }),
          h("td", { text: String(q.details.quantity || "") }), h("td", {}, chip(q.status)), h("td", { text: q.draft_order_name || "—" }), h("td", {}, btn("Open", () => openQuote(q.id), "btn btn-sm")))))))
        : h("p", { class: "empty", text: "No quote requests yet." })));
  }
  async function openQuote(id) {
    const { quote: q, files } = await api(`/personalization/quotes/${id}`);
    const o = local.overview;
    const lines = (q.quote?.lines?.length ? q.quote.lines : [{ title: q.details.products || "Custom order", quantity: q.details.quantity || 1, unitPrice: 0, note: "" }]).map((l) => ({ ...l }));
    const linesBox = h("div", { class: "stack" });
    const drawLines = () => fill(linesBox, lines.map((l, i) => {
      const mk = (key, el) => { el.addEventListener("change", () => { l[key] = el.type === "number" ? Number(el.value) : el.value; }); return el; };
      return h("div", { class: "row" }, mk("title", input(l.title, { placeholder: "Item", maxlength: 255 })), mk("quantity", numberInput(l.quantity, { min: 1, style: "width:90px" })), mk("unitPrice", numberInput(l.unitPrice, { min: 0, style: "width:110px" })),
        mk("variantId", input(l.variantId || "", { placeholder: "Variant GID (optional)" })), btn("×", () => { lines.splice(i, 1); drawLines(); }, "btn btn-sm"));
    }), btn("Add line", () => { lines.push({ title: "", quantity: 1, unitPrice: 0 }); drawLines(); }, "btn btn-sm"));
    drawLines();
    const status = select(["new", "reviewing", "quoted", "draft_order_created", "won", "lost", "archived"].map((s) => [s, s.replace(/_/g, " ")]), q.status);
    const notes = h("textarea", { rows: 3 }); notes.value = q.notes || "";
    const quoteNote = input(q.quote?.note || "", { placeholder: "Note on the draft order" });
    const save = async () => api(`/personalization/quotes/${q.id}`, { method: "PUT", body: JSON.stringify({ status: status.value, notes: notes.value, quote: { lines, note: quoteNote.value } }) });
    const out = h("div");
    const d = q.details;
    openDrawer(`Quote ${q.ref}`, o.quoteKinds[q.kind] || "Quote",
      h("ul", { class: "plain-list" },
        h("li", { text: `${q.contact.name} · ${q.contact.email}${q.contact.phone ? ` · ${q.contact.phone}` : ""}` }),
        q.contact.organization ? h("li", { text: q.contact.organization }) : null,
        h("li", { text: `Products: ${d.products || "—"} · Quantity ${d.quantity}${d.neededBy ? ` · needed by ${d.neededBy}` : ""}` }),
        d.personalization ? h("li", { text: `Personalization: ${d.personalization}` }) : null,
        d.decoration ? h("li", { text: `Decoration: ${o.decorations[d.decoration]}` }) : null,
        d.budget ? h("li", { text: `Budget: ${d.budget}` }) : null,
        d.notes ? h("li", { text: `Notes: ${d.notes}` }) : null,
        h("li", { text: `Received ${when(q.created_at)}` })),
      files.length ? h("div", {}, h("h4", { text: "Files" }), files.map((f) => {
        const slot = h("div");
        return h("div", {}, `${f.file_name || "file"} (${f.content_type}) `, btn("Download", async () => { try { const file = await fetchDecrypted(f.id); fill(slot, h("a", { href: URL.createObjectURL(file.blob), download: file.name, text: `Save ${file.name}` })); } catch (error) { toast(error.message, true); } }, "btn btn-sm"), slot);
      })) : null,
      h("h4", { text: "Quote lines (unit prices you set)" }), linesBox, field("Draft order note", quoteNote),
      field("Status", status), field("Internal notes", notes),
      h("div", { class: "row" },
        btn("Save", async () => { try { await save(); toast("Saved"); local.redraw(); } catch (error) { toast(error.message, true); } }, "btn btn-primary"),
        btn(q.draft_order_gid && !q.draft_order_gid.startsWith("pending:") ? "Update Shopify draft order" : "Create Shopify draft order", async () => {
          if (!confirm("Create or update a Shopify DRAFT order for this quote? No invoice or email is sent; you send it from Shopify when ready.")) return;
          try { await save(); const r = await api(`/personalization/quotes/${q.id}/draft-order`, { method: "POST", body: JSON.stringify({ confirm: true }) }); fill(out, h("p", { class: "ok-note", text: `Draft order ${r.draftOrder?.name || ""} ${r.created ? "created" : "updated"}. Open it in Shopify admin → Orders → Drafts to review and send the invoice.` })); local.redraw(); } catch (error) { fill(out, h("p", { class: "warn", text: error.message })); }
        }, "btn")),
      out);
  }

  // ============================== bulk / outbox / retention ==============================
  async function drawBulk(panel) {
    const { bulk } = await api("/personalization/bulk");
    fill(panel, h("div", { class: "stack" },
      h("p", { class: "hint", text: "Team and group orders uploaded as spreadsheets. Each row becomes its own personalization (with its own name, number and size) in the customer's normal Shopify checkout; the quantity tier is applied to the whole list. For custom pricing or invoicing, use a quote instead." }),
      bulk.length ? h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
        h("thead", {}, h("tr", {}, ["Reference", "Product", "Rows", "Items", "Tier", "Created", ""].map((x) => h("th", { text: x })))),
        h("tbody", {}, bulk.map((b) => h("tr", {}, h("td", { text: b.ref }), h("td", { text: b.product_name || "—" }), h("td", { text: String(b.row_count) }), h("td", { text: String(b.quantity) }),
          h("td", { text: b.pricing?.tier ? `${b.pricing.tier.percentOff}% off (${b.pricing.tier.minQty}+)` : "—" }), h("td", { text: when(b.created_at) }),
          h("td", {}, btn("Show orders", () => { local.itemsFilter = { status: "all", q: "" }; local.bulkFilter = b.id; local.tab = "orders"; local.redraw(); }, "btn btn-sm")))))))
        : h("p", { class: "empty", text: "No team orders yet." })));
  }
  async function drawOutbox(panel) {
    const { messages } = await api("/personalization/outbox");
    fill(panel, h("div", { class: "stack" },
      h("p", { class: "hint", text: "Customer messages the system would send (proof ready, quote received). Email sending isn't connected, so nothing is sent: every message stays “not sent”. Copy what you need." }),
      messages.length ? h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
        h("thead", {}, h("tr", {}, ["When", "Kind", "Reference", "Subject", "Message", "Status"].map((x) => h("th", { text: x })))),
        h("tbody", {}, messages.map((m) => h("tr", {}, h("td", { text: when(m.created_at) }), h("td", { text: m.kind }), h("td", { text: m.reference || "" }), h("td", { text: m.subject }), h("td", { class: "small", text: m.body }), h("td", {}, chip(m.status.replace(/_/g, " "), "off")))))))
        : h("p", { class: "empty", text: "No messages." })));
  }
  async function drawRetention(panel) {
    const r = await api("/personalization/retention");
    const run = btn(`Delete ${r.files} file${r.files === 1 ? "" : "s"} now`, async () => {
      if (!confirm(`Permanently delete ${r.files} customer files (${(r.bytes / 1e6).toFixed(1)} MB) past their retention period? This can't be undone.`)) return;
      try { const out = await api("/personalization/retention", { method: "POST", body: JSON.stringify({ confirm: true }) }); toast(`Deleted ${out.deleted} files${out.failed?.length ? `, ${out.failed.length} failed` : ""}`); local.redraw(); } catch (error) { toast(error.message, true); }
    }, "btn btn-primary");
    run.disabled = !r.files && !r.expire;
    fill(panel, h("div", { class: "stack" },
      h("p", { class: "hint", text: `Uploads that were never ordered are kept ${r.settings.unorderedDays} days; files of completed or cancelled orders ${r.settings.completedDays} days. Nothing is deleted automatically: review the list, then confirm.` }),
      h("p", {}, h("strong", { text: `${r.files} files (${(r.bytes / 1e6).toFixed(1)} MB)` }), ` past retention · ${r.expire} unordered personalizations to mark expired`),
      r.sample.length ? h("ul", { class: "plain-list small" }, r.sample.map((f) => h("li", { text: `${f.role} · ${f.ref || "no order"} · ${f.status || "—"} · ${when(f.created_at)}` }))) : null,
      run));
  }

  S.registerView("personalization", render);
  window.StudioPersonalization = { render, openItem, openProductSetup };
})();
