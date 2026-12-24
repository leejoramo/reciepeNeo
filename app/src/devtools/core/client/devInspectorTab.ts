/**
 * @file Dev Component Inspector Tab Controller (`devInspectorTab.ts`).
 * Plugs into `InspectorShell` to highlight `[data-src]` component roots on hover, pin with
 * `Alt+Click`, display Smart Semantic CSS Selectors, ancestor component breadcrumbs, and
 * trigger Host Editor Bridge actions via shared `sourceActions.ts`.
 */

import type { DevtoolsClientRuntimeConfig } from '../config'
import type { InspectorShell } from './inspectorShell'
import { devtoolsFetch, escapeHtml } from './runtimeClient'
import { buildSmartCssSelector } from './smartCssSelector'
import {
  bindSourceActionButtons,
  extractElementSource,
  renderSourceActionButtonsHtml,
} from './sourceActions'

/** Handle returned by `mountDevInspectorTab()`. */
export interface DevInspectorTabHandle {
  activate: () => void
  deactivate: () => void
  destroy: () => void
}

/**
 * Mounts the Dev Component Inspector tab inside the shared `InspectorShell`.
 *
 * @param shell - Shared floating dock shell
 * @param config - Runtime configuration
 * @returns Tab lifecycle handle
 */
export function mountDevInspectorTab(
  shell: InspectorShell,
  config: DevtoolsClientRuntimeConfig,
): DevInspectorTabHandle {
  const panel = shell.getPanel('dev')
  if (!panel) {
    return { activate: () => undefined, deactivate: () => undefined, destroy: () => undefined }
  }

  panel.innerHTML = `
    <div class="dt-row dt-row-between">
      <span class="dt-muted" id="dt-dev-hint">Hover any element; <strong>Alt+Click</strong> to pin</span>
      <button type="button" class="dt-btn" id="dt-dev-unpin" hidden>Unpin</button>
    </div>
    <div class="dt-card" id="dt-dev-detail">
      <div class="dt-muted">Move cursor over the page to inspect templates and fields.</div>
    </div>
  `

  const hintEl = panel.querySelector('#dt-dev-hint') as HTMLElement
  const unpinBtn = panel.querySelector('#dt-dev-unpin') as HTMLButtonElement
  const detailEl = panel.querySelector('#dt-dev-detail') as HTMLElement

  let active = false
  let pinnedEl: HTMLElement | null = null
  let currentEl: HTMLElement | null = null
  let repoRoot = ''
  let bridgeLabel = 'Bridge: ...'
  let bridgeVariant: 'ok' | 'warn' | 'err' | 'info' | 'default' = 'default'

  const updateBadge = (): void => {
    if (active) {
      shell.setHeaderBadge(bridgeLabel, bridgeVariant)
    }
  }

  const refreshBridgeStatus = async (): Promise<void> => {
    const res = await devtoolsFetch<{
      connectedBridges?: number
      directEditorEnabled?: boolean
      repoRoot?: string
    }>(config, `${config.bridgeEndpoint}/status`)

    if (!res.ok) {
      bridgeLabel = 'Bridge: Offline'
      bridgeVariant = 'default'
      updateBadge()
      return
    }

    repoRoot = res.data?.repoRoot || ''
    const count = res.data?.connectedBridges || 0
    if (count > 0) {
      bridgeLabel = `Bridge: Online (${count})`
      bridgeVariant = 'ok'
    } else if (res.data?.directEditorEnabled) {
      bridgeLabel = 'Bridge: Direct'
      bridgeVariant = 'info'
    } else {
      bridgeLabel = 'Bridge: Offline'
      bridgeVariant = 'warn'
    }
    updateBadge()
  }

  const renderHighlight = (el: HTMLElement | null): void => {
    if (!active || !el || !document.body.contains(el)) {
      shell.clearHighlights()
      return
    }
    const info = extractElementSource(el)
    const isPinned = el === pinnedEl
    shell.renderHighlights([
      {
        element: el,
        className: isPinned ? 'dt-box-dev dt-box-pinned' : 'dt-box-dev',
        label: info.src ? info.src.raw : el.tagName.toLowerCase(),
      },
    ])
  }

  const inspectElement = (el: HTMLElement): void => {
    currentEl = el
    renderHighlight(el)

    const info = extractElementSource(el)
    const cssInfo = buildSmartCssSelector(el, document, config.selector)
    const matchBadge =
      cssInfo.matchCount === 1
        ? '<span class="dt-badge dt-badge-ok">1 match</span>'
        : `<span class="dt-badge dt-badge-warn">${cssInfo.matchCount} matches</span>`

    const pageClasses = Array.from(document.body.classList).filter(
      (c) => c === config.selector.appBodyClass || c.startsWith('page-') || c.startsWith('section-') || c.startsWith('mode-') || c.startsWith('type-'),
    )
    const pageContextStr = pageClasses.length > 0 ? `body.${pageClasses.join('.')}` : ''
    const actionBtns = renderSourceActionButtonsHtml(info, repoRoot, true)

    detailEl.innerHTML = `
      ${pageContextStr ? `<div class="dt-meta-line dt-muted"><strong>Page:</strong> <code class="dt-code">${escapeHtml(pageContextStr)}</code></div>` : ''}
      <div class="dt-meta-line">
        <strong>CSS:</strong> ${matchBadge}
        <div><code class="dt-code">${escapeHtml(cssInfo.selector)}</code></div>
      </div>
      ${
        info.src
          ? `<div class="dt-meta-line"><strong>Template:</strong> <code class="dt-code">${escapeHtml(info.src.raw)}</code></div>`
          : '<div class="dt-meta-line dt-muted">No <code>data-src</code> on this element.</div>'
      }
      ${
        info.fieldKey
          ? `<div class="dt-meta-line"><strong>Field:</strong> <code class="dt-code">${escapeHtml(info.fieldKey)}</code> <span class="dt-badge dt-badge-info">${escapeHtml(info.widgetType)}</span></div>`
          : ''
      }
      ${
        info.schemaPath
          ? `<div class="dt-meta-line"><strong>Schema:</strong> <code class="dt-code">${escapeHtml(info.schemaPath)}</code></div>`
          : ''
      }
      <div class="dt-row">
        ${actionBtns}
        <button type="button" class="dt-btn" data-dt-action="copy-css">Copy CSS</button>
      </div>
      ${
        info.ancestors.length > 1
          ? '<hr class="dt-sep"><div class="dt-muted">Component Chain:</div><div class="dt-crumbs" id="dt-dev-crumbs"></div>'
          : ''
      }
    `

    bindSourceActionButtons(detailEl, info, config, shell.setToast)

    const copyCssBtn = detailEl.querySelector('[data-dt-action="copy-css"]')
    if (copyCssBtn) {
      copyCssBtn.addEventListener('click', () => {
        void navigator.clipboard.writeText(cssInfo.selector).then(() => {
          shell.setToast(`Copied CSS: ${cssInfo.selector}`)
        })
      })
    }

    const crumbsHost = detailEl.querySelector('#dt-dev-crumbs')
    if (crumbsHost) {
      for (const entry of info.ancestors) {
        const chip = document.createElement('button')
        chip.type = 'button'
        chip.className = 'dt-crumb'
        const shortName = entry.src.file.split('/').pop() || entry.src.file
        chip.textContent = `${shortName}:${entry.src.line}`
        chip.title = entry.src.raw
        chip.addEventListener('click', () => {
          pinnedEl = entry.el
          unpinBtn.hidden = false
          hintEl.innerHTML = 'Pinned — click <strong>Unpin</strong> or press <strong>Esc</strong>'
          inspectElement(entry.el)
        })
        crumbsHost.appendChild(chip)
      }
    }
  }

  const onMouseMove = (e: MouseEvent): void => {
    if (!active || pinnedEl) {
      return
    }
    const target = e.target as HTMLElement | null
    if (!target || target.closest(`#${shell.overlayId}`)) {
      return
    }
    if (target !== currentEl && target !== document.body && target !== document.documentElement) {
      inspectElement(target)
    }
  }

  const onClick = (e: MouseEvent): void => {
    if (!active || !e.altKey) {
      return
    }
    const target = e.target as HTMLElement | null
    if (!target || target.closest(`#${shell.overlayId}`)) {
      return
    }
    e.preventDefault()
    e.stopPropagation()
    pinnedEl = target
    unpinBtn.hidden = false
    hintEl.innerHTML = 'Pinned — click <strong>Unpin</strong> or press <strong>Esc</strong>'
    inspectElement(target)
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (!active || e.key !== 'Escape' || !pinnedEl) {
      return
    }
    pinnedEl = null
    unpinBtn.hidden = true
    hintEl.innerHTML = 'Hover any element; <strong>Alt+Click</strong> to pin'
    renderHighlight(currentEl)
  }

  unpinBtn.addEventListener('click', () => {
    pinnedEl = null
    unpinBtn.hidden = true
    hintEl.innerHTML = 'Hover any element; <strong>Alt+Click</strong> to pin'
    renderHighlight(currentEl)
  })

  document.addEventListener('mousemove', onMouseMove, true)
  document.addEventListener('click', onClick, true)
  document.addEventListener('keydown', onKeyDown)

  return {
    activate: () => {
      active = true
      updateBadge()
      void refreshBridgeStatus()
      renderHighlight(pinnedEl || currentEl)
    },
    deactivate: () => {
      active = false
      shell.clearHighlights()
    },
    destroy: () => {
      active = false
      document.removeEventListener('mousemove', onMouseMove, true)
      document.removeEventListener('click', onClick, true)
      document.removeEventListener('keydown', onKeyDown)
    },
  }
}
