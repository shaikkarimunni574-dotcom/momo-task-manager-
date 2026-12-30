-- MOMO Task & Follow-up Manager — Cloudflare D1 (SQLite) Schema
-- Same tables and columns as the Flask + MySQL backend.

CREATE TABLE IF NOT EXISTS user (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'employee',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS client (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_name TEXT NOT NULL,
  contact_name TEXT,
  phone TEXT,
  whatsapp_number TEXT,
  email TEXT,
  category TEXT,
  city TEXT,
  service TEXT,
  source TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  notes TEXT,
  assigned_to INTEGER REFERENCES user(id),
  created_by INTEGER REFERENCES user(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS call_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES client(id),
  user_id INTEGER NOT NULL REFERENCES user(id),
  call_time TEXT NOT NULL,
  outcome TEXT,
  notes TEXT,
  duration_minutes INTEGER NOT NULL DEFAULT 0,
  next_action TEXT
);

CREATE TABLE IF NOT EXISTS task (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT,
  user_id INTEGER NOT NULL REFERENCES user(id),
  created_by INTEGER NOT NULL REFERENCES user(id),
  client_id INTEGER REFERENCES client(id),
  due_at TEXT,
  priority TEXT NOT NULL DEFAULT 'medium',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS followup (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES client(id),
  assigned_to INTEGER NOT NULL REFERENCES user(id),
  title TEXT NOT NULL DEFAULT 'Client follow-up',
  scheduled_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  notes TEXT,
  reminded_15 INTEGER NOT NULL DEFAULT 0,
  reminded_now INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notification (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES user(id),
  followup_id INTEGER,
  channel TEXT,
  message TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  created_at TEXT NOT NULL,
  sent_at TEXT
);

CREATE TABLE IF NOT EXISTS push_subscription (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES user(id),
  endpoint TEXT NOT NULL UNIQUE,
  subscription_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_client_assigned_to ON client(assigned_to);
CREATE INDEX IF NOT EXISTS idx_client_created_by ON client(created_by);
CREATE INDEX IF NOT EXISTS idx_call_log_client_id ON call_log(client_id);
CREATE INDEX IF NOT EXISTS idx_task_user_id ON task(user_id);
CREATE INDEX IF NOT EXISTS idx_followup_assigned_to ON followup(assigned_to);
CREATE INDEX IF NOT EXISTS idx_followup_scheduled_at ON followup(scheduled_at);
CREATE INDEX IF NOT EXISTS idx_notification_user_id ON notification(user_id);
