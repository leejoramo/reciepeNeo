/**
 * @file Session/Guest-bound CSRF protection with HMAC-SHA256 and timing-safe comparison.
 * Machine-to-machine requests carrying a valid `x-api-key` header bypass CSRF.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { AnyElysia } from 'elysia'
import { getConfig } from '@/config'
import { createLogger, relativePath } from '@/logger'
import type { AuthUser } from './auth'

const log = createLogger(relativePath(import.meta.url))

/**
 * Performs a constant-time string comparison to prevent timing attacks.
 *
 * @param a - First string
 * @param b - Second string
 * @returns True if strings match identically
 */
export function safeCompare(a: string, b: string): boolean {
  if (!a || !b) {
    return false
  }
  const bufA = Buffer.from(a, 'utf-8')
  const bufB = Buffer.from(b, 'utf-8')
  if (bufA.length !== bufB.length) {
    return false
  }
  return timingSafeEqual(bufA, bufB)
}

/**
 * Validates an optional `x-api-key` or `Authorization: Bearer <key>` header against `API_KEYS`.
 *
 * @param headers - Request headers map
 * @returns True if a configured API key matches
 */
export function hasValidApiKey(headers: Record<string, string | undefined>): boolean {
  const keys = getConfig().apiKeys
  if (keys.length === 0) {
    return false
  }
  const rawHeader = headers['x-api-key'] || headers.authorization || ''
  const candidate = rawHeader.startsWith('Bearer ') ? rawHeader.slice(7).trim() : rawHeader.trim()
  if (!candidate) {
    return false
  }
  return keys.some((valid) => safeCompare(candidate, valid))
}

/**
 * Derives a deterministic 64-character hex CSRF token from a session or guest cookie token.
 *
 * @param tokenSeed - Session token or guestCsrfToken cookie value
 * @returns HMAC-SHA256 hex digest
 */
export function generateCsrfToken(tokenSeed: string): string {
  if (!tokenSeed) {
    return ''
  }
  const secret = getConfig().sessionSecret
  return createHmac('sha256', secret).update(tokenSeed).digest('hex')
}

/**
 * Generates a fresh cryptographically random guest CSRF cookie seed.
 *
 * @returns 32-byte hex string
 */
export function createGuestTokenSeed(): string {
  return randomBytes(32).toString('hex')
}

/**
 * Extracts a named cookie value from a raw Cookie header string.
 *
 * @param cookieHeader - Raw `Cookie` HTTP header
 * @param name - Cookie name
 * @returns Decoded cookie value or empty string
 */
export function readCookieValue(cookieHeader: string | null | undefined, name: string): string {
  if (!cookieHeader) {
    return ''
  }
  const parts = cookieHeader.split(';')
  for (const part of parts) {
    const [k, ...rest] = part.trim().split('=')
    if (k === name) {
      return decodeURIComponent(rest.join('='))
    }
  }
  return ''
}

/**
 * Elysia plugin that ensures every browser visitor has a `guestCsrfToken` cookie
 * and enforces CSRF validation on all state-changing HTTP methods (`POST`, `PUT`, `DELETE`, `PATCH`).
 *
 * @param app - Elysia instance
 * @returns Elysia instance with CSRF guard applied
 */
export const csrfGuard = <T extends AnyElysia>(app: T) =>
  app
    .derive({ as: 'global' }, (ctx) => {
      const { request, cookie } = ctx
      const user = (ctx as { user?: AuthUser | null }).user
      const existing =
        typeof cookie.guestCsrfToken?.value === 'string'
          ? cookie.guestCsrfToken.value
          : readCookieValue(request.headers.get('cookie'), 'guestCsrfToken')

      let guestSeed = existing
      if (!guestSeed) {
        guestSeed = createGuestTokenSeed()
        const config = getConfig()
        cookie.guestCsrfToken.set({
          value: guestSeed,
          httpOnly: true,
          sameSite: 'lax',
          secure: config.appEnv === 'production',
          path: config.prefix || '/',
        })
      }

      const tokenSeed = user?.sessionToken || guestSeed
      return {
        csrfToken: generateCsrfToken(tokenSeed),
      }
    })
    .onBeforeHandle({ as: 'global' }, (ctx) => {
      const { request, body, query, headers, cookie, set } = ctx
      const user = (ctx as { user?: AuthUser | null }).user

      if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
        return
      }

      if (hasValidApiKey(headers as Record<string, string | undefined>)) {
        return
      }

      const guestSeed =
        typeof cookie.guestCsrfToken?.value === 'string'
          ? cookie.guestCsrfToken.value
          : readCookieValue(request.headers.get('cookie'), 'guestCsrfToken')

      const validTokens = [
        user?.sessionToken ? generateCsrfToken(user.sessionToken) : '',
        guestSeed ? generateCsrfToken(guestSeed) : '',
      ].filter(Boolean)

      const bodyObj = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
      const submittedToken =
        (typeof bodyObj._csrf === 'string' ? bodyObj._csrf : '') ||
        (typeof (query as Record<string, unknown>)?._csrf === 'string'
          ? String((query as Record<string, unknown>)._csrf)
          : '') ||
        (headers['x-csrf-token'] ?? '')

      const isValid =
        Boolean(submittedToken) &&
        validTokens.some((expected) => safeCompare(submittedToken, expected))

      if (!isValid) {
        const pathname = new URL(request.url).pathname
        log.WARN(`CSRF validation failed for ${request.method} ${pathname}`)
        set.status = 403
        const acceptsJson =
          (request.headers.get('accept') || '').includes('application/json') ||
          pathname.includes('/api/')
        if (acceptsJson) {
          return { error: 'Invalid or missing CSRF token' }
        }
        return 'Forbidden: Invalid or missing CSRF token'
      }
    })
