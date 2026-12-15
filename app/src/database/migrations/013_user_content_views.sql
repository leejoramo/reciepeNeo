-- Migration 013: Per-user content view tracking (`user_content_views`) and configurable
-- homepage Updates lookback window (`system_settings.updates_lookback_days`, default 14 days).

CREATE TABLE IF NOT EXISTS user_content_views (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content_type TEXT NOT NULL,
  content_id TEXT NOT NULL,
  last_viewed_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, content_type, content_id)
);

CREATE INDEX IF NOT EXISTS idx_user_content_views_user
  ON user_content_views(user_id, last_viewed_at DESC);

INSERT OR IGNORE INTO system_settings (key, value, updated_at)
VALUES ('updates_lookback_days', '14', datetime('now'));
