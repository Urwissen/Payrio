-- Business extensions: bar tabs with card pre-authorisation, cloud card terminals,
-- e-invoices (XRechnung / ZUGFeRD), lots and best-before dates, customer groups
-- with price levels. New columns on existing tables are in MIGRATION_COLUMNS (db/index.ts).

-- Card pre-authorisations (bar tabs): money reserved on the card when the tab opens,
-- captured with the final amount and tip when it closes, released when it is cancelled.
CREATE TABLE IF NOT EXISTS card_preauths (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  register_id TEXT,
  provider TEXT NOT NULL,
  amount INTEGER NOT NULL,
  reference TEXT,
  card_brand TEXT,
  card_last4 TEXT,
  status TEXT NOT NULL DEFAULT 'authorized' CHECK (status IN ('authorized', 'captured', 'released', 'failed')),
  captured_amount INTEGER,
  employee_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  closed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_card_preauths_order ON card_preauths(order_id);

-- Asynchronous cloud terminal checkouts (SumUp Solo): the result arrives by webhook.
CREATE TABLE IF NOT EXISTS terminal_checkouts (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  register_id TEXT,
  amount INTEGER NOT NULL,
  external_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'successful', 'failed', 'cancelled')),
  message TEXT,
  card_brand TEXT,
  card_last4 TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_terminal_checkouts_ext ON terminal_checkouts(provider, external_id);

-- Invoices for business customers (events, catering, house accounts, B2B retail) with
-- XRechnung / ZUGFeRD XML. Numbers are gapless per year.
CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'invoice' CHECK (kind IN ('invoice', 'credit_note')),
  status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'paid', 'cancelled')),
  location_id TEXT NOT NULL REFERENCES locations(id),
  order_id TEXT REFERENCES orders(id),
  customer_id TEXT REFERENCES customers(id),
  credit_of TEXT REFERENCES invoices(id),
  issue_date TEXT NOT NULL,
  delivery_date TEXT,
  due_date TEXT,
  buyer_json TEXT NOT NULL DEFAULT '{}',
  seller_json TEXT NOT NULL DEFAULT '{}',
  lines_json TEXT NOT NULL DEFAULT '[]',
  taxes_json TEXT NOT NULL DEFAULT '[]',
  net INTEGER NOT NULL DEFAULT 0,
  tax INTEGER NOT NULL DEFAULT 0,
  gross INTEGER NOT NULL DEFAULT 0,
  paid_amount INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'EUR',
  buyer_reference TEXT,
  payment_terms TEXT,
  notes TEXT,
  employee_id TEXT,
  sent_at TEXT,
  paid_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices(customer_id);
CREATE INDEX IF NOT EXISTS idx_invoices_order ON invoices(order_id);

-- Lots / batches with best-before dates. Sales and waste consume the lot that expires first (FEFO).
CREATE TABLE IF NOT EXISTS stock_lots (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  location_id TEXT NOT NULL REFERENCES locations(id),
  lot_number TEXT,
  best_before TEXT,
  received_quantity REAL NOT NULL,
  quantity REAL NOT NULL,
  supplier_id TEXT,
  source_type TEXT,
  source_id TEXT,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  closed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_stock_lots_product ON stock_lots(product_id, location_id, best_before);
CREATE INDEX IF NOT EXISTS idx_stock_lots_number ON stock_lots(lot_number);

-- Which lots went into which sale (traceability for recalls).
CREATE TABLE IF NOT EXISTS lot_consumptions (
  id TEXT PRIMARY KEY,
  lot_id TEXT NOT NULL REFERENCES stock_lots(id),
  quantity REAL NOT NULL,
  ref_type TEXT,
  ref_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_lot_consumptions_lot ON lot_consumptions(lot_id);

-- Customer groups (e.g. wholesale, staff, VIP) with a group discount and fixed group prices.
CREATE TABLE IF NOT EXISTS customer_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  discount_percent REAL NOT NULL DEFAULT 0,
  -- invoice payment terms for B2B customers, e.g. 14 days
  payment_terms_days INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS customer_group_prices (
  group_id TEXT NOT NULL REFERENCES customer_groups(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id),
  price INTEGER NOT NULL,
  PRIMARY KEY (group_id, product_id)
);
