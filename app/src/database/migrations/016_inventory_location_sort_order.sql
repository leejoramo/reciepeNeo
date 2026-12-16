-- Migration 016: Add explicit physical walk-order (`sort_order`) to `inventory_locations`.

ALTER TABLE inventory_locations ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_locations_sort ON inventory_locations(sort_order ASC, full_path ASC);
