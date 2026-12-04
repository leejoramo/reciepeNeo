-- Migration 002: Plone-Lite Scoped Path Role Grants, Sessions & 5-Role Ladder

CREATE TABLE IF NOT EXISTS role_grants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  principal_type TEXT NOT NULL CHECK (principal_type IN ('user', 'group')),
  principal_id INTEGER NOT NULL,
  role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  scope_path TEXT NOT NULL DEFAULT '/',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (principal_type, principal_id, role_id, scope_path)
);

CREATE INDEX IF NOT EXISTS idx_role_grants_scope ON role_grants (scope_path);
CREATE INDEX IF NOT EXISTS idx_role_grants_principal ON role_grants (principal_type, principal_id);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);

-- Seed Plone-Lite 5-role ladder
INSERT OR IGNORE INTO roles (name, description) VALUES
  ('Reader', 'Read-only access to published content within scope'),
  ('Writer', 'Create new drafts and edit own drafts (via dynamic Owner)'),
  ('Editor', 'Edit any content item within scope'),
  ('Publisher', 'Publish, unpublish, archive, and delete content within scope'),
  ('Super User', 'Full site administration across all scopes');

-- Seed generic Plone-Lite powers
INSERT OR IGNORE INTO permissions (key, description) VALUES
  ('content:read', 'View and search content'),
  ('content:create', 'Create new content drafts'),
  ('content:edit', 'Edit any content item within scope'),
  ('content:publish', 'Publish, unpublish, or archive content'),
  ('content:delete', 'Delete content items'),
  ('admin:users', 'Manage users, groups, roles, and scoped grants');

-- Reader powers
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.name = 'Reader' AND p.key IN ('content:read', 'recipes:read');

-- Writer powers
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.name = 'Writer' AND p.key IN ('content:read', 'content:create', 'recipes:read', 'recipes:write');

-- Editor powers
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.name = 'Editor' AND p.key IN ('content:read', 'content:create', 'content:edit', 'recipes:read', 'recipes:write');

-- Publisher powers
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.name = 'Publisher' AND p.key IN (
  'content:read', 'content:create', 'content:edit', 'content:publish', 'content:delete',
  'recipes:read', 'recipes:write', 'recipes:delete'
);

-- Super User powers (all)
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.name = 'Super User';
