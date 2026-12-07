-- Migration 004: Extensible Multi-Type Notification Hub, Receipts, Watermarks, Mutes & Atom Feed Tokens

CREATE TABLE IF NOT EXISTS notification_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  content_type TEXT NOT NULL,
  content_id TEXT NOT NULL,
  content_title TEXT NOT NULL DEFAULT '',
  scope_path TEXT NOT NULL DEFAULT '/',
  item_status TEXT NOT NULL DEFAULT 'Published',
  item_author TEXT NOT NULL DEFAULT '',
  ref_id TEXT NOT NULL DEFAULT '',
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_username TEXT NOT NULL DEFAULT '',
  excerpt TEXT NOT NULL DEFAULT '',
  target_url TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notif_events_type_id ON notification_events (event_type, id DESC);
CREATE INDEX IF NOT EXISTS idx_notif_events_ref ON notification_events (content_type, content_id, ref_id);

CREATE TABLE IF NOT EXISTS user_notification_receipts (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL REFERENCES notification_events(id) ON DELETE CASCADE,
  requires_ack INTEGER NOT NULL DEFAULT 0,
  read_at TEXT,
  acked_at TEXT,
  PRIMARY KEY (user_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_notif_receipts_pending
  ON user_notification_receipts (user_id, requires_ack, acked_at);

CREATE TABLE IF NOT EXISTS user_notification_watermarks (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  last_read_event_id INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, category)
);

CREATE TABLE IF NOT EXISTS user_muted_targets (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content_type TEXT NOT NULL,
  content_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, content_type, content_id)
);

CREATE TABLE IF NOT EXISTS user_feed_tokens (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
