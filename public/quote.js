"use strict";

// Quote requests (corporate, school spiritwear, sports teams, large orders). Off until switched on in the Studio.
// Optional files are encrypted in this browser before upload (same as personalization uploads).
(() => {
  const root = document.querySelector("#quote-root");
  const KINDS = { corporate: "Corporate merchandise", school: "School spiritwear", team: "Sports team", large_order: "Large personalized order", other: "Something else" };
  const METHODS = { "": "Not sure (recommend one)", dtf: "DTF", screen_print: "Screen printing", embroidery: "Embroidery", sublimation: "Sublimation", htv: "Heat transfer vinyl", laser_engraving: "Laser engraving", rhinestones: "Rhinestones", uv_dtf: "UV DTF" };
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined && v !== false) (k === "text" ? (n.textContent = v) : k === "class" ? (n.className = v) : n.setAttribute(k, v === true ? "" : v));
    n.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
    return n;
  };
  const put = (node, ...kids) => { node.replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false && k !== "")); return node; };
  const field = (id, label, control, required) => el("div", { class: "pz-field" }, el("label", { class: "pz-label", for: id }, label, required ? el("span", { class: "pz-req", text: " *" }) : el("span", { class: "pz-opt", text: " (optional)" })), control);
  const input = (id, attrs = {}) => el("input", { id, name: id, class: "pz-input", type: "text", ...attrs });

  async function start() {
    let status = { quotes: false, enabled: false };
    try { status = await (await fetch("/api/personalize/status", { credentials: "same-origin" })).json(); } catch { /* treated as off */ }
    if (!status.quotes) {
      put(root, el("div", { class: "side-done" }, el("p", { text: "Online quote requests are coming soon. In the meantime, browse the shop — most items can be personalized." }), el("a", { class: "link-underline", href: "/collections/all", text: "Shop all" })));
      return;
    }
    const kind = el("select", { id: "q-kind", class: "pz-input" }, Object.entries(KINDS).map(([v, t]) => el("option", { value: v, text: t })));
    const params = new URLSearchParams(location.search);
    if (KINDS[params.get("kind")]) kind.value = params.get("kind");
    const decoration = el("select", { id: "q-decoration", class: "pz-input" }, Object.entries(METHODS).map(([v, t]) => el("option", { value: v, text: t })));
    const files = el("input", { id: "q-files", type: "file", class: "pz-file", multiple: true, accept: ".png,.jpg,.jpeg,.svg,.pdf" });
    const filesInfo = el("div", { class: "pz-upload-info", "aria-live": "polite" });
    const fileIds = [];
    files.addEventListener("change", async () => {
      const list = [...files.files].slice(0, 5 - fileIds.length);
      for (const file of list) {
        filesInfo.append(el("p", { class: "pz-muted", text: `Uploading ${file.name} securely…` }));
        try {
          if (!window.IconicPersonalize) await new Promise((resolve, reject) => { const s = document.createElement("script"); s.src = "/personalize.js?v=10"; s.onload = resolve; s.onerror = reject; document.head.append(s); });
          const storage = status.storage === "local" ? "local" : "blob";
          const { file: saved } = await window.IconicPersonalize.secureUpload(file, { base: "/api/personalize", storage, prefix: "incoming", finalize: "/api/personalize/files", body: { role: "original", fileName: file.name } });
          fileIds.push(saved.id);
          filesInfo.lastChild.replaceWith(el("p", { class: "pz-ok", text: `Attached ${file.name}` }));
        } catch (error) { filesInfo.lastChild.replaceWith(el("p", { class: "pz-bad", text: `${file.name}: ${error.message}` })); }
      }
      files.value = "";
    });
    const error = el("p", { class: "pz-bad", role: "alert" });
    const submit = el("button", { class: "button button-pink", type: "submit", text: "Send request" });
    const form = el("form", { class: "side-form", novalidate: true },
      field("q-kind", "What's it for?", kind, true),
      el("div", { class: "pz-row" }, field("q-name", "Your name", input("q-name", { autocomplete: "name", maxlength: "80", required: true }), true), field("q-email", "Email", input("q-email", { type: "email", autocomplete: "email", maxlength: "120", required: true }), true)),
      el("div", { class: "pz-row" }, field("q-organization", "Organization, school or team", input("q-organization", { autocomplete: "organization", maxlength: "120" })), field("q-phone", "Phone", input("q-phone", { type: "tel", autocomplete: "tel", maxlength: "40" }))),
      field("q-products", "Which products?", input("q-products", { maxlength: "400", placeholder: "e.g. crewneck sweatshirts and tumblers" }), false),
      el("div", { class: "pz-row" }, field("q-quantity", "About how many items?", input("q-quantity", { type: "number", min: "1", inputmode: "numeric" }), true), field("q-needed", "Needed by", input("q-needed", { type: "date" }))),
      field("q-personalization", "Names, numbers or text", el("textarea", { id: "q-personalization", class: "pz-input", rows: "3", maxlength: "1000", placeholder: "e.g. each shirt has a player name and number" })),
      el("div", { class: "pz-row" }, field("q-decoration", "Decoration", decoration), field("q-budget", "Budget", input("q-budget", { maxlength: "80" }))),
      field("q-notes", "Anything else?", el("textarea", { id: "q-notes", class: "pz-input", rows: "4", maxlength: "2000" })),
      status.enabled ? el("div", { class: "pz-field" }, el("label", { class: "pz-label", for: "q-files" }, "Logo or artwork", el("span", { class: "pz-opt", text: " (optional, up to 5 files: PNG, JPG, SVG or PDF)" })), el("p", { class: "pz-help", text: "Files are encrypted and kept private." }), files, filesInfo)
        : el("p", { class: "pz-help", text: "Have a logo or artwork? We'll ask for it when we reply." }),
      el("div", { class: "hp-field", "aria-hidden": "true" }, el("label", { for: "q-website", text: "Website" }), el("input", { id: "q-website", name: "website", tabindex: "-1", autocomplete: "off" })),
      submit, error);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      error.textContent = "";
      submit.disabled = true;
      const v = (id) => document.getElementById(id).value;
      try {
        const res = await fetch("/api/personalize/quote", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
          kind: kind.value, name: v("q-name"), email: v("q-email"), organization: v("q-organization"), phone: v("q-phone"), products: v("q-products"), quantity: v("q-quantity"),
          neededBy: v("q-needed"), personalization: v("q-personalization"), decoration: decoration.value || null, budget: v("q-budget"), notes: v("q-notes"), website: v("q-website"), fileIds
        }) });
        const out = await res.json();
        if (!res.ok) throw new Error(out.error || "Something went wrong. Please try again.");
        put(root, el("div", { class: "side-done" }, el("h2", { class: "side-title", text: "Thank you!" }), el("p", { text: `We received your request (reference ${out.ref}). We'll review it and reply by email.` }), el("a", { class: "link-underline", href: "/collections/all", text: "Keep shopping" })));
      } catch (e) { error.textContent = e.message; submit.disabled = false; }
    });
    put(root, form);
  }
  start();
})();
