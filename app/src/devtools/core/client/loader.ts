/**
 * @file Zero-Overhead Lazy Loader for the Unified Devtools & A11y Overlay.
 *
 * Never loads `devtools-overlay.js`, `devtools-overlay.css`, or `axe.min.js` until the user
 * activates the inspector via keyboard (`Alt+Shift+D` / `Alt+Shift+A`), URL deep-link
 * (`?a11yInspect=1&a11yRule=...&a11yTheme=...`), button (`[data-action="toggle-*-inspector"]`),
 * or persisted `localStorage` flag.
 */

import type { DevtoolsClientRuntimeConfig } from '../config'
import type { InspectorTabId } from './inspectorShell'
import type { DevtoolsOverlayController, MountDevtoolsOverlayOptions } from './overlay'
import { readRuntimeConfig, readStorage, storageKey, writeStorage } from './runtimeClient'

type OverlayImporter = () => Promise<{
  mountDevtoolsOverlay: (
    config: DevtoolsClientRuntimeConfig,
    options: MountDevtoolsOverlayOptions,
  ) => DevtoolsOverlayController
}>

function applyRequestedTheme(config: DevtoolsClientRuntimeConfig, themeId: string): void {
  if (!config.themeStorageKey || !themeId) {
    return
  }
  writeStorage(config.themeStorageKey, themeId)
  const root = document.documentElement
  if (themeId === 'neo') {
    root.setAttribute('data-palette', 'neo')
    root.setAttribute('data-scheme', 'light')
    root.setAttribute('data-theme', 'light')
    root.style.colorScheme = 'light'
  } else if (themeId === 'neo-dark') {
    root.setAttribute('data-palette', 'neo')
    root.setAttribute('data-scheme', 'dark')
    root.setAttribute('data-theme', 'dark')
    root.style.colorScheme = 'dark'
  } else if (themeId === 'neo2') {
    root.setAttribute('data-palette', 'neo2')
    root.setAttribute('data-scheme', 'light')
    root.setAttribute('data-theme', 'light')
    root.style.colorScheme = 'light'
  } else if (themeId === 'neo2-dark') {
    root.setAttribute('data-palette', 'neo2')
    root.setAttribute('data-scheme', 'dark')
    root.setAttribute('data-theme', 'dark')
    root.style.colorScheme = 'dark'
  } else if (themeId === 'light') {
    root.setAttribute('data-palette', 'default')
    root.setAttribute('data-scheme', 'light')
    root.setAttribute('data-theme', 'light')
    root.style.colorScheme = 'light'
  } else if (themeId === 'dark') {
    root.setAttribute('data-palette', 'default')
    root.setAttribute('data-scheme', 'dark')
    root.setAttribute('data-theme', 'dark')
    root.style.colorScheme = 'dark'
  }
}

/**
 * Initializes the lightweight Devtools & A11y overlay loader.
 *
 * @param loadOverlay - Dynamic importer returning the `mountDevtoolsOverlay` module
 */
export function initDevtoolsLoader(loadOverlay: OverlayImporter): void {
  const config = readRuntimeConfig()
  if (!config || (!config.devEnabled && !config.a11yEnabled)) {
    return
  }

  const enabledKey = storageKey(config, 'enabled')
  const tabKey = storageKey(config, 'tab')
  let activeController: DevtoolsOverlayController | null = null

  const emitState = (): void => {
    window.dispatchEvent(
      new CustomEvent('dt:inspector-state', {
        detail: { enabled: readStorage(enabledKey) === '1' },
      }),
    )
  }

  const activate = async (
    tab: InspectorTabId,
    ruleFilter: string | null = null,
  ): Promise<void> => {
    if (tab === 'dev' && !config.devEnabled) {
      return
    }
    if (tab === 'a11y' && !config.a11yEnabled) {
      return
    }
    writeStorage(enabledKey, '1')
    writeStorage(tabKey, tab)
    if (activeController) {
      activeController.setActiveTab(tab)
      emitState()
      return
    }
    const mod = await loadOverlay()
    activeController = mod.mountDevtoolsOverlay(config, {
      initialTab: tab,
      initialRuleFilter: ruleFilter,
      onDisable: () => {
        activeController = null
        writeStorage(enabledKey, null)
        emitState()
      },
    })
    emitState()
  }

  const disable = (): void => {
    if (activeController) {
      activeController.destroy()
      activeController = null
    }
    writeStorage(enabledKey, null)
    emitState()
  }

  const toggleTab = (tab: InspectorTabId): void => {
    const isOn = Boolean(activeController) || readStorage(enabledKey) === '1'
    const currentTab = (readStorage(tabKey) as InspectorTabId | null) || tab
    if (isOn && currentTab === tab) {
      disable()
    } else {
      void activate(tab)
    }
  }

  const boot = (): void => {
    const params = new URLSearchParams(window.location.search)
    const inspectParam = params.get('a11yInspect')
    const ruleParam = params.get('a11yRule')
    const themeParam = params.get('a11yTheme')

    if (themeParam && config.a11yEnabled) {
      applyRequestedTheme(config, themeParam)
    }

    if ((inspectParam === '1' || inspectParam === 'true') && config.a11yEnabled) {
      void activate('a11y', ruleParam)
    } else if (inspectParam === '0' || inspectParam === 'false') {
      disable()
    } else if (readStorage(enabledKey) === '1') {
      const savedTab = (readStorage(tabKey) as InspectorTabId | null) || (config.devEnabled ? 'dev' : 'a11y')
      void activate(savedTab, ruleParam)
    }

    document.addEventListener('keydown', (e: KeyboardEvent) => {
      if (!e.altKey || !e.shiftKey) {
        return
      }
      if ((e.key === 'D' || e.key === 'd') && config.devEnabled) {
        e.preventDefault()
        toggleTab('dev')
      } else if ((e.key === 'A' || e.key === 'a') && config.a11yEnabled) {
        e.preventDefault()
        toggleTab('a11y')
      }
    })

    document.addEventListener('click', (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (!target) {
        return
      }
      const devBtn = target.closest('[data-action="toggle-dev-inspector"]')
      if (devBtn && config.devEnabled) {
        e.preventDefault()
        toggleTab('dev')
        devBtn.closest('details')?.removeAttribute('open')
        return
      }
      const a11yBtn = target.closest('[data-action="toggle-a11y-inspector"]')
      if (a11yBtn && config.a11yEnabled) {
        e.preventDefault()
        toggleTab('a11y')
      }
    })

    window.addEventListener('dt:inspector-toggle', (ev: Event) => {
      const detail = (ev as CustomEvent<{ enabled?: boolean; tab?: InspectorTabId }>).detail
      if (detail?.enabled) {
        void activate(detail.tab || 'a11y')
      } else {
        disable()
      }
    })
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot)
  } else {
    boot()
  }
}
