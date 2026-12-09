-- Migration 006: Unified Inventory Core (Phase 1 Ingredients + future Prepared/Consumable/Tool)
-- and scoped RBAC permissions (inventory:read, inventory:write, inventory:manage).

CREATE TABLE IF NOT EXISTS inventory_locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  location_type TEXT NOT NULL DEFAULT 'room' CHECK (location_type IN ('room', 'unit', 'shelf', 'bin')),
  parent_id INTEGER REFERENCES inventory_locations(id) ON DELETE SET NULL,
  full_path TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS inventory_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  item_type TEXT NOT NULL DEFAULT 'ingredient' CHECK (item_type IN ('ingredient', 'prepared', 'consumable', 'tool')),
  base_unit TEXT NOT NULL DEFAULT 'g' CHECK (base_unit IN ('g', 'ml', 'each')),
  current_qty REAL NOT NULL DEFAULT 0,
  low_stock_threshold REAL,
  location_id INTEGER REFERENCES inventory_locations(id) ON DELETE SET NULL,
  source_recipe_id TEXT,
  notes TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS inventory_aliases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  alias_normalized TEXT NOT NULL UNIQUE,
  alias_display TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS inventory_unit_conversions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  unit_name TEXT NOT NULL,
  to_base_factor REAL NOT NULL CHECK (to_base_factor > 0),
  notes TEXT NOT NULL DEFAULT '',
  UNIQUE(item_id, unit_name)
);

CREATE TABLE IF NOT EXISTS inventory_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  tx_type TEXT NOT NULL CHECK (tx_type IN ('receive', 'use', 'recipe_run', 'adjust', 'count', 'transfer', 'undo')),
  delta_base_qty REAL NOT NULL,
  resulting_qty REAL NOT NULL,
  input_display TEXT NOT NULL DEFAULT '',
  ref_type TEXT,
  ref_id TEXT,
  ref_scale REAL,
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS recipe_ingredient_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipe_id TEXT NOT NULL,
  line_index INTEGER NOT NULL,
  raw_line TEXT NOT NULL,
  parsed_name TEXT NOT NULL,
  amount_factor REAL,
  amount_unit TEXT,
  item_id INTEGER REFERENCES inventory_items(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'unmatched' CHECK (status IN ('matched', 'unmatched', 'ignored', 'malformed')),
  classification TEXT NOT NULL DEFAULT 'ingredient' CHECK (classification IN ('ingredient', 'prose', 'malformed_heading', 'malformed_numbered', 'typo_suggestion', 'auto_ignored')),
  suggested_fix TEXT,
  alt_group TEXT,
  is_default INTEGER NOT NULL DEFAULT 1,
  is_optional INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS inventory_ignored_lines (
  normalized_text TEXT PRIMARY KEY,
  sample_raw_line TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Seed tap water in Ignore Always by default (visible & 1-click restorable in UI)
INSERT OR IGNORE INTO inventory_ignored_lines (normalized_text, sample_raw_line)
VALUES ('water', 'water');

CREATE INDEX IF NOT EXISTS idx_items_type_active ON inventory_items(item_type, is_active);
CREATE INDEX IF NOT EXISTS idx_aliases_item ON inventory_aliases(item_id);
CREATE INDEX IF NOT EXISTS idx_conv_item ON inventory_unit_conversions(item_id);
CREATE INDEX IF NOT EXISTS idx_tx_item_created ON inventory_transactions(item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ril_recipe ON recipe_ingredient_links(recipe_id, status);
CREATE INDEX IF NOT EXISTS idx_ril_item ON recipe_ingredient_links(item_id);

-- Seed granular inventory permissions into RBAC
INSERT OR IGNORE INTO permissions (key, description) VALUES
  ('inventory:read', 'View inventory stock levels and recipe ingredient highlights'),
  ('inventory:write', 'Log recipe production usage, receive stock, and update counts'),
  ('inventory:manage', 'Create, edit, archive, and configure inventory items, aliases, conversions, and locations');

INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.name = 'Reader' AND p.key IN ('inventory:read');

INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.name IN ('Writer', 'Editor') AND p.key IN ('inventory:read', 'inventory:write');

INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.name IN ('Publisher', 'Super User') AND p.key IN ('inventory:read', 'inventory:write', 'inventory:manage');
