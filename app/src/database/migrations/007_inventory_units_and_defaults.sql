-- Migration 007: Default receive/count units on inventory_items and human-readable display_amount
-- on inventory_unit_conversions (e.g. '50 lb', '12 bags').

ALTER TABLE inventory_items ADD COLUMN default_receive_unit TEXT;
ALTER TABLE inventory_items ADD COLUMN default_count_unit TEXT;
ALTER TABLE inventory_unit_conversions ADD COLUMN display_amount TEXT NOT NULL DEFAULT '';
