"use strict";

// Customer proof page (/proof/<token>): view the proof, then approve it or request changes. No account needed;
// the link itself is the key, so it is never sent to other sites (no-referrer) and is not indexed.
(() => {
  const token = location.pathname.split("/").pop();
  const api = `/api/personalize/proof/${encodeURIComponent(token)}`;
  const title = document.querySelector("#proof-title");
  const body = document.querySelector("#proof-body");
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined && v !== false) (k === "text" ? (n.textContent = v) : k === "class" ? (n.className = v) : n.setAttribute(k, v === true ? "" : v));
    n.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
    return n;
  };
  const put = (node, ...kids) => { node.replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false && k !== "")); return node; };
  const done = (heading, text) => { title.textContent = heading; put(body, el("div", { class: "side-done" }, el("p", { text }))); };

  async function load() {
    let data;
    try {
      const res = await fetch(api, { credentials: "same-origin", referrerPolicy: "no-referrer" });
      data = await res.json();
      if (!res.ok) throw new Error(data.error || "This proof link isn't valid.");
    } catch (error) { done("Proof not available", error.message); return; }
    title.textContent = `Proof for ${data.product || "your order"}`;
    const details = el("ul", { class: "pz-summary" },
      el("li", {}, el("span", { text: "Reference: " }), el("strong", { text: data.ref })),
      data.summary ? el("li", {}, el("span", { text: "Personalization: " }), el("strong", { text: data.summary })) : null,
      data.color ? el("li", {}, el("span", { text: "Color: " }), el("strong", { text: data.color })) : null,
      data.size ? el("li", {}, el("span", { text: "Size: " }), el("strong", { text: data.size })) : null,
      el("li", {}, el("span", { text: "Quantity: " }), el("strong", { text: String(data.quantity || 1) })),
      el("li", {}, el("span", { text: "Proof version: " }), el("strong", { text: String(data.version) })));
    const image = el("figure", { class: "proof-image" }, el("img", { src: `${api}/image`, alt: `Proof of your personalized ${data.product || "item"}`, referrerpolicy: "no-referrer" }));
    const note = data.note ? el("p", { class: "pz-intro", text: data.note }) : null;
    if (data.status !== "sent") {
      put(body, image, details, el("div", { class: "side-done" }, el("p", { text: data.status === "approved" ? "You approved this proof. Thank you! We'll start making your order." : data.status === "superseded" ? "A newer proof replaced this one. Please use the latest link we sent." : "You asked for changes. We'll send a new proof soon." })));
      return;
    }
    const comment = el("textarea", { class: "pz-input", id: "proof-comment", rows: "4", maxlength: "1000", placeholder: "Anything you'd like changed?" });
    const error = el("p", { class: "pz-bad", role: "alert" });
    const respond = async (decision, button) => {
      error.textContent = "";
      button.disabled = true;
      try {
        const res = await fetch(api, { method: "POST", credentials: "same-origin", referrerPolicy: "no-referrer", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision, comment: comment.value }) });
        const out = await res.json();
        if (!res.ok) throw new Error(out.error || "Something went wrong. Please try again.");
        done(decision === "approve" ? "Proof approved" : "Changes requested", decision === "approve" ? "Thank you! We'll start making your order." : "Thank you! We'll make the changes and send you a new proof.");
      } catch (e) { error.textContent = e.message; button.disabled = false; }
    };
    const approve = el("button", { class: "button button-pink", type: "button", text: "Approve proof" });
    const changes = el("button", { class: "button button-ghost", type: "button", text: "Request changes" });
    approve.addEventListener("click", () => respond("approve", approve));
    changes.addEventListener("click", () => respond("changes", changes));
    put(body, image, note, details,
      el("p", { class: "pz-help", text: "Please check spelling, numbers, dates and placement carefully. Colors on screen may differ slightly from the finished piece." }),
      el("div", { class: "pz-field" }, el("label", { class: "pz-label", for: "proof-comment", text: "Comments (required if you request changes)" }), comment),
      el("div", { class: "pz-actions" }, approve, changes), error,
      data.expires ? el("p", { class: "pz-help", text: `This link works until ${new Date(data.expires).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}.` }) : null);
  }
  load();
})();
