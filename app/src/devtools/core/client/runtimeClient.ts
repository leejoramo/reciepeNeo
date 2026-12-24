/**
 * @file Shared browser runtime helpers for the portable Devtools & A11y Overlay.
 * Reads `<script id="devtools-runtime-config" type="application/json">`, provides
 * safe HTML escaping, CSP-nonce stylesheet/script loading, CSRF-aware fetch, and
 * prefixed `localStorage` helpers.
 */

import type { DevtoolsClientRuntimeConfig } from '../config'

/**
 * Reads and parses the server-injected runtime config JSON island.
 *
 * @returns Parsed `DevtoolsClientRuntimeConfig` or null if absent/invalid
 */
export function readRuntimeConfig(): DevtoolsClientRuntimeConfig | null {
  const el = document.getElementById('devtools-runtime-config')
  if (!el || !el.textContent) {
    return null
  }
  try {
    return JSON.parse(el.textContent) as DevtoolsClientRuntimeConfig
  } catch {
    return null
  }
}

/**
 * Escapes HTML special characters for safe template string rendering.
 *
 * @param text - Raw text string
 * @returns HTML-escaped string
 */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Returns the configured app base URL prefix (no trailing slash).
 *
 * @param config - Runtime config
 * @returns Normalized base URL prefix (e.g. `''` or `'/recipeNeo'`)
 */
export function getBaseUrl(config: DevtoolsClientRuntimeConfig): string {
  const meta = document.querySelector(`meta[name="${config.baseUrlMetaName}"]`) as HTMLMetaElement | null
  return (meta?.content || '').replace(/\/+$/, '')
}

/**
 * Reads the active CSRF token from the configured `<meta>` tag.
 *
 * @param config - Runtime config
 * @returns CSRF token string or empty string
 */
export function getCsrfToken(config: DevtoolsClientRuntimeConfig): string {
  const meta = document.querySelector(`meta[name="${config.csrfMetaName}"]`) as HTMLMetaElement | null
  return meta?.content || ''
}

/**
 * Extracts an active per-request CSP nonce from the first nonce-bearing `<script>` tag.
 *
 * @returns Nonce string or empty string
 */
export function getActiveNonce(): string {
  const el = document.querySelector('script[nonce]') as HTMLScriptElement | null
  return el?.nonce || el?.getAttribute('nonce') || ''
}

/**
 * Resolves a static asset URL relative to the configured base URL and `assetsPrefix`.
 *
 * @param config - Runtime config
 * @param assetSubpath - Path under `assetsPrefix` (e.g. `'/css/devtools-overlay.css'`)
 * @returns Full app-relative asset URL
 */
export function buildAssetUrl(config: DevtoolsClientRuntimeConfig, assetSubpath: string): string {
  const base = getBaseUrl(config)
  const prefix = config.assetsPrefix.replace(/\/+$/, '')
  const sub = assetSubpath.startsWith('/') ? assetSubpath : `/${assetSubpath}`
  return `${base}${prefix}${sub}`
}

/**
 * Lazily appends a `<link rel="stylesheet">` once if not already present.
 *
 * @param id - Unique DOM element ID
 * @param href - Stylesheet URL
 */
export function ensureStylesheet(id: string, href: string): void {
  if (document.getElementById(id)) {
    return
  }
  const link = document.createElement('link')
  link.id = id
  link.rel = 'stylesheet'
  link.href = href
  document.head.appendChild(link)
}

/**
 * Lightweight, host-independent CSRF-aware JSON fetch helper.
 *
 * @param config - Runtime config
 * @param endpoint - Root-relative endpoint path (e.g. `'/api/dev/editor-bridge/open'`)
 * @param init - Optional `fetch` init options
 * @returns Normalized `{ ok, status, data, error }` result
 */
export async function devtoolsFetch<T = Record<string, unknown>>(
  config: DevtoolsClientRuntimeConfig,
  endpoint: string,
  init: RequestInit = {},
): Promise<{ ok: boolean; status: number; data?: T; error?: string }> {
  const base = getBaseUrl(config)
  const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`
  const headers = new Headers(init.headers)
  headers.set('Accept', 'application/json')
  if (init.method && init.method.toUpperCase() !== 'GET') {
    const csrf = getCsrfToken(config)
    if (csrf) {
      headers.set('x-csrf-token', csrf)
    }
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json')
    }
  }

  try {
    const res = await fetch(`${base}${path}`, {
      ...init,
      headers,
      credentials: 'same-origin',
    })
    const payload = (await res.json().catch(() => ({}))) as T & { error?: string }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        data: payload,
        error: payload?.error || `Request failed (${res.status})`,
      }
    }
    return { ok: true, status: res.status, data: payload }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : 'Network error',
    }
  }
}

/**
 * Builds a project-prefixed `localStorage` key.
 *
 * @param config - Runtime config
 * @param suffix - Key suffix (e.g. `'enabled'`, `'tab'`, `'corner'`)
 * @returns Prefixed storage key string
 */
export function storageKey(config: DevtoolsClientRuntimeConfig, suffix: string): string {
  return `${config.storagePrefix}_${suffix}`
}

/**
 * Safely reads a string from `localStorage`.
 *
 * @param key - Storage key
 * @returns Stored string or null
 */
export function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

/**
 * Safely writes or removes a key in `localStorage`.
 *
 * @param key - Storage key
 * @param value - Value to store, or null to remove
 */
export function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) {
      window.localStorage.removeItem(key)
    } else {
      window.localStorage.setItem(key, value)
    }
  } catch {
    // Ignore storage quota/privacy errors
  }
}
