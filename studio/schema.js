"use strict";

// Studio database schema (PostgreSQL: Neon in production, PGlite locally/tests).
// Supplier-agnostic: Yoycol, wholesale (e.g. Glass America) and in-house production
// are all rows in `suppliers`. Statements are idempotent and run in order.

const SCHEMA_VERSION = 9;

const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS settings (
    key text PRIMARY KEY,
    value jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,

  `CREATE TABLE IF NOT EXISTS suppliers (
    id text PRIMARY KEY,
    name text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('print_on_demand', 'wholesale', 'in_house')),
    integration text NOT NULL DEFAULT 'manual' CHECK (integration IN ('api', 'manual', 'local')),
    settings jsonb NOT NULL DEFAULT '{}'::jsonb,
    active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `INSERT INTO suppliers (id, name, kind, integration) VALUES
    ('yoycol', 'Yoycol', 'print_on_demand', 'api'),
    ('in-house', 'In-house production', 'in_house', 'local'),
    ('glass-america', 'Glass America', 'wholesale', 'manual')
   ON CONFLICT (id) DO NOTHING`,

  // Product catalogs (cached copies of supplier catalogs).
  `CREATE TABLE IF NOT EXISTS supplier_products (
    id bigserial PRIMARY KEY,
    supplier_id text NOT NULL REFERENCES suppliers(id),
    external_id text NOT NULL,
    product_code text,
    name text NOT NULL,
    category_group text,
    subcategory text,
    image_url text,
    all_over_print boolean NOT NULL DEFAULT false,
    sellable boolean NOT NULL DEFAULT true,
    print_areas jsonb NOT NULL DEFAULT '[]'::jsonb,
    data jsonb NOT NULL DEFAULT '{}'::jsonb,
    synced_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (supplier_id, external_id)
  )`,
  `CREATE TABLE IF NOT EXISTS supplier_variants (
    id bigserial PRIMARY KEY,
    supplier_product_id bigint NOT NULL REFERENCES supplier_products(id) ON DELETE CASCADE,
    external_id text,
    sku text NOT NULL,
    color text,
    color_hex text,
    size text,
    available boolean NOT NULL DEFAULT true,
    data jsonb NOT NULL DEFAULT '{}'::jsonb,
    synced_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (supplier_product_id, sku)
  )`,

  // Product costs: every number records where it came from and whether it is verified.
  `CREATE TABLE IF NOT EXISTS product_costs (
    id bigserial PRIMARY KEY,
    supplier_variant_id bigint NOT NULL REFERENCES supplier_variants(id) ON DELETE CASCADE,
    cost_type text NOT NULL CHECK (cost_type IN ('base', 'shipping_first', 'shipping_additional', 'personalization', 'other')),
    amount numeric(12, 2) NOT NULL,
    currency text NOT NULL DEFAULT 'USD',
    region text,
    source text NOT NULL CHECK (source IN ('supplier_api', 'manual', 'invoice')),
    source_field text,
    verified boolean NOT NULL DEFAULT false,
    verified_note text,
    recorded_at timestamptz NOT NULL DEFAULT now()
  )`,

  `CREATE TABLE IF NOT EXISTS selected_products (
    id bigserial PRIMARY KEY,
    supplier_product_id bigint NOT NULL UNIQUE REFERENCES supplier_products(id) ON DELETE CASCADE,
    note text,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,

  // Files: original artwork, AI images, pattern tiles, print files, mockups.
  `CREATE TABLE IF NOT EXISTS assets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL CHECK (kind IN ('upload', 'ai', 'typography', 'pattern_tile', 'pattern_svg', 'print_file', 'mockup', 'preview', 'research')),
    storage text NOT NULL CHECK (storage IN ('blob', 'local', 'external')),
    storage_key text,
    url text NOT NULL,
    content_type text,
    width integer,
    height integer,
    bytes bigint,
    has_alpha boolean,
    meta jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,

  `CREATE SEQUENCE IF NOT EXISTS design_code_seq`,
  `CREATE TABLE IF NOT EXISTS designs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code text NOT NULL UNIQUE,
    name text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('artwork', 'typography', 'pattern', 'ai')),
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'needs_review', 'approved', 'rejected', 'archived')),
    asset_id uuid REFERENCES assets(id),
    svg_asset_id uuid REFERENCES assets(id),
    spec jsonb NOT NULL DEFAULT '{}'::jsonb,
    parent_id uuid REFERENCES designs(id) ON DELETE SET NULL,
    tags text[] NOT NULL DEFAULT '{}',
    review_note text,
    reviewed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS designs_status_idx ON designs (status, updated_at DESC)`,

  `CREATE TABLE IF NOT EXISTS design_collections (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    description text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS collection_designs (
    collection_id uuid NOT NULL REFERENCES design_collections(id) ON DELETE CASCADE,
    design_id uuid NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
    position integer NOT NULL DEFAULT 0,
    PRIMARY KEY (collection_id, design_id)
  )`,

  // Customized products: a supplier product + design placements per print area.
  `CREATE SEQUENCE IF NOT EXISTS customized_code_seq`,
  `CREATE TABLE IF NOT EXISTS customized_products (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code text NOT NULL UNIQUE,
    name text NOT NULL,
    supplier_product_id bigint NOT NULL REFERENCES supplier_products(id),
    design_id uuid REFERENCES designs(id) ON DELETE SET NULL,
    collection_id uuid REFERENCES design_collections(id) ON DELETE SET NULL,
    placements jsonb NOT NULL DEFAULT '[]'::jsonb,
    quality jsonb NOT NULL DEFAULT '{}'::jsonb,
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'print_files_ready', 'mockup_requested', 'mockup_ready', 'mockup_failed', 'archived')),
    approval_status text NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
    fulfillment text NOT NULL DEFAULT 'print_on_demand' CHECK (fulfillment IN ('print_on_demand', 'in_house', 'local_delivery', 'wholesale')),
    notes text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS customized_collection_idx ON customized_products (collection_id)`,

  // Product templates created in a supplier account (Yoycol designs).
  `CREATE TABLE IF NOT EXISTS supplier_templates (
    id bigserial PRIMARY KEY,
    customized_product_id uuid NOT NULL REFERENCES customized_products(id) ON DELETE CASCADE,
    supplier_id text NOT NULL REFERENCES suppliers(id),
    task_id text,
    design_code text,
    template_id text,
    status text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'success', 'failed')),
    dpi jsonb NOT NULL DEFAULT '[]'::jsonb,
    failure jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,

  `CREATE TABLE IF NOT EXISTS mockups (
    id bigserial PRIMARY KEY,
    customized_product_id uuid NOT NULL REFERENCES customized_products(id) ON DELETE CASCADE,
    source text NOT NULL CHECK (source IN ('supplier', 'local')),
    variant_sku text,
    view_name text,
    url text NOT NULL,
    asset_id uuid REFERENCES assets(id),
    created_at timestamptz NOT NULL DEFAULT now()
  )`,

  `CREATE TABLE IF NOT EXISTS retail_prices (
    id bigserial PRIMARY KEY,
    customized_product_id uuid NOT NULL REFERENCES customized_products(id) ON DELETE CASCADE,
    supplier_variant_id bigint REFERENCES supplier_variants(id),
    retail_amount numeric(12, 2) NOT NULL,
    compare_at_amount numeric(12, 2),
    currency text NOT NULL DEFAULT 'USD',
    target_margin numeric(5, 4),
    notes text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,

  `CREATE TABLE IF NOT EXISTS shopify_mappings (
    id bigserial PRIMARY KEY,
    customized_product_id uuid NOT NULL REFERENCES customized_products(id) ON DELETE CASCADE,
    shopify_product_gid text,
    shopify_variant_gid text,
    supplier_variant_id bigint REFERENCES supplier_variants(id),
    fulfillment text NOT NULL DEFAULT 'print_on_demand' CHECK (fulfillment IN ('print_on_demand', 'in_house', 'local_delivery', 'wholesale')),
    sync_status text NOT NULL DEFAULT 'not_synced' CHECK (sync_status IN ('not_synced', 'draft_created', 'published', 'error')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,

  // Audit trail of approval decisions (designs, products, templates, spending).
  `CREATE TABLE IF NOT EXISTS approvals (
    id bigserial PRIMARY KEY,
    entity_type text NOT NULL,
    entity_id text NOT NULL,
    action text NOT NULL,
    status text NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
    note text,
    meta jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,

  `CREATE TABLE IF NOT EXISTS research_reports (
    id bigserial PRIMARY KEY,
    topic text NOT NULL,
    preset text NOT NULL,
    answer text NOT NULL,
    sources jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,

  `CREATE TABLE IF NOT EXISTS api_usage (
    id bigserial PRIMARY KEY,
    provider text NOT NULL,
    operation text NOT NULL,
    units numeric NOT NULL DEFAULT 1,
    estimated_cost numeric(10, 4),
    meta jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,

  // v2: per-product pricing overrides and listing choices; one Shopify mapping per product+variant.
  `ALTER TABLE customized_products ADD COLUMN IF NOT EXISTS pricing jsonb NOT NULL DEFAULT '{}'::jsonb`,
  `ALTER TABLE customized_products ADD COLUMN IF NOT EXISTS listing jsonb NOT NULL DEFAULT '{}'::jsonb`,
  `CREATE UNIQUE INDEX IF NOT EXISTS shopify_mappings_variant_idx ON shopify_mappings (customized_product_id, COALESCE(shopify_variant_gid, ''))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS retail_prices_variant_idx ON retail_prices (customized_product_id, supplier_variant_id)`,

  // v3: research-to-merchandise workflows (resumable, one item per design × product).
  `CREATE TABLE IF NOT EXISTS workflow_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    category text,
    topic text NOT NULL,
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'researching', 'concepts_ready', 'in_progress', 'review', 'completed', 'archived')),
    options jsonb NOT NULL DEFAULT '{}'::jsonb,
    research_report_id bigint REFERENCES research_reports(id) ON DELETE SET NULL,
    concepts jsonb NOT NULL DEFAULT '[]'::jsonb,
    collection_id uuid REFERENCES design_collections(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS workflow_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id uuid NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
    concept_key text NOT NULL,
    design_id uuid REFERENCES designs(id) ON DELETE SET NULL,
    supplier_product_id bigint NOT NULL REFERENCES supplier_products(id),
    customized_id uuid REFERENCES customized_products(id) ON DELETE SET NULL,
    stage text NOT NULL DEFAULT 'queued' CHECK (stage IN ('queued', 'artwork', 'placed', 'print_files', 'mockup_requested', 'mockups', 'priced', 'approved', 'rejected', 'draft_created', 'failed')),
    error text,
    attempts integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (run_id, concept_key, supplier_product_id)
  )`,
  `CREATE INDEX IF NOT EXISTS workflow_items_run_idx ON workflow_items (run_id, stage)`,

  // v4: placement library, market pricing, design de-duplication, collection identity, quality review.
  `CREATE TABLE IF NOT EXISTS placement_profiles (
    supplier_product_id bigint NOT NULL REFERENCES supplier_products(id) ON DELETE CASCADE,
    placement text NOT NULL,
    zone jsonb NOT NULL,
    status text NOT NULL DEFAULT 'unverified' CHECK (status IN ('verified', 'unverified')),
    source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'measured', 'approved_mockup')),
    notes text,
    verified_customized_id uuid REFERENCES customized_products(id) ON DELETE SET NULL,
    verified_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (supplier_product_id, placement)
  )`,
  `CREATE TABLE IF NOT EXISTS market_comps (
    id bigserial PRIMARY KEY,
    supplier_product_id bigint NOT NULL REFERENCES supplier_products(id) ON DELETE CASCADE,
    query text NOT NULL,
    comps jsonb NOT NULL DEFAULT '[]'::jsonb,
    summary jsonb NOT NULL DEFAULT '{}'::jsonb,
    notes text,
    cost numeric(10, 4),
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS market_comps_product_idx ON market_comps (supplier_product_id, created_at DESC)`,
  `ALTER TABLE designs ADD COLUMN IF NOT EXISTS content_hash text`,
  `ALTER TABLE designs ADD COLUMN IF NOT EXISTS visual_hash text`,
  `CREATE INDEX IF NOT EXISTS designs_content_hash_idx ON designs (content_hash)`,
  `ALTER TABLE design_collections ADD COLUMN IF NOT EXISTS identity jsonb NOT NULL DEFAULT '{}'::jsonb`,
  `ALTER TABLE customized_products ADD COLUMN IF NOT EXISTS quality_review jsonb NOT NULL DEFAULT '{}'::jsonb`,

  // Design Library: licenses (one record can cover many designs, e.g. a purchased bundle), design source,
  // suggested/confirmed attributes, and proof-of-purchase files.
  `CREATE TABLE IF NOT EXISTS design_licenses (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    source text NOT NULL DEFAULT 'licensed' CHECK (source IN ('licensed', 'public_domain', 'ai_generated')),
    vendor text,
    license_type text,
    url text,
    order_ref text,
    commercial_use boolean NOT NULL DEFAULT false,
    pod_allowed boolean NOT NULL DEFAULT false,
    max_units integer,
    units_sold integer NOT NULL DEFAULT 0,
    purchased_at date,
    expires_at date,
    attribution text,
    proof_asset_id uuid REFERENCES assets(id) ON DELETE SET NULL,
    notes text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE designs ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'original' CHECK (source IN ('original', 'licensed', 'public_domain', 'ai_generated'))`,
  `ALTER TABLE designs ADD COLUMN IF NOT EXISTS license_id uuid REFERENCES design_licenses(id) ON DELETE SET NULL`,
  `ALTER TABLE designs ADD COLUMN IF NOT EXISTS attributes jsonb NOT NULL DEFAULT '{}'::jsonb`,
  `CREATE INDEX IF NOT EXISTS designs_license_idx ON designs (license_id)`,
  `UPDATE designs SET source = 'ai_generated' WHERE kind = 'ai' AND source = 'original'`,
  // (assets_kind_check is set once, with every kind, in the v7 block below. Re-adding an older, shorter list here
  // made start-up fail as soon as a mockup photo existed.)

  // v6: Universal Product Library. Every product source is a supplier row (Yoycol, other print-on-demand, wholesale,
  // blank apparel, in-house, handmade, retail, digital); every base product is a supplier_products row, so pricing,
  // collections, quality review, workflows and Shopify drafts work the same for all of them. Supplier API keys are
  // never stored here: only non-secret account references.
  `ALTER TABLE suppliers DROP CONSTRAINT IF EXISTS suppliers_kind_check`,
  `ALTER TABLE suppliers ADD CONSTRAINT suppliers_kind_check CHECK (kind IN ('print_on_demand', 'wholesale', 'blank_apparel', 'in_house', 'handmade', 'retail', 'digital'))`,
  `ALTER TABLE suppliers DROP CONSTRAINT IF EXISTS suppliers_integration_check`,
  `ALTER TABLE suppliers ADD CONSTRAINT suppliers_integration_check CHECK (integration IN ('api', 'manual', 'local', 'catalog_file'))`,
  `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS website text`,
  `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS contact jsonb NOT NULL DEFAULT '{}'::jsonb`,
  `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS account_ref text`,
  `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS terms jsonb NOT NULL DEFAULT '{}'::jsonb`,
  `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS notes text`,
  `ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now()`,
  `UPDATE suppliers SET website = 'https://www.yoycol.com' WHERE id = 'yoycol' AND website IS NULL`,

  `ALTER TABLE supplier_products ADD COLUMN IF NOT EXISTS in_library boolean NOT NULL DEFAULT false`,
  `ALTER TABLE supplier_products ADD COLUMN IF NOT EXISTS source_type text`,
  `ALTER TABLE supplier_products ADD COLUMN IF NOT EXISTS details jsonb NOT NULL DEFAULT '{}'::jsonb`,
  `ALTER TABLE supplier_products ADD COLUMN IF NOT EXISTS archived_at timestamptz`,
  `ALTER TABLE supplier_products ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now()`,
  `CREATE INDEX IF NOT EXISTS supplier_products_library_idx ON supplier_products (in_library, archived_at)`,
  `UPDATE supplier_products SET in_library = true, source_type = COALESCE(source_type, 'print_on_demand')
     WHERE supplier_id = 'yoycol' AND id IN (SELECT supplier_product_id FROM selected_products)`,
  `ALTER TABLE supplier_variants ADD COLUMN IF NOT EXISTS on_hand integer`,
  `ALTER TABLE supplier_variants ADD COLUMN IF NOT EXISTS supplier_stock integer`,

  `ALTER TABLE product_costs DROP CONSTRAINT IF EXISTS product_costs_source_check`,
  `ALTER TABLE product_costs ADD CONSTRAINT product_costs_source_check CHECK (source IN ('supplier_api', 'manual', 'invoice', 'catalog_import'))`,

  // Every supplier that can provide a base product, for cost comparison. The base product's own supplier is one of them.
  `CREATE TABLE IF NOT EXISTS product_offers (
    id bigserial PRIMARY KEY,
    supplier_product_id bigint NOT NULL REFERENCES supplier_products(id) ON DELETE CASCADE,
    supplier_id text NOT NULL REFERENCES suppliers(id),
    supplier_sku text,
    url text,
    unit_cost numeric(12, 2),
    cost_verified boolean NOT NULL DEFAULT false,
    price_breaks jsonb NOT NULL DEFAULT '[]'::jsonb,
    min_order integer,
    production_days jsonb NOT NULL DEFAULT '{}'::jsonb,
    shipping_cost numeric(12, 2),
    notes text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (supplier_product_id, supplier_id)
  )`,

  // Decoration method + chosen variants per customized product (an empty filter means every available variant).
  `ALTER TABLE customized_products ADD COLUMN IF NOT EXISTS decoration text`,
  `ALTER TABLE customized_products ADD COLUMN IF NOT EXISTS variant_filter jsonb NOT NULL DEFAULT '{}'::jsonb`,
  `ALTER TABLE customized_products ALTER COLUMN design_id DROP NOT NULL`,

  // v7: Universal Mockup Generator. Mockup assets (your photos, transparent PNGs, flattened PSDs, licensed and supplier
  // photography, backgrounds, textures, masks) → reusable templates → render jobs. Renders are mockup images only,
  // never print files; they reach a listing only after approval.
  `ALTER TABLE assets DROP CONSTRAINT IF EXISTS assets_kind_check`,
  `ALTER TABLE assets ADD CONSTRAINT assets_kind_check CHECK (kind IN ('upload', 'ai', 'typography', 'pattern_tile', 'pattern_svg', 'print_file', 'mockup', 'preview', 'research', 'license_proof', 'mockup_base', 'mockup_render', 'thumbnail'))`,
  `CREATE TABLE IF NOT EXISTS mockup_assets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL CHECK (kind IN ('photo', 'transparent_png', 'psd', 'licensed', 'supplier_photo', 'background', 'texture', 'mask', 'displacement', 'scene')),
    name text NOT NULL,
    asset_id uuid NOT NULL REFERENCES assets(id),
    thumb_asset_id uuid REFERENCES assets(id),
    content_hash text,
    width integer,
    height integer,
    has_alpha boolean,
    product_type text,
    supplier_product_id bigint REFERENCES supplier_products(id) ON DELETE SET NULL,
    supplier_id text REFERENCES suppliers(id) ON DELETE SET NULL,
    color text,
    color_hex text,
    view text,
    orientation text,
    tags text[] NOT NULL DEFAULT '{}',
    license jsonb NOT NULL DEFAULT '{}'::jsonb,
    archived_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS mockup_assets_hash_idx ON mockup_assets (content_hash) WHERE content_hash IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS mockup_templates (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    base_id uuid NOT NULL REFERENCES mockup_assets(id),
    product_type text,
    supplier_product_id bigint REFERENCES supplier_products(id) ON DELETE SET NULL,
    view text,
    settings jsonb NOT NULL DEFAULT '{}'::jsonb,
    version integer NOT NULL DEFAULT 1,
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ready', 'archived')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS mockup_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    status text NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'running', 'paused', 'cancelled', 'completed')),
    options jsonb NOT NULL DEFAULT '{}'::jsonb,
    estimate jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS mockup_renders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id uuid REFERENCES mockup_jobs(id) ON DELETE SET NULL,
    template_id uuid NOT NULL REFERENCES mockup_templates(id),
    design_id uuid REFERENCES designs(id) ON DELETE SET NULL,
    supplier_product_id bigint REFERENCES supplier_products(id) ON DELETE SET NULL,
    customized_id uuid REFERENCES customized_products(id) ON DELETE SET NULL,
    color text,
    color_hex text,
    decoration text,
    render_key text NOT NULL UNIQUE,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'rendering', 'rendered', 'failed', 'approved', 'rejected')),
    lease_until timestamptz,
    asset_id uuid REFERENCES assets(id) ON DELETE SET NULL,
    thumb_asset_id uuid REFERENCES assets(id) ON DELETE SET NULL,
    render_mode text,
    quality jsonb NOT NULL DEFAULT '{}'::jsonb,
    error text,
    attempts integer NOT NULL DEFAULT 0,
    mockup_id bigint REFERENCES mockups(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS mockup_renders_job_idx ON mockup_renders (job_id, status)`,
  `CREATE INDEX IF NOT EXISTS mockup_renders_design_idx ON mockup_renders (design_id, supplier_product_id)`,
  `ALTER TABLE mockups ADD COLUMN IF NOT EXISTS color text`,
  `ALTER TABLE mockups ADD COLUMN IF NOT EXISTS render_id uuid`,

  // v8: Customer Personalization Engine. Templates (fields, areas, pricing) assigned to products, categories or
  // collections; customer personalizations referenced from Shopify cart lines by ID only; encrypted customer files
  // (originals, previews, production files) in private storage; proofs; bulk orders; quote requests; and an outbox
  // that records messages without sending them.
  `CREATE TABLE IF NOT EXISTS personalization_templates (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    category text,
    description text,
    fields jsonb NOT NULL DEFAULT '[]'::jsonb,
    areas jsonb NOT NULL DEFAULT '[]'::jsonb,
    pricing jsonb NOT NULL DEFAULT '{}'::jsonb,
    settings jsonb NOT NULL DEFAULT '{}'::jsonb,
    version integer NOT NULL DEFAULT 1,
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ready', 'archived')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS personalization_assignments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    template_id uuid NOT NULL REFERENCES personalization_templates(id) ON DELETE CASCADE,
    scope text NOT NULL CHECK (scope IN ('product', 'category', 'collection')),
    target text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (scope, target)
  )`,
  `CREATE TABLE IF NOT EXISTS personalization_products (
    customized_product_id uuid PRIMARY KEY REFERENCES customized_products(id) ON DELETE CASCADE,
    enabled boolean NOT NULL DEFAULT false,
    template_id uuid REFERENCES personalization_templates(id) ON DELETE SET NULL,
    levels jsonb NOT NULL DEFAULT '[]'::jsonb,
    plan jsonb NOT NULL DEFAULT '{}'::jsonb,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE shopify_mappings ADD COLUMN IF NOT EXISTS personalization_level text`,
  `CREATE TABLE IF NOT EXISTS personalizations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    ref text NOT NULL UNIQUE,
    template_id uuid REFERENCES personalization_templates(id) ON DELETE SET NULL,
    template_version integer,
    customized_product_id uuid REFERENCES customized_products(id) ON DELETE SET NULL,
    shopify_product_gid text,
    base_variant_gid text,
    expected_variant_gid text,
    level jsonb NOT NULL DEFAULT '{}'::jsonb,
    "values" jsonb NOT NULL DEFAULT '{}'::jsonb,
    summary text,
    layout jsonb NOT NULL DEFAULT '{}'::jsonb,
    color text,
    size text,
    decoration text,
    quantity integer NOT NULL DEFAULT 1,
    pricing jsonb NOT NULL DEFAULT '{}'::jsonb,
    bulk_id uuid,
    proof_required boolean NOT NULL DEFAULT false,
    rights_confirmed boolean NOT NULL DEFAULT false,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'received', 'artwork_review', 'proof_preparing', 'proof_sent', 'changes_requested', 'proof_approved', 'ready', 'in_production', 'completed', 'held', 'cancelled', 'expired')),
    hold_reason text,
    fulfillment jsonb NOT NULL DEFAULT '{}'::jsonb,
    order_gid text,
    order_name text,
    order_line jsonb,
    session_hash text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS personalizations_status_idx ON personalizations (status, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS personalizations_order_idx ON personalizations (order_gid)`,
  `CREATE INDEX IF NOT EXISTS personalizations_bulk_idx ON personalizations (bulk_id)`,
  `CREATE TABLE IF NOT EXISTS personalization_events (
    id bigserial PRIMARY KEY,
    personalization_id uuid NOT NULL REFERENCES personalizations(id) ON DELETE CASCADE,
    status text NOT NULL,
    note text,
    actor text NOT NULL DEFAULT 'studio',
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS customer_files (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    role text NOT NULL CHECK (role IN ('original', 'preview', 'production', 'proof')),
    personalization_id uuid REFERENCES personalizations(id) ON DELETE SET NULL,
    quote_id uuid,
    storage text NOT NULL,
    storage_key text NOT NULL,
    url text,
    content_type text NOT NULL,
    file_name text,
    bytes integer NOT NULL,
    width integer,
    height integer,
    has_alpha boolean,
    sha256 text NOT NULL,
    iv text NOT NULL,
    wrapped_key text NOT NULL,
    checks jsonb NOT NULL DEFAULT '{}'::jsonb,
    meta jsonb NOT NULL DEFAULT '{}'::jsonb,
    uploader text NOT NULL DEFAULT 'customer' CHECK (uploader IN ('customer', 'studio')),
    session_hash text,
    rights_confirmed boolean NOT NULL DEFAULT false,
    retain_until timestamptz,
    deleted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS customer_files_owner_idx ON customer_files (personalization_id, role)`,
  `CREATE TABLE IF NOT EXISTS personalization_proofs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    personalization_id uuid NOT NULL REFERENCES personalizations(id) ON DELETE CASCADE,
    version integer NOT NULL,
    file_id uuid REFERENCES customer_files(id) ON DELETE SET NULL,
    token_hash text NOT NULL UNIQUE,
    status text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'approved', 'changes_requested', 'superseded')),
    note text,
    response text,
    expires_at timestamptz NOT NULL,
    responded_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS personalization_bulk (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    ref text NOT NULL UNIQUE,
    customized_product_id uuid REFERENCES customized_products(id) ON DELETE SET NULL,
    template_id uuid REFERENCES personalization_templates(id) ON DELETE SET NULL,
    row_count integer NOT NULL,
    quantity integer NOT NULL,
    pricing jsonb NOT NULL DEFAULT '{}'::jsonb,
    status text NOT NULL DEFAULT 'pending',
    session_hash text,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS quote_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    ref text NOT NULL UNIQUE,
    kind text NOT NULL CHECK (kind IN ('corporate', 'school', 'team', 'large_order', 'other')),
    status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reviewing', 'quoted', 'draft_order_created', 'won', 'lost', 'archived')),
    contact jsonb NOT NULL DEFAULT '{}'::jsonb,
    details jsonb NOT NULL DEFAULT '{}'::jsonb,
    quote jsonb NOT NULL DEFAULT '{}'::jsonb,
    draft_order_gid text,
    draft_order_name text,
    notes text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS outbox (
    id bigserial PRIMARY KEY,
    kind text NOT NULL,
    reference text,
    recipient text,
    subject text NOT NULL,
    body text NOT NULL,
    status text NOT NULL DEFAULT 'not_sent',
    reason text,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,

  // ---------- Orders (v9) ----------
  // Shopify orders mirrored for the Studio's order dashboard. Only what fulfillment needs is kept: order and
  // line details, totals and the Studio's own review state. No customer names, emails or addresses are stored;
  // the shipping address is read from Shopify at the moment an approved order is sent to Yoycol.
  `CREATE TABLE IF NOT EXISTS orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shopify_order_gid text NOT NULL UNIQUE,
    legacy_id text,
    name text NOT NULL,
    placed_at timestamptz,
    financial_status text,
    fulfillment_status text,
    cancelled_at timestamptz,
    test boolean NOT NULL DEFAULT false,
    currency text NOT NULL DEFAULT 'USD',
    totals jsonb NOT NULL DEFAULT '{}'::jsonb,
    shipping_title text,
    lines jsonb NOT NULL DEFAULT '[]'::jsonb,
    estimate jsonb NOT NULL DEFAULT '{}'::jsonb,
    issues jsonb NOT NULL DEFAULT '[]'::jsonb,
    hold boolean NOT NULL DEFAULT false,
    hold_reason text,
    notes text,
    synced_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS orders_placed_idx ON orders (placed_at DESC)`,
  // One supplier order per Shopify order and supplier at a time. store_order_sn is the number Yoycol sees; Yoycol
  // rejects a repeated number (even after cancelling), and the partial unique index stops a second submission here.
  `CREATE TABLE IF NOT EXISTS supplier_orders (
    id bigserial PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    supplier_id text NOT NULL,
    store_order_sn text NOT NULL UNIQUE,
    attempt integer NOT NULL DEFAULT 1,
    status text NOT NULL DEFAULT 'submitting' CHECK (status IN ('submitting', 'unknown', 'failed', 'need_approval', 'unpaid', 'paid', 'in_production', 'shipped', 'delivered', 'completed', 'cancelled')),
    external_id text,
    external_no text,
    status_code integer,
    status_label text,
    can_pay boolean,
    amounts jsonb NOT NULL DEFAULT '{}'::jsonb,
    items jsonb NOT NULL DEFAULT '[]'::jsonb,
    packages jsonb NOT NULL DEFAULT '{}'::jsonb,
    error text,
    approved_note text,
    approved_at timestamptz,
    submitted_at timestamptz,
    last_synced_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS supplier_orders_active_idx ON supplier_orders (order_id, supplier_id) WHERE status NOT IN ('failed', 'cancelled')`,
  // Audit trail for orders, and the de-duplication log for supplier webhooks (external_id = the webhook eventId).
  `CREATE TABLE IF NOT EXISTS order_events (
    id bigserial PRIMARY KEY,
    order_id uuid REFERENCES orders(id) ON DELETE CASCADE,
    kind text NOT NULL,
    external_id text UNIQUE,
    detail jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS order_events_order_idx ON order_events (order_id, created_at DESC)`
];

module.exports = { SCHEMA_VERSION, STATEMENTS };
