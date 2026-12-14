/**
 * @file Generic bun:sqlite connection manager with WAL mode and foreign key enforcement.
 */

import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { getConfig } from '@/config'
import { createLogger, relativePath } from '@/logger'

const log = createLogger(relativePath(import.meta.url))

let activeDb: Database | null = null
let activeDbPath: string | null = null

/**
 * Opens (or returns the cached) SQLite database connection.
 * Enables WAL mode (for on-disk DBs) and foreign key constraints.
 *
 * @param dbPath - Optional explicit SQLite path (defaults to `config.sqliteDbPath`)
 * @returns Active `bun:sqlite` Database instance
 */
export function getDatabase(dbPath?: string): Database {
  const targetPath = dbPath ?? getConfig().sqliteDbPath

  if (activeDb && activeDbPath === targetPath) {
    return activeDb
  }

  if (activeDb) {
    activeDb.close()
    activeDb = null
  }

  if (targetPath !== ':memory:') {
    const dir = path.dirname(targetPath)
    fs.mkdirSync(dir, { recursive: true })
  }

  const db = new Database(targetPath, { create: true })
  db.run('PRAGMA foreign_keys = ON;')
  if (targetPath !== ':memory:') {
    db.run('PRAGMA journal_mode = WAL;')
    db.run('PRAGMA auto_vacuum = INCREMENTAL;')
  }

  activeDb = db
  activeDbPath = targetPath
  log.DEBUG(`Opened SQLite database at ${targetPath}`)
  return db
}

/**
 * Closes the active SQLite connection if open.
 */
export function closeDatabase(): void {
  if (activeDb) {
    activeDb.close()
    activeDb = null
    activeDbPath = null
  }
}
