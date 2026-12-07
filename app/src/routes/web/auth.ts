/**
 * @file Authentication routes: `/login` (GET/POST with rate limiting) and `/logout` (POST).
 */

import { Elysia } from 'elysia'
import { recordAuditEvent } from '@/auth/auditService'
import {
  buildOidcAuthorizationUrl,
  exchangeOidcCode,
  fetchOidcDiscovery,
  generatePkcePair,
  resolvePreProvisionedOidcUser,
} from '@/auth/oidcService'
import { createSession, deleteSession, verifyUserCredentials } from '@/auth/rbacService'
import { buildAppUrl, getConfig } from '@/config'
import { SESSION_COOKIE_NAME } from '@/guards/auth'
import { readCookieValue, safeCompare } from '@/guards/csrf'
import { createLogger, relativePath } from '@/logger'

const log = createLogger(relativePath(import.meta.url))
type RenderFn = (view: string, data?: Record<string, unknown>) => string
const OIDC_STATE_COOKIE = 'rs_oidc_state'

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
 * Resolves the effective OIDC callback URL (explicit `OIDC_REDIRECT_URI` or derived from request origin).
 */
function resolveOidcRedirectUri(request: Request): string {
  const config = getConfig()
  if (config.oidcRedirectUri) {
    return config.oidcRedirectUri
  }
  const origin = new URL(request.url).origin
  return `${origin}${buildAppUrl('/auth/oidc/callback')}`
}

/**
 * Elysia router for `/login`, `/login/local`, `/auth/oidc/*`, and `/logout`.
 */
export const webAuthRoutes = new Elysia()
  .get('/login', (ctx) => {
    const config = getConfig()
    const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
    const nextUrl = sanitizeNextUrl(typeof ctx.query.next === 'string' ? ctx.query.next : undefined)
    ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
    return renderPug('login.pug', {
      title: 'Sign In',
      nextUrl,
      error: '',
      identifier: '',
      oidcEnabled: config.oidcEnabled,
      oidcProviderName: config.oidcProviderName,
      showLocalExpanded: !config.oidcEnabled,
    })
  })
  .get('/login/local', (ctx) => {
    const config = getConfig()
    const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
    const nextUrl = sanitizeNextUrl(typeof ctx.query.next === 'string' ? ctx.query.next : undefined)
    ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
    return renderPug('login.pug', {
      title: 'Break-Glass Local Sign In',
      nextUrl,
      error: '',
      identifier: '',
      oidcEnabled: config.oidcEnabled,
      oidcProviderName: config.oidcProviderName,
      showLocalExpanded: true,
    })
  })
  .get('/auth/oidc/login', async (ctx) => {
    const config = getConfig()
    if (!config.oidcEnabled) {
      ctx.set.status = 404
      return 'OIDC SSO is not configured.'
    }
    const nextUrl = sanitizeNextUrl(typeof ctx.query.next === 'string' ? ctx.query.next : undefined)
    const discovery = await fetchOidcDiscovery(config.oidcIssuerUrl)
    const { state, codeVerifier, codeChallenge } = generatePkcePair()
    const redirectUri = resolveOidcRedirectUri(ctx.request)

    const authUrl = buildOidcAuthorizationUrl({
      discovery,
      clientId: config.oidcClientId,
      redirectUri,
      scopes: config.oidcScopes,
      state,
      codeChallenge,
    })

    const statePayload = encodeURIComponent(JSON.stringify({ state, codeVerifier, nextUrl }))
    const headers = new Headers({ Location: authUrl })
    headers.append('Set-Cookie', buildCookieHeader(OIDC_STATE_COOKIE, statePayload, 600))
    return new Response(null, { status: 302, headers })
  })
  .get('/auth/oidc/callback', async (ctx) => {
    const config = getConfig()
    const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
    const clientIp = getClientIp(ctx.request)
    if (!config.oidcEnabled) {
      ctx.set.status = 404
      return 'OIDC SSO is not configured.'
    }

    const code = typeof ctx.query.code === 'string' ? ctx.query.code : ''
    const returnedState = typeof ctx.query.state === 'string' ? ctx.query.state : ''
    const rawCookie = readCookieValue(ctx.request.headers.get('cookie'), OIDC_STATE_COOKIE)

    let parsedState: { state?: string; codeVerifier?: string; nextUrl?: string } | null = null
    try {
      if (rawCookie) {
        parsedState = JSON.parse(rawCookie) as { state?: string; codeVerifier?: string; nextUrl?: string }
      }
    } catch {
      parsedState = null
    }

    if (
      !code ||
      !returnedState ||
      !parsedState?.state ||
      !parsedState.codeVerifier ||
      !safeCompare(returnedState, parsedState.state)
    ) {
      recordAuditEvent({
        eventType: 'oidc_login_failed',
        target: 'state_mismatch',
        ipAddress: clientIp,
      })
      ctx.set.status = 400
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('login.pug', {
        title: 'Sign In',
        nextUrl: buildAppUrl('/'),
        identifier: '',
        error: 'Invalid or expired SSO state. Please try signing in again.',
        oidcEnabled: config.oidcEnabled,
        oidcProviderName: config.oidcProviderName,
        showLocalExpanded: false,
      })
    }

    const discovery = await fetchOidcDiscovery(config.oidcIssuerUrl)
    const redirectUri = resolveOidcRedirectUri(ctx.request)
    const identity = await exchangeOidcCode({
      discovery,
      code,
      codeVerifier: parsedState.codeVerifier,
      clientId: config.oidcClientId,
      clientSecret: config.oidcClientSecret || undefined,
      redirectUri,
    })

    const user = resolvePreProvisionedOidcUser(identity)
    if (!user) {
      recordAuditEvent({
        eventType: 'oidc_login_denied',
        target: identity.email || identity.subject,
        ipAddress: clientIp,
        details: { issuer: identity.issuer },
      })
      log.WARN(`OIDC login denied for unprovisioned identity "${identity.email || identity.subject}"`)
      ctx.set.status = 403
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('login.pug', {
        title: 'Access Not Provisioned',
        nextUrl: buildAppUrl('/'),
        identifier: '',
        error: 'Your account is not provisioned for recipeNeo. Please contact an administrator.',
        oidcEnabled: config.oidcEnabled,
        oidcProviderName: config.oidcProviderName,
        showLocalExpanded: false,
      })
    }

    const prevToken = readCookieValue(ctx.request.headers.get('cookie'), SESSION_COOKIE_NAME)
    if (prevToken) {
      deleteSession(prevToken)
    }

    const rawToken = createSession(user.id)
    const nextUrl = sanitizeNextUrl(parsedState.nextUrl)
    const flashPayload = encodeURIComponent(
      JSON.stringify({ type: 'success', text: `Signed in as ${user.display_name || user.username}.` }),
    )

    recordAuditEvent({
      actorUserId: user.id,
      actorUsername: user.username,
      eventType: 'oidc_login_success',
      target: identity.issuer,
      ipAddress: clientIp,
    })
    log.INFO(`User "${user.username}" signed in via OIDC (${config.oidcProviderName})`)

    const headers = new Headers({ Location: nextUrl })
    headers.append('Set-Cookie', buildCookieHeader(SESSION_COOKIE_NAME, rawToken, 14 * 86400))
    headers.append('Set-Cookie', buildCookieHeader('rs_flash', flashPayload, 60))
    headers.append('Set-Cookie', buildCookieHeader(OIDC_STATE_COOKIE, '', 0))
    return new Response(null, { status: 302, headers })
  })
  .post('/login', async (ctx) => {
    const config = getConfig()
    const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
    const body = (ctx.body ?? {}) as Record<string, unknown>
    const identifier = String(body.identifier ?? '').trim()
    const password = String(body.password ?? '')
    const nextUrl = sanitizeNextUrl(typeof body.next === 'string' ? body.next : undefined)
    const clientIp = getClientIp(ctx.request)
    const pairKey = `pair:${clientIp}:${identifier.toLowerCase() || 'anonymous'}`
    const ipKey = `ip:${clientIp}`

    if (isKeyLimited(pairKey, MAX_PAIR_ATTEMPTS) || isKeyLimited(ipKey, MAX_IP_ATTEMPTS)) {
      recordAuditEvent({
        actorUsername: identifier,
        eventType: 'login_rate_limited',
        ipAddress: clientIp,
      })
      ctx.set.status = 429
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('login.pug', {
        title: 'Sign In',
        nextUrl,
        identifier,
        error: 'Too many failed login attempts. Please try again in a few minutes.',
        oidcEnabled: config.oidcEnabled,
        oidcProviderName: config.oidcProviderName,
        showLocalExpanded: true,
      })
    }

    const user = await verifyUserCredentials(identifier, password)
    if (!user) {
      recordKeyFailure(pairKey)
      recordKeyFailure(ipKey)
      recordAuditEvent({
        actorUsername: identifier,
        eventType: 'login_failed',
        ipAddress: clientIp,
      })
      log.WARN(`Failed login attempt for "${identifier || 'unknown'}" from ${clientIp}`)
      ctx.set.status = 401
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('login.pug', {
        title: 'Sign In',
        nextUrl,
        identifier,
        error: 'Invalid username/email or password.',
        oidcEnabled: config.oidcEnabled,
        oidcProviderName: config.oidcProviderName,
        showLocalExpanded: true,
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

    recordAuditEvent({
      actorUserId: user.id,
      actorUsername: user.username,
      eventType: 'login_success',
      target: 'local_password',
      ipAddress: clientIp,
    })
    log.INFO(`User "${user.username}" signed in`)
    const headers = new Headers({ Location: nextUrl })
    headers.append('Set-Cookie', sessionCookie)
    headers.append('Set-Cookie', flashCookie)
    return new Response(null, { status: 302, headers })
  })
  .post('/logout', (ctx) => {
    const rawToken = readCookieValue(ctx.request.headers.get('cookie'), SESSION_COOKIE_NAME)
    const user = (ctx as unknown as { user?: { id?: number; username?: string } | null }).user
    if (rawToken) {
      deleteSession(rawToken)
    }
    recordAuditEvent({
      actorUserId: user?.id ?? null,
      actorUsername: user?.username || '',
      eventType: 'logout',
      ipAddress: getClientIp(ctx.request),
    })
    const clearCookie = buildCookieHeader(SESSION_COOKIE_NAME, '', 0)

    const headers = new Headers({ Location: buildAppUrl('/login') })
    headers.append('Set-Cookie', clearCookie)
    return new Response(null, { status: 302, headers })
  })
