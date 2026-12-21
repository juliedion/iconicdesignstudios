"use strict";

// Launch readiness: every task between today and opening the store, grouped by area, with its status worked out
// from live Shopify data where possible and from your own check-offs where not.

(function () {
  const S = window.Studio;
  const { h, api, toast } = S;
  const fill = (node, ...children) => { node.replaceChildren(...children.flat().filter(Boolean)); return node; };
  const LABEL = { completed: "Completed", pending: "Pending", deferred: "Deferred", blocked: "Blocked" };
  const local = { filter: "blockers" };

  function linkFor(task) {
    if (!task.link) return null;
    if (task.link.external) return h("a", { class: "btn", href: task.link.href, target: "_blank", rel: "noopener", text: `${task.link.label} ↗` });
    return h("a", { class: "btn", href: task.link.href, "data-view": task.link.href.split("/").pop() || "overview", text: task.link.label });
  }

  async function setStatus(task, status, reload) {
    try { await api(`/launch/tasks/${task.id}`, { method: "PUT", body: JSON.stringify({ status }) }); toast(`${task.title}: ${status ? LABEL[status] : "back on the list"}.`); reload(); }
    catch (error) { toast(error.message, true); }
  }

  function manualControl(task, reload) {
    if (!task.manual) {
      const auto = h("span", { class: "small muted", text: "Updates automatically" });
      if (!task.deferrable || task.status === "completed") return auto;
      return h("div", { class: "launch-manual" }, auto, task.deferredByYou
        ? h("button", { class: "link-btn", type: "button", text: "Undefer", onclick: () => setStatus(task, null, reload) })
        : h("button", { class: "link-btn", type: "button", text: "Defer", onclick: () => setStatus(task, "deferred", reload) }));
    }
    const options = Object.entries(LABEL).filter(([value]) => task.deferrable || value !== "deferred")
      .map(([value, text]) => h("option", { value, text: task.blocker && value === "completed" ? "Done / doesn't apply" : text }));
    const select = h("select", { "aria-label": `Status of ${task.title}` }, options);
    select.value = task.status;
    select.addEventListener("change", () => setStatus(task, select.value, reload));
    return h("label", { class: "launch-manual" }, h("span", { class: "small muted", text: "You mark this:" }), select);
  }

  // The storefront's public purchasing switch. Off = private preview: only you (signed in here) see products and checkout.
  async function storefrontPanel(reload) {
    let state;
    let ADMIN = "https://admin.shopify.com";
    try { const result = await api("/storefront"); state = result.storefront; ADMIN = result.admin || ADMIN; } catch (error) { return h("p", { class: "warn", text: `Storefront switch unavailable: ${error.message}` }); }
    const change = async (value, catalogPublic = false) => {
      if (value && !window.confirm("Open the shop to the public? Anyone will be able to see products and pay at checkout. Make sure Shopify Payments test mode is off and the Online Store password is removed first.")) return;
      try { await api("/storefront", { method: "PUT", body: JSON.stringify({ public: value, confirm: value, catalogPublic }) }); toast(value ? "The shop is open to the public." : catalogPublic ? "The public catalog is live. Purchasing is off." : "The shop is back to private preview."); reload(); }
      catch (error) { toast(error.message, true); }
    };
    return h("section", { class: "panel-card stack" },
      h("div", { class: "row" }, h("h3", { text: "Storefront" }), h("span", { class: `chip${state.public ? "" : " off"}`, text: state.public ? "Open to the public" : state.catalogPublic ? "Public catalog · purchasing off" : "Private preview · public purchasing off" })),
      h("p", { class: "small", text: state.public
        ? "Everyone can browse www.iconicdesignshoppe.com, add to the bag and check out."
        : state.catalogPublic ? "Shoppers can browse products and prices, but only you can test the bag and checkout while signed in." : "Shoppers see an “opening soon” shop with no products, bag or checkout. While you're signed in to the Studio in this browser, you see the full shop and can test checkout." }),
      state.public ? null : h("div", { class: "stack" },
        h("p", { class: "small", text: "Before you open, in Shopify:" }),
        h("ol", { class: "small" },
          h("li", {}, "Turn Shopify Payments test mode off. ", h("a", { href: `${ADMIN}/settings/payments/shopify-payments`, target: "_blank", rel: "noopener", text: "Payments ↗" })),
          h("li", {}, "Add your store address, then turn off the Online Store password. Shopify sends every checkout through that password page until it's off. ", h("a", { href: `${ADMIN}/settings/general`, target: "_blank", rel: "noopener", text: "General ↗" }), " · ", h("a", { href: `${ADMIN}/online_store/preferences`, target: "_blank", rel: "noopener", text: "Preferences ↗" })))),
      state.changedAt ? h("p", { class: "hint", text: `Last changed ${S.when(state.changedAt)}.` }) : null,
      h("div", { class: "row" }, (state.public || state.catalogPublic)
        ? h("button", { class: "btn", type: "button", text: "Return to private preview", onclick: () => change(false) })
        : h("button", { class: "btn btn-primary", type: "button", text: "Publish catalog only", onclick: () => change(false, true) }),
        state.public ? null : h("button", { class: "btn", type: "button", text: "Open the shop to the public…", onclick: () => change(true) }),
        h("a", { class: "btn", href: "/", target: "_blank", rel: "noopener", text: "View the storefront ↗" })));
  }

  async function render() {
    const root = document.querySelector("#launch-root");
    fill(root, h("p", { class: "loading", text: "Checking Shopify and the Studio…" }));
    let data;
    try { data = await api("/launch"); } catch (error) { fill(root, h("p", { class: "warn", text: error.message })); return; }
    const reload = () => render();
    const shown = data.tasks.filter((t) => local.filter === "all" || (local.filter === "blockers" ? t.blocker && t.status !== "completed"
      : local.filter === "later" ? !t.blocker && t.status !== "completed"
      : local.filter === "open" ? t.status === "pending" || t.status === "blocked" : t.status === local.filter));
    const groups = [...new Set(shown.map((t) => t.group))];
    const total = data.tasks.filter((t) => t.status !== "deferred").length;
    const done = data.counts.completed;
    const filters = [["blockers", "Launch blockers"], ["later", "After launch"], ["open", "To do"], ["all", "All"], ["completed", "Completed"], ["pending", "Pending"], ["blocked", "Blocked"], ["deferred", "Deferred"]];
    fill(root,
      await storefrontPanel(reload),
      h("div", { class: "launch-summary" },
        ...["completed", "pending", "blocked", "deferred"].map((status) => h("button", { type: "button", class: `launch-count is-${status}${local.filter === status ? " is-active" : ""}`, onclick: () => { local.filter = status; render(); } },
          h("strong", { text: String(data.counts[status]) }), h("span", { text: LABEL[status] })))),
      h("div", { class: "launch-progress", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(total), "aria-valuenow": String(done), "aria-label": "Launch tasks completed" },
        h("span", { style: `width:${total ? Math.round((done / total) * 100) : 0}%` })),
      data.blockersLeft.length
        ? h("p", { class: "warn", text: `Launch blockers left (${data.blockersLeft.length}): ${data.blockersLeft.map((b) => b.title).join(" · ")}. Everything under After launch can wait or be deferred.` })
        : h("p", { class: "ok-note", text: "No launch blockers left." }),
      h("p", { class: "hint", text: `${done} of ${total} launch tasks done (deferred tasks aren't counted). Checked ${S.when(data.checkedAt)}. Links marked ↗ open the exact Shopify settings page.` }),
      h("div", { class: "row launch-filters" }, filters.map(([value, text]) => h("button", { type: "button", class: `btn${local.filter === value ? " btn-primary" : ""}`, text, onclick: () => { local.filter = value; render(); } })),
        h("button", { type: "button", class: "btn", text: "Recheck", onclick: reload })),
      shown.length ? groups.map((group) => h("section", { class: "panel-card stack" }, h("h3", { text: group }),
        h("ul", { class: "launch-list" }, shown.filter((t) => t.group === group).map((task) => h("li", { class: `launch-task is-${task.status}` },
          h("span", { class: `launch-status is-${task.status}`, text: LABEL[task.status] }),
          h("div", { class: "launch-body" }, h("strong", { text: task.title }), task.blocker ? h("span", { class: "chip off", style: "margin-left:8px", text: "Launch blocker" }) : null,
            h("p", { class: "small", text: task.detail || "" })),
          h("div", { class: "launch-actions" }, linkFor(task), manualControl(task, reload)))))))
        : h("p", { class: "ok-note", text: local.filter === "open" ? "Nothing left to do here." : "No tasks with this status." }));
  }

  S.registerView("launch", render);
})();
