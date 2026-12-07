/**
 * @file Authentication routes: `/login` (GET/POST with rate limiting) and `/logout` (POST).
 */

import { Elysia } from 'elysia'
import { createSession, deleteSession, verifyUserCredentials } from '@/auth/rbacService'
import { buildAppUrl, getConfig } from '@/config'
import { SESSION_COOKIE_NAME } from '@/guards/auth'
import { readCookieValue } from '@/guards/csrf'
import { createLogger, relativePath } from '@/logger'

const log = createLogger(relativePath(import.meta.url))
type RenderFn = (view: string, data?: Record<string, unknown>) => string

// Bounded in-memory failed-login rate limiter keyed on both (IP, identifier) and per-IP
const failedAttempts = new Map<string, { count: number; resetAt: number }>()
const MAX_PAIR_ATTEMPTS = 10
const MAX_IP_ATTEMPTS = 25
const WINDOW_MS = 5 * 60_000
const MAX_TRACKED_KEYS = 500

function pruneExpiredAttempts(now: number): void {
  if (failedAttempts.size <= MAX_TRACKED_KEYS) {
    return
  }
  for (const [k, entry] of failedAttempts.entries()) {
    if (now > entry.resetAt) {
      failedAttempts.delete(k)
    }
  }
}

function getClientIp(request: Request): string {
  const realIp = request.headers.get('x-real-ip')?.trim()
  if (realIp) {
    return realIp
  }
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  if (forwarded) {
    return forwarded
  }
  return 'local'
}

function isKeyLimited(key: string, maxAttempts: number): boolean {
  const entry = failedAttempts.get(key)
  if (!entry) {
    return false
  }
  if (Date.now() > entry.resetAt) {
    failedAttempts.delete(key)
    return false
  }
  return entry.count >= maxAttempts
}

function recordKeyFailure(key: string): void {
  const now = Date.now()
  pruneExpiredAttempts(now)
  const entry = failedAttempts.get(key)
  if (!entry || now > entry.resetAt) {
    failedAttempts.set(key, { count: 1, resetAt: now + WINDOW_MS })
  } else {
    entry.count++
  }
}

/**
 * Builds a standardized HTTP-only `Set-Cookie` header string with `Secure` in production.
 */
function buildCookieHeader(name: string, value: string, maxAgeSeconds: number): string {
  const config = getConfig()
  const parts = [
    `${name}=${value}`,
    `Path=${config.prefix || '/'}`,
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ]
  if (config.appEnv === 'production') {
    parts.push('Secure')
  }
  return parts.join('; ')
}

/**
 * Validates that a `?next=` redirect URL stays strictly on the same origin (prevents open redirect).
 *
 * @param rawNext - Untrusted `next` query or body value
 * @returns Safe same-origin relative path
 */
export function sanitizeNextUrl(rawNext: string | undefined): string {
  const fallback = buildAppUrl('/')
  if (
    !rawNext ||
    !rawNext.startsWith('/') ||
    rawNext.startsWith('//') ||
    rawNext.includes('\\') ||
    /[\r\n\0]/.test(rawNext)
  ) {
    return fallback
  }
  return rawNext
}

/**
 * Elysia router for `/login` and `/logout`.
 */
export const webAuthRoutes = new Elysia()
  .get('/login', (ctx) => {
    const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
    const nextUrl = sanitizeNextUrl(typeof ctx.query.next === 'string' ? ctx.query.next : undefined)
    ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
    return renderPug('login.pug', {
      title: 'Sign In',
      nextUrl,
      error: '',
      identifier: '',
    })
  })
  .post('/login', async (ctx) => {
    const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
    const body = (ctx.body ?? {}) as Record<string, unknown>
    const identifier = String(body.identifier ?? '').trim()
    const password = String(body.password ?? '')
    const nextUrl = sanitizeNextUrl(typeof body.next === 'string' ? body.next : undefined)
    const clientIp = getClientIp(ctx.request)
    const pairKey = `pair:${clientIp}:${identifier.toLowerCase() || 'anonymous'}`
    const ipKey = `ip:${clientIp}`

    if (isKeyLimited(pairKey, MAX_PAIR_ATTEMPTS) || isKeyLimited(ipKey, MAX_IP_ATTEMPTS)) {
      ctx.set.status = 429
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('login.pug', {
        title: 'Sign In',
        nextUrl,
        identifier,
        error: 'Too many failed login attempts. Please try again in a few minutes.',
      })
    }

    const user = await verifyUserCredentials(identifier, password)
    if (!user) {
      recordKeyFailure(pairKey)
      recordKeyFailure(ipKey)
      log.WARN(`Failed login attempt for "${identifier || 'unknown'}" from ${clientIp}`)
      ctx.set.status = 401
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('login.pug', {
        title: 'Sign In',
        nextUrl,
        identifier,
        error: 'Invalid username/email or password.',
      })
    }

    failedAttempts.delete(pairKey)
    // Rotate any pre-existing session token before issuing a fresh session
    const prevToken = readCookieValue(ctx.request.headers.get('cookie'), SESSION_COOKIE_NAME)
    if (prevToken) {
      deleteSession(prevToken)
    }

    const rawToken = createSession(user.id)
    const sessionCookie = buildCookieHeader(SESSION_COOKIE_NAME, rawToken, 14 * 86400)
    const flashPayload = encodeURIComponent(
      JSON.stringify({ type: 'success', text: `Signed in as ${user.display_name || user.username}.` }),
    )
    const flashCookie = buildCookieHeader('rs_flash', flashPayload, 60)

    log.INFO(`User "${user.username}" signed in`)
    const headers = new Headers({ Location: nextUrl })
    headers.append('Set-Cookie', sessionCookie)
    headers.append('Set-Cookie', flashCookie)
    return new Response(null, { status: 302, headers })
  })
  .post('/logout', ({ request }) => {
    const rawToken = readCookieValue(request.headers.get('cookie'), SESSION_COOKIE_NAME)
    if (rawToken) {
      deleteSession(rawToken)
    }
    const clearCookie = buildCookieHeader(SESSION_COOKIE_NAME, '', 0)

    const headers = new Headers({ Location: buildAppUrl('/login') })
    headers.append('Set-Cookie', clearCookie)
    return new Response(null, { status: 302, headers })
  })
