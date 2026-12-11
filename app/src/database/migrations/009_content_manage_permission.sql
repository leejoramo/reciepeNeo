-- Migration 009: Plone-Lite content:manage permission for creating/configuring sections & folders

INSERT OR IGNORE INTO permissions (key, description) VALUES
  ('content:manage', 'Create and configure content sections, nested folders, sort order, and default pages');

INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.name = 'Super User' AND p.key = 'content:manage';
