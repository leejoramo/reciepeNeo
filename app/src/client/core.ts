/**
 * @file Core browser utilities: APP_PREFIX base path, CSRF MutationObserver,
 * JSON data-island reader, and mobile navigation dialog controller.
 */

/**
 * Reads the configured optional URL base path (e.g. `""` or `"/recipeNeo"`).
 *
 * @returns Normalized base path without trailing slash
 */
export function getBasePath(): string {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="app-base-path"]')
  return (meta?.content || '').replace(/\/+$/, '')
}

/**
 * Prefixes a root-relative path with the active `APP_PREFIX`.
 *
 * @param targetPath - Root-relative URL path (e.g. `/api/recipes`)
 * @returns Prefixed URL path
 */
export function buildClientUrl(targetPath: string): string {
  if (targetPath.startsWith('http://') || targetPath.startsWith('https://')) {
    return targetPath
  }
  const base = getBasePath()
  const normalized = targetPath.startsWith('/') ? targetPath : `/${targetPath}`
  if (!base) {
    return normalized
  }
  // Idempotency guard: never double-prepend base if already prefixed
  if (
    normalized === base ||
    normalized.startsWith(`${base}/`) ||
    normalized.startsWith(`${base}?`) ||
    normalized.startsWith(`${base}#`)
  ) {
    return normalized
  }
  return `${base}${normalized}`
}

/**
 * Reads the current request's CSRF token from `<meta name="csrf-token">`.
 *
 * @returns CSRF token string
 */
export function getCsrfToken(): string {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')
  return meta?.content || ''
}

/**
 * Parses a JSON configuration data island (`<script type="application/json">`).
 *
 * @param elementId - DOM ID of the script tag
 * @param fallback - Fallback value if element is missing or invalid
 * @returns Parsed configuration object
 */
export function readPageConfig<T>(elementId: string, fallback: T): T {
  const el = document.getElementById(elementId)
  if (!el || !el.textContent) {
    return fallback
  }
  try {
    return JSON.parse(el.textContent) as T
  } catch {
    return fallback
  }
}

/**
 * Ensures every POST/PUT/DELETE HTML `<form>` carries a hidden `_csrf` input field.
 *
 * @param root - Root node to inspect for forms
 */
function injectCsrfIntoForms(root: ParentNode): void {
  const token = getCsrfToken()
  if (!token) {
    return
  }
  const forms = root.querySelectorAll<HTMLFormElement>('form')
  for (const form of forms) {
    const method = (form.getAttribute('method') || 'GET').toUpperCase()
    if (method === 'GET') {
      continue
    }
    let input = form.querySelector<HTMLInputElement>('input[name="_csrf"]')
    if (!input) {
      input = document.createElement('input')
      input.type = 'hidden'
      input.name = '_csrf'
      form.appendChild(input)
    }
    input.value = token
  }
}

const THEME_STORAGE_KEY = 'rs_theme'
type ThemePreference = 'neo' | 'neo-dark' | 'neo2' | 'neo2-dark' | 'system' | 'light' | 'dark'
const THEME_CYCLE: ThemePreference[] = ['neo', 'neo-dark', 'neo2', 'neo2-dark', 'system', 'light', 'dark']
const THEME_LABELS: Record<ThemePreference, string> = {
  'neo': 'Neo',
  'neo-dark': 'Neo Dark',
  'neo2': 'Neo2',
  'neo2-dark': 'Neo2 Dark',
  'system': 'System',
  'light': 'Light',
  'dark': 'Dark',
}

/**
 * Reads the persisted color theme preference (`neo`, `neo-dark`, `neo2`, `neo2-dark`, `system`, `light`, or `dark`).
 * Defaults to WCAG 2.1 AA `'neo'` for new visitors.
 *
 * @returns Normalized ThemePreference
 */
export function getSavedTheme(): ThemePreference {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY)
    if (
      raw === 'neo' ||
      raw === 'neo-dark' ||
      raw === 'neo2' ||
      raw === 'neo2-dark' ||
      raw === 'light' ||
      raw === 'dark' ||
      raw === 'system'
    ) {
      return raw
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return 'neo'
}

/**
 * Applies the selected theme to `<html>` (`data-palette`, `data-scheme`, `data-theme`, `color-scheme`)
 * and syncs toggle buttons.
 *
 * @param theme - Theme preference to apply
 */
export function applyTheme(theme: ThemePreference): void {
  const root = document.documentElement
  root.setAttribute('data-theme-switching', 'true')
  if (theme === 'neo') {
    root.setAttribute('data-palette', 'neo')
    root.setAttribute('data-scheme', 'light')
    root.setAttribute('data-theme', 'light')
    root.style.colorScheme = 'light'
  } else if (theme === 'neo-dark') {
    root.setAttribute('data-palette', 'neo')
    root.setAttribute('data-scheme', 'dark')
    root.setAttribute('data-theme', 'dark')
    root.style.colorScheme = 'dark'
  } else if (theme === 'neo2') {
    root.setAttribute('data-palette', 'neo2')
    root.setAttribute('data-scheme', 'light')
    root.setAttribute('data-theme', 'light')
    root.style.colorScheme = 'light'
  } else if (theme === 'neo2-dark') {
    root.setAttribute('data-palette', 'neo2')
    root.setAttribute('data-scheme', 'dark')
    root.setAttribute('data-theme', 'dark')
    root.style.colorScheme = 'dark'
  } else if (theme === 'light') {
    root.setAttribute('data-palette', 'default')
    root.setAttribute('data-scheme', 'light')
    root.setAttribute('data-theme', 'light')
    root.style.colorScheme = 'light'
  } else if (theme === 'dark') {
    root.setAttribute('data-palette', 'default')
    root.setAttribute('data-scheme', 'dark')
    root.setAttribute('data-theme', 'dark')
    root.style.colorScheme = 'dark'
  } else {
    root.setAttribute('data-palette', 'default')
    root.removeAttribute('data-scheme')
    root.removeAttribute('data-theme')
    root.style.colorScheme = ''
  }

  // Flush style recalculation synchronously so theme switches never flash muddy mid-transition colors
  void root.offsetHeight
  root.removeAttribute('data-theme-switching')

  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme)
  } catch {
    // Ignore storage quota errors
  }

  const label = THEME_LABELS[theme]
  const themeColors: Record<keyof typeof THEME_LABELS, string> = {
    neo: '#efe4c6',
    'neo-dark': '#1e1612',
    neo2: '#4a3123',
    'neo2-dark': '#241b16',
    light: '#ffffff',
    dark: '#13171f',
    system: '#efe4c6',
  }
  const themeColorMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (themeColorMeta) {
    themeColorMeta.content = themeColors[theme] || '#efe4c6'
  }
  const buttons = document.querySelectorAll<HTMLButtonElement>('[data-action="cycle-theme"]')
  for (const btn of buttons) {
    btn.setAttribute('aria-label', `Color theme: ${label}`)
    btn.title = `Theme: ${label} (click to switch)`
    const span = btn.querySelector('.theme-toggle-label')
    if (span) {
      span.textContent = label
    } else {
      btn.textContent = label
    }
  }
}

/**
 * Updates the header notification Bell badge and ARIA label from fresh unread counts.
 *
 * @param counts - Unread and pending-acknowledgment counters
 */
export function updateNotificationBadge(counts: { totalBadgeCount: number; needsAckCount: number }): void {
  const link = document.querySelector<HTMLAnchorElement>('[data-notif-link="true"]')
  const badges = document.querySelectorAll<HTMLElement>('[data-notif-badge="true"]')
  // Bell badge tracks high-signal Actions (pending Confirmations + @mentions)
  const urgent = Math.max(0, Number(counts.needsAckCount || 0))
  const total = urgent
  if (link) {
    link.setAttribute(
      'aria-label',
      `Notifications (${total} unread, ${urgent} mentions needing acknowledgment)`,
    )
  }
  for (const badge of badges) {
    badge.textContent = total > 0 ? String(total) : ''
    badge.classList.toggle('is-urgent', urgent > 0)
    badge.hidden = total === 0
  }
}

/**
 * Fetches fresh notification counts from `/api/notifications/count` and updates the Bell badge.
 */
async function refreshNotificationBadge(): Promise<void> {
  if (!document.querySelector('[data-notif-link="true"]')) {
    return
  }
  try {
    const res = await fetch(buildClientUrl('/api/notifications/count'), {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    })
    if (!res.ok) {
      return
    }
    const data = (await res.json()) as { totalBadgeCount?: number; needsAckCount?: number }
    updateNotificationBadge({
      totalBadgeCount: Number(data.totalBadgeCount || 0),
      needsAckCount: Number(data.needsAckCount || 0),
    })
  } catch {
    // Ignore transient network errors when refreshing the badge
  }
}

/**
 * Registers the lightweight network-first PWA service worker when supported by the browser.
 */
function registerServiceWorker(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return
  }
  navigator.serviceWorker.register(buildClientUrl('/static/sw.js')).catch(() => {
    // Service worker registration is progressive enhancement only
  })
}

/**
 * Initializes global CSRF form injection, theme switcher, mobile navigation `<dialog>`,
 * PWA service worker registration, and notification badge refresh.
 */
function initCore(): void {
  applyTheme(getSavedTheme())
  injectCsrfIntoForms(document)
  registerServiceWorker()

  if (document.querySelector('[data-notif-link="true"]')) {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        void refreshNotificationBadge()
      }
    })
    window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshNotificationBadge()
      }
    }, 60_000)
  }

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node instanceof HTMLElement) {
          if (node.tagName === 'FORM') {
            injectCsrfIntoForms(node.parentNode || document)
          } else {
            injectCsrfIntoForms(node)
          }
        }
      }
    }
  })
  observer.observe(document.body, { childList: true, subtree: true })

  const mobileDialog = document.getElementById('mobile-nav-dialog') as HTMLDialogElement | null
  const resetMobileLogoutButtons = (): void => {
    const armedBtns = document.querySelectorAll<HTMLButtonElement>(
      'form[data-confirm-logout="true"] button[data-armed="true"]',
    )
    for (const btn of armedBtns) {
      delete btn.dataset.armed
      btn.classList.remove('is-armed')
      btn.textContent = btn.dataset.defaultLabel || 'Logout'
    }
  }

  mobileDialog?.addEventListener('close', resetMobileLogoutButtons)
  mobileDialog?.addEventListener('click', (event) => {
    // Allow tapping the dark backdrop outside the bottom-sheet article to close it
    if (event.target === mobileDialog) {
      mobileDialog.close()
    }
  })

  // Two-tap confirmation for mobile logout so accidental taps do not sign the user out
  document.addEventListener('submit', (event) => {
    const form = event.target as HTMLFormElement | null
    if (!form || form.dataset.confirmLogout !== 'true') {
      return
    }
    const btn = form.querySelector<HTMLButtonElement>('button[type="submit"]')
    if (!btn) {
      return
    }
    if (btn.dataset.armed !== 'true') {
      event.preventDefault()
      btn.dataset.defaultLabel = btn.textContent?.trim() || 'Logout'
      btn.dataset.armed = 'true'
      btn.classList.add('is-armed')
      btn.textContent = 'Tap again to Logout'
      window.setTimeout(() => {
        if (btn.dataset.armed === 'true') {
          delete btn.dataset.armed
          btn.classList.remove('is-armed')
          btn.textContent = btn.dataset.defaultLabel || 'Logout'
        }
      }, 4000)
    }
  })

  document.addEventListener('click', (event) => {
    const clickedEl = event.target as HTMLElement | null
    // Close any open header dropdowns when clicking outside them
    const openDropdowns = document.querySelectorAll<HTMLDetailsElement>('details.nav-dropdown[open]')
    for (const dd of openDropdowns) {
      if (!clickedEl || !dd.contains(clickedEl)) {
        dd.removeAttribute('open')
      }
    }

    const target = clickedEl?.closest<HTMLElement>('[data-action]')
    if (!target) {
      return
    }
    const action = target.dataset.action
    if (action === 'open-mobile-nav' && mobileDialog) {
      mobileDialog.showModal()
    } else if (action === 'close-mobile-nav' && mobileDialog) {
      mobileDialog.close()
    } else if (action === 'cycle-theme') {
      const current = getSavedTheme()
      const next = THEME_CYCLE[(THEME_CYCLE.indexOf(current) + 1) % THEME_CYCLE.length]
      applyTheme(next)
    }
  })

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      const openDropdowns = document.querySelectorAll<HTMLDetailsElement>('details.nav-dropdown[open]')
      for (const dd of openDropdowns) {
        dd.removeAttribute('open')
      }
    }
  })
}

if (typeof document !== 'undefined') {
  applyTheme(getSavedTheme())
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initCore)
  } else {
    initCore()
  }
}
