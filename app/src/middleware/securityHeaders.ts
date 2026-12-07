/**
 * @file HTTP security headers, per-request CSP nonce policy, and global error handler.
 */

import { getConfig } from '@/config'
import { createLogger, relativePath } from '@/logger'
import { generateCspNonce, renderPug } from '@/rendering/pugEngine'

const log = createLogger(relativePath(import.meta.url))

/**
 * Applies defense-in-depth HTTP security headers and request logging after each response.
 *
 * @param ctx - Elysia onAfterHandle context
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function applySecurityHeaders(ctx: any): void {
  const { request, set, nonce } = ctx
  const config = getConfig()

  set.headers['X-Content-Type-Options'] = 'nosniff'
  set.headers['X-Frame-Options'] = 'DENY'
  set.headers['Referrer-Policy'] = 'strict-origin-when-cross-origin'
  set.headers['Permissions-Policy'] = 'geolocation=(), microphone=(), camera=(), payment=(), usb=()'

  const nonceDirective = nonce ? `'nonce-${nonce}'` : ''
  const scriptSrc = nonceDirective ? `'self' ${nonceDirective}` : "'self'"
  set.headers['Content-Security-Policy'] =
    `default-src 'self'; script-src ${scriptSrc}; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self';`

  const pathname = new URL(request.url).pathname
  if (!pathname.endsWith('/heartbeat')) {
    log.INFO(`${request.method} ${pathname} - ${set.status ?? 200}`)
  }

  // Keep config reference active for environment-specific future policies
  if (config.appEnv === 'production') {
    set.headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains'
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Global Elysia error handler rendering either clean semantic HTML or JSON errors.
 * Masks raw internal exception messages on `500` errors in production.
 *
 * @param ctx - Elysia onError context
 * @returns HTML or JSON error response
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function handleServerErrors(ctx: any): unknown {
  const { code, error, request, set } = ctx
  const nonce = ctx.nonce || generateCspNonce()
  const errObj = error instanceof Error ? error : new Error(String(error))
  const pathname = new URL(request.url).pathname
  const accept = request.headers.get('accept') || ''
  const wantsJson = accept.includes('application/json') || pathname.includes('/api/')

  let statusCode = 500
  let title = 'Server Error'
  const rawMessage = errObj.message || 'An unexpected error occurred.'
  let message = rawMessage

  if (code === 'NOT_FOUND') {
    statusCode = 404
    title = 'Page Not Found'
    message = 'The requested page or recipe could not be found.'
  } else if (code === 'VALIDATION') {
    statusCode = 400
    title = 'Validation Error'
  }

  set.status = statusCode
  if (statusCode >= 500) {
    log.ERROR(`${request.method} ${pathname} (${statusCode}): ${rawMessage}`, errObj)
    if (getConfig().appEnv === 'production') {
      message = 'An internal server error occurred.'
    }
  }

  if (wantsJson) {
    return { error: message, status: statusCode }
  }

  set.headers['Content-Type'] = 'text/html; charset=utf-8'
  try {
    return renderPug('error.pug', {
      nonce,
      title,
      statusCode,
      message,
    })
  } catch {
    return `<!doctype html><html lang="en"><body><main><h1>${statusCode} — ${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></main></body></html>`
  }
}
