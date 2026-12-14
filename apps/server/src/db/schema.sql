-- Payrio database schema (SQLite). Amounts are integer cents, timestamps ISO 8601 UTC.
-- JSON columns are stored as TEXT and end with _json.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL
);

-- Organisation -------------------------------------------------------------

CREATE TABLE IF NOT EXISTS locations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'hospitality' CHECK (kind IN ('hospitality', 'retail', 'hybrid')),
  street TEXT, zip TEXT, city TEXT, country TEXT DEFAULT 'DEU',
  phone TEXT, email TEXT,
  timezone TEXT NOT NULL DEFAULT 'Europe/Berlin',
  vat_id TEXT, tax_number TEXT,
  service_charge_percent REAL DEFAULT 0,
  opening_hours_json TEXT DEFAULT '{}',
  -- table pacing: max covers starting per 15 minute slot (0 = unlimited) and max online orders per 15 minutes
  pacing_covers INTEGER NOT NULL DEFAULT 0,
  pacing_online_orders INTEGER NOT NULL DEFAULT 0,
  language TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS printers (
  id TEXT PRIMARY KEY,
  location_id TEXT NOT NULL REFERENCES locations(id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'receipt' CHECK (kind IN ('receipt', 'kitchen', 'bar', 'label')),
  host TEXT, port INTEGER DEFAULT 9100,
  width INTEGER NOT NULL DEFAULT 42,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS registers (
  id TEXT PRIMARY KEY,
  location_id TEXT NOT NULL REFERENCES locations(id),
  name TEXT NOT NULL,
  serial TEXT NOT NULL UNIQUE,
  tse_client_id TEXT,
  receipt_printer_id TEXT REFERENCES printers(id),
  mode TEXT NOT NULL DEFAULT 'hospitality' CHECK (mode IN ('hospitality', 'retail', 'quick_service')),
  training_mode INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS kitchen_stations (
  id TEXT PRIMARY KEY,
  location_id TEXT NOT NULL REFERENCES locations(id),
  name TEXT NOT NULL,
  printer_id TEXT REFERENCES printers(id),
  has_display INTEGER NOT NULL DEFAULT 1,
  color TEXT,
  sort INTEGER DEFAULT 0
);

-- People -------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  permissions_json TEXT NOT NULL DEFAULT '[]',
  profile TEXT
);

CREATE TABLE IF NOT EXISTS employees (
  id TEXT PRIMARY KEY,
  first_name TEXT NOT NULL,
  last_name TEXT,
  email TEXT UNIQUE,
  phone TEXT,
  role_id TEXT NOT NULL REFERENCES roles(id),
  pin_hash TEXT,
  password_hash TEXT,
  hourly_wage INTEGER DEFAULT 0,
  tip_weight REAL DEFAULT 1,
  location_ids_json TEXT NOT NULL DEFAULT '[]',
  color TEXT,
  language TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS time_entries (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL REFERENCES employees(id),
  location_id TEXT REFERENCES locations(id),
  clock_in TEXT NOT NULL,
  clock_out TEXT,
  breaks_json TEXT NOT NULL DEFAULT '[]',
  declared_tips INTEGER DEFAULT 0,
  note TEXT,
  edited_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_time_entries_employee ON time_entries(employee_id, clock_in);

-- employee_id is NULL for open shifts that anyone qualified can take
CREATE TABLE IF NOT EXISTS shifts (
  id TEXT PRIMARY KEY,
  employee_id TEXT REFERENCES employees(id),
  location_id TEXT NOT NULL REFERENCES locations(id),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  position TEXT,
  note TEXT,
  published INTEGER NOT NULL DEFAULT 0,
  break_minutes INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manual'
);

-- Catalog ------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id TEXT REFERENCES categories(id),
  color TEXT,
  sort INTEGER DEFAULT 0,
  kitchen_station_id TEXT REFERENCES kitchen_stations(id),
  default_course INTEGER,
  visible_pos INTEGER NOT NULL DEFAULT 1,
  visible_online INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'standard'
    CHECK (kind IN ('standard', 'variant', 'weighted', 'service', 'gift_card', 'combo', 'ingredient')),
  parent_id TEXT REFERENCES products(id),
  name TEXT NOT NULL,
  short_name TEXT,
  description TEXT,
  category_id TEXT REFERENCES categories(id),
  sku TEXT UNIQUE,
  barcode TEXT,
  plu TEXT,
  brand TEXT,
  price INTEGER NOT NULL DEFAULT 0,
  takeaway_price INTEGER,
  cost INTEGER NOT NULL DEFAULT 0,
  vat_in_house INTEGER NOT NULL DEFAULT 1,
  vat_takeaway INTEGER NOT NULL DEFAULT 1,
  unit TEXT NOT NULL DEFAULT 'Stück',
  open_price INTEGER NOT NULL DEFAULT 0,
  track_stock INTEGER NOT NULL DEFAULT 0,
  serial_tracking INTEGER NOT NULL DEFAULT 0,
  reorder_point REAL DEFAULT 0,
  reorder_quantity REAL,
  max_stock REAL,
  default_supplier_id TEXT,
  kitchen_station_id TEXT REFERENCES kitchen_stations(id),
  default_course INTEGER,
  prep_minutes INTEGER,
  color TEXT,
  image_url TEXT,
  allergens_json TEXT NOT NULL DEFAULT '[]',
  attributes_json TEXT NOT NULL DEFAULT '{}',
  tags_json TEXT NOT NULL DEFAULT '[]',
  available_online INTEGER NOT NULL DEFAULT 1,
  -- web shop: SEO, images, shipping weight, pre-orders and subscriptions
  slug TEXT,
  seo_title TEXT,
  seo_description TEXT,
  images_json TEXT NOT NULL DEFAULT '[]',
  weight_grams INTEGER,
  available_from TEXT,
  subscription INTEGER NOT NULL DEFAULT 0,
  sold_out INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);
CREATE INDEX IF NOT EXISTS idx_products_parent ON products(parent_id);

CREATE TABLE IF NOT EXISTS product_location_prices (
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  location_id TEXT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  price INTEGER NOT NULL,
  available INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (product_id, location_id)
);

-- Combo items and recipe ingredients
CREATE TABLE IF NOT EXISTS product_components (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  component_id TEXT NOT NULL REFERENCES products(id),
  quantity REAL NOT NULL DEFAULT 1,
  waste_percent REAL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'recipe' CHECK (kind IN ('recipe', 'combo'))
);

CREATE TABLE IF NOT EXISTS modifier_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  min_select INTEGER NOT NULL DEFAULT 0,
  max_select INTEGER,
  sort INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS modifiers (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES modifier_groups(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  price INTEGER NOT NULL DEFAULT 0,
  product_id TEXT REFERENCES products(id),
  is_default INTEGER NOT NULL DEFAULT 0,
  sort INTEGER DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS product_modifier_groups (
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL REFERENCES modifier_groups(id) ON DELETE CASCADE,
  sort INTEGER DEFAULT 0,
  PRIMARY KEY (product_id, group_id)
);

CREATE TABLE IF NOT EXISTS preset_discounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('percent', 'amount')),
  value INTEGER NOT NULL,
  scope TEXT NOT NULL DEFAULT 'order' CHECK (scope IN ('order', 'line')),
  requires_manager INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS promotions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  rule_json TEXT NOT NULL,
  location_ids_json TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1
);

-- Inventory & purchasing ---------------------------------------------------

CREATE TABLE IF NOT EXISTS inventory_levels (
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  location_id TEXT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  on_hand REAL NOT NULL DEFAULT 0,
  avg_cost INTEGER NOT NULL DEFAULT 0,
  reorder_point REAL,
  bin_location TEXT,
  PRIMARY KEY (product_id, location_id)
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  location_id TEXT NOT NULL REFERENCES locations(id),
  type TEXT NOT NULL,
  quantity REAL NOT NULL,
  unit_cost INTEGER,
  reference_type TEXT,
  reference_id TEXT,
  employee_id TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_stock_movements_product ON stock_movements(product_id, location_id, created_at);

CREATE TABLE IF NOT EXISTS serial_numbers (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  serial TEXT NOT NULL,
  location_id TEXT REFERENCES locations(id),
  status TEXT NOT NULL DEFAULT 'in_stock' CHECK (status IN ('in_stock', 'sold', 'returned', 'defective', 'in_transit', 'returned_to_supplier')),
  order_id TEXT,
  purchase_order_id TEXT,
  warranty_until TEXT,
  received_at TEXT,
  sold_at TEXT,
  UNIQUE (product_id, serial)
);

CREATE TABLE IF NOT EXISTS suppliers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  contact_name TEXT,
  email TEXT, phone TEXT,
  street TEXT, zip TEXT, city TEXT, country TEXT,
  customer_number TEXT,
  vat_id TEXT,
  lead_time_days INTEGER DEFAULT 2,
  min_order_value INTEGER DEFAULT 0,
  notes TEXT,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS supplier_products (
  supplier_id TEXT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  supplier_sku TEXT,
  cost INTEGER NOT NULL DEFAULT 0,
  pack_size REAL NOT NULL DEFAULT 1,
  PRIMARY KEY (supplier_id, product_id)
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  supplier_id TEXT NOT NULL REFERENCES suppliers(id),
  location_id TEXT NOT NULL REFERENCES locations(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ordered', 'partially_received', 'received', 'cancelled')),
  expected_at TEXT,
  ordered_at TEXT,
  received_at TEXT,
  notes TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS purchase_order_lines (
  id TEXT PRIMARY KEY,
  purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id),
  quantity REAL NOT NULL,
  received_quantity REAL NOT NULL DEFAULT 0,
  unit_cost INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS stock_transfers (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  from_location_id TEXT NOT NULL REFERENCES locations(id),
  to_location_id TEXT NOT NULL REFERENCES locations(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_transit', 'received', 'cancelled')),
  notes TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  sent_at TEXT,
  received_at TEXT
);

CREATE TABLE IF NOT EXISTS stock_transfer_lines (
  id TEXT PRIMARY KEY,
  transfer_id TEXT NOT NULL REFERENCES stock_transfers(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id),
  quantity REAL NOT NULL,
  received_quantity REAL
);

CREATE TABLE IF NOT EXISTS stock_counts (
  id TEXT PRIMARY KEY,
  location_id TEXT NOT NULL REFERENCES locations(id),
  name TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed', 'cancelled')),
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS stock_count_lines (
  id TEXT PRIMARY KEY,
  count_id TEXT NOT NULL REFERENCES stock_counts(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id),
  expected REAL NOT NULL,
  counted REAL,
  UNIQUE (count_id, product_id)
);

-- Floor plan & reservations -------------------------------------------------

CREATE TABLE IF NOT EXISTS floors (
  id TEXT PRIMARY KEY,
  location_id TEXT NOT NULL REFERENCES locations(id),
  name TEXT NOT NULL,
  sort INTEGER DEFAULT 0,
  width INTEGER DEFAULT 1000,
  height INTEGER DEFAULT 700
);

CREATE TABLE IF NOT EXISTS tables (
  id TEXT PRIMARY KEY,
  floor_id TEXT NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  seats INTEGER NOT NULL DEFAULT 4,
  shape TEXT NOT NULL DEFAULT 'square' CHECK (shape IN ('square', 'round', 'rect', 'bar')),
  x INTEGER NOT NULL DEFAULT 0, y INTEGER NOT NULL DEFAULT 0,
  w INTEGER NOT NULL DEFAULT 80, h INTEGER NOT NULL DEFAULT 80,
  rotation INTEGER NOT NULL DEFAULT 0,
  reservable INTEGER NOT NULL DEFAULT 1,
  qr_token TEXT UNIQUE,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS reservations (
  id TEXT PRIMARY KEY,
  location_id TEXT NOT NULL REFERENCES locations(id),
  customer_id TEXT REFERENCES customers(id),
  name TEXT NOT NULL,
  phone TEXT, email TEXT,
  party_size INTEGER NOT NULL,
  starts_at TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 120,
  table_ids_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'confirmed', 'arrived', 'seated', 'completed', 'cancelled', 'no_show', 'waitlist')),
  source TEXT NOT NULL DEFAULT 'pos' CHECK (source IN ('pos', 'online', 'phone', 'walk_in', 'google')),
  reminder_sent_at TEXT,
  external_ref TEXT,
  deposit INTEGER DEFAULT 0,
  notes TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  order_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_reservations_time ON reservations(location_id, starts_at);

-- Customers, loyalty, gift cards -------------------------------------------

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  customer_number TEXT UNIQUE,
  first_name TEXT, last_name TEXT, company TEXT,
  email TEXT, phone TEXT,
  birthday TEXT,
  street TEXT, zip TEXT, city TEXT, country TEXT,
  vat_id TEXT,
  notes TEXT,
  allergies TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  loyalty_points INTEGER NOT NULL DEFAULT 0,
  lifetime_spend INTEGER NOT NULL DEFAULT 0,
  visit_count INTEGER NOT NULL DEFAULT 0,
  account_balance INTEGER NOT NULL DEFAULT 0,
  credit_limit INTEGER NOT NULL DEFAULT 0,
  marketing_opt_in INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS loyalty_transactions (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  order_id TEXT,
  points INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS gift_cards (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'multi_purpose' CHECK (kind IN ('multi_purpose', 'single_purpose')),
  initial_value INTEGER NOT NULL,
  balance INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'blocked', 'expired')),
  customer_id TEXT REFERENCES customers(id),
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS gift_card_transactions (
  id TEXT PRIMARY KEY,
  gift_card_id TEXT NOT NULL REFERENCES gift_cards(id),
  order_id TEXT,
  amount INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('issue', 'redeem', 'reload', 'refund', 'adjust')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Sales --------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  number INTEGER NOT NULL,
  location_id TEXT NOT NULL REFERENCES locations(id),
  register_id TEXT REFERENCES registers(id),
  type TEXT NOT NULL DEFAULT 'dine_in' CHECK (type IN ('dine_in', 'takeaway', 'delivery', 'retail', 'online', 'shipping')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'parked', 'paid', 'cancelled', 'refunded', 'partially_refunded')),
  -- pos, qr, online (own shop), kiosk, delivery platforms, external web shops, Google, public API
  source TEXT NOT NULL DEFAULT 'pos' CHECK (source IN ('pos', 'qr', 'online', 'kiosk', 'phone', 'wolt', 'glovo', 'bolt', 'uber_eats', 'lieferando', 'shopify', 'woocommerce', 'shopware', 'external_shop', 'google', 'api')),
  table_id TEXT REFERENCES tables(id),
  guests INTEGER DEFAULT 1,
  name TEXT,
  customer_id TEXT REFERENCES customers(id),
  employee_id TEXT REFERENCES employees(id),
  reservation_id TEXT,
  discount_json TEXT,
  service_charge_percent REAL DEFAULT 0,
  loyalty_points_redeemed INTEGER DEFAULT 0,
  subtotal INTEGER NOT NULL DEFAULT 0,
  discount_total INTEGER NOT NULL DEFAULT 0,
  service_charge INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  tip INTEGER NOT NULL DEFAULT 0,
  paid INTEGER NOT NULL DEFAULT 0,
  taxes_json TEXT NOT NULL DEFAULT '[]',
  promotions_json TEXT NOT NULL DEFAULT '[]',
  note TEXT,
  refund_of TEXT REFERENCES orders(id),
  receipt_number TEXT,
  tse_tx_number INTEGER,
  pickup_at TEXT,
  delivery_address TEXT,
  -- reference of the order on an external platform (delivery app, web shop)
  external_ref TEXT,
  -- layaway (Anzahlung): partially paid order kept open until the balance is paid
  layaway INTEGER NOT NULL DEFAULT 0,
  due_date TEXT,
  -- pre-orders: items not yet in stock, fulfilled from this date
  preorder INTEGER NOT NULL DEFAULT 0,
  customer_email TEXT,
  customer_phone TEXT,
  training INTEGER NOT NULL DEFAULT 0,
  opened_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  closed_at TEXT,
  closing_id TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(location_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_closed ON orders(closed_at);
CREATE INDEX IF NOT EXISTS idx_orders_table ON orders(table_id, status);

CREATE TABLE IF NOT EXISTS order_lines (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id TEXT REFERENCES products(id),
  name TEXT NOT NULL,
  quantity REAL NOT NULL,
  unit_price INTEGER NOT NULL,
  vat_id INTEGER NOT NULL,
  modifiers_json TEXT NOT NULL DEFAULT '[]',
  discount_json TEXT,
  total INTEGER NOT NULL DEFAULT 0,
  course INTEGER,
  seat INTEGER,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'held', 'sent', 'preparing', 'ready', 'served', 'voided')),
  kitchen_station_id TEXT,
  note TEXT,
  serial_number TEXT,
  gift_card_code TEXT,
  void_reason TEXT,
  voided_by TEXT,
  refund_of_line TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  sent_at TEXT,
  sort INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_order_lines_order ON order_lines(order_id);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  -- online: web checkout (Stripe), crypto: BTCPay/Coinbase, platform: collected by a delivery platform or external shop
  method TEXT NOT NULL CHECK (method IN ('cash', 'card', 'gift_card', 'loyalty', 'house_account', 'voucher', 'mobile', 'online', 'crypto', 'platform', 'other')),
  provider TEXT,
  amount INTEGER NOT NULL,
  tip INTEGER NOT NULL DEFAULT 0,
  tendered INTEGER,
  change_given INTEGER NOT NULL DEFAULT 0,
  reference TEXT,
  card_brand TEXT,
  card_last4 TEXT,
  terminal_id TEXT,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('pending', 'completed', 'failed', 'refunded')),
  employee_id TEXT,
  split_index INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);

CREATE TABLE IF NOT EXISTS kitchen_tickets (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  station_id TEXT,
  course INTEGER,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'in_progress', 'ready', 'served', 'recalled')),
  rush INTEGER NOT NULL DEFAULT 0,
  line_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  started_at TEXT,
  ready_at TEXT,
  served_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_kitchen_tickets_status ON kitchen_tickets(station_id, status);

CREATE TABLE IF NOT EXISTS print_jobs (
  id TEXT PRIMARY KEY,
  printer_id TEXT,
  kind TEXT NOT NULL,
  payload_base64 TEXT NOT NULL,
  text_preview TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'printed', 'failed')),
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Fiscal -------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS tse_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  serial TEXT NOT NULL,
  public_key TEXT NOT NULL,
  signature_algorithm TEXT NOT NULL,
  time_format TEXT NOT NULL,
  certificate TEXT,
  certified INTEGER NOT NULL DEFAULT 0,
  private_key TEXT,
  tx_counter INTEGER NOT NULL DEFAULT 0,
  signature_counter INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS fiscal_transactions (
  id TEXT PRIMARY KEY,
  order_id TEXT REFERENCES orders(id),
  register_id TEXT NOT NULL,
  tse_id INTEGER NOT NULL,
  bon_type TEXT NOT NULL,
  process_type TEXT NOT NULL,
  process_data TEXT NOT NULL,
  transaction_number INTEGER NOT NULL,
  signature_counter INTEGER,
  signature TEXT,
  start_time TEXT NOT NULL,
  end_time TEXT,
  qr_code TEXT,
  error TEXT,
  closing_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_fiscal_order ON fiscal_transactions(order_id);

CREATE TABLE IF NOT EXISTS cash_movements (
  id TEXT PRIMARY KEY,
  register_id TEXT NOT NULL REFERENCES registers(id),
  type TEXT NOT NULL CHECK (type IN ('opening', 'deposit', 'withdrawal', 'tip_payout', 'transit', 'private_withdrawal', 'private_deposit', 'difference')),
  amount INTEGER NOT NULL,
  reason TEXT,
  employee_id TEXT,
  closing_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS closings (
  id TEXT PRIMARY KEY,
  register_id TEXT NOT NULL REFERENCES registers(id),
  z_number INTEGER NOT NULL,
  business_day TEXT NOT NULL,
  expected_cash INTEGER NOT NULL,
  counted_cash INTEGER NOT NULL,
  difference INTEGER NOT NULL,
  totals_json TEXT NOT NULL,
  first_order_id TEXT,
  last_order_id TEXT,
  employee_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (register_id, z_number)
);

-- Platform -----------------------------------------------------------------

CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT PRIMARY KEY,
  status_code INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  employee_id TEXT,
  action TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  data_json TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS counters (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL DEFAULT 0
);

-- ===========================================================================
-- Extensions: online payments, delivery platforms, RS.ge, retail workflows,
-- tasks, messaging, marketing, reporting, integrations
-- ===========================================================================

-- Online payments (pay at table, web shop, payment links, crypto) ------------
CREATE TABLE IF NOT EXISTS online_payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  provider TEXT NOT NULL CHECK (provider IN ('stripe', 'btcpay', 'coinbase', 'simulator')),
  kind TEXT NOT NULL DEFAULT 'link' CHECK (kind IN ('table', 'shop', 'link', 'pos', 'subscription')),
  method TEXT NOT NULL DEFAULT 'online' CHECK (method IN ('online', 'crypto')),
  provider_ref TEXT,
  checkout_url TEXT,
  amount INTEGER NOT NULL,
  tip INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'EUR',
  -- split pay: the order lines (and quantities) this payment covers, or null for an amount share
  lines_json TEXT,
  payer_name TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed', 'expired', 'cancelled', 'refunded')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  paid_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_online_payments_order ON online_payments(order_id);
CREATE INDEX IF NOT EXISTS idx_online_payments_ref ON online_payments(provider, provider_ref);

-- Delivery platforms (Wolt, Glovo, Bolt Food, Uber Eats, Lieferando) ----------
CREATE TABLE IF NOT EXISTS delivery_connections (
  id TEXT PRIMARY KEY,
  location_id TEXT NOT NULL REFERENCES locations(id),
  platform TEXT NOT NULL CHECK (platform IN ('wolt', 'glovo', 'bolt', 'uber_eats', 'lieferando')),
  external_store_id TEXT NOT NULL,
  credentials_json TEXT NOT NULL DEFAULT '{}',
  auto_accept INTEGER NOT NULL DEFAULT 1,
  prep_minutes INTEGER NOT NULL DEFAULT 20,
  active INTEGER NOT NULL DEFAULT 1,
  menu_synced_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (platform, external_store_id)
);

CREATE TABLE IF NOT EXISTS delivery_orders (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES delivery_connections(id),
  platform TEXT NOT NULL,
  external_id TEXT NOT NULL,
  order_id TEXT REFERENCES orders(id),
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'accepted', 'rejected', 'ready', 'picked_up', 'delivered', 'cancelled', 'failed')),
  raw_json TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (platform, external_id)
);

-- RS.ge (Georgian Revenue Service) waybills ---------------------------------
CREATE TABLE IF NOT EXISTS waybills (
  id TEXT PRIMARY KEY,
  rs_id TEXT UNIQUE,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  number TEXT,
  type INTEGER,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'saved', 'active', 'completed', 'closed', 'confirmed', 'rejected', 'deleted', 'error')),
  seller_tin TEXT, seller_name TEXT,
  buyer_tin TEXT, buyer_name TEXT,
  start_address TEXT, end_address TEXT,
  driver_tin TEXT, car_number TEXT,
  amount INTEGER NOT NULL DEFAULT 0,
  lines_json TEXT NOT NULL DEFAULT '[]',
  location_id TEXT REFERENCES locations(id),
  purchase_order_id TEXT,
  order_id TEXT,
  stock_booked INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  rs_created_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Web shop: customer accounts, carts, shipments, subscriptions ---------------
CREATE TABLE IF NOT EXISTS customer_accounts (
  customer_id TEXT PRIMARY KEY REFERENCES customers(id),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS carts (
  id TEXT PRIMARY KEY,
  location_id TEXT NOT NULL REFERENCES locations(id),
  customer_id TEXT REFERENCES customers(id),
  email TEXT,
  items_json TEXT NOT NULL DEFAULT '[]',
  total INTEGER NOT NULL DEFAULT 0,
  order_id TEXT,
  reminded_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS shipments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  carrier TEXT,
  service TEXT,
  tracking_number TEXT,
  tracking_url TEXT,
  label_url TEXT,
  address_json TEXT NOT NULL DEFAULT '{}',
  weight_grams INTEGER,
  cost INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'label_created', 'shipped', 'delivered', 'returned', 'cancelled')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  shipped_at TEXT
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  location_id TEXT NOT NULL REFERENCES locations(id),
  items_json TEXT NOT NULL,
  interval TEXT NOT NULL CHECK (interval IN ('week', 'month', 'quarter')),
  fulfillment TEXT NOT NULL DEFAULT 'shipping' CHECK (fulfillment IN ('shipping', 'pickup')),
  address_json TEXT,
  next_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'cancelled')),
  last_order_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Retail workflows ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS quotes (
  id TEXT PRIMARY KEY,
  number INTEGER NOT NULL,
  location_id TEXT NOT NULL REFERENCES locations(id),
  customer_id TEXT REFERENCES customers(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'accepted', 'declined', 'expired', 'converted')),
  valid_until TEXT,
  lines_json TEXT NOT NULL DEFAULT '[]',
  discount_json TEXT,
  subtotal INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  taxes_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  order_id TEXT,
  employee_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS special_orders (
  id TEXT PRIMARY KEY,
  number INTEGER NOT NULL,
  location_id TEXT NOT NULL REFERENCES locations(id),
  customer_id TEXT REFERENCES customers(id),
  product_id TEXT REFERENCES products(id),
  description TEXT,
  quantity REAL NOT NULL DEFAULT 1,
  unit_price INTEGER,
  supplier_id TEXT,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'ordered', 'received', 'notified', 'completed', 'cancelled')),
  deposit_order_id TEXT,
  purchase_order_id TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS service_orders (
  id TEXT PRIMARY KEY,
  number INTEGER NOT NULL,
  location_id TEXT NOT NULL REFERENCES locations(id),
  customer_id TEXT REFERENCES customers(id),
  item_description TEXT NOT NULL,
  serial TEXT,
  problem TEXT,
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'diagnosing', 'waiting_approval', 'waiting_parts', 'in_progress', 'ready', 'picked_up', 'cancelled')),
  estimate INTEGER,
  -- labour and parts: [{ productId?, description, quantity, unitPrice }]
  lines_json TEXT NOT NULL DEFAULT '[]',
  technician_id TEXT REFERENCES employees(id),
  due_at TEXT,
  deposit_order_id TEXT,
  order_id TEXT,
  history_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS supplier_returns (
  id TEXT PRIMARY KEY,
  number INTEGER NOT NULL,
  supplier_id TEXT NOT NULL REFERENCES suppliers(id),
  location_id TEXT NOT NULL REFERENCES locations(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'credited', 'cancelled')),
  reason TEXT,
  -- [{ productId, quantity, unitCost, serial? }]
  lines_json TEXT NOT NULL DEFAULT '[]',
  credit_amount INTEGER,
  employee_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  sent_at TEXT
);

-- Supplier documents read with AI (invoices, delivery notes, order confirmations)
CREATE TABLE IF NOT EXISTS document_imports (
  id TEXT PRIMARY KEY,
  file_name TEXT,
  media_type TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'extracted', 'applied', 'failed')),
  extracted_json TEXT,
  supplier_id TEXT,
  location_id TEXT,
  purchase_order_id TEXT,
  error TEXT,
  employee_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Tasks and checklists ------------------------------------------------------
CREATE TABLE IF NOT EXISTS task_lists (
  id TEXT PRIMARY KEY,
  location_id TEXT REFERENCES locations(id),
  name TEXT NOT NULL,
  role_id TEXT,
  -- items: [{ id, text, proof: 'none'|'photo'|'signature'|'number' }]
  items_json TEXT NOT NULL DEFAULT '[]',
  -- schedule: { days: [0..6], time: 'HH:MM' } or null for on demand
  schedule_json TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS task_runs (
  id TEXT PRIMARY KEY,
  list_id TEXT NOT NULL REFERENCES task_lists(id),
  location_id TEXT,
  due_at TEXT NOT NULL,
  assigned_to TEXT REFERENCES employees(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'overdue')),
  -- [{ itemId, doneBy, doneAt, proof }]
  results_json TEXT NOT NULL DEFAULT '[]',
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Outgoing e-mail and SMS ---------------------------------------------------
CREATE TABLE IF NOT EXISTS messages_outbox (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'sms')),
  recipient TEXT NOT NULL,
  subject TEXT,
  body TEXT NOT NULL,
  html TEXT,
  attachments_json TEXT,
  purpose TEXT,
  reference_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'logged')),
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  sent_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_outbox_status ON messages_outbox(status);

-- Marketing -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS customer_segments (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  -- { tags?: string[], minSpend?, maxSpend?, minVisits?, lastVisitBeforeDays?, lastVisitWithinDays?, birthdayInDays?, tier?, optInOnly? }
  rules_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'sms')),
  segment_id TEXT REFERENCES customer_segments(id),
  subject TEXT,
  body TEXT NOT NULL,
  -- automated campaigns: birthday, win_back (no visit for N days), welcome, review_request
  trigger TEXT NOT NULL DEFAULT 'manual' CHECK (trigger IN ('manual', 'birthday', 'win_back', 'welcome', 'after_visit')),
  trigger_days INTEGER,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'sending', 'sent', 'active', 'paused')),
  scheduled_at TEXT,
  sent_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  sent_at TEXT
);

CREATE TABLE IF NOT EXISTS campaign_recipients (
  campaign_id TEXT NOT NULL REFERENCES campaigns(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  sent_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (campaign_id, customer_id, sent_at)
);

CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  location_id TEXT REFERENCES locations(id),
  customer_id TEXT REFERENCES customers(id),
  order_id TEXT,
  token TEXT UNIQUE,
  rating INTEGER CHECK (rating BETWEEN 1 AND 5),
  comment TEXT,
  reply TEXT,
  published INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'received')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  received_at TEXT
);

-- Saved and scheduled reports ----------------------------------------------
CREATE TABLE IF NOT EXISTS saved_reports (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  report TEXT NOT NULL,
  -- { range: 'today'|'yesterday'|'last_7_days'|'last_30_days'|'this_month'|'last_month', locationId?, granularity? }
  params_json TEXT NOT NULL DEFAULT '{}',
  schedule TEXT NOT NULL DEFAULT 'none' CHECK (schedule IN ('none', 'daily', 'weekly', 'monthly')),
  format TEXT NOT NULL DEFAULT 'xlsx' CHECK (format IN ('csv', 'xlsx')),
  recipients_json TEXT NOT NULL DEFAULT '[]',
  last_sent_at TEXT,
  employee_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Public API keys and outgoing webhooks -------------------------------------
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  permissions_json TEXT NOT NULL DEFAULT '[]',
  location_id TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  last_used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS webhook_endpoints (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  secret TEXT NOT NULL,
  events_json TEXT NOT NULL DEFAULT '["*"]',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,
  endpoint_id TEXT NOT NULL REFERENCES webhook_endpoints(id),
  event TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  response_status INTEGER,
  error TEXT,
  next_attempt_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_due ON webhook_deliveries(status, next_attempt_at);

-- External shops (Shopify, WooCommerce, Shopware, custom): product mapping and sync log
CREATE TABLE IF NOT EXISTS external_product_links (
  platform TEXT NOT NULL,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  external_variant_id TEXT,
  inventory_item_id TEXT,
  synced_at TEXT,
  PRIMARY KEY (platform, product_id)
);

CREATE TABLE IF NOT EXISTS integration_log (
  id TEXT PRIMARY KEY,
  integration TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  action TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'error')),
  message TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_integration_log ON integration_log(integration, created_at);

-- Background jobs: last run per job name -----------------------------------
CREATE TABLE IF NOT EXISTS job_runs (
  name TEXT PRIMARY KEY,
  last_run_at TEXT,
  last_error TEXT
);

-- ---------------------------------------------------------------------------
-- Cost control and team operations
-- ---------------------------------------------------------------------------

-- Purchase price changes of ingredients with the dishes they affect
CREATE TABLE IF NOT EXISTS cost_alerts (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  old_cost INTEGER NOT NULL,
  new_cost INTEGER NOT NULL,
  change_percent REAL NOT NULL,
  source TEXT,
  -- [{ productId, name, price, oldCost, newCost, foodCostPercent, suggestedPrice }]
  affected_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged')),
  acknowledged_by TEXT,
  acknowledged_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_cost_alerts_status ON cost_alerts(status, created_at);

-- Waste and shrinkage with a reason (also for dishes that are not stock items)
CREATE TABLE IF NOT EXISTS waste_entries (
  id TEXT PRIMARY KEY,
  location_id TEXT NOT NULL REFERENCES locations(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  quantity REAL NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('spoiled', 'expired', 'breakage', 'preparation', 'overproduction', 'returned', 'staff_meal', 'theft', 'other')),
  value INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  photo TEXT,
  employee_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_waste_location ON waste_entries(location_id, created_at);

-- Staff availability: weekly (weekday) or for a single date
CREATE TABLE IF NOT EXISTS employee_availability (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  weekday INTEGER CHECK (weekday BETWEEN 0 AND 6),
  date TEXT,
  start_time TEXT,
  end_time TEXT,
  kind TEXT NOT NULL DEFAULT 'available' CHECK (kind IN ('available', 'unavailable')),
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS leave_requests (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'vacation' CHECK (kind IN ('vacation', 'sick', 'unpaid', 'training', 'other')),
  starts_on TEXT NOT NULL,
  ends_on TEXT NOT NULL,
  days REAL,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'rejected', 'cancelled')),
  note TEXT,
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Shift swaps: offered to a colleague (or anyone), accepted, approved by a manager
CREATE TABLE IF NOT EXISTS shift_swaps (
  id TEXT PRIMARY KEY,
  shift_id TEXT NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  from_employee_id TEXT NOT NULL REFERENCES employees(id),
  to_employee_id TEXT REFERENCES employees(id),
  status TEXT NOT NULL DEFAULT 'offered' CHECK (status IN ('offered', 'accepted', 'approved', 'rejected', 'cancelled')),
  note TEXT,
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
