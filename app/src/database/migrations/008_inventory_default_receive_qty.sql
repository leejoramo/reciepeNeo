-- Migration 008: Add optional default_receive_qty on inventory_items for 1-click receiving
-- and tap-to-fill pills in Bulk Update Mode (auto-learned on first receive when unset).

ALTER TABLE inventory_items ADD COLUMN default_receive_qty REAL;
