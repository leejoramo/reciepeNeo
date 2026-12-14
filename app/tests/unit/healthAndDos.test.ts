import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { createUser, grantRole } from '@/auth/rbacService'
import { runMigrations } from '@/database/migrations'
import { closeDatabase, getDatabase } from '@/database/sqlite'
import {
  resolveClientIp,
  SlidingWindowRateLimiter,
  withConcurrencyCap,
} from '@/guards/dosGuards'
import {
  collectSystemHealth,
  evaluateHealthAlerts,
  getTrafficWindowStats,
  recordRequestTelemetry,
  resetHealthAlertThrottle,
} from '@/services/healthMonitor'

describe('Health Monitoring, Throttled Alerting & DoS Guards', () => {
  beforeAll(() => {
    closeDatabase()
    process.env.SQLITE_DB_PATH = ':memory:'
    runMigrations()
  })

  afterAll(() => {
    closeDatabase()
    delete process.env.SQLITE_DB_PATH
  })

  it('enforces sliding-window per-IP rate limiting and trusted-proxy IP resolution', () => {
    const limiter = new SlidingWindowRateLimiter()
    const t0 = 1_700_000_000_000
    expect(limiter.check('export:1.2.3.4', 2, 60_000, t0).allowed).toBe(true)
    expect(limiter.check('export:1.2.3.4', 2, 60_000, t0 + 1000).allowed).toBe(true)
    const blocked = limiter.check('export:1.2.3.4', 2, 60_000, t0 + 2000)
    expect(blocked.allowed).toBe(false)
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0)
    // After window slides past t0, request succeeds again
    expect(limiter.check('export:1.2.3.4', 2, 60_000, t0 + 61_000).allowed).toBe(true)

    const req = new Request('http://localhost/heartbeat', {
      headers: { 'x-forwarded-for': '203.0.113.5, 10.0.0.1' },
    })
    expect(resolveClientIp(req)).toBe('203.0.113.5')
  })

  it('enforces in-flight concurrency caps for heavy operations', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const first = withConcurrencyCap('test-heavy', 1, async () => {
      await gate
      return 'done'
    })
    const second = await withConcurrencyCap('test-heavy', 1, async () => 'blocked')
    expect(second.acquired).toBe(false)
    release()
    const firstRes = await first
    expect(firstRes.acquired).toBe(true)
    if (firstRes.acquired) {
      expect(firstRes.value).toBe('done')
    }
  })

  it('tracks rolling HTTP telemetry and throttles Super User health alerts', async () => {
    const now = Date.now()
    recordRequestTelemetry(200, 128, 4096, now)
    recordRequestTelemetry(500, 64, 512, now)
    const win = getTrafficWindowStats(15, now)
    expect(win.requests).toBeGreaterThanOrEqual(2)
    expect(win.bytesOut).toBeGreaterThanOrEqual(4608)

    const db = getDatabase()
    const admin = await createUser(
      { username: 'sysadmin', email: 'sysadmin@example.com', password: 'Password123!' },
      db,
    )
    grantRole('user', admin.id, 'Super User', '/', db)

    const health = collectSystemHealth(db)
    expect(health.disks.length).toBeGreaterThan(0)
    expect(health.memory.hostTotalBytes).toBeGreaterThan(0)

    resetHealthAlertThrottle()
    const syntheticHealth = {
      ...health,
      activeWarnings: ['Low disk space on Content Repo (/content): only 8.2% free'],
    }
    expect(evaluateHealthAlerts(syntheticHealth, db, now)).toBe(1)
    // Second check within 6 hours is throttled
    expect(evaluateHealthAlerts(syntheticHealth, db, now + 60_000)).toBe(0)
    // After 6+ hours, alert may fire again
    expect(evaluateHealthAlerts(syntheticHealth, db, now + 7 * 60 * 60 * 1000)).toBe(1)
  })
})
