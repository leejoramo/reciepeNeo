-- Migration 003: OIDC Identities, User-Bound API Tokens, Security Audit Logs & Legacy RBAC Cleanup

-- Track which accounts are explicitly permitted to use break-glass local password login
ALTER TABLE users ADD COLUMN allow_local_password INTEGER NOT NULL DEFAULT 0;
UPDATE users SET allow_local_password = 1 WHERE password_hash != '';

-- Immutable OIDC subject bindings (Google, Apple, Clerk Hosted OIDC, Authentik, etc.)
CREATE TABLE IF NOT EXISTS oidc_identities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (issuer, subject)
);
CREATE INDEX IF NOT EXISTS idx_oidc_identities_user ON oidc_identities (user_id);

-- Hashed, user-bound, revocable API tokens (replacing shared Super User .env API_KEYS)
CREATE TABLE IF NOT EXISTS api_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens (user_id);

-- Persistent security & administrative audit log
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_username TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL DEFAULT '',
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_event ON audit_logs (event_type);

-- Remove legacy Migration 001 roles, permissions, and superseded unscoped assignment tables
DROP TABLE IF EXISTS user_roles;
DROP TABLE IF EXISTS group_roles;

DELETE FROM roles WHERE name IN ('viewer', 'editor', 'admin');
DELETE FROM permissions WHERE key IN ('recipes:read', 'recipes:write', 'recipes:delete');
