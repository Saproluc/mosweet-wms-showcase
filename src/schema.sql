-- Acme WMS core schema. Sample data is loaded by the seed, not by this file.
-- Later stages should add tables instead of overloading these:
--   suppliers, purchase_orders, purchase_order_lines  (receiving)
--   customers, sales_orders, sales_order_lines, shipments  (picking and shipping)
-- Stock coming in writes a movement with movement_type = 'receipt'
-- and reference_type = 'purchase_order'.
-- Stock going out to a customer writes movement_type = 'shipment'
-- and reference_type = 'sales_order'.
-- Reorder points already live on products.

CREATE TABLE IF NOT EXISTS users (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'staff')),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower ON users (lower(username));

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  csrf_token TEXT NOT NULL DEFAULT '',
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS csrf_token TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS categories_name_lower ON categories (lower(name));

CREATE TABLE IF NOT EXISTS products (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category_id INTEGER REFERENCES categories (id),
  barcode TEXT NOT NULL,
  photo_path TEXT,
  unit TEXT NOT NULL DEFAULT 'ea',
  reorder_point INTEGER CHECK (reorder_point IS NULL OR reorder_point >= 0),
  reorder_qty INTEGER CHECK (reorder_qty IS NULL OR reorder_qty >= 0),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS products_sku_lower ON products (lower(sku));
CREATE UNIQUE INDEX IF NOT EXISTS products_barcode_lower ON products (lower(barcode));
CREATE INDEX IF NOT EXISTS products_name_lower ON products (lower(name));

CREATE TABLE IF NOT EXISTS locations (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  parent_id INTEGER REFERENCES locations (id),
  kind TEXT NOT NULL CHECK (kind IN ('warehouse', 'aisle', 'shelf', 'bin')),
  code TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  barcode TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS locations_sibling_code
  ON locations (COALESCE(parent_id, 0), lower(code));
CREATE UNIQUE INDEX IF NOT EXISTS locations_barcode_lower ON locations (lower(barcode));

CREATE TABLE IF NOT EXISTS inventory (
  product_id INTEGER NOT NULL REFERENCES products (id),
  location_id INTEGER NOT NULL REFERENCES locations (id),
  qty INTEGER NOT NULL CHECK (qty >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, location_id)
);

CREATE INDEX IF NOT EXISTS inventory_location_idx ON inventory (location_id);

CREATE TABLE IF NOT EXISTS movements (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products (id),
  qty INTEGER NOT NULL CHECK (qty > 0),
  movement_type TEXT NOT NULL CHECK (movement_type IN ('adjustment', 'move', 'receipt', 'shipment')),
  from_location_id INTEGER REFERENCES locations (id),
  to_location_id INTEGER REFERENCES locations (id),
  reason TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  reference_type TEXT,
  reference_id INTEGER,
  user_id INTEGER REFERENCES users (id) ON DELETE SET NULL,
  user_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS movements_created_idx ON movements (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS movements_product_idx ON movements (product_id, created_at DESC);

CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS manager_id INTEGER REFERENCES users (id);
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_owner BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS permissions JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE users ADD COLUMN IF NOT EXISTS template TEXT NOT NULL DEFAULT 'custom';
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id INTEGER REFERENCES users (id) ON DELETE SET NULL,
  user_name TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  detail TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS audit_created_idx ON audit_log (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS audit_user_idx ON audit_log (user_id, created_at DESC);

ALTER TABLE users ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'America/New_York';
ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT NOT NULL DEFAULT '';

ALTER TABLE products ADD COLUMN IF NOT EXISTS customer_code TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS product_url TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS catalog_status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE products ADD COLUMN IF NOT EXISTS sn_managed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS lot_managed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS single_label BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS magnetic BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS battery BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS pressurized BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS liquid BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS dangerous BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS value_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS length_mm INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS width_mm INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS height_mm INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS weight_g INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS doc_counters (
  name TEXT PRIMARY KEY,
  n INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS product_barcodes (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  barcode TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'extra',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS product_barcodes_lower ON product_barcodes (lower(barcode));

CREATE TABLE IF NOT EXISTS product_serials (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  sn TEXT NOT NULL,
  received_at TIMESTAMPTZ,
  shipped_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS product_serials_sn ON product_serials (lower(sn));

CREATE TABLE IF NOT EXISTS materials (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'box',
  length_mm INTEGER NOT NULL DEFAULT 0,
  width_mm INTEGER NOT NULL DEFAULT 0,
  height_mm INTEGER NOT NULL DEFAULT 0,
  weight_g INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS materials_code_lower ON materials (lower(code));

CREATE TABLE IF NOT EXISTS platform_accounts (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  platform TEXT NOT NULL DEFAULT 'Shop',
  store_name TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sku_maps (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  account_id INTEGER REFERENCES platform_accounts (id) ON DELETE SET NULL,
  platform_sku TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS inventory_lots (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products (id),
  location_id INTEGER REFERENCES locations (id),
  lot_code TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK (qty >= 0),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reference_type TEXT,
  reference_id INTEGER,
  customer_ref TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS inventory_lots_product_idx ON inventory_lots (product_id, received_at);

CREATE TABLE IF NOT EXISTS stock_reservations (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products (id),
  qty INTEGER NOT NULL CHECK (qty > 0),
  order_kind TEXT NOT NULL,
  order_id INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stock_reservations_product_idx ON stock_reservations (product_id);

CREATE TABLE IF NOT EXISTS inbound_asns (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_no TEXT NOT NULL,
  customer_ref TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  warehouse_id INTEGER REFERENCES locations (id),
  contact TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  transport TEXT NOT NULL DEFAULT 'express',
  eta TIMESTAMPTZ,
  tracking_no TEXT NOT NULL DEFAULT '',
  container_no TEXT NOT NULL DEFAULT '',
  arrived_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  putaway_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS inbound_asns_doc ON inbound_asns (doc_no);

CREATE TABLE IF NOT EXISTS inbound_lines (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  asn_id INTEGER NOT NULL REFERENCES inbound_asns (id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products (id),
  pack_mode TEXT NOT NULL DEFAULT 'carton',
  cartons INTEGER NOT NULL DEFAULT 1,
  qty_per_carton INTEGER NOT NULL DEFAULT 1,
  lot_code TEXT NOT NULL DEFAULT '',
  expected_qty INTEGER NOT NULL DEFAULT 0,
  received_qty INTEGER NOT NULL DEFAULT 0,
  damaged_qty INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS outbound_orders (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_no TEXT NOT NULL,
  customer_ref TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  warehouse_id INTEGER REFERENCES locations (id),
  currency TEXT NOT NULL DEFAULT 'USD',
  ship_type TEXT NOT NULL DEFAULT 'channel',
  carrier TEXT NOT NULL DEFAULT '',
  service_code TEXT NOT NULL DEFAULT '',
  insured BOOLEAN NOT NULL DEFAULT FALSE,
  signature BOOLEAN NOT NULL DEFAULT FALSE,
  resale BOOLEAN NOT NULL DEFAULT FALSE,
  platform TEXT NOT NULL DEFAULT '',
  store_phone TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  platform_note TEXT NOT NULL DEFAULT '',
  store_note TEXT NOT NULL DEFAULT '',
  ship_name TEXT NOT NULL DEFAULT '',
  ship_company TEXT NOT NULL DEFAULT '',
  ship_phone TEXT NOT NULL DEFAULT '',
  ship_phone_ext TEXT NOT NULL DEFAULT '',
  ship_country TEXT NOT NULL DEFAULT 'US',
  ship_state TEXT NOT NULL DEFAULT '',
  ship_city TEXT NOT NULL DEFAULT '',
  ship_postal TEXT NOT NULL DEFAULT '',
  ship_street TEXT NOT NULL DEFAULT '',
  ship_email TEXT NOT NULL DEFAULT '',
  tracking_no TEXT NOT NULL DEFAULT '',
  pick_type TEXT NOT NULL DEFAULT '',
  package_count INTEGER NOT NULL DEFAULT 1,
  submitted_at TIMESTAMPTZ,
  shipped_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS outbound_orders_doc ON outbound_orders (doc_no);

CREATE TABLE IF NOT EXISTS outbound_lines (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES outbound_orders (id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products (id),
  qty INTEGER NOT NULL CHECK (qty > 0),
  lot_code TEXT NOT NULL DEFAULT '',
  picked_qty INTEGER NOT NULL DEFAULT 0,
  packed_qty INTEGER NOT NULL DEFAULT 0,
  bin_id INTEGER REFERENCES locations (id)
);

CREATE TABLE IF NOT EXISTS returns (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_no TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  warehouse_id INTEGER REFERENCES locations (id),
  order_id INTEGER REFERENCES outbound_orders (id),
  tracking_no TEXT NOT NULL DEFAULT '',
  carrier TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'customer',
  abandon_on DATE,
  submitted_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS returns_doc ON returns (doc_no);

CREATE TABLE IF NOT EXISTS return_lines (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  return_id INTEGER NOT NULL REFERENCES returns (id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products (id),
  qty INTEGER NOT NULL CHECK (qty > 0),
  lot_code TEXT NOT NULL DEFAULT '',
  disposition TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS work_orders (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_no TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  warehouse_id INTEGER REFERENCES locations (id),
  priority TEXT NOT NULL DEFAULT 'normal',
  doc_type TEXT NOT NULL DEFAULT 'value_added',
  problem_type TEXT NOT NULL DEFAULT 'relabel',
  reference_no TEXT NOT NULL DEFAULT '',
  due_on DATE,
  note TEXT NOT NULL DEFAULT '',
  instruction TEXT NOT NULL DEFAULT '',
  from_product_id INTEGER REFERENCES products (id),
  to_product_id INTEGER REFERENCES products (id),
  qty INTEGER NOT NULL DEFAULT 0,
  submitted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS work_orders_doc ON work_orders (doc_no);

CREATE TABLE IF NOT EXISTS tracking_parcels (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tracking_no TEXT NOT NULL,
  customer_ref TEXT NOT NULL DEFAULT '',
  order_id INTEGER REFERENCES outbound_orders (id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'info_received',
  carrier TEXT NOT NULL DEFAULT '',
  service_name TEXT NOT NULL DEFAULT '',
  warehouse_id INTEGER REFERENCES locations (id),
  from_country TEXT NOT NULL DEFAULT 'US',
  to_country TEXT NOT NULL DEFAULT 'US',
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  first_update_at TIMESTAMPTZ,
  last_update_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tracking_events (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  parcel_id INTEGER NOT NULL REFERENCES tracking_parcels (id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS return_mail (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_no TEXT NOT NULL,
  customer_ref TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  country TEXT NOT NULL DEFAULT 'US',
  service_code TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'USD',
  insured BOOLEAN NOT NULL DEFAULT FALSE,
  signature BOOLEAN NOT NULL DEFAULT FALSE,
  warehouse_id INTEGER REFERENCES locations (id),
  related_no TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  tracking_no TEXT NOT NULL DEFAULT '',
  problem TEXT NOT NULL DEFAULT '',
  charge_cents INTEGER NOT NULL DEFAULT 0,
  weight_g INTEGER NOT NULL DEFAULT 0,
  from_name TEXT NOT NULL DEFAULT '',
  from_phone TEXT NOT NULL DEFAULT '',
  from_state TEXT NOT NULL DEFAULT '',
  from_city TEXT NOT NULL DEFAULT '',
  from_postal TEXT NOT NULL DEFAULT '',
  from_street TEXT NOT NULL DEFAULT '',
  from_company TEXT NOT NULL DEFAULT '',
  length_mm INTEGER NOT NULL DEFAULT 0,
  width_mm INTEGER NOT NULL DEFAULT 0,
  height_mm INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS return_mail_doc ON return_mail (doc_no);

CREATE TABLE IF NOT EXISTS carriers (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  note TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS carriers_code_lower ON carriers (lower(code));

CREATE TABLE IF NOT EXISTS carrier_rates (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  carrier_id INTEGER NOT NULL REFERENCES carriers (id) ON DELETE CASCADE,
  service_code TEXT NOT NULL DEFAULT 'ground',
  country TEXT NOT NULL DEFAULT 'US',
  max_weight_g INTEGER NOT NULL,
  price_cents INTEGER NOT NULL,
  residential_cents INTEGER NOT NULL DEFAULT 0,
  signature_cents INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS saved_addresses (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'common',
  label TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT 'US',
  state TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  postal TEXT NOT NULL DEFAULT '',
  street TEXT NOT NULL DEFAULT '',
  street2 TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS fba_orders (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_no TEXT NOT NULL,
  customer_ref TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  warehouse_id INTEGER REFERENCES locations (id),
  delivery TEXT NOT NULL DEFAULT 'truck',
  currency TEXT NOT NULL DEFAULT 'USD',
  platform TEXT NOT NULL DEFAULT '',
  store_note TEXT NOT NULL DEFAULT '',
  pack_service BOOLEAN NOT NULL DEFAULT FALSE,
  resale BOOLEAN NOT NULL DEFAULT FALSE,
  shipment_id TEXT NOT NULL DEFAULT '',
  shipment_track TEXT NOT NULL DEFAULT '',
  fba_address BOOLEAN NOT NULL DEFAULT TRUE,
  dest_label TEXT NOT NULL DEFAULT '',
  ship_name TEXT NOT NULL DEFAULT '',
  ship_phone TEXT NOT NULL DEFAULT '',
  ship_country TEXT NOT NULL DEFAULT 'US',
  ship_state TEXT NOT NULL DEFAULT '',
  ship_city TEXT NOT NULL DEFAULT '',
  ship_postal TEXT NOT NULL DEFAULT '',
  ship_street TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  tracking_no TEXT NOT NULL DEFAULT '',
  carrier TEXT NOT NULL DEFAULT '',
  carton_count INTEGER NOT NULL DEFAULT 0,
  pallet_count INTEGER NOT NULL DEFAULT 0,
  submitted_at TIMESTAMPTZ,
  shipped_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS fba_orders_doc ON fba_orders (doc_no);

CREATE TABLE IF NOT EXISTS fba_lines (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fba_id INTEGER NOT NULL REFERENCES fba_orders (id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products (id),
  carton_no TEXT NOT NULL DEFAULT '',
  qty_per_carton INTEGER NOT NULL DEFAULT 1,
  cartons INTEGER NOT NULL DEFAULT 1,
  lot_code TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS fba_tasks (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fba_id INTEGER NOT NULL REFERENCES fba_orders (id) ON DELETE CASCADE,
  instruction TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS shipments (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_no TEXT NOT NULL,
  customer_ref TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  business_type TEXT NOT NULL DEFAULT 'shared_express',
  country TEXT NOT NULL DEFAULT 'US',
  service_code TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'USD',
  insured BOOLEAN NOT NULL DEFAULT FALSE,
  signature BOOLEAN NOT NULL DEFAULT FALSE,
  note TEXT NOT NULL DEFAULT '',
  tracking_no TEXT NOT NULL DEFAULT '',
  problem TEXT NOT NULL DEFAULT '',
  charge_cents INTEGER NOT NULL DEFAULT 0,
  to_name TEXT NOT NULL DEFAULT '',
  to_phone TEXT NOT NULL DEFAULT '',
  to_state TEXT NOT NULL DEFAULT '',
  to_city TEXT NOT NULL DEFAULT '',
  to_postal TEXT NOT NULL DEFAULT '',
  to_street TEXT NOT NULL DEFAULT '',
  to_company TEXT NOT NULL DEFAULT '',
  weight_g INTEGER NOT NULL DEFAULT 0,
  length_mm INTEGER NOT NULL DEFAULT 0,
  width_mm INTEGER NOT NULL DEFAULT 0,
  height_mm INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS shipments_doc ON shipments (doc_no);

CREATE TABLE IF NOT EXISTS finance_accounts (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  currency TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'normal',
  account_type TEXT NOT NULL DEFAULT 'warehouse',
  available_cents INTEGER NOT NULL DEFAULT 0,
  credit_cents INTEGER NOT NULL DEFAULT 0,
  locked_cents INTEGER NOT NULL DEFAULT 0,
  deposit_cents INTEGER NOT NULL DEFAULT 0,
  alert_cents INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS finance_accounts_currency ON finance_accounts (currency, account_type);

CREATE TABLE IF NOT EXISTS finance_ledger (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES finance_accounts (id),
  amount_cents INTEGER NOT NULL,
  balance_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'posted',
  doc_type TEXT NOT NULL,
  fee_name TEXT NOT NULL DEFAULT '',
  reference_no TEXT NOT NULL DEFAULT '',
  customer_ref TEXT NOT NULL DEFAULT '',
  tracking_no TEXT NOT NULL DEFAULT '',
  warehouse_id INTEGER REFERENCES locations (id),
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS billing_lines (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_type TEXT NOT NULL,
  doc_no TEXT NOT NULL,
  customer_ref TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'USD',
  amount_cents INTEGER NOT NULL,
  fee_date DATE NOT NULL DEFAULT CURRENT_DATE,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS storage_statements (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_no TEXT NOT NULL,
  warehouse_id INTEGER REFERENCES locations (id),
  status TEXT NOT NULL DEFAULT 'posted',
  sku_count INTEGER NOT NULL DEFAULT 0,
  unit_count INTEGER NOT NULL DEFAULT 0,
  volume_m3 NUMERIC(12, 4) NOT NULL DEFAULT 0,
  amount_cents INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'USD',
  note TEXT NOT NULL DEFAULT '',
  settled_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS storage_statements_doc ON storage_statements (doc_no);

CREATE TABLE IF NOT EXISTS money_requests (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_no TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  account_id INTEGER REFERENCES finance_accounts (id),
  currency TEXT NOT NULL DEFAULT 'USD',
  amount_cents INTEGER NOT NULL,
  arrived_cents INTEGER NOT NULL DEFAULT 0,
  rate NUMERIC(12, 6) NOT NULL DEFAULT 1,
  request_currency TEXT NOT NULL DEFAULT 'USD',
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS money_requests_doc ON money_requests (doc_no);

CREATE TABLE IF NOT EXISTS exchange_rates (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  base_currency TEXT NOT NULL,
  quote_currency TEXT NOT NULL,
  rate NUMERIC(12, 6) NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  starts_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ends_at TIMESTAMPTZ,
  note TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS user_groups (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS user_groups_name_lower ON user_groups (lower(name));

CREATE TABLE IF NOT EXISTS user_group_members (
  group_id INTEGER NOT NULL REFERENCES user_groups (id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS export_jobs (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  batch_no TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',
  kind TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'export',
  total_count INTEGER NOT NULL DEFAULT 0,
  success_count INTEGER NOT NULL DEFAULT 0,
  fail_count INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  file_path TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id INTEGER REFERENCES users (id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  prefix TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS api_keys_hash ON api_keys (token_hash);

CREATE TABLE IF NOT EXISTS transfers (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_no TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  product_id INTEGER NOT NULL REFERENCES products (id),
  from_location_id INTEGER NOT NULL REFERENCES locations (id),
  to_location_id INTEGER NOT NULL REFERENCES locations (id),
  qty INTEGER NOT NULL CHECK (qty > 0),
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS transfers_doc ON transfers (doc_no);
