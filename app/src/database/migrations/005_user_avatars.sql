-- Migration 005: User avatar JPEG storage (160x160 via Bun.Image) and cache-busting version.

ALTER TABLE users ADD COLUMN avatar_blob BLOB;
ALTER TABLE users ADD COLUMN avatar_mime TEXT NOT NULL DEFAULT 'image/jpeg';
ALTER TABLE users ADD COLUMN avatar_version INTEGER NOT NULL DEFAULT 0;
