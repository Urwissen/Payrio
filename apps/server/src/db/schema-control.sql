-- ===========================================================================
-- Loss prevention, control checks (four-eyes principle) and goods receiving
-- ===========================================================================

-- Drawer opened without a sale ("no sale"), always with a reason.
CREATE TABLE IF NOT EXISTS drawer_openings (
  id TEXT PRIMARY KEY,
  register_id TEXT NOT NULL REFERENCES registers(id),
  location_id TEXT,
  employee_id TEXT,
  approver_id TEXT,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_drawer_openings ON drawer_openings(employee_id, created_at);

-- Cash counts during the day: blind counts by staff, spot checks and unannounced audits by managers.
CREATE TABLE IF NOT EXISTS cash_counts (
  id TEXT PRIMARY KEY,
  register_id TEXT NOT NULL REFERENCES registers(id),
  location_id TEXT,
  -- spot (any time), shift_end (handover), audit (unannounced, by someone else)
  kind TEXT NOT NULL DEFAULT 'spot' CHECK (kind IN ('spot', 'shift_end', 'audit')),
  blind INTEGER NOT NULL DEFAULT 1,
  expected INTEGER NOT NULL,
  counted INTEGER NOT NULL,
  difference INTEGER NOT NULL,
  denominations_json TEXT,
  -- who counted, and who was responsible for the drawer (for audits: the other person)
  employee_id TEXT,
  responsible_employee_id TEXT,
  control_check_id TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_cash_counts ON cash_counts(register_id, created_at);

-- Suspicious patterns found automatically; reviewed by a manager.
CREATE TABLE IF NOT EXISTS loss_alerts (
  id TEXT PRIMARY KEY,
  location_id TEXT,
  employee_id TEXT,
  rule TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high')),
  dedupe_key TEXT NOT NULL UNIQUE,
  amount INTEGER,
  data_json TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'confirmed', 'dismissed')),
  reviewed_by TEXT,
  review_note TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_loss_alerts ON loss_alerts(status, created_at);

-- Control checks: random stock samples, re-checks of deliveries, cash audits and management
-- audits, always done by a different person than the one responsible (four-eyes principle).
CREATE TABLE IF NOT EXISTS control_checks (
  id TEXT PRIMARY KEY,
  number INTEGER NOT NULL,
  location_id TEXT NOT NULL REFERENCES locations(id),
  kind TEXT NOT NULL CHECK (kind IN ('stock_sample', 'receipt_recheck', 'cash_audit', 'management_audit')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  -- random (scheduled), risk (high risk score or alert), manual
  origin TEXT NOT NULL DEFAULT 'random',
  generated_key TEXT UNIQUE,
  assigned_to TEXT,
  -- may not do this check (the person who counted, received or ran the drawer)
  excluded_employee_id TEXT,
  reference_type TEXT,
  reference_id TEXT,
  -- [{ productId, name, unit, expected, counted, difference, value, lineId? }]
  items_json TEXT NOT NULL DEFAULT '[]',
  -- management audit: [{ id, text, ok, note, photo }]
  checklist_json TEXT NOT NULL DEFAULT '[]',
  result TEXT CHECK (result IN ('ok', 'deviation')),
  deviation_value INTEGER,
  findings TEXT,
  photos_json TEXT NOT NULL DEFAULT '[]',
  booked INTEGER NOT NULL DEFAULT 0,
  due_at TEXT,
  created_by TEXT,
  completed_by TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_control_checks ON control_checks(location_id, status, due_at);

-- Goods receipt: one delivery checked on a phone or tablet, with or without purchase order.
CREATE TABLE IF NOT EXISTS goods_receipts (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  purchase_order_id TEXT REFERENCES purchase_orders(id),
  supplier_id TEXT NOT NULL REFERENCES suppliers(id),
  location_id TEXT NOT NULL REFERENCES locations(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed', 'cancelled')),
  delivery_note_number TEXT,
  invoice_number TEXT,
  driver_name TEXT,
  vehicle_temperature REAL,
  -- { vehicleClean, packagingIntact, labelsOk, driverHygiene, coldChain }: true / false / null
  checks_json TEXT NOT NULL DEFAULT '{}',
  photos_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  -- signatures as PNG data URLs
  receiver_signature TEXT,
  driver_signature TEXT,
  received_by TEXT,
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  completed_at TEXT,
  -- [{ lineId, productId, name, kind, quantity, unitCost, amount }]
  discrepancies_json TEXT NOT NULL DEFAULT '[]',
  accepted_value INTEGER,
  claim_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_goods_receipts ON goods_receipts(location_id, status, started_at);

CREATE TABLE IF NOT EXISTS goods_receipt_lines (
  id TEXT PRIMARY KEY,
  receipt_id TEXT NOT NULL REFERENCES goods_receipts(id) ON DELETE CASCADE,
  po_line_id TEXT,
  product_id TEXT NOT NULL REFERENCES products(id),
  -- open quantity of the purchase order line when the receipt started (null = not ordered)
  ordered REAL,
  delivered REAL NOT NULL DEFAULT 0,
  rejected REAL NOT NULL DEFAULT 0,
  unit_cost INTEGER NOT NULL DEFAULT 0,
  invoiced_unit_cost INTEGER,
  -- null = ok, else damaged, wrong_item, expired, temperature, quality, missing
  issue TEXT,
  temperature REAL,
  temperature_status TEXT,
  lot_number TEXT,
  best_before TEXT,
  serials_json TEXT NOT NULL DEFAULT '[]',
  note TEXT,
  photos_json TEXT NOT NULL DEFAULT '[]',
  checked INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_goods_receipt_lines ON goods_receipt_lines(receipt_id);

-- Claims to suppliers: missing goods, goods sent back, price differences; tracked until credited.
CREATE TABLE IF NOT EXISTS supplier_claims (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  supplier_id TEXT NOT NULL REFERENCES suppliers(id),
  location_id TEXT NOT NULL REFERENCES locations(id),
  goods_receipt_id TEXT REFERENCES goods_receipts(id),
  purchase_order_id TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'credited', 'rejected', 'closed')),
  -- [{ productId, name, kind, quantity, unitCost, amount, issue? }]
  lines_json TEXT NOT NULL DEFAULT '[]',
  amount INTEGER NOT NULL DEFAULT 0,
  credit_note_number TEXT,
  credited_amount INTEGER,
  notes TEXT,
  employee_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  sent_at TEXT,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_supplier_claims ON supplier_claims(status, created_at);

-- The audit log is append-only: rows can neither be changed nor deleted.
CREATE TRIGGER IF NOT EXISTS audit_log_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_log_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
