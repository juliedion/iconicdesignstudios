"use strict";

// Launch readiness: every task between today and opening the store, grouped by area, with its status worked out
// from live Shopify data where possible and from your own check-offs where not.

(function () {
  const S = window.Studio;
  const { h, api, toast } = S;
  const fill = (node, ...children) => { node.replaceChildren(...children.flat().filter(Boolean)); return node; };
  const LABEL = { completed: "Completed", pending: "Pending", deferred: "Deferred", blocked: "Blocked" };
  const local = { filter: "open" };

  function linkFor(task) {
    if (!task.link) return null;
    if (task.link.external) return h("a", { class: "btn", href: task.link.href, target: "_blank", rel: "noopener", text: `${task.link.label} ↗` });
    return h("a", { class: "btn", href: task.link.href, "data-view": task.link.href.split("/").pop() || "overview", text: task.link.label });
  }

  function manualControl(task, reload) {
    if (!task.manual) return h("span", { class: "small muted", text: "Updates automatically" });
    const select = h("select", { "aria-label": `Status of ${task.title}` }, Object.entries(LABEL).map(([value, text]) => h("option", { value, text })));
    select.value = task.status;
    select.addEventListener("change", async () => {
      try { await api(`/launch/tasks/${task.id}`, { method: "PUT", body: JSON.stringify({ status: select.value }) }); toast(`${task.title}: ${LABEL[select.value]}.`); reload(); }
      catch (error) { toast(error.message, true); select.value = task.status; }
    });
    return h("label", { class: "launch-manual" }, h("span", { class: "small muted", text: "You mark this:" }), select);
  }

  async function render() {
    const root = document.querySelector("#launch-root");
    fill(root, h("p", { class: "loading", text: "Checking Shopify and the Studio…" }));
    let data;
    try { data = await api("/launch"); } catch (error) { fill(root, h("p", { class: "warn", text: error.message })); return; }
    const reload = () => render();
    const shown = data.tasks.filter((t) => local.filter === "all" || (local.filter === "open" ? t.status === "pending" || t.status === "blocked" : t.status === local.filter));
    const groups = [...new Set(shown.map((t) => t.group))];
    const total = data.tasks.filter((t) => t.status !== "deferred").length;
    const done = data.counts.completed;
    const filters = [["open", "To do"], ["all", "All"], ["completed", "Completed"], ["pending", "Pending"], ["blocked", "Blocked"], ["deferred", "Deferred"]];
    fill(root,
      h("div", { class: "launch-summary" },
        ...["completed", "pending", "blocked", "deferred"].map((status) => h("button", { type: "button", class: `launch-count is-${status}${local.filter === status ? " is-active" : ""}`, onclick: () => { local.filter = status; render(); } },
          h("strong", { text: String(data.counts[status]) }), h("span", { text: LABEL[status] })))),
      h("div", { class: "launch-progress", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(total), "aria-valuenow": String(done), "aria-label": "Launch tasks completed" },
        h("span", { style: `width:${total ? Math.round((done / total) * 100) : 0}%` })),
      h("p", { class: "hint", text: `${done} of ${total} launch tasks done (deferred tasks aren't counted). Checked ${S.when(data.checkedAt)}. Links marked ↗ open the exact Shopify settings page.` }),
      h("div", { class: "row launch-filters" }, filters.map(([value, text]) => h("button", { type: "button", class: `btn${local.filter === value ? " btn-primary" : ""}`, text, onclick: () => { local.filter = value; render(); } })),
        h("button", { type: "button", class: "btn", text: "Recheck", onclick: reload })),
      shown.length ? groups.map((group) => h("section", { class: "panel-card stack" }, h("h3", { text: group }),
        h("ul", { class: "launch-list" }, shown.filter((t) => t.group === group).map((task) => h("li", { class: `launch-task is-${task.status}` },
          h("span", { class: `launch-status is-${task.status}`, text: LABEL[task.status] }),
          h("div", { class: "launch-body" }, h("strong", { text: task.title }), h("p", { class: "small", text: task.detail || "" })),
          h("div", { class: "launch-actions" }, linkFor(task), manualControl(task, reload)))))))
        : h("p", { class: "ok-note", text: local.filter === "open" ? "Nothing left to do here." : "No tasks with this status." }));
  }

  S.registerView("launch", render);
})();
