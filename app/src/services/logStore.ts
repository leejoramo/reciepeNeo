/**
 * @file Bounded SQLite application log store (`app_logs`) and automated database
 * retention / `PRAGMA incremental_vacuum` size management.
 */

import type { Database } from 'bun:sqlite'
import fs from 'node:fs'
import { getConfig } from '@/config'
import { getDatabase } from '@/database/sqlite'

/** Stored `app_logs` row returned for `/admin/logs`. */
export interface AppLogEntry {
  id: number
  level: 'WARN' | 'ERROR'
  scope: string
  message: string
  meta_json: string | null
  created_at: string
}

/** Retention policy options for `pruneDatabaseLogs()`. */
export interface LogRetentionOptions {
  appLogDays?: number
  appLogMaxRows?: number
  auditDays?: number
  auditMaxRows?: number
  vacuumPages?: number
}

/** Result summary returned by `pruneDatabaseLogs()`. */
export interface LogPruneResult {
  appLogsDeleted: number
  auditLogsDeleted: number
}

/** SQLite storage size & table row count diagnostics. */
export interface DatabaseSizeStats {
  dbPath: string
  fileSizeBytes: number
  walSizeBytes: number
  pageCount: number
  freelistCount: number
  pageSize: number
  appLogCount: number
  auditLogCount: number
}

const MAX_MESSAGE_LEN = 2000
const MAX_META_LEN = 4000

function safeSerializeArgs(args: unknown[]): string | null {
  if (!args || args.length === 0) {
    return null
  }
  try {
    const normalized = args.map((a) => {
      if (a instanceof Error) {
        return { name: a.name, message: a.message, stack: a.stack?.slice(0, 1000) }
      }
      return a
    })
    const raw = JSON.stringify(normalized)
    return raw.length > MAX_META_LEN ? `${raw.slice(0, MAX_META_LEN)}...` : raw
  } catch {
    return String(args).slice(0, MAX_META_LEN)
  }
}

/**
 * Persists a single `WARN` or `ERROR` log entry into SQLite `app_logs`.
 * Designed to be registered via `registerLogSink()` and fail silently if the DB is unavailable.
 *
 * @param level - `'WARN'` or `'ERROR'`
 * @param scope - Source module scope
 * @param message - Log message string
 * @param args - Optional extra arguments
 * @param db - Optional SQLite database
 */
export function persistAppLog(
  level: 'WARN' | 'ERROR',
  scope: string,
  message: string,
  args: unknown[] = [],
  db: Database = getDatabase(),
): void {
  try {
    const cleanMsg = String(message || '').slice(0, MAX_MESSAGE_LEN)
    const metaJson = safeSerializeArgs(args)
    db.query(
      'INSERT INTO app_logs (level, scope, message, meta_json) VALUES (?, ?, ?, ?)',
    ).run(level, String(scope || 'app').slice(0, 120), cleanMsg, metaJson)
  } catch {
    // Ignore errors during early bootstrap or in-memory test teardown
  }
}

/**
 * Lists recent persisted application logs (`WARN`/`ERROR`), newest first.
 *
 * @param options - Optional level filter and limit
 * @param db - Optional SQLite database
 * @returns Array of AppLogEntry records
 */
export function listAppLogs(
  options: { level?: 'ALL' | 'WARN' | 'ERROR'; limit?: number } = {},
  db: Database = getDatabase(),
): AppLogEntry[] {
  const limit = Math.max(1, Math.min(500, options.limit ?? 150))
  const level = options.level && options.level !== 'ALL' ? options.level : null
  if (level) {
    return db
      .query<AppLogEntry, [string, number]>(
        `SELECT id, level, scope, message, meta_json, created_at
         FROM app_logs
         WHERE level = ?
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(level, limit)
  }
  return db
    .query<AppLogEntry, [number]>(
      `SELECT id, level, scope, message, meta_json, created_at
       FROM app_logs
       ORDER BY id DESC
       LIMIT ?`,
    )
    .all(limit)
}

/**
 * Enforces time-based and row-count retention caps on `app_logs` and `security_audit_log`,
 * then runs `PRAGMA incremental_vacuum` to reclaim freed pages without locking WAL readers.
 *
 * @param options - Optional retention limits
 * @param db - Optional SQLite database
 * @returns Number of deleted rows per table
 */
export function pruneDatabaseLogs(
  options: LogRetentionOptions = {},
  db: Database = getDatabase(),
): LogPruneResult {
  const appLogDays = Math.max(1, options.appLogDays ?? 30)
  const appLogMaxRows = Math.max(100, options.appLogMaxRows ?? 10_000)
  const auditDays = Math.max(7, options.auditDays ?? 180)
  const auditMaxRows = Math.max(500, options.auditMaxRows ?? 25_000)
  const vacuumPages = Math.max(0, options.vacuumPages ?? 200)

  let appLogsDeleted = 0
  let auditLogsDeleted = 0

  try {
    const r1 = db
      .query("DELETE FROM app_logs WHERE created_at < datetime('now', ?)")
      .run(`-${appLogDays} days`)
    appLogsDeleted += Number(r1.changes || 0)

    const r2 = db
      .query(
        `DELETE FROM app_logs
         WHERE id NOT IN (SELECT id FROM app_logs ORDER BY id DESC LIMIT ?)`,
      )
      .run(appLogMaxRows)
    appLogsDeleted += Number(r2.changes || 0)
  } catch {
    // Table may not exist yet in isolated migration tests
  }

  try {
    const r3 = db
      .query("DELETE FROM security_audit_log WHERE created_at < datetime('now', ?)")
      .run(`-${auditDays} days`)
    auditLogsDeleted += Number(r3.changes || 0)

    const r4 = db
      .query(
        `DELETE FROM security_audit_log
         WHERE id NOT IN (SELECT id FROM security_audit_log ORDER BY id DESC LIMIT ?)`,
      )
      .run(auditMaxRows)
    auditLogsDeleted += Number(r4.changes || 0)
  } catch {
    // Table may not exist yet
  }

  if (vacuumPages > 0) {
    try {
      db.run(`PRAGMA incremental_vacuum(${vacuumPages});`)
    } catch {
      // Ignore on :memory: databases
    }
  }

  return { appLogsDeleted, auditLogsDeleted }
}

/**
 * Collects SQLite file size, WAL size, page/freelist counts, and log table row counts.
 *
 * @param db - Optional SQLite database
 * @returns DatabaseSizeStats snapshot
 */
export function getDatabaseSizeStats(db: Database = getDatabase()): DatabaseSizeStats {
  const dbPath = getConfig().sqliteDbPath
  let fileSizeBytes = 0
  let walSizeBytes = 0
  if (dbPath && dbPath !== ':memory:') {
    try {
      if (fs.existsSync(dbPath)) {
        fileSizeBytes = fs.statSync(dbPath).size
      }
      if (fs.existsSync(`${dbPath}-wal`)) {
        walSizeBytes = fs.statSync(`${dbPath}-wal`).size
      }
    } catch {
      // Ignore stat errors
    }
  }

  const pageCount =
    (db.query<{ page_count: number }, []>('PRAGMA page_count').get()?.page_count as number) || 0
  const freelistCount =
    (db.query<{ freelist_count: number }, []>('PRAGMA freelist_count').get()?.freelist_count as number) || 0
  const pageSize =
    (db.query<{ page_size: number }, []>('PRAGMA page_size').get()?.page_size as number) || 4096

  let appLogCount = 0
  let auditLogCount = 0
  try {
    appLogCount =
      (db.query<{ c: number }, []>('SELECT COUNT(*) AS c FROM app_logs').get()?.c as number) || 0
  } catch {
    appLogCount = 0
  }
  try {
    auditLogCount =
      (db.query<{ c: number }, []>('SELECT COUNT(*) AS c FROM security_audit_log').get()?.c as number) || 0
  } catch {
    auditLogCount = 0
  }

  return {
    dbPath,
    fileSizeBytes,
    walSizeBytes,
    pageCount,
    freelistCount,
    pageSize,
    appLogCount,
    auditLogCount,
  }
}
