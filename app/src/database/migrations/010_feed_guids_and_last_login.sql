-- 010_feed_guids_and_last_login.sql
-- Track user last_login_at for RSS/Atom feed freshness checks, and add permanent UUID guids to notification_events.

ALTER TABLE users ADD COLUMN last_login_at TEXT;
ALTER TABLE notification_events ADD COLUMN guid TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_events_guid ON notification_events(guid);
