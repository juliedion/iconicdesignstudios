"use strict";

// Store policy pages. Shopify is the source of truth: the text comes from the store's policies through
// /api/policies (Storefront API), so edits made in Shopify appear here and at checkout.
(function () {
  const ORDER = ["shipping-policy", "refund-policy", "privacy-policy", "terms-of-service"];
  const title = document.querySelector("#policy-title");
  const body = document.querySelector("#policy-body");
  const tabs = document.querySelector("#policy-tabs");
  document.querySelector("#year").textContent = new Date().getFullYear();
  const handle = (location.pathname.match(/^\/policies\/([a-z0-9-]+)\/?$/) || [])[1] || "";

  const message = (text) => {
    const p = document.createElement("p");
    p.textContent = text;
    body.replaceChildren(p);
  };

  fetch("/api/policies", { headers: { Accept: "application/json" } })
    .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
    .then(({ policies = [] }) => {
      const sorted = [...policies].sort((a, b) => ORDER.indexOf(a.handle) - ORDER.indexOf(b.handle));
      tabs.replaceChildren(...sorted.map((policy) => {
        const link = document.createElement("a");
        link.href = `/policies/${policy.handle}`;
        link.textContent = policy.title;
        if (policy.handle === handle) link.setAttribute("aria-current", "page");
        return link;
      }));
      const policy = sorted.find((p) => p.handle === handle);
      if (!policy) {
        title.textContent = "Store policies";
        if (!sorted.length) message(`Our policies are being finalized. Questions? Email julie@iconicdesignstudios.com.`);
        else message("Choose a policy above.");
        return;
      }
      title.textContent = policy.title;
      document.title = `${policy.title} — Iconic Design Studios`;
      // Policy HTML is the store's own content from Shopify, already stripped of scripts by the server.
      body.innerHTML = policy.body;
    })
    .catch(() => message("We couldn't load this policy just now. Please refresh in a moment, or email julie@iconicdesignstudios.com."));
})();
