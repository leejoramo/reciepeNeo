/**
 * @file Client controller for the `/admin/accessibility` dashboard page.
 * Syncs the live Visual A11y Inspector toggle button with `loader.ts` events & `localStorage`.
 */

import { readRuntimeConfig, readStorage, storageKey } from './runtimeClient'

/**
 * Initializes the live inspector toggle button on `/admin/accessibility`.
 */
export function initA11yDashboardClient(): void {
  const btn = document.getElementById('a11y-dashboard-toggle-btn') as HTMLButtonElement | null
  const statusBadge = document.getElementById('a11y-dashboard-inspector-status') as HTMLElement | null
  if (!btn) {
    return
  }

  const config = readRuntimeConfig()
  const enabledKey = config ? storageKey(config, 'enabled') : 'rs_dt_enabled'

  const syncUi = (): void => {
    const isOn = readStorage(enabledKey) === '1'
    btn.textContent = isOn
      ? 'Turn Off Visual A11y Inspector'
      : 'Enable Visual A11y Inspector'
    btn.setAttribute('aria-pressed', String(isOn))
    if (statusBadge) {
      statusBadge.textContent = isOn ? 'Active' : 'Off'
    }
  }

  btn.addEventListener('click', () => {
    const isOn = readStorage(enabledKey) === '1'
    window.dispatchEvent(
      new CustomEvent('dt:inspector-toggle', {
        detail: { enabled: !isOn, tab: 'a11y' },
      }),
    )
    setTimeout(syncUi, 50)
  })

  window.addEventListener('dt:inspector-state', syncUi)
  syncUi()
}
