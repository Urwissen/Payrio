-- Messaging channels: WhatsApp, Telegram, SMS, phone (voice), website chat and e-mail replies.
-- Conversations with guests (reservations), suppliers (purchase orders) and staff (team notifications).

CREATE TABLE IF NOT EXISTS channel_contacts (
  id TEXT PRIMARY KEY,
  -- whatsapp, telegram, sms, voice, web, email
  channel TEXT NOT NULL,
  -- phone number (E.164 without +), Telegram chat id, web session id or e-mail address
  address TEXT NOT NULL,
  name TEXT,
  -- guest, supplier, employee
  kind TEXT NOT NULL DEFAULT 'guest',
  supplier_id TEXT REFERENCES suppliers(id) ON DELETE SET NULL,
  employee_id TEXT REFERENCES employees(id) ON DELETE SET NULL,
  customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
  language TEXT,
  last_inbound_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (channel, address)
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  location_id TEXT REFERENCES locations(id),
  contact_id TEXT NOT NULL REFERENCES channel_contacts(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  -- reservation, supplier, team
  purpose TEXT NOT NULL DEFAULT 'reservation',
  -- open (AI answers), needs_attention (staff must answer), closed
  status TEXT NOT NULL DEFAULT 'open',
  -- the purchase order or reservation the conversation is about
  reference_id TEXT,
  -- Claude conversation as exchanged with the API
  ai_messages_json TEXT NOT NULL DEFAULT '[]',
  summary TEXT,
  unread INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_conversations_updated ON conversations(updated_at);
CREATE INDEX IF NOT EXISTS idx_conversations_contact ON conversations(contact_id, updated_at);

CREATE TABLE IF NOT EXISTS conversation_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  -- guest, supplier, employee, ai, staff, system
  sender TEXT NOT NULL,
  body TEXT NOT NULL,
  -- received, queued, sent, delivered, read, failed, logged (channel not configured)
  status TEXT NOT NULL DEFAULT 'queued',
  external_id TEXT,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  meta_json TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  sent_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_conv_messages ON conversation_messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_conv_messages_status ON conversation_messages(status);

-- One-time codes that link a Telegram chat (or WhatsApp number) to a supplier or employee
CREATE TABLE IF NOT EXISTS channel_link_codes (
  code TEXT PRIMARY KEY,
  supplier_id TEXT REFERENCES suppliers(id) ON DELETE CASCADE,
  employee_id TEXT REFERENCES employees(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
