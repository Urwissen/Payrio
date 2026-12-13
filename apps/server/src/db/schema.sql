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
  permissions_json TEXT NOT NULL DEFAULT '[]'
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

CREATE TABLE IF NOT EXISTS shifts (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL REFERENCES employees(id),
  location_id TEXT NOT NULL REFERENCES locations(id),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  position TEXT,
  note TEXT,
  published INTEGER NOT NULL DEFAULT 0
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
  status TEXT NOT NULL DEFAULT 'in_stock' CHECK (status IN ('in_stock', 'sold', 'returned', 'defective', 'in_transit')),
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
  source TEXT NOT NULL DEFAULT 'pos' CHECK (source IN ('pos', 'online', 'phone', 'walk_in')),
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
  type TEXT NOT NULL DEFAULT 'dine_in' CHECK (type IN ('dine_in', 'takeaway', 'delivery', 'retail', 'online')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'parked', 'paid', 'cancelled', 'refunded', 'partially_refunded')),
  source TEXT NOT NULL DEFAULT 'pos' CHECK (source IN ('pos', 'qr', 'online', 'kiosk')),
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
  method TEXT NOT NULL CHECK (method IN ('cash', 'card', 'gift_card', 'loyalty', 'house_account', 'voucher', 'mobile', 'other')),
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
