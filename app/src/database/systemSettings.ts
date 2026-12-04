/**
 * @file Persistent key-value store helper backed by the SQLite `system_settings` table.
 */

import type { Database } from 'bun:sqlite'
import { getDatabase } from './sqlite'

/**
 * Reads a setting value from `system_settings`.
 *
 * @param key - Setting key (`snake_case`)
 * @param defaultValue - Fallback if key is not present
 * @param db - Optional explicit Database instance
 * @returns Setting string value or fallback
 */
export function getSystemSetting(
  key: string,
  defaultValue: string = '',
  db: Database = getDatabase(),
): string {
  const row = db
    .query<{ value: string }, [string]>('SELECT value FROM system_settings WHERE key = ?')
    .get(key)
  return row ? row.value : defaultValue
}

/**
 * Creates or updates a setting in `system_settings`.
 *
 * @param key - Setting key (`snake_case`)
 * @param value - String value to persist
 * @param description - Optional human-readable description
 * @param db - Optional explicit Database instance
 */
export function setSystemSetting(
  key: string,
  value: string,
  description: string = '',
  db: Database = getDatabase(),
): void {
  db.query(
    `INSERT INTO system_settings (key, value, description, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       description = CASE WHEN excluded.description != '' THEN excluded.description ELSE system_settings.description END,
       updated_at = datetime('now')`,
  ).run(key, value, description)
}
