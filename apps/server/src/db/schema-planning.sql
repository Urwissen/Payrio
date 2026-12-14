-- Planning & assistant: forecasts, events, weather, AI conversations.
-- Kept in a separate file so it can evolve independently of the POS schema.

-- Per-location planning profile: coordinates for weather, region for holidays, staffing ratios.
CREATE TABLE IF NOT EXISTS location_profiles (
  location_id TEXT PRIMARY KEY REFERENCES locations(id) ON DELETE CASCADE,
  latitude REAL,
  longitude REAL,
  -- ISO 3166-2 subdivision for regional holidays, e.g. DE-BY
  region TEXT,
  seats INTEGER,
  -- { guestsPerServer, ordersPerBartender, ordersPerCook, minService, minBar, minKitchen } per hour
  staffing_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Daily weather per location (observed for past days, forecast for future days).
CREATE TABLE IF NOT EXISTS weather_daily (
  location_id TEXT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  temp_max REAL,
  temp_min REAL,
  precipitation_mm REAL,
  precipitation_probability REAL,
  weather_code INTEGER,
  kind TEXT NOT NULL DEFAULT 'forecast' CHECK (kind IN ('forecast', 'observed')),
  fetched_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (location_id, date)
);

-- Own events (live music, private party, tasting) and local events that affect demand
-- (football match, city festival, trade fair).
CREATE TABLE IF NOT EXISTS business_events (
  id TEXT PRIMARY KEY,
  location_id TEXT REFERENCES locations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'own_event'
    CHECK (kind IN ('own_event', 'private_party', 'catering', 'local_event', 'sports', 'festival', 'fair', 'promotion', 'closure')),
  status TEXT NOT NULL DEFAULT 'idea' CHECK (status IN ('idea', 'planned', 'confirmed', 'done', 'cancelled')),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  -- own events: expected guests; local events: expected change in demand in percent
  expected_guests INTEGER,
  impact_percent REAL,
  ticket_price INTEGER DEFAULT 0,
  budget INTEGER DEFAULT 0,
  -- menu: [{ productId, perGuest }] expected quantity per guest
  menu_json TEXT NOT NULL DEFAULT '[]',
  -- tasks: [{ id, text, dueDays, done }] dueDays = days before start
  tasks_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_business_events_time ON business_events(starts_at);

-- What the forecast said for a day, kept to measure forecast accuracy later.
CREATE TABLE IF NOT EXISTS forecast_snapshots (
  location_id TEXT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  revenue INTEGER NOT NULL,
  orders REAL NOT NULL,
  guests REAL NOT NULL,
  factors_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (location_id, date)
);

-- Conversations with the AI assistant. Messages are stored exactly as exchanged with the API.
CREATE TABLE IF NOT EXISTS assistant_conversations (
  id TEXT PRIMARY KEY,
  employee_id TEXT REFERENCES employees(id),
  location_id TEXT,
  title TEXT NOT NULL,
  messages_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_assistant_conversations_employee ON assistant_conversations(employee_id, updated_at);
