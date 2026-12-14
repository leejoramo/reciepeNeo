/**
 * @file Super User Web UI routes for `/admin/logs` (persisted WARN/ERROR logs and DB size management).
 */

import { Elysia } from 'elysia'
import { buildAppUrl } from '@/config'
import { requirePermission } from '@/guards/auth'
import { getDatabaseSizeStats, listAppLogs, pruneDatabaseLogs } from '@/services/logStore'
import { redirectWithFlash } from '@/utils/flash'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

/**
 * Elysia router mounted for `/admin/logs`.
 */
export const webAdminLogRoutes = new Elysia()
  .get(
    '/admin/logs',
    (ctx) => {
      const rawLevel =
        typeof ctx.query.level === 'string' ? ctx.query.level.trim().toUpperCase() : 'ALL'
      const level: 'ALL' | 'WARN' | 'ERROR' =
        rawLevel === 'WARN' || rawLevel === 'ERROR' ? rawLevel : 'ALL'
      const logs = listAppLogs({ level, limit: 150 })
      const dbStats = getDatabaseSizeStats()

      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('admin_logs.pug', {
        title: 'Application Logs & DB Size',
        level,
        logs,
        dbStats,
        dbSizeDisplay: formatBytes(dbStats.fileSizeBytes + dbStats.walSizeBytes),
        reclaimableDisplay: formatBytes(dbStats.freelistCount * dbStats.pageSize),
      })
    },
    { beforeHandle: requirePermission('system:logs') },
  )
  .post(
    '/admin/logs/prune',
    () => {
      const res = pruneDatabaseLogs()
      return redirectWithFlash(
        buildAppUrl('/admin/logs'),
        `Pruned ${res.appLogsDeleted} app log(s) and ${res.auditLogsDeleted} audit log(s) and ran incremental vacuum.`,
        'success',
      )
    },
    { beforeHandle: requirePermission('system:logs') },
  )
