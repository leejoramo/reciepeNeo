/**
 * @file Numbered SQL migration runner for bun:sqlite.
 */

import type { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { createLogger, relativePath } from '@/logger'
import { getDatabase } from './sqlite'

const log = createLogger(relativePath(import.meta.url))
const MIGRATIONS_DIR = path.resolve(import.meta.dir, 'migrations')

/** Options for `runMigrations()`. */
export interface RunMigrationsOptions {
  /**
   * Stop after applying this migration filename (inclusive), e.g. `'013_user_content_views.sql'`.
   * Used by migration tests to seed fixture data before applying a later schema rebuild.
   */
  upTo?: string
}

/**
 * Runs all pending numbered `.sql` migrations in `src/database/migrations/` inside transactions.
 *
 * @param db - Optional explicit Database instance (defaults to active `getDatabase()`)
 * @param opts - Optional runner options (e.g. `upTo` for staged fixture tests)
 * @returns Array of newly applied migration filenames
 */
export function runMigrations(
  db: Database = getDatabase(),
  opts: RunMigrationsOptions = {},
): string[] {
  db.run(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `)

  const appliedRows = db
    .query<{ name: string }, []>('SELECT name FROM schema_migrations')
    .all()
  const applied = new Set(appliedRows.map((row) => row.name))

  if (!fs.existsSync(MIGRATIONS_DIR)) {
    return []
  }

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql'))
    .sort()

  const newlyApplied: string[] = []

  for (const file of files) {
    // Staged runs stop once the requested migration has been passed
    if (opts.upTo && file > opts.upTo) {
      break
    }
    if (applied.has(file)) {
      continue
    }

    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf-8')
    const applyTx = db.transaction(() => {
      db.run(sql)
      db.query('INSERT INTO schema_migrations (name) VALUES (?)').run(file)
    })
    applyTx()
    newlyApplied.push(file)
    log.INFO(`Applied SQLite migration: ${file}`)
  }

  return newlyApplied
}
