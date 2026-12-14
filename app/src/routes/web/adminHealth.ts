/**
 * @file Super User Web UI route for `/admin/health` (disk, CPU, memory, Linux PSI,
 * rolling HTTP bandwidth telemetry, and SQLite storage diagnostics).
 */

import { Elysia } from 'elysia'
import { requirePermission } from '@/guards/auth'
import { collectSystemHealth } from '@/services/healthMonitor'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function formatUptime(seconds: number): string {
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (d > 0) {
    return `${d}d ${h}h ${m}m`
  }
  if (h > 0) {
    return `${h}h ${m}m`
  }
  return `${m}m ${seconds % 60}s`
}

/**
 * Elysia router mounted for `/admin/health`.
 */
export const webAdminHealthRoutes = new Elysia().get(
  '/admin/health',
  (ctx) => {
    const health = collectSystemHealth()
    const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
    ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
    return renderPug('admin_health.pug', {
      title: 'Server Health & Telemetry',
      health,
      formatBytes,
      uptimeDisplay: formatUptime(health.uptimeSeconds),
    })
  },
  { beforeHandle: requirePermission('system:health') },
)
