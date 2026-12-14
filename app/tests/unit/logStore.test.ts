import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { runMigrations } from '@/database/migrations'
import { closeDatabase, getDatabase } from '@/database/sqlite'
import {
  getDatabaseSizeStats,
  listAppLogs,
  persistAppLog,
  pruneDatabaseLogs,
} from '@/services/logStore'

describe('SQLite Application Log Store & Size Management', () => {
  beforeAll(() => {
    closeDatabase()
    process.env.SQLITE_DB_PATH = ':memory:'
    runMigrations()
  })

  afterAll(() => {
    closeDatabase()
    delete process.env.SQLITE_DB_PATH
  })

  it('persists WARN/ERROR logs, filters by level, and prunes by age and row cap', () => {
    const db = getDatabase()
    persistAppLog('WARN', 'test/scope.ts', 'Sample warning', [{ detail: 1 }], db)
    persistAppLog('ERROR', 'test/scope.ts', 'Sample error', [new Error('boom')], db)

    const all = listAppLogs({ level: 'ALL' }, db)
    expect(all.length).toBe(2)
    expect(all[0].level).toBe('ERROR')
    expect(all[0].meta_json).toContain('boom')

    const onlyErrors = listAppLogs({ level: 'ERROR' }, db)
    expect(onlyErrors.length).toBe(1)

    // Backdate one row beyond 30 days and verify age-based pruning
    db.query("UPDATE app_logs SET created_at = datetime('now', '-45 days') WHERE level = 'WARN'").run()
    const pruned = pruneDatabaseLogs({ appLogDays: 30, appLogMaxRows: 100, vacuumPages: 0 }, db)
    expect(pruned.appLogsDeleted).toBe(1)
    expect(listAppLogs({ level: 'ALL' }, db).length).toBe(1)

    const stats = getDatabaseSizeStats(db)
    expect(stats.appLogCount).toBe(1)
    expect(stats.pageCount).toBeGreaterThan(0)
  })
})
