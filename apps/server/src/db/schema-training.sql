-- ===========================================================================
-- Staff training: courses, assignments, quiz attempts and certificates
-- ===========================================================================

-- Built-in courses (builtin = 1) keep their texts in @payrio/core and store only the merchant's
-- settings here; merchant courses store their content in lessons_json / quiz_json.
CREATE TABLE IF NOT EXISTS training_courses (
  id TEXT PRIMARY KEY,
  key TEXT UNIQUE,
  builtin INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'custom',
  area TEXT NOT NULL DEFAULT 'general',
  icon TEXT,
  title_json TEXT NOT NULL DEFAULT '""',
  summary_json TEXT NOT NULL DEFAULT '""',
  -- role workspaces ("*" = everyone) and countries (empty = everywhere)
  profiles_json TEXT NOT NULL DEFAULT '["*"]',
  countries_json TEXT NOT NULL DEFAULT '[]',
  mandatory INTEGER NOT NULL DEFAULT 0,
  validity_months INTEGER,
  due_days INTEGER NOT NULL DEFAULT 14,
  pass_percent INTEGER NOT NULL DEFAULT 80,
  enforcement TEXT NOT NULL DEFAULT 'warn' CHECK (enforcement IN ('none', 'warn', 'block')),
  requires_signature INTEGER NOT NULL DEFAULT 0,
  minutes INTEGER NOT NULL DEFAULT 10,
  lessons_json TEXT,
  quiz_json TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One row per employee and course. completed_at/expires_at describe the current certificate;
-- a refresher starts again from the same row (progress is reset when the certificate lapses).
CREATE TABLE IF NOT EXISTS training_assignments (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES training_courses(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  -- auto (role, onboarding) or manual (assigned by a manager)
  source TEXT NOT NULL DEFAULT 'auto',
  assigned_by TEXT,
  assigned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  due_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  expires_at TEXT,
  progress_json TEXT NOT NULL DEFAULT '[]',
  attempts INTEGER NOT NULL DEFAULT 0,
  best_percent INTEGER,
  certificate_id TEXT,
  -- a manager's temporary exemption (e.g. course booked, certificate on its way)
  exempt_until TEXT,
  exempt_reason TEXT,
  exempt_by TEXT,
  last_reminder_at TEXT,
  reminders INTEGER NOT NULL DEFAULT 0,
  UNIQUE (course_id, employee_id)
);
CREATE INDEX IF NOT EXISTS idx_training_assignments_employee ON training_assignments(employee_id);

CREATE TABLE IF NOT EXISTS training_attempts (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL REFERENCES training_assignments(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  answers_json TEXT NOT NULL DEFAULT '{}',
  correct INTEGER NOT NULL,
  total INTEGER NOT NULL,
  percent INTEGER NOT NULL,
  passed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_training_attempts ON training_attempts(assignment_id, created_at);

-- Certificates: passed courses and external proof (health authority certificate, external HACCP course).
-- Never deleted, only revoked, so the history stays available for the food inspector.
CREATE TABLE IF NOT EXISTS training_certificates (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  verify_code TEXT NOT NULL UNIQUE,
  course_id TEXT NOT NULL REFERENCES training_courses(id),
  employee_id TEXT NOT NULL REFERENCES employees(id),
  assignment_id TEXT,
  source TEXT NOT NULL DEFAULT 'course' CHECK (source IN ('course', 'external')),
  course_title TEXT NOT NULL,
  employee_name TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  expires_at TEXT,
  percent INTEGER,
  issuer TEXT,
  document TEXT,
  signature TEXT,
  note TEXT,
  recorded_by TEXT,
  revoked_at TEXT,
  revoked_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_training_certificates_employee ON training_certificates(employee_id, issued_at);
