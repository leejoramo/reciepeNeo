/**
 * @file Lightweight self-monitoring telemetry (disk space via `statfsSync`, CPU/memory,
 * Linux PSI, in-memory request/bandwidth ring buffer) and throttled Super User health alerting.
 */

import type { Database } from 'bun:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildAppUrl, getConfig } from '@/config'
import { getDatabase } from '@/database/sqlite'
import { emitNotificationEvent } from '@/modules/notifications/notificationService'
import { type DatabaseSizeStats, getDatabaseSizeStats } from '@/services/logStore'

/** Disk space & inode headroom metrics for a single filesystem mount. */
export interface DiskMountStats {
  label: string
  path: string
  totalBytes: number
  freeBytes: number
  usedPercent: number
  freePercent: number
  inodesFreePercent: number | null
}

/** Parsed Linux Pressure Stall Information (PSI) averages. */
export interface LinuxPsiMetric {
  someAvg10: number
  someAvg60: number
  someAvg300: number
}

/** Aggregated HTTP traffic & bandwidth summary over a rolling window. */
export interface TrafficWindowStats {
  requests: number
  status2xx: number
  status4xx: number
  status5xx: number
  bytesIn: number
  bytesOut: number
}

/** Full system health snapshot displayed on `/admin/health`. */
export interface SystemHealthSnapshot {
  hostname: string
  platform: string
  uptimeSeconds: number
  loadAvg: [number, number, number]
  memory: {
    hostTotalBytes: number
    hostFreeBytes: number
    hostUsedPercent: number
    processRssBytes: number
    processHeapUsedBytes: number
  }
  psi: {
    cpu: LinuxPsiMetric | null
    memory: LinuxPsiMetric | null
    io: LinuxPsiMetric | null
  }
  disks: DiskMountStats[]
  database: DatabaseSizeStats
  traffic15m: TrafficWindowStats
  traffic60m: TrafficWindowStats
  activeWarnings: string[]
}

interface TrafficBucket {
  minuteEpoch: number
  requests: number
  status2xx: number
  status4xx: number
  status5xx: number
  bytesIn: number
  bytesOut: number
}

const RING_SIZE = 60
const trafficRing: Array<TrafficBucket | null> = new Array(RING_SIZE).fill(null)

/**
 * Records a single HTTP request into the in-memory 60-minute rolling ring buffer.
 * Zero allocations on hot path after warmup and zero database writes.
 *
 * @param statusCode - HTTP response status code
 * @param bytesIn - Approximate request Content-Length bytes
 * @param bytesOut - Approximate response Content-Length bytes
 * @param nowMs - Optional epoch milliseconds override (for tests)
 */
export function recordRequestTelemetry(
  statusCode: number,
  bytesIn: number,
  bytesOut: number,
  nowMs: number = Date.now(),
): void {
  const minuteEpoch = Math.floor(nowMs / 60_000)
  const slot = minuteEpoch % RING_SIZE
  let bucket = trafficRing[slot]
  if (!bucket || bucket.minuteEpoch !== minuteEpoch) {
    bucket = {
      minuteEpoch,
      requests: 0,
      status2xx: 0,
      status4xx: 0,
      status5xx: 0,
      bytesIn: 0,
      bytesOut: 0,
    }
    trafficRing[slot] = bucket
  }
  bucket.requests++
  if (statusCode >= 500) {
    bucket.status5xx++
  } else if (statusCode >= 400) {
    bucket.status4xx++
  } else if (statusCode >= 200 && statusCode < 300) {
    bucket.status2xx++
  }
  if (Number.isFinite(bytesIn) && bytesIn > 0) {
    bucket.bytesIn += bytesIn
  }
  if (Number.isFinite(bytesOut) && bytesOut > 0) {
    bucket.bytesOut += bytesOut
  }
}

/**
 * Aggregates request and bandwidth totals over the last `windowMinutes` (up to 60).
 *
 * @param windowMinutes - Lookback window in minutes (1–60)
 * @param nowMs - Optional epoch milliseconds override
 * @returns Aggregated TrafficWindowStats
 */
export function getTrafficWindowStats(
  windowMinutes: number,
  nowMs: number = Date.now(),
): TrafficWindowStats {
  const currentMin = Math.floor(nowMs / 60_000)
  const cutoff = currentMin - Math.max(1, Math.min(RING_SIZE, windowMinutes)) + 1
  const out: TrafficWindowStats = {
    requests: 0,
    status2xx: 0,
    status4xx: 0,
    status5xx: 0,
    bytesIn: 0,
    bytesOut: 0,
  }
  for (const b of trafficRing) {
    if (!b || b.minuteEpoch < cutoff || b.minuteEpoch > currentMin) {
      continue
    }
    out.requests += b.requests
    out.status2xx += b.status2xx
    out.status4xx += b.status4xx
    out.status5xx += b.status5xx
    out.bytesIn += b.bytesIn
    out.bytesOut += b.bytesOut
  }
  return out
}

/**
 * Reads disk block and inode headroom for a directory path via `fs.statfsSync`.
 *
 * @param label - Human-readable mount label (e.g. `'Content Repo'`)
 * @param targetPath - Directory path to inspect
 * @returns DiskMountStats or null if unavailable
 */
export function getDiskUsageForPath(label: string, targetPath: string): DiskMountStats | null {
  try {
    const resolved = fs.existsSync(targetPath) ? targetPath : path.dirname(targetPath)
    if (!fs.existsSync(resolved)) {
      return null
    }
    const stat = fs.statfsSync(resolved)
    const blockSize = Number(stat.bsize || 4096)
    const totalBytes = Number(stat.blocks || 0) * blockSize
    const freeBytes = Number(stat.bavail || stat.bfree || 0) * blockSize
    const freePercent = totalBytes > 0 ? Number(((freeBytes / totalBytes) * 100).toFixed(1)) : 100
    const usedPercent = Number((100 - freePercent).toFixed(1))
    const totalFiles = Number(stat.files || 0)
    const freeFiles = Number(stat.ffree || 0)
    const inodesFreePercent =
      totalFiles > 0 ? Number(((freeFiles / totalFiles) * 100).toFixed(1)) : null
    return {
      label,
      path: resolved,
      totalBytes,
      freeBytes,
      usedPercent,
      freePercent,
      inodesFreePercent,
    }
  } catch {
    return null
  }
}

function readPsiFile(filePath: string): LinuxPsiMetric | null {
  try {
    if (!fs.existsSync(filePath)) {
      return null
    }
    const content = fs.readFileSync(filePath, 'utf-8')
    const someLine = content.split('\n').find((l) => l.startsWith('some '))
    if (!someLine) {
      return null
    }
    const avg10 = Number(someLine.match(/avg10=([\d.]+)/)?.[1] ?? 0)
    const avg60 = Number(someLine.match(/avg60=([\d.]+)/)?.[1] ?? 0)
    const avg300 = Number(someLine.match(/avg300=([\d.]+)/)?.[1] ?? 0)
    return { someAvg10: avg10, someAvg60: avg60, someAvg300: avg300 }
  } catch {
    return null
  }
}

/**
 * Collects a complete system health snapshot (CPU, RAM, Linux PSI, disks, SQLite size,
 * and 15m/60m HTTP request & bandwidth telemetry).
 *
 * @param db - Optional SQLite database
 * @returns SystemHealthSnapshot
 */
export function collectSystemHealth(db: Database = getDatabase()): SystemHealthSnapshot {
  const config = getConfig()
  const hostTotalBytes = os.totalmem()
  const hostFreeBytes = os.freemem()
  const hostUsedPercent =
    hostTotalBytes > 0
      ? Number((((hostTotalBytes - hostFreeBytes) / hostTotalBytes) * 100).toFixed(1))
      : 0
  const mem = process.memoryUsage()
  const load = os.loadavg()

  const psi = {
    cpu: readPsiFile('/proc/pressure/cpu'),
    memory: readPsiFile('/proc/pressure/memory'),
    io: readPsiFile('/proc/pressure/io'),
  }

  const disks: DiskMountStats[] = []
  const seenPaths = new Set<string>()
  const candidates: Array<[string, string]> = [
    ['Content Repo', config.contentDir],
    ['SQLite Data', config.sqliteDbPath === ':memory:' ? process.cwd() : path.dirname(config.sqliteDbPath)],
    ['Root Filesystem', '/'],
  ]
  for (const [label, p] of candidates) {
    const stat = getDiskUsageForPath(label, p)
    if (stat && !seenPaths.has(stat.path)) {
      seenPaths.add(stat.path)
      disks.push(stat)
    }
  }

  const activeWarnings: string[] = []
  for (const d of disks) {
    if (d.freePercent < 15) {
      activeWarnings.push(`Low disk space on ${d.label} (${d.path}): only ${d.freePercent}% free`)
    }
    if (d.inodesFreePercent !== null && d.inodesFreePercent < 15) {
      activeWarnings.push(`Low free inodes on ${d.label} (${d.path}): only ${d.inodesFreePercent}% free`)
    }
  }
  if (psi.memory && psi.memory.someAvg60 > 25) {
    activeWarnings.push(`Sustained Linux memory pressure (PSI some avg60 = ${psi.memory.someAvg60}%)`)
  }

  return {
    hostname: config.computerName,
    platform: `${os.type()} ${os.release()} (${os.arch()})`,
    uptimeSeconds: Math.floor(process.uptime()),
    loadAvg: [
      Number((load[0] || 0).toFixed(2)),
      Number((load[1] || 0).toFixed(2)),
      Number((load[2] || 0).toFixed(2)),
    ],
    memory: {
      hostTotalBytes,
      hostFreeBytes,
      hostUsedPercent,
      processRssBytes: mem.rss,
      processHeapUsedBytes: mem.heapUsed,
    },
    psi,
    disks,
    database: getDatabaseSizeStats(db),
    traffic15m: getTrafficWindowStats(15),
    traffic60m: getTrafficWindowStats(60),
    activeWarnings,
  }
}

const ALERT_THROTTLE_MS = 6 * 60 * 60 * 1000
const lastAlertSentAt = new Map<string, number>()

/**
 * Evaluates system health warnings and emits throttled notifications (at most once per
 * 6 hours per alert key) into `/notifications` for active `Super User` accounts.
 *
 * @param health - SystemHealthSnapshot to inspect
 * @param db - Optional SQLite database
 * @param nowMs - Optional epoch milliseconds override (for tests)
 * @returns Number of newly emitted health alerts
 */
export function evaluateHealthAlerts(
  health: SystemHealthSnapshot,
  db: Database = getDatabase(),
  nowMs: number = Date.now(),
): number {
  if (health.activeWarnings.length === 0) {
    return 0
  }

  const superUserIds = db
    .query<{ user_id: number }, []>(
      `SELECT DISTINCT rg.principal_id AS user_id
       FROM role_grants rg
       JOIN roles r ON r.id = rg.role_id
       JOIN users u ON u.id = rg.principal_id
       WHERE rg.principal_type = 'user' AND r.name = 'Super User' AND u.is_active = 1`,
    )
    .all()
    .map((r) => r.user_id)

  if (superUserIds.length === 0) {
    return 0
  }

  let emitted = 0
  for (const warning of health.activeWarnings) {
    const key = warning.split(':')[0] || warning
    const prev = lastAlertSentAt.get(key) ?? 0
    if (nowMs - prev < ALERT_THROTTLE_MS) {
      continue
    }
    lastAlertSentAt.set(key, nowMs)
    emitNotificationEvent(
      {
        eventType: 'system_alert',
        contentType: 'system',
        contentId: 'health',
        contentTitle: 'Server Health Alert',
        scopePath: '/',
        itemStatus: 'Published',
        itemAuthor: 'system',
        refId: `health_${Math.floor(nowMs / 1000)}`,
        actorUserId: null,
        actorUsername: 'system',
        excerpt: warning,
        targetUrl: buildAppUrl('/admin/health'),
        requireAckUserIds: superUserIds,
      },
      db,
    )
    emitted++
  }

  return emitted
}

/**
 * Resets in-memory alert throttle timestamps (primarily for unit tests).
 */
export function resetHealthAlertThrottle(): void {
  lastAlertSentAt.clear()
}
