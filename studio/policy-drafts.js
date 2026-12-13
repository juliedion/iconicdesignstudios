"use strict";

// Draft store policies for Iconic Design Studios, written from the owner's business rules (December 2026).
// Business details are optional: {{#KEY}}…{{/KEY}} sections appear only when the owner has filled KEY in, so the
// policies work before any LLC, EIN or registered name exists, and a mailing address is never required (the
// owner's home address stays private). Nothing here invents delivery times, business details, supplier guarantees
// or statements about selling or sharing data. These are drafts for the owner's review, not legal advice.

const SUPPORT_EMAIL = "julie@iconicdesignstudios.com";

const DETAILS = {
  LEGAL_BUSINESS_NAME: { label: "Legal business name (optional)", hint: "Leave blank until you register a business. Policies then name the store as Iconic Design Studios." },
  BUSINESS_ADDRESS: { label: "Public mailing address (optional)", hint: "Leave blank to keep your address private: policies list your email only. If you add one later, use a PO box or mailbox service rather than your home." },
  GOVERNING_STATE: { label: "Governing law state (optional)", hint: "e.g. New York. Leave blank to leave the governing-law clause out until you've decided (ideally with an attorney)." }
};

const p = (text) => `<p>${text}</p>`;
const h = (text) => `<h2>${text}</h2>`;
const ul = (items) => `<ul>${items.map((item) => `<li>${item}</li>`).join("")}</ul>`;
const contact = `<a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>`;

const DRAFTS = {
  REFUND_POLICY: {
    title: "Refund policy",
    body: [
      p("We want you to love your order. This policy explains which items can be returned and what happens if something arrives damaged, defective or incorrect. Nothing in it limits any rights you have under applicable law."),
      h("Final sale: personalized, made-to-order and print-on-demand items"),
      p("Items that are personalized for you, made to order, or printed on demand are produced specifically for your order. Subject to applicable law, these items are final sale and can't be returned or exchanged for a change of mind, sizing or color preference. Please check names, spelling, dates, sizes and colors carefully before you place your order."),
      h("Returns: standard in-stock merchandise"),
      p("Standard in-stock merchandise that isn't personalized or made to order can be returned within 30 days of delivery. To be eligible, items must be unused, unworn, unwashed and in their original condition and packaging, with proof of purchase."),
      p(`To start a return, email us at ${contact} with your order number. We'll reply with return instructions. Items sent back without first contacting us can't be accepted.`),
      p("Unless the return is due to our error, you're responsible for the cost of return shipping, and original shipping charges aren't refunded."),
      h("Damaged, defective or incorrect items"),
      p(`If your order arrives damaged or defective, or you received the wrong item, please contact us at ${contact} as soon as possible after delivery with your order number and photos of the item and packaging. Once we've reviewed it, we'll send a replacement or issue a refund. When the problem is our error, we cover any return shipping.`),
      h("Cancellations"),
      p(`Made-to-order and personalized orders, including print-on-demand items, may be canceled before production begins, subject to applicable consumer protection laws. Production often starts shortly after you order, so if you need to cancel or change an order, email ${contact} right away.`),
      h("Refunds"),
      p("Once your return is received and inspected, or your damage claim is reviewed, we'll email you to let you know whether the refund is approved. Approved refunds are issued to your original payment method. Your bank or card issuer may take additional time to post it."),
      h("Contact us"),
      p(`Questions about a return or refund? Email ${contact}.`)
    ].join("")
  },
  SHIPPING_POLICY: {
    title: "Shipping policy",
    body: [
      h("Where we ship"),
      p("We currently ship to supported destinations within the United States. Available shipping and delivery options for your address are shown at checkout."),
      h("Print-on-demand products: free standard shipping"),
      p("Our print-on-demand products are made to order by our production partner and include free standard shipping to supported US destinations. They're produced after you order and shipped directly from our production partner."),
      h("In-house products"),
      p("Products we make or stock ourselves ship separately. Their shipping rates are calculated and shown at checkout before you pay."),
      h("Orders with more than one type of product"),
      p("If your order includes both print-on-demand and in-house products, they're produced and shipped separately and may arrive in separate packages. You'll see the total shipping charge at checkout: free for the print-on-demand items, plus the shipping rate for the in-house items."),
      h("Local delivery"),
      p("Local delivery is available for eligible in-house products to addresses in our delivery area in our state:"),
      ul(["Up to 6 miles: $5 delivery fee", "6 to 15 miles: $20 delivery fee", "Minimum order of $20 for local delivery"]),
      p("Print-on-demand products aren't eligible for local delivery. Orders that include a print-on-demand item ship instead, even if other items in the order would qualify. If local delivery is available for your order and address, you'll see it as an option at checkout."),
      h("Processing and tracking"),
      p("Because many of our items are made to order, production and delivery times vary by product. When your order ships, we'll email you with tracking information where available."),
      h("Questions"),
      p(`For questions about shipping or delivery, email ${contact}.`)
    ].join("")
  },
  TERMS_OF_SERVICE: {
    title: "Terms of service",
    body: [
      h("Overview"),
      p("This website is operated by {{#LEGAL_BUSINESS_NAME}}{{LEGAL_BUSINESS_NAME}}, doing business as {{/LEGAL_BUSINESS_NAME}}Iconic Design Studios (\"we\", \"us\" or \"our\"). By visiting our site or purchasing from us, you agree to these Terms of Service. Please read them carefully. If you don't agree, please don't use the site."),
      h("Eligibility"),
      p("By placing an order, you confirm that you're at least the age of majority where you live, or that you have the consent of a parent or guardian."),
      h("Products and personalization"),
      p("We make every effort to show our products accurately. Colors and details may vary slightly because of screen settings and the nature of printing and handmade production."),
      p("For personalized items, you're responsible for the accuracy of the names, text, dates and other details you provide. We produce your order as submitted. We may decline or cancel any personalization request that we believe infringes someone else's rights, or that is unlawful, offensive or otherwise inappropriate, and we'll refund any payment for a declined order."),
      h("Orders, pricing and availability"),
      p("All orders are subject to acceptance and availability. Prices and product availability may change without notice. If a product is listed at an incorrect price or with incorrect information because of an error, we may cancel orders for that product and refund any payment."),
      h("Payment"),
      p("Payments are processed securely through Shopify's checkout. You agree to provide current, complete and accurate purchase and account information."),
      h("Shipping, returns, cancellations and refunds"),
      p("Shipping, local delivery, returns, cancellations and refunds are governed by our Shipping policy and Refund policy, which are part of these terms."),
      h("Intellectual property"),
      p("The designs, artwork, text, images and other content on this site belong to Iconic Design Studios or its licensors and may not be copied or used without our permission. If you send us your own artwork, text or images for a custom order, you confirm that you have the right to use them, and you allow us to use them to produce your order."),
      h("Prohibited uses"),
      p("You may not use the site for any unlawful purpose, to infringe anyone's rights, to transmit malicious code, or to interfere with the site's security or operation."),
      h("Third-party services"),
      p("Our site and checkout use third-party services, including Shopify for checkout and payment processing and production partners that make and ship some of our products. Their handling of your information is described in our Privacy policy."),
      h("Disclaimer and limitation of liability"),
      p("To the fullest extent permitted by law, the site and our products are provided \"as is\" and \"as available\", without warranties of any kind beyond those required by law. To the fullest extent permitted by law, Iconic Design Studios won't be liable for indirect, incidental, special or consequential damages, and our total liability for any claim relating to a product won't exceed the amount you paid for that product."),
      h("Indemnification"),
      p("You agree to indemnify and hold Iconic Design Studios harmless from claims arising from your breach of these terms or your violation of any law or the rights of a third party, including through content you submit for personalization."),
      "{{#GOVERNING_STATE}}",
      h("Governing law"),
      p("These terms are governed by the laws of the State of {{GOVERNING_STATE}}, United States, without regard to its conflict-of-law rules."),
      "{{/GOVERNING_STATE}}",
      h("Changes to these terms"),
      p("We may update these terms from time to time. Changes take effect when they're posted on this page. Your continued use of the site after changes are posted means you accept them."),
      h("Contact"),
      p(`Questions about these terms? Email ${contact}.`)
    ].join("")
  },
  CONTACT_INFORMATION: {
    title: "Contact information",
    body: [
      p("<strong>Store:</strong> Iconic Design Studios"),
      "{{#LEGAL_BUSINESS_NAME}}", p("<strong>Legal business name:</strong> {{LEGAL_BUSINESS_NAME}}"), "{{/LEGAL_BUSINESS_NAME}}",
      p(`<strong>Email:</strong> ${contact}`),
      "{{#BUSINESS_ADDRESS}}", p("<strong>Mailing address:</strong> {{BUSINESS_ADDRESS}}"), "{{/BUSINESS_ADDRESS}}",
      p("We aim to reply to every message as soon as we can.")
    ].join("")
  }
};

// Proposed additions to Shopify's automated privacy policy. Every statement below was checked against the
// storefront code (December 2026): Vercel hosting, Google Fonts, the session-storage cart ID, no analytics or
// advertising scripts on the storefront, Shopify checkout, Yoycol fulfillment, carriers. It deliberately says
// nothing about selling or sharing personal information: that depends on Shopify settings and apps the Studio
// can't see, so the owner decides it.
const PRIVACY_ADDITIONS = {
  type: "PRIVACY_ADDITIONS",
  title: "Privacy policy: proposed additions",
  body: [
    h("Additional information about our website"),
    p("Our storefront at www.iconicdesignstudios.com is our own website rather than a Shopify-hosted theme. This section adds details specific to how it works."),
    h("Website hosting"),
    p("Our website is hosted by Vercel. To deliver and secure the site, our hosting provider processes standard technical information sent by your browser, such as your IP address, browser and device type, and the pages you request."),
    h("Fonts"),
    p("Our pages load fonts from Google Fonts. When they load, your browser connects to Google's servers, which receive your IP address and browser information. Google's handling of that information is described in Google's privacy policy."),
    h("Your shopping cart"),
    p("To keep your cart while you browse, our website saves a cart identifier in your browser's session storage. It's cleared when you close the browser tab or window, and we don't use it for advertising. Our storefront pages don't load analytics or advertising scripts."),
    h("Checkout and payment"),
    p("When you check out, you complete your purchase on Shopify's secure checkout. Shopify processes your order and payment information as described in this policy and in Shopify's own privacy policy."),
    h("Production partners and delivery"),
    p("Some of our products are made and shipped by a production partner. To fulfill those orders, we share the information needed to produce and deliver them, such as the recipient's name, shipping address and the items ordered. We also share delivery details with shipping carriers so they can deliver your order."),
    h("Privacy questions"),
    p(`For privacy questions or requests, email ${contact}.`)
  ].join("")
};

// Points the Studio shows next to the proposed additions. None of them is stated on the owner's behalf.
const PRIVACY_GAPS = [
  "Custom storefront: Shopify's automated policy describes Shopify's online store, not a separately hosted site. The proposed additions cover Vercel hosting.",
  "Google Fonts: visitors' browsers contact Google to load fonts and share their IP address. Disclosed in the additions. Alternatively, host the fonts on the site to avoid it.",
  "Cart storage: the cart ID is kept in session storage. Disclosed in the additions, with the fact that the storefront loads no analytics or advertising scripts (true today; update the policy before adding any).",
  "Production partners and carriers: print-on-demand orders go to a production partner (currently Yoycol) and carriers. Disclosed in the additions without naming the partner, so the text stays true if you add suppliers.",
  "Selling or sharing personal information: not stated. Whether this applies depends on your Shopify settings and apps (for example marketing apps, the Shop app, or customer privacy settings), which the Studio can't verify. Decide this yourself, or with an attorney, before adding any statement.",
  "Privacy contact: the additions list julie@iconicdesignstudios.com for privacy requests."
];

function placeholders(text) {
  return [...new Set((String(text).match(/\{\{[#/]?([A-Z_]+)\}\}/g) || []).map((m) => m.replace(/[{}#/]/g, "")))];
}

// Optional sections first ({{#KEY}}…{{/KEY}} kept only when KEY is filled in), then values (HTML-escaped).
function fill(text, details = {}) {
  const escape = (value) => String(value).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[c]);
  const has = (key) => Boolean(details[key] && String(details[key]).trim());
  return String(text)
    .replace(/\{\{#([A-Z_]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (match, key, inner) => (has(key) ? inner : ""))
    .replace(/\{\{([A-Z_]+)\}\}/g, (match, key) => (has(key) ? escape(String(details[key]).trim()) : match));
}

module.exports = { SUPPORT_EMAIL, DETAILS, DRAFTS, PRIVACY_ADDITIONS, PRIVACY_GAPS, placeholders, fill };
