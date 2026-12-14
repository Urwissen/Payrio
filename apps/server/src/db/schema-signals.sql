-- Market signals: local events, school holidays, search, food, drink and social trends.
-- Filled by providers (PredictHQ, Ticketmaster, OpenHolidays, SerpApi/Google Trends, Claude
-- trend scan) or by the simulator until API keys are set.
CREATE TABLE IF NOT EXISTS market_signals (
  id TEXT PRIMARY KEY,
  location_id TEXT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('local_event', 'school_holiday', 'search_trend', 'food_trend', 'drink_trend', 'social_trend')),
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  keyword TEXT,
  starts_on TEXT,
  ends_on TEXT,
  attendance INTEGER,
  distance_km REAL,
  score REAL,
  change_percent REAL,
  -- expected change of the day's demand in percent (local events), derived or set by hand
  impact_percent REAL,
  url TEXT,
  description TEXT,
  simulated INTEGER NOT NULL DEFAULT 0,
  -- active: used in forecast and recommendations; ignored: not used; imported: copied to business_events
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ignored', 'imported')),
  event_id TEXT,
  fetched_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (location_id, source, external_id)
);
CREATE INDEX IF NOT EXISTS idx_market_signals_loc ON market_signals(location_id, kind, starts_on);

-- What the team did with a recommendation (keyed by a stable recommendation key).
CREATE TABLE IF NOT EXISTS recommendation_states (
  location_id TEXT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('done', 'dismissed')),
  employee_id TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (location_id, key)
);

-- Social media posts: suggestions taken over into the plan, scheduled and published.
CREATE TABLE IF NOT EXISTS social_posts (
  id TEXT PRIMARY KEY,
  location_id TEXT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  -- stable key of the suggestion it came from (avoids planning the same idea twice)
  suggestion_key TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'published', 'failed', 'cancelled')),
  scheduled_at TEXT,
  -- ["instagram", "facebook", "tiktok", "google"]
  channels_json TEXT NOT NULL DEFAULT '["instagram"]',
  format TEXT NOT NULL DEFAULT 'post' CHECK (format IN ('post', 'reel', 'story', 'carousel')),
  topic TEXT NOT NULL DEFAULT 'general',
  caption TEXT NOT NULL,
  hashtags_json TEXT NOT NULL DEFAULT '[]',
  image_idea TEXT,
  image_url TEXT,
  reason TEXT,
  product_id TEXT,
  -- [{ channel, ok, id, simulated, error }]
  results_json TEXT NOT NULL DEFAULT '[]',
  published_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_social_posts_time ON social_posts(location_id, scheduled_at);
