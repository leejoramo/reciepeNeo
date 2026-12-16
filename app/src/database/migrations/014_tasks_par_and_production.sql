-- Migration 014: Tasks & Checklists, unified Par levels, and in-house Production tracking.
--
-- 1. `inventory_par_levels` replaces `inventory_items.low_stock_threshold` (one par number per item,
--    with optional day-of-week overrides). Existing thresholds migrate into default par rows.
-- 2. `inventory_items` gains production fields (`batch_yield_base_qty`, `batch_label`).
-- 3. `inventory_transactions` is rebuilt with the expanded `tx_type` CHECK (`produce`, `spot_count`).
-- 4. Tasks module tables: checklist templates/items/runs, unified `work_items`, editable `work_reasons`.
-- 5. `tasks:*` RBAC permissions and `system_settings` defaults.

-- ---------------------------------------------------------------------------
-- 1. Unified par levels
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS inventory_par_levels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  weekday INTEGER CHECK (weekday IS NULL OR (weekday >= 0 AND weekday <= 6)),
  par_qty REAL NOT NULL CHECK (par_qty >= 0)
);

-- SQLite treats NULLs as distinct in UNIQUE constraints, so a dedicated partial index
-- guarantees at most one default (weekday IS NULL) par row per item.
CREATE UNIQUE INDEX IF NOT EXISTS idx_par_levels_item_weekday
  ON inventory_par_levels(item_id, weekday) WHERE weekday IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_par_levels_item_default
  ON inventory_par_levels(item_id) WHERE weekday IS NULL;

INSERT INTO inventory_par_levels (item_id, weekday, par_qty)
SELECT id, NULL, low_stock_threshold
  FROM inventory_items
 WHERE low_stock_threshold IS NOT NULL AND low_stock_threshold >= 0;

ALTER TABLE inventory_items DROP COLUMN low_stock_threshold;

-- ---------------------------------------------------------------------------
-- 2. Production fields on inventory items
-- ---------------------------------------------------------------------------
ALTER TABLE inventory_items ADD COLUMN batch_yield_base_qty REAL;
ALTER TABLE inventory_items ADD COLUMN batch_label TEXT NOT NULL DEFAULT '';

-- ---------------------------------------------------------------------------
-- 3. Rebuild inventory_transactions with expanded tx_type CHECK
--    (no other table references inventory_transactions, so drop/rename is safe)
-- ---------------------------------------------------------------------------
CREATE TABLE inventory_transactions_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  tx_type TEXT NOT NULL CHECK (tx_type IN (
    'receive', 'use', 'recipe_run', 'produce', 'adjust', 'count', 'spot_count', 'transfer', 'undo'
  )),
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

INSERT INTO inventory_transactions_new
  (id, item_id, tx_type, delta_base_qty, resulting_qty, input_display, ref_type, ref_id,
   ref_scale, actor_user_id, note, created_at)
SELECT id, item_id, tx_type, delta_base_qty, resulting_qty, input_display, ref_type, ref_id,
       ref_scale, actor_user_id, note, created_at
  FROM inventory_transactions;

DROP TABLE inventory_transactions;
ALTER TABLE inventory_transactions_new RENAME TO inventory_transactions;
CREATE INDEX IF NOT EXISTS idx_tx_item_created ON inventory_transactions(item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tx_ref ON inventory_transactions(ref_type, ref_id);

-- ---------------------------------------------------------------------------
-- 4. Tasks & Checklists
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS checklist_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'shift'
    CHECK (category IN ('shift', 'inventory', 'prep', 'maintenance', 'training')),
  shift_window TEXT NOT NULL DEFAULT 'anytime'
    CHECK (shift_window IN ('opening', 'mid_shift', 'closing', 'anytime')),
  schedule_type TEXT NOT NULL DEFAULT 'daily'
    CHECK (schedule_type IN ('daily', 'weekly', 'on_demand')),
  schedule_days_json TEXT NOT NULL DEFAULT '[]',
  staff_can_start INTEGER NOT NULL DEFAULT 0,
  source_mode TEXT NOT NULL DEFAULT 'manual' CHECK (source_mode IN ('manual', 'inventory_par')),
  source_location_id INTEGER REFERENCES inventory_locations(id) ON DELETE SET NULL,
  source_item_types_json TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS checklist_template_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id INTEGER NOT NULL REFERENCES checklist_templates(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  link_type TEXT CHECK (link_type IS NULL OR link_type IN ('recipe', 'document', 'inventory_location', 'inventory_item')),
  link_target TEXT,
  link_meta_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS checklist_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id INTEGER REFERENCES checklist_templates(id) ON DELETE SET NULL,
  business_date TEXT NOT NULL,
  run_seq INTEGER NOT NULL DEFAULT 1,
  title_snapshot TEXT NOT NULL,
  category_snapshot TEXT NOT NULL,
  shift_window_snapshot TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed')),
  started_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (template_id, business_date, run_seq)
);

CREATE TABLE IF NOT EXISTS work_reasons (
  code TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  applies_to TEXT NOT NULL DEFAULT 'any' CHECK (applies_to IN ('skip', 'override', 'drop', 'any')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS work_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER REFERENCES checklist_runs(id) ON DELETE CASCADE,
  template_item_id INTEGER REFERENCES checklist_template_items(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'task' CHECK (kind IN ('step', 'par_check', 'task', 'prep')),
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  business_date TEXT NOT NULL,
  due_date TEXT,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'urgent')),
  state TEXT NOT NULL DEFAULT 'open'
    CHECK (state IN ('open', 'done', 'skipped', 'good', 'prep_added', 'dismissed')),
  reason_code TEXT REFERENCES work_reasons(code) ON DELETE SET NULL,
  reason_note TEXT NOT NULL DEFAULT '',
  inventory_item_id INTEGER REFERENCES inventory_items(id) ON DELETE SET NULL,
  spot_count_base_qty REAL,
  batches REAL,
  produced_base_qty REAL,
  link_type TEXT CHECK (link_type IS NULL OR link_type IN ('recipe', 'document', 'inventory_location', 'inventory_item')),
  link_target TEXT,
  link_meta_json TEXT NOT NULL DEFAULT '{}',
  spawned_item_id INTEGER REFERENCES work_items(id) ON DELETE SET NULL,
  assignee_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  assignee_group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,
  claimed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  done_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  done_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_templates_active_order ON checklist_templates(is_active, sort_order);
CREATE INDEX IF NOT EXISTS idx_template_items_order ON checklist_template_items(template_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_runs_date ON checklist_runs(business_date);
CREATE INDEX IF NOT EXISTS idx_work_items_run ON work_items(run_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_work_items_standalone ON work_items(state, business_date) WHERE run_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_work_items_assignee ON work_items(assignee_user_id, state);
CREATE INDEX IF NOT EXISTS idx_work_items_claimed ON work_items(claimed_by_user_id, state);
CREATE INDEX IF NOT EXISTS idx_work_items_inventory ON work_items(inventory_item_id, kind, state);

INSERT OR IGNORE INTO work_reasons (code, label, applies_to, sort_order) VALUES
  ('equipment_down', 'Equipment down', 'any', 10),
  ('short_staffed', 'Short staffed', 'any', 20),
  ('no_ingredients', 'No ingredients', 'any', 30),
  ('not_needed', 'Not needed today', 'any', 40),
  ('other', 'Other', 'any', 50);

-- ---------------------------------------------------------------------------
-- 5. RBAC permissions & settings
-- ---------------------------------------------------------------------------
INSERT OR IGNORE INTO permissions (key, description) VALUES
  ('tasks:read', 'View daily checklists, tasks, prep queue, and history'),
  ('tasks:work', 'Check off/skip steps, run par checks, claim/complete tasks, quick-add open tasks'),
  ('tasks:assign', 'Assign tasks to users/groups and start any on-demand checklist'),
  ('tasks:manage', 'Create/edit checklist templates and reasons; dismiss or delete any task');

INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.name IN ('Reader', 'Writer', 'Editor', 'Publisher', 'CMS Manager', 'Super User')
  AND p.key = 'tasks:read';

INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.name IN ('Writer', 'Editor', 'Publisher', 'CMS Manager', 'Super User')
  AND p.key = 'tasks:work';

INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.name IN ('Editor', 'Publisher', 'CMS Manager', 'Super User')
  AND p.key = 'tasks:assign';

INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.name IN ('Publisher', 'CMS Manager', 'Super User')
  AND p.key = 'tasks:manage';

INSERT OR IGNORE INTO system_settings (key, value, description, updated_at) VALUES
  ('tasks_day_rollover_hour', '4', 'Hour (0-23, Mountain Time) when the Tasks business day rolls over', datetime('now')),
  ('tasks_poll_seconds', '30', 'Seconds between Tasks screen background refreshes while visible', datetime('now'));
