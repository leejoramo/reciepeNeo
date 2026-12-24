/**
 * @file Unified Floating Dock & Viewport Highlight Layer Shell (`inspectorShell.ts`).
 * Hosts both the Dev Component Inspector and Visual A11y Inspector tabs inside a single
 * accessible, framework-agnostic, corner-flippable dock with shared rAF highlight tracking.
 */

import type { DevtoolsClientRuntimeConfig } from '../config'
import {
  buildAssetUrl,
  ensureStylesheet,
  readStorage,
  storageKey,
  writeStorage,
} from './runtimeClient'

/** Tab identifier inside the unified floating dock. */
export type InspectorTabId = 'dev' | 'a11y'

/** Single highlight rectangle rendered on the shared viewport overlay layer. */
export interface HighlightBoxSpec {
  element: HTMLElement | null
  className: string
  label: string
}

/** Shared shell handle passed to individual tab modules. */
export interface InspectorShell {
  overlayId: string
  dock: HTMLElement
  getPanel: (tab: InspectorTabId) => HTMLElement | null
  getActiveTab: () => InspectorTabId
  setActiveTab: (tab: InspectorTabId) => void
  setHeaderBadge: (text: string, variant?: 'ok' | 'warn' | 'err' | 'info' | 'default') => void
  setToast: (msg: string, isError?: boolean) => void
  renderHighlights: (boxes: HighlightBoxSpec[]) => void
  clearHighlights: () => void
  onTabChange: (fn: (tab: InspectorTabId) => void) => void
  onViewportChange: (fn: () => void) => void
  destroy: () => void
}

/** Canonical root ID of the unified overlay (excluded from `axe.run()`). */
export const DEVTOOLS_OVERLAY_ID = 'dt-devtools-overlay'

/**
 * Creates and mounts the shared floating dock shell and viewport highlight layer.
 *
 * @param config - Runtime configuration
 * @param options - Initial active tab and disable callback
 * @returns `InspectorShell` controller
 */
export function createInspectorShell(
  config: DevtoolsClientRuntimeConfig,
  options: { initialTab: InspectorTabId; onDisable: () => void },
): InspectorShell {
  ensureStylesheet('dt-devtools-overlay-css', buildAssetUrl(config, '/css/devtools-overlay.css'))
  document.getElementById(DEVTOOLS_OVERLAY_ID)?.remove()

  const root = document.createElement('div')
  root.id = DEVTOOLS_OVERLAY_ID
  root.className = 'dt-overlay-root'
  root.setAttribute('data-a11y-ignore', 'true')

  const outlinesLayer = document.createElement('div')
  outlinesLayer.className = 'dt-outlines-layer'

  const cornerKey = storageKey(config, 'corner')
  const savedCorner = readStorage(cornerKey) === 'left' ? 'left' : 'right'

  const dock = document.createElement('aside')
  dock.className = `dt-dock${savedCorner === 'left' ? ' dt-corner-left' : ''}`
  dock.setAttribute('aria-label', `${config.appName} Inspector`)

  const showTabs = config.devEnabled && config.a11yEnabled
  const tabsMarkup = showTabs
    ? `<div class="dt-tablist" role="tablist" aria-label="Inspector tools">
         <button type="button" class="dt-tab" role="tab" id="dt-tab-dev" aria-controls="dt-panel-dev" aria-selected="false" data-dt-tab="dev">Dev Inspector</button>
         <button type="button" class="dt-tab" role="tab" id="dt-tab-a11y" aria-controls="dt-panel-a11y" aria-selected="false" data-dt-tab="a11y">A11y Inspector</button>
       </div>`
    : ''

  dock.innerHTML = `
    <div class="dt-dock-header">
      <div class="dt-dock-title">
        <span>Inspector</span>
        <span class="dt-badge" id="dt-header-badge">Ready</span>
      </div>
      <div class="dt-dock-controls">
        <button type="button" class="dt-icon-btn" id="dt-corner-btn" title="Move dock to opposite corner" aria-label="Move dock corner">${savedCorner === 'left' ? '↘' : '↙'}</button>
        <button type="button" class="dt-icon-btn" id="dt-min-btn" title="Minimize or expand dock" aria-label="Minimize dock">−</button>
        <button type="button" class="dt-icon-btn dt-danger" id="dt-off-btn" title="Turn off inspector" aria-label="Close inspector">Off</button>
      </div>
    </div>
    ${tabsMarkup}
    <div class="dt-dock-body" id="dt-dock-body">
      ${config.devEnabled ? `<div class="dt-panel" id="dt-panel-dev"${showTabs ? ' role="tabpanel" aria-labelledby="dt-tab-dev"' : ''} hidden></div>` : ''}
      ${config.a11yEnabled ? `<div class="dt-panel" id="dt-panel-a11y"${showTabs ? ' role="tabpanel" aria-labelledby="dt-tab-a11y"' : ''} hidden></div>` : ''}
      <div class="dt-toast" id="dt-toast" role="status" aria-live="polite"></div>
    </div>
  `

  root.appendChild(outlinesLayer)
  root.appendChild(dock)
  document.body.appendChild(root)

  const badgeEl = dock.querySelector('#dt-header-badge') as HTMLElement
  const cornerBtn = dock.querySelector('#dt-corner-btn') as HTMLButtonElement
  const minBtn = dock.querySelector('#dt-min-btn') as HTMLButtonElement
  const offBtn = dock.querySelector('#dt-off-btn') as HTMLButtonElement
  const dockBody = dock.querySelector('#dt-dock-body') as HTMLElement
  const toastEl = dock.querySelector('#dt-toast') as HTMLElement
  const devPanel = dock.querySelector('#dt-panel-dev') as HTMLElement | null
  const a11yPanel = dock.querySelector('#dt-panel-a11y') as HTMLElement | null
  const devTabBtn = dock.querySelector('#dt-tab-dev') as HTMLButtonElement | null
  const a11yTabBtn = dock.querySelector('#dt-tab-a11y') as HTMLButtonElement | null

  let activeTab: InspectorTabId =
    options.initialTab === 'dev' && config.devEnabled
      ? 'dev'
      : options.initialTab === 'a11y' && config.a11yEnabled
        ? 'a11y'
        : config.devEnabled
          ? 'dev'
          : 'a11y'

  let currentHighlights: HighlightBoxSpec[] = []
  let rafPending = false
  const tabListeners = new Set<(tab: InspectorTabId) => void>()
  const viewportListeners = new Set<() => void>()

  const drawHighlights = (): void => {
    outlinesLayer.innerHTML = ''
    if (currentHighlights.length === 0) {
      return
    }
    const frag = document.createDocumentFragment()
    for (const spec of currentHighlights) {
      if (!spec.element || !document.body.contains(spec.element)) {
        continue
      }
      const rect = spec.element.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) {
        continue
      }
      const box = document.createElement('div')
      box.className = `dt-box ${spec.className}`
      box.style.top = `${Math.max(0, rect.top - 2)}px`
      box.style.left = `${Math.max(0, rect.left - 2)}px`
      box.style.width = `${Math.max(8, rect.width + 4)}px`
      box.style.height = `${Math.max(8, rect.height + 4)}px`

      if (spec.label) {
        const tag = document.createElement('span')
        tag.className = 'dt-box-tag'
        tag.textContent = spec.label
        box.appendChild(tag)
      }
      frag.appendChild(box)
    }
    outlinesLayer.appendChild(frag)
  }

  const scheduleViewportUpdate = (): void => {
    if (rafPending) {
      return
    }
    rafPending = true
    window.requestAnimationFrame(() => {
      rafPending = false
      drawHighlights()
      for (const fn of viewportListeners) {
        fn()
      }
    })
  }

  const applyTab = (tab: InspectorTabId, notify: boolean): void => {
    if (tab === 'dev' && !config.devEnabled) {
      return
    }
    if (tab === 'a11y' && !config.a11yEnabled) {
      return
    }
    activeTab = tab
    writeStorage(storageKey(config, 'tab'), tab)
    if (devPanel) {
      devPanel.hidden = tab !== 'dev'
    }
    if (a11yPanel) {
      a11yPanel.hidden = tab !== 'a11y'
    }
    if (devTabBtn) {
      devTabBtn.setAttribute('aria-selected', String(tab === 'dev'))
    }
    if (a11yTabBtn) {
      a11yTabBtn.setAttribute('aria-selected', String(tab === 'a11y'))
    }
    toastEl.textContent = ''
    toastEl.className = 'dt-toast'
    if (notify) {
      for (const fn of tabListeners) {
        fn(tab)
      }
    }
  }

  devTabBtn?.addEventListener('click', () => applyTab('dev', true))
  a11yTabBtn?.addEventListener('click', () => applyTab('a11y', true))

  cornerBtn.addEventListener('click', () => {
    const isLeft = dock.classList.toggle('dt-corner-left')
    writeStorage(cornerKey, isLeft ? 'left' : 'right')
    cornerBtn.textContent = isLeft ? '↘' : '↙'
  })

  minBtn.addEventListener('click', () => {
    const collapsed = dockBody.hidden
    dockBody.hidden = !collapsed
    minBtn.textContent = !collapsed ? '+' : '−'
    minBtn.setAttribute('aria-label', !collapsed ? 'Expand dock' : 'Minimize dock')
  })

  window.addEventListener('scroll', scheduleViewportUpdate, true)
  window.addEventListener('resize', scheduleViewportUpdate)

  const destroy = (): void => {
    window.removeEventListener('scroll', scheduleViewportUpdate, true)
    window.removeEventListener('resize', scheduleViewportUpdate)
    root.remove()
  }

  offBtn.addEventListener('click', () => {
    destroy()
    options.onDisable()
  })

  applyTab(activeTab, false)

  return {
    overlayId: DEVTOOLS_OVERLAY_ID,
    dock,
    getPanel: (tab) => (tab === 'dev' ? devPanel : a11yPanel),
    getActiveTab: () => activeTab,
    setActiveTab: (tab) => applyTab(tab, true),
    setHeaderBadge: (text, variant = 'default') => {
      badgeEl.textContent = text
      badgeEl.className = variant === 'default' ? 'dt-badge' : `dt-badge dt-badge-${variant}`
    },
    setToast: (msg, isError = false) => {
      toastEl.textContent = msg
      toastEl.className = isError ? 'dt-toast dt-toast-err' : 'dt-toast'
    },
    renderHighlights: (boxes) => {
      currentHighlights = boxes
      drawHighlights()
    },
    clearHighlights: () => {
      currentHighlights = []
      outlinesLayer.innerHTML = ''
    },
    onTabChange: (fn) => {
      tabListeners.add(fn)
    },
    onViewportChange: (fn) => {
      viewportListeners.add(fn)
    },
    destroy,
  }
}
