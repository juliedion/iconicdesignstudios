# Iconic Design Shoppe: store launch readiness

Last updated: December 13, 2026.

**Live version:** Studio → **Launch readiness** works out most of these statuses from live Shopify data, lets you check off manual tasks, and links straight to each Shopify settings page. This file is the written summary.

**Status key:** ✅ done and verified · 🟡 needs you · ⛔ blocked until an earlier step is done · ⏸ deferred on purpose

## 1. Brand and storefront

| | Item | Notes |
|---|---|---|
| ✅ | Brand name: Iconic Design Shoppe | Wordmark, badge, header, footer, page titles, sharing image and tags, Studio. |
| 🟡 | Domain migration and SSL | Legacy domain www.iconicdesignstudios.com remains active. New primary domain iconicdesignshoppe.com is purchased; connect and verify the new domain before updating canonical URLs and configuring redirects. |
| ✅ | Policy pages on the storefront | /policies/shipping-policy, /refund-policy, /privacy-policy, /terms-of-service, linked in the footer. Text comes live from Shopify. |
| 🟡 | Store name in Shopify | Settings → General → Store name → Iconic Design Shoppe. |
| 🟡 | Store contact email and address | Settings → General. Use julie@iconicdesignstudios.com. Shopify asks for an address here: use a PO box or mailbox service rather than your home where Shopify allows it. The Studio's policies never require an address. |

## 2. Shopify app permissions (Iconic Studio)

| | Item | Notes |
|---|---|---|
| ✅ | Products, files, shipping, inventory, locations, publications | Granted earlier, including `write_inventory`. Studio → Settings → Shopify connection confirms the live grant. |
| 🟡 | Add `read_legal_policies` and `write_legal_policies` if not yet granted | Both are valid scopes for Admin API 2026-10 (the Studio's version) and need no special Shopify approval. They cover reading policies (`ShopPolicy`) and sending them (`shopPolicyUpdate`). Launch readiness lists only the permissions Shopify hasn't actually granted, so nothing is requested twice. |
| 🟡 | Then: release the version, approve it on the store, press Refresh connection | Studio → Settings → Shopify connection shows what's granted. |

## 3. Products and categories

| | Item | Notes |
|---|---|---|
| ✅ | 6 Shopify drafts (ICP-000001 to ICP-000006) | Drafts, tagged for Yoycol, not published to any channel (audit, December 13). |
| ✅ | Automatic storefront categories | Product type first, then collections, then title. |
| ✅ | Home & Living category | Pillows, throws, blankets and other home goods. Studio products from Yoycol's home categories are typed for it automatically. |
| 🟡 | Rename the Shopify collection "Coastal Club Test Batch" | Now editable in Studio → Collections → Shopify collections (the web address stays the same). Studio collections can be renamed too, optionally renaming the matching Shopify collection. |
| 🟡 | Verify placements in Studio → Placement library | Only you can confirm you checked a real mockup. |
| 🟡 | Decide final prices | Market comparison is in the Studio. |
| ⛔ | Publish products to the Headless channel | Only after locations, shipping and policies are done. Not done without your approval. |

## 4. Locations, inventory and shipping

| | Item | Notes |
|---|---|---|
| ✅ | Shop location is the only stocking location for Studio products; none at PrintKK | Audit, December 13. |
| 🟡 | Create the "Yoycol — Print on Demand" location | Settings → Locations. Use a business mailing address (PO box or mailbox service), not your home or Yoycol's warehouse. Leave local delivery and pickup off. Don't stock existing products there when asked. |
| 🟡 | Studio → Shipping & fulfillment → Fulfillment locations | Yoycol → Yoycol — Print on Demand; In-house and Local delivery → Shop location. |
| ⛔ | Create the Yoycol free-shipping profile | Studio → Shipping & fulfillment, after the location exists. Free standard shipping, all US states. |
| ⛔ | Move the six drafts to the Yoycol location | Studio → Inventory locations → Preview → Approve all, once the Yoycol location is set. |
| ✅ | Local delivery (Shopify) | Shop location, distance-based: up to 6 mi $5, 6–15 mi $20, $20 minimum, NY only. Not changed by the Studio. |
| 🟡 | Save the same zones in Studio → Local delivery | Used to explain and test routing only. Shopify decides at checkout. |
| ✅ | Mixed carts | Any print-on-demand item makes the order ship (Shopify rule). The Studio's routing test confirms it. |

## 5. Policies

| | Item | Notes |
|---|---|---|
| ✅ | Drafts written from your rules | Refund (final sale for personalized and made-to-order items, 30-day returns for in-stock items, damaged/defective/incorrect, return shipping), shipping (free US shipping for print on demand, in-house rates, local delivery zones, mixed carts), terms of service, contact information. No invented timelines or business details. |
| ✅ | Business details are optional | No LLC, EIN or registered name needed. Blank details are left out (policies use Iconic Design Shoppe and your email); no address is ever required. |
| ✅ | Cancellation wording approved | Made-to-order and personalized orders may be canceled before production begins, subject to applicable consumer protection laws. |
| 🟡 | Review and approve each policy, then send it | Studio → Settings → Store policies. Each one stays a draft until you approve it; editing it returns it to draft; only approved text can be sent, one policy at a time with confirmation. |
| 🟡 | Privacy policy additions | Shopify manages the policy itself. The Studio proposes additions (Vercel hosting, Google Fonts, session-storage cart, no analytics or ad scripts, Shopify checkout, production partner and carriers, privacy contact), each checked against the site. Nothing is said about selling or sharing data: decide that yourself. Approve, copy, and paste at the end of the policy in Shopify. |
| ✅ | Legal notice | Not needed while you sell only in the US. |
| 🟡 | Return rules | Shopify admin → Settings → Returns, to match the refund policy: 30-day window for eligible items; mark personalized/made-to-order items final sale. Not available to apps. |

## 6. Checkout, payments and customer emails

| | Item | Notes |
|---|---|---|
| ⛔ | Shopify Payments | Under review by Shopify. The Studio doesn't touch it. Mark it done in Launch readiness once approved. |
| 🟡 | Checkout branding | Settings → Checkout → Customize: navy wordmark (www.iconicdesignstudios.com/brand/iconic-design-shoppe-wordmark-navy.png), navy #1B3F66, pink #E0097A. |
| ✅ | Policy links at checkout | Shopify shows them automatically once the policies are set in Shopify. |
| 🟡 | Branded email templates and sender name | Settings → Notifications. Same logo and colors. Sender email on your domain needs new DNS records; add them alongside your existing ones. |
| 🟡 | Remove the Online Store password | Only after a successful test checkout. |

## 7. Fulfillment

| | Item | Notes |
|---|---|---|
| ✅ | Routing rules and PrintKK guard | Studio SKUs route to Yoycol; anything assigned to PrintKK is flagged. |
| ✅ | No automatic supplier orders | The Studio has no code that places Yoycol orders. |
| 🟡 | How Yoycol orders are placed at launch | Copy each order into Yoycol, pay it, then add the tracking number to the Shopify order (this sends the customer their shipping email). |

## 8. Deferred on purpose

| | Item | Notes |
|---|---|---|
| ⏸ | Business registration and EIN | Then fill in the legal business name in the policies. |
| ⏸ | Sales tax registration and Shopify tax settings | Settings → Taxes and duties, once registered. |
| ⏸ | Additional shipping carriers | Later. |

## 9. Customer journey test, then launch

1. With your approval, publish one in-house test product and one Yoycol product.
2. Test checkout with Shopify's test gateway: shipping rates, free Yoycol shipping, local delivery at an in-zone NY address, a mixed cart (should ship), and policy links.
3. Refund or cancel the test order. Confirm the route in the Studio.
4. Publish the approved products, remove the store password, and watch the first Yoycol orders closely.
