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

// Simple in-memory failed-login rate limiter (max 10 failures per 5 minutes per identifier)
const failedAttempts = new Map<string, { count: number; resetAt: number }>()
const MAX_ATTEMPTS = 10
const WINDOW_MS = 5 * 60_000

function isRateLimited(key: string): boolean {
  const entry = failedAttempts.get(key)
  if (!entry) {
    return false
  }
  if (Date.now() > entry.resetAt) {
    failedAttempts.delete(key)
    return false
  }
  return entry.count >= MAX_ATTEMPTS
}

function recordFailure(key: string): void {
  const now = Date.now()
  const entry = failedAttempts.get(key)
  if (!entry || now > entry.resetAt) {
    failedAttempts.set(key, { count: 1, resetAt: now + WINDOW_MS })
  } else {
    entry.count++
  }
}

/**
 * Validates that a `?next=` redirect URL stays strictly on the same origin (prevents open redirect).
 */
function sanitizeNextUrl(rawNext: string | undefined): string {
  const fallback = buildAppUrl('/')
  if (!rawNext || !rawNext.startsWith('/') || rawNext.startsWith('//')) {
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
    const rateKey = identifier.toLowerCase() || 'anonymous'

    if (isRateLimited(rateKey)) {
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
      recordFailure(rateKey)
      log.WARN(`Failed login attempt for "${identifier || 'unknown'}"`)
      ctx.set.status = 401
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('login.pug', {
        title: 'Sign In',
        nextUrl,
        identifier,
        error: 'Invalid username/email or password.',
      })
    }

    failedAttempts.delete(rateKey)
    const rawToken = createSession(user.id)
    const config = getConfig()

    const sessionCookie = [
      `${SESSION_COOKIE_NAME}=${rawToken}`,
      `Path=${config.prefix || '/'}`,
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${14 * 86400}`,
      ...(config.appEnv === 'production' ? ['Secure'] : []),
    ].join('; ')

    const flashPayload = encodeURIComponent(
      JSON.stringify({ type: 'success', text: `Signed in as ${user.display_name || user.username}.` }),
    )
    const flashCookie = [
      `rs_flash=${flashPayload}`,
      `Path=${config.prefix || '/'}`,
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=60',
    ].join('; ')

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
    const config = getConfig()
    const clearCookie = [
      `${SESSION_COOKIE_NAME}=`,
      `Path=${config.prefix || '/'}`,
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=0',
    ].join('; ')

    const headers = new Headers({ Location: buildAppUrl('/login') })
    headers.append('Set-Cookie', clearCookie)
    return new Response(null, { status: 302, headers })
  })
