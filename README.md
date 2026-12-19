# Iconic Design Shoppe

Brand tagline: **Be remembered.** The new domain `iconicdesignshoppe.com` has been purchased; keep the current production hostname and contact email until the domain and email services are separately verified. The legacy Git repository name is intentionally unchanged.

Responsive apparel and promo-goods storefront using a same-origin Node API proxy for Shopify Storefront API requests. Shopify is the source of truth for products, collections, images, prices, variants, inventory availability, carts, and hosted checkout. Products created in Ninja POD sync to Shopify; orders placed through Shopify checkout are then available to Ninja POD for fulfillment through its Shopify app.

## Requirements

- Node.js 24.x
- A Shopify store with the Ninja POD app installed
- A Storefront API token with product/collection read and cart permissions (prefer a private token for the server)

## Run locally

Copy `.env.example` to `.env`, then set the Shopify values in `.env`. Never commit `.env`, upload it in a static archive, or use a Shopify Admin API token here.

```sh
cp .env.example .env
npm run start:local
```

Open `http://localhost:3000`. If the server environment is not configured, the site deliberately uses its sample catalog and demo-only cart. Demo checkout never places an order.

## Server environment

- `SHOPIFY_STORE_DOMAIN`: the store's `*.myshopify.com` hostname
- `SHOPIFY_STOREFRONT_PRIVATE_TOKEN`: preferred private Storefront token; stored only in the Node process environment and sent with Shopify's private-token header
- `SHOPIFY_STOREFRONT_ACCESS_TOKEN`: optional public Storefront token fallback, also stored only in the Node process environment
- `SHOPIFY_API_VERSION`: Storefront API version (defaults to `2026-10`)
- `PORT`: listening port supplied by the host (defaults to `3000`)

`server.js` only serves an explicit allowlist of public storefront assets. Its same-origin `/api` routes construct Shopify GraphQL operations on the server; the browser cannot submit arbitrary GraphQL and never receives the API token. The supported routes are `/api/status`, `/api/catalog`, and `/api/cart` (GET, POST, PATCH, DELETE).

## Shopify and Ninja POD setup

1. Install the [Ninja POD Shopify app](https://apps.shopify.com/ninja-pod), then create or sync products and publish them to the sales channel used by the Storefront API.
2. Create/configure Storefront API access for published products, collections, and cart operations. Put the `*.myshopify.com` hostname and preferably a private Storefront token in server environment variables. Never use an Admin API token.
3. Keep product data and collection membership in Shopify/Ninja POD. The storefront reads Shopify's paginated products and collections rather than maintaining a second catalog.
4. Shopify's `checkoutUrl` sends customers to Shopify-hosted checkout. Run a real test order and confirm Ninja POD receives it before advertising the store as live.

## Vercel deployment

Import `juliedion/iconicdesignstudios` in Vercel and use these Build & Development settings:

- **Application Preset:** Other
- **Root Directory:** `.`
- **Build Command:** `npm run build` (runs the proxy test suite)
- **Output Directory:** `public`
- **Install Command:** `npm install`
- **Node.js Version:** `24.x`

`vercel.json` is included to set the static output directory and rewrite `/products/:handle` to the storefront shell so a product detail URL works on direct visits and refreshes. The `/api` directory is auto-detected as Node.js Vercel Functions; no custom API rewrite is needed.

Add these server-side environment variables in Vercel Project Settings for Production, Preview, and Development as appropriate:

- `SHOPIFY_STORE_DOMAIN`: the store's `*.myshopify.com` hostname
- `SHOPIFY_STOREFRONT_PRIVATE_TOKEN`: preferred private Storefront token
- `SHOPIFY_API_VERSION`: optional; defaults to `2026-10`
- `SHOPIFY_STOREFRONT_ACCESS_TOKEN`: optional public-token fallback if a private token is unavailable

Never add token values to GitHub or `NEXT_PUBLIC_*` variables. Do not set `PORT` for Vercel Functions. The current repository contains no real Shopify credentials, so deployments remain in demo mode until the server-side variables are configured.

The Vercel `public/` directory contains the existing HTML/CSS/JS storefront and brand assets. Node API functions live under `api/`; `server.js` remains the local Node server. Run `npm test` locally to validate the Shopify proxy.