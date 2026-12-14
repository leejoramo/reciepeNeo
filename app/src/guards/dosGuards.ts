/**
 * @file Application-layer Denial-of-Service (DoS) guards: trusted-proxy IP resolution,
 * sliding-window per-IP rate limiting, and in-flight concurrency caps for heavy routes.
 */

/** Result of a sliding-window rate-limit check. */
export interface RateLimitResult {
  allowed: boolean
  remaining: number
  retryAfterSeconds: number
}

/**
 * Resolves the client IP address safely. Only trusts `X-Forwarded-For` / `X-Real-IP`
 * when `TRUST_PROXY` is not explicitly `'false'` (Caddy sits on localhost in production),
 * taking the first valid client hop and sanitizing header length.
 *
 * @param request - Incoming HTTP Request
 * @returns Normalized client IP string
 */
export function resolveClientIp(request: Request): string {
  const trustProxy = (process.env.TRUST_PROXY || 'true').trim().toLowerCase() !== 'false'
  if (trustProxy) {
    const xff = request.headers.get('x-forwarded-for')
    if (xff) {
      const first = xff.split(',')[0]?.trim().slice(0, 64)
      if (first) {
        return first
      }
    }
    const realIp = request.headers.get('x-real-ip')?.trim().slice(0, 64)
    if (realIp) {
      return realIp
    }
  }
  return '127.0.0.1'
}

/**
 * Lightweight in-memory sliding-window rate limiter keyed by `<bucket>:<ip>`.
 */
export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>()

  /**
   * Checks and records a hit for `key` within `windowMs`.
   *
   * @param key - Composite rate-limit key (e.g. `export:1.2.3.4`)
   * @param maxRequests - Maximum allowed requests in `windowMs`
   * @param windowMs - Sliding window duration in milliseconds
   * @param nowMs - Optional epoch milliseconds override (for tests)
   * @returns RateLimitResult indicating whether the request is permitted
   */
  check(
    key: string,
    maxRequests: number,
    windowMs: number,
    nowMs: number = Date.now(),
  ): RateLimitResult {
    const cutoff = nowMs - windowMs
    const existing = this.hits.get(key)
    const fresh = existing ? existing.filter((ts) => ts > cutoff) : []

    if (fresh.length >= maxRequests) {
      this.hits.set(key, fresh)
      const oldest = fresh[0] ?? nowMs
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000))
      return { allowed: false, remaining: 0, retryAfterSeconds }
    }

    fresh.push(nowMs)
    this.hits.set(key, fresh)

    // Opportunistically bound map size to prevent memory growth under IP-spray attacks
    if (this.hits.size > 5000) {
      for (const [k, list] of this.hits.entries()) {
        if (list.length === 0 || list[list.length - 1] <= cutoff) {
          this.hits.delete(k)
        }
      }
    }

    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - fresh.length),
      retryAfterSeconds: 0,
    }
  }

  /**
   * Clears all recorded rate-limit buckets (primarily for tests).
   */
  clear(): void {
    this.hits.clear()
  }
}

/** Shared application-wide sliding-window rate limiter instance. */
export const appRateLimiter = new SlidingWindowRateLimiter()

/**
 * Creates an Elysia `beforeHandle` rate-limit guard for a route bucket.
 *
 * @param bucket - Logical bucket name (e.g. `'export-all'`, `'feeds'`, `'search'`)
 * @param maxRequests - Maximum requests per IP within `windowMs`
 * @param windowMs - Sliding window duration in milliseconds
 * @returns Elysia `beforeHandle` hook returning `429` when exceeded
 */
export function createRateLimitGuard(bucket: string, maxRequests: number, windowMs: number) {
  return ({ request, set }: { request: Request; set: { status?: number | string; headers: Record<string, string | number> } }) => {
    if (process.env.APP_ENV === 'testing') {
      return
    }
    const ip = resolveClientIp(request)
    const res = appRateLimiter.check(`${bucket}:${ip}`, maxRequests, windowMs)
    if (!res.allowed) {
      set.status = 429
      set.headers['Retry-After'] = String(res.retryAfterSeconds)
      return `Too Many Requests — please retry in ${res.retryAfterSeconds}s.`
    }
  }
}

const activeConcurrency = new Map<string, number>()

/**
 * Guards a CPU/memory-intensive async operation with a strict in-flight concurrency cap.
 * Returns `{ acquired: false }` immediately if the cap is reached so callers can respond `503`.
 *
 * @param key - Operation key (e.g. `'export-all'`, `'inventory-rescan'`)
 * @param maxConcurrent - Maximum simultaneous executions allowed
 * @param fn - Async work function to execute
 * @returns Result wrapper indicating whether the slot was acquired
 */
export async function withConcurrencyCap<T>(
  key: string,
  maxConcurrent: number,
  fn: () => Promise<T>,
): Promise<{ acquired: true; value: T } | { acquired: false }> {
  const current = activeConcurrency.get(key) ?? 0
  if (current >= maxConcurrent) {
    return { acquired: false }
  }
  activeConcurrency.set(key, current + 1)
  try {
    const value = await fn()
    return { acquired: true, value }
  } finally {
    const next = (activeConcurrency.get(key) ?? 1) - 1
    if (next <= 0) {
      activeConcurrency.delete(key)
    } else {
      activeConcurrency.set(key, next)
    }
  }
}
