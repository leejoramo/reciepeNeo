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
  const base = getBasePath()
  const normalized = targetPath.startsWith('/') ? targetPath : `/${targetPath}`
  return base ? `${base}${normalized}` : normalized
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

/**
 * Initializes global CSRF form injection and mobile navigation `<dialog>` handlers.
 */
function initCore(): void {
  injectCsrfIntoForms(document)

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
  document.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-action]')
    if (!target) {
      return
    }
    const action = target.dataset.action
    if (action === 'open-mobile-nav' && mobileDialog) {
      mobileDialog.showModal()
    } else if (action === 'close-mobile-nav' && mobileDialog) {
      mobileDialog.close()
    }
  })
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initCore)
  } else {
    initCore()
  }
}
