# Iconic Design Studios: store launch readiness

Last updated: December 12, 2026.

**Status key:** ✅ done and verified · 🟡 needs you · ⛔ blocked until an earlier step is done · ⬜ not started

## 1. Shopify app permissions

| | Item | Notes |
|---|---|---|
| ✅ | Studio app connected (products and files) | Drafts only; the app is not embedded. |
| 🟡 | Add `read_shipping`, `write_shipping`, `read_inventory`, `read_publications` | Shopify Dev Dashboard → Iconic Studio → new version → release → approve in your store. |
| ⛔ | Re-run the Shopify audit (Studio → Shipping & fulfillment) | Confirms delivery profiles, locations, and that no Studio product is stocked at a PrintKK location. |

## 2. Products and categories

| | Item | Notes |
|---|---|---|
| ✅ | 6 Shopify drafts with verified costs and the "Yoycol" fulfillment route | ICP-000001 to ICP-000006. |
| ✅ | Automatic storefront categories | The Studio sets each product type to the storefront category. Tested: mug → Glassware, tumbler → Tumblers, bags and totes → Handbags. |
| 🟡 | Choose a category for pillows and other home goods | There's no storefront category for them yet, so the pillowcase would show only under "Shop all". |
| 🟡 | Rename the Shopify collection "Coastal Club Test Batch" | Customers can see collection names once they're published. |
| 🟡 | Verify placements in Studio → Placement library | Only you can confirm you checked a real mockup. |
| 🟡 | Decide final prices | Market comparison is in the Studio. Existing prices are unchanged. |
| 🟡 | Publish products: set them to **Active** and add the storefront's sales channel | Products appear on iconicdesignstudios.com only when published to the channel that owns the storefront's Storefront API token (usually "Headless"), not just "Online Store". |

## 3. Shipping and delivery

| | Item | Notes |
|---|---|---|
| ⛔ | Free-shipping profile for Studio print-on-demand products | Needs the shipping permissions and your approval. Your other products keep their current rates. |
| 🟡 | Check your existing local delivery settings | Shopify admin → Settings → Shipping and delivery → Local delivery. Shopify doesn't expose these through its API. Send a screenshot and nothing will be changed until you approve. |
| 🟡 | Match the Studio's local delivery ZIP codes and fee to Shopify | Studio → Shipping & fulfillment → Local delivery. |
| ⛔ | Checkout shipping test | Needs at least one published product (see section 5). |

## 4. Fulfillment

| | Item | Notes |
|---|---|---|
| ✅ | Routing rules and PrintKK guard | Live test: Studio SKUs route to Yoycol; a line assigned to PrintKK is held as a conflict; unknown Studio SKUs are held for review. |
| ✅ | Yoycol, wholesale and in-house products coexist | Each product carries its own route, so mixed carts split by route. Wholesale (Glass America) and in-house routes exist; no products use them yet. |
| 🟡 | Decide how Yoycol orders are placed at launch | The Studio does not submit Yoycol orders. Until an order desk exists: copy each order into Yoycol, pay it, then add the tracking number to the Shopify order. Adding tracking is what sends the customer their shipping email. |
| 🟡 | Confirm PrintKK is either uninstalled or limited to its own products | The audit (section 1) shows this once permissions are added. |

## 5. Customer journey test (before launch)

| | Item | Notes |
|---|---|---|
| ✅ | Storefront browsing, category pages, product pages | Live; currently empty because nothing is published. |
| ⛔ | Variant selection → cart → checkout → shipping rates | Needs one published product. Test with the tumbler, then unpublish it or keep it live. |
| ⛔ | Place a test order with Shopify's test payment gateway (or Bogus Gateway), then refund or cancel it | No real charge; your approval is needed first. |
| ⛔ | Confirm the order shows the right fulfillment route in the Studio | Uses the routing check in Shipping & fulfillment. |

## 6. Customer emails and checkout branding

| | Item | Notes |
|---|---|---|
| 🟡 | Branded email templates | Shopify admin → Settings → Notifications → Customize email templates: logo, accent color #1B3F66, then preview "Order confirmation" and "Shipping confirmation". |
| 🟡 | Sender email on your domain | Settings → Notifications → Sender email, e.g. hello@iconicdesignstudios.com. Shopify will ask you to add new DNS records. Add them alongside your existing ones; don't change your current MX, SPF, DKIM or DMARC records. |
| 🟡 | Checkout branding | Settings → Checkout → Customize: logo and colors. |
| 🟡 | Optional: checkout on your own domain | Checkout runs on 606t75-cv.myshopify.com. Connecting a subdomain such as shop.iconicdesignstudios.com makes it look like yours. |

## 7. Store basics

| | Item | Notes |
|---|---|---|
| 🟡 | Shopify Payments activated, payout bank account added | Settings → Payments. |
| 🟡 | Policies: refund, privacy, terms of service, shipping | Settings → Policies. Made-to-order items usually have a "no returns unless damaged or defective" policy; state it clearly. |
| 🟡 | Taxes | Settings → Taxes and duties: confirm the states where you collect sales tax. |
| 🟡 | Contact email and store address | Settings → General. |
| 🟡 | Remove the Online Store password, if one is set | Only if customers should reach Shopify-hosted pages such as checkout. Test checkout first. |

## 8. Launch day

1. Publish the approved products to the storefront channel.
2. Place one real low-cost order yourself, then cancel or refund it, to confirm the emails and the routing.
3. Watch the first Yoycol orders closely: pay them promptly and add tracking in Shopify.
