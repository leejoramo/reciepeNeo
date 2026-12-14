-- Migration 012: Granular Root-only system permissions (system:health, system:logs, system:tokens)
-- and the CMS Manager role (delegatable site/content/inventory/user administration without root system access)

INSERT OR IGNORE INTO permissions (key, description) VALUES
  ('system:health', 'View server health, disk/RAM/PSI telemetry, and traffic metrics'),
  ('system:logs', 'Inspect application error/warning logs, security audit logs, and prune DB logs'),
  ('system:tokens', 'Create and revoke machine-to-machine API tokens');

INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.name = 'Super User'
  AND p.key IN ('system:health', 'system:logs', 'system:tokens');

INSERT OR IGNORE INTO roles (name, description) VALUES
  ('CMS Manager', 'Manage site sections, navigation, content, inventory, operational tools, and non-root users/groups');

INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.name = 'CMS Manager'
  AND p.key IN (
    'content:read',
    'content:create',
    'content:edit',
    'content:publish',
    'content:delete',
    'content:manage',
    'inventory:read',
    'inventory:write',
    'inventory:manage',
    'admin:stats',
    'admin:validate',
    'api:docs',
    'admin:users'
  );
