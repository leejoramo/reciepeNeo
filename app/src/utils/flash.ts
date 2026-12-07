/**
 * @file Lightweight one-shot cookie-based flash notification helper.
 * Used to surface accessible `aria-live="polite"` feedback banners after POST-Redirect-GET actions.
 */

import { getConfig } from '@/config'
import { readCookieValue } from '@/guards/csrf'

/** One-shot flash notification message persisted in an HTTP-only cookie across a redirect. */
export interface FlashMessage {
  type: 'success' | 'info' | 'warning' | 'error'
  text: string
}

const FLASH_COOKIE_NAME = 'rs_flash'

/**
 * Builds a `302` redirect `Response` that carries a one-shot `rs_flash` HTTP-only cookie.
 *
 * @param location - Redirect target URL
 * @param text - Human-readable status message
 * @param type - Banner style (`success` | `info` | `warning` | `error`)
 * @returns 302 Response with `Location` and `Set-Cookie` headers
 */
export function redirectWithFlash(
  location: string,
  text: string,
  type: FlashMessage['type'] = 'success',
): Response {
  const config = getConfig()
  const payload = encodeURIComponent(JSON.stringify({ type, text }))
  const cookieParts = [
    `${FLASH_COOKIE_NAME}=${payload}`,
    `Path=${config.prefix || '/'}`,
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=60',
  ]
  if (config.appEnv === 'production') {
    cookieParts.push('Secure')
  }

  return new Response(null, {
    status: 302,
    headers: {
      Location: location,
      'Set-Cookie': cookieParts.join('; '),
    },
  })
}

/**
 * Reads and immediately clears any pending flash message cookie.
 *
 * @param request - Incoming HTTP Request
 * @param cookieJar - Elysia `ctx.cookie` object
 * @returns Parsed FlashMessage or null
 */
export function consumeFlash(
  request: Request | undefined,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  cookieJar: Record<string, any>,
): FlashMessage | null {
  const fromJar = typeof cookieJar?.[FLASH_COOKIE_NAME]?.value === 'string'
    ? cookieJar[FLASH_COOKIE_NAME].value
    : ''
  const fromHeader = readCookieValue(request?.headers.get('cookie'), FLASH_COOKIE_NAME)
  const raw = fromJar || fromHeader

  if (!raw) {
    return null
  }

  const config = getConfig()
  cookieJar?.[FLASH_COOKIE_NAME]?.set({
    value: '',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.appEnv === 'production',
    path: config.prefix || '/',
    maxAge: 0,
  })

  try {
    const decoded = raw.startsWith('%7B') ? decodeURIComponent(raw) : raw
    const parsed = JSON.parse(decoded) as Partial<FlashMessage>
    if (parsed && typeof parsed.text === 'string' && parsed.text.trim()) {
      return {
        type: parsed.type || 'info',
        text: parsed.text.trim(),
      }
    }
  } catch {
    // Ignore malformed flash cookie
  }
  return null
}
