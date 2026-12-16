-- Migration 015: Inventory #tags (station/purpose grouping) and multi-axis Dynamic Par Check filters.

CREATE TABLE IF NOT EXISTS inventory_item_tags (
  item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (item_id, tag)
);

CREATE INDEX IF NOT EXISTS idx_inv_tags_tag ON inventory_item_tags(tag);

ALTER TABLE checklist_templates ADD COLUMN source_tags_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE checklist_templates ADD COLUMN source_recipe_categories_json TEXT NOT NULL DEFAULT '[]';
