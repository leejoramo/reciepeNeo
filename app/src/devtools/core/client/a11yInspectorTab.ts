/**
 * @file Visual Accessibility Inspector Tab Controller (`a11yInspectorTab.ts`).
 * Plugs into `InspectorShell`, lazily loads same-origin `axe.min.js` with the active CSP nonce,
 * runs `axe.run()` excluding the overlay itself, renders severity-coded outlines on the shared
 * viewport layer, and reuses `sourceActions.ts` for 1-click `Open .pug` / `Open schema.json`.
 */

import type { DevtoolsClientRuntimeConfig } from '../config'
import type { HighlightBoxSpec, InspectorShell } from './inspectorShell'
import { buildAssetUrl, escapeHtml, getActiveNonce } from './runtimeClient'
import {
  bindSourceActionButtons,
  extractElementSource,
  renderSourceActionButtonsHtml,
} from './sourceActions'

interface AxeGlobal {
  run: (
    context: Document | { exclude: string[][] },
    options: { runOnly: { type: string; values: string[] } },
  ) => Promise<{
    violations: Array<{
      id: string
      impact?: string
      help: string
      helpUrl: string
      tags: string[]
      nodes: Array<{
        target: string[]
        html: string
        failureSummary?: string
      }>
    }>
  }>
}

interface OverlayFinding {
  ruleId: string
  impact: 'critical' | 'serious' | 'moderate' | 'minor'
  category: 'wcag21aa' | 'best-practice'
  help: string
  helpUrl: string
  selector: string
  failureSummary: string
  element: HTMLElement | null
}

/** Handle returned by `mountA11yInspectorTab()`. */
export interface A11yInspectorTabHandle {
  activate: () => void
  deactivate: () => void
  destroy: () => void
}

const WCAG_TAGS = new Set(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])

function loadAxeCore(config: DevtoolsClientRuntimeConfig): Promise<AxeGlobal> {
  const win = window as unknown as { axe?: AxeGlobal }
  if (win.axe) {
    return Promise.resolve(win.axe)
  }

  return new Promise((resolve, reject) => {
    const existing = document.getElementById('dt-axe-core-script') as HTMLScriptElement | null
    if (existing) {
      existing.addEventListener('load', () => {
        if (win.axe) {
          resolve(win.axe)
        } else {
          reject(new Error('axe-core loaded but window.axe is missing'))
        }
      })
      existing.addEventListener('error', () => reject(new Error('Failed to load axe.min.js')))
      return
    }

    const script = document.createElement('script')
    script.id = 'dt-axe-core-script'
    script.src = buildAssetUrl(config, '/vendor/js/axe.min.js')
    const nonce = getActiveNonce()
    if (nonce) {
      script.nonce = nonce
    }
    script.onload = () => {
      if (win.axe) {
        resolve(win.axe)
      } else {
        reject(new Error('axe-core loaded but window.axe is missing'))
      }
    }
    script.onerror = () => reject(new Error('Failed to load same-origin axe.min.js'))
    document.head.appendChild(script)
  })
}

function normalizeImpact(raw?: string): 'critical' | 'serious' | 'moderate' | 'minor' {
  if (raw === 'critical' || raw === 'serious' || raw === 'moderate' || raw === 'minor') {
    return raw
  }
  return 'minor'
}

/**
 * Mounts the Visual A11y Inspector tab inside the shared `InspectorShell`.
 *
 * @param shell - Shared floating dock shell
 * @param config - Runtime configuration
 * @param initialRuleFilter - Optional rule ID pre-selected via `?a11yRule=`
 * @returns Tab lifecycle handle
 */
export function mountA11yInspectorTab(
  shell: InspectorShell,
  config: DevtoolsClientRuntimeConfig,
  initialRuleFilter: string | null = null,
): A11yInspectorTabHandle {
  const panel = shell.getPanel('a11y')
  if (!panel) {
    return { activate: () => undefined, deactivate: () => undefined, destroy: () => undefined }
  }

  panel.innerHTML = `
    <div class="dt-row">
      <select class="dt-select" id="dt-a11y-rule-filter" aria-label="Filter accessibility rule">
        <option value="all">All Rules</option>
      </select>
      <button type="button" class="dt-btn dt-btn-primary" id="dt-a11y-rescan">Re-scan</button>
    </div>
    <div class="dt-row dt-row-between">
      <label class="dt-checkbox-label">
        <input type="checkbox" id="dt-a11y-show-bp">
        <span>Best-Practice</span>
      </label>
      <button type="button" class="dt-btn" id="dt-a11y-toggle-outlines">Hide Outlines</button>
    </div>
    <hr class="dt-sep">
    <div class="dt-row dt-row-between">
      <button type="button" class="dt-btn" id="dt-a11y-prev">Prev</button>
      <span id="dt-a11y-pos">0 / 0</span>
      <button type="button" class="dt-btn" id="dt-a11y-next">Next</button>
    </div>
    <div class="dt-card" id="dt-a11y-detail">
      <div class="dt-muted">Open this tab to run a live WCAG 2.1 AA scan.</div>
    </div>
  `

  const ruleSelect = panel.querySelector('#dt-a11y-rule-filter') as HTMLSelectElement
  const rescanBtn = panel.querySelector('#dt-a11y-rescan') as HTMLButtonElement
  const showBpCheck = panel.querySelector('#dt-a11y-show-bp') as HTMLInputElement
  const toggleOutlinesBtn = panel.querySelector('#dt-a11y-toggle-outlines') as HTMLButtonElement
  const prevBtn = panel.querySelector('#dt-a11y-prev') as HTMLButtonElement
  const nextBtn = panel.querySelector('#dt-a11y-next') as HTMLButtonElement
  const posEl = panel.querySelector('#dt-a11y-pos') as HTMLElement
  const detailEl = panel.querySelector('#dt-a11y-detail') as HTMLElement

  let active = false
  let hasScanned = false
  let outlinesVisible = true
  let selectedRule = initialRuleFilter || 'all'
  let allFindings: OverlayFinding[] = []
  let filteredFindings: OverlayFinding[] = []
  let activeIndex = -1

  const updateBadge = (): void => {
    if (!active) {
      return
    }
    const count = filteredFindings.length
    if (!hasScanned) {
      shell.setHeaderBadge('Scanning...', 'default')
    } else {
      shell.setHeaderBadge(`${count} issue${count === 1 ? '' : 's'}`, count > 0 ? 'err' : 'ok')
    }
  }

  const drawOutlines = (): void => {
    if (!active) {
      return
    }
    if (!outlinesVisible || filteredFindings.length === 0) {
      shell.clearHighlights()
      return
    }
    const boxes: HighlightBoxSpec[] = filteredFindings.map((item, idx) => {
      const sevClass = item.category === 'best-practice' ? 'dt-box-bp' : `dt-box-${item.impact}`
      return {
        element: item.element,
        className: idx === activeIndex ? `${sevClass} dt-box-active` : sevClass,
        label: `${idx + 1}: ${item.ruleId}`,
      }
    })
    shell.renderHighlights(boxes)
  }

  const renderDetail = (): void => {
    if (filteredFindings.length === 0) {
      posEl.textContent = '0 / 0'
      detailEl.innerHTML = '<div class="dt-meta-line"><strong>No matching accessibility issues on this view.</strong></div>'
      return
    }

    if (activeIndex < 0 || activeIndex >= filteredFindings.length) {
      activeIndex = 0
    }

    const item = filteredFindings[activeIndex]
    posEl.textContent = `${activeIndex + 1} / ${filteredFindings.length}`
    const badgeVariant =
      item.category === 'best-practice'
        ? 'info'
        : item.impact === 'critical'
          ? 'err'
          : item.impact === 'serious'
            ? 'warn'
            : 'info'

    const srcInfo = extractElementSource(item.element)
    const showSourceBtns = config.devEnabled && (srcInfo.src || srcInfo.schemaPath)

    detailEl.innerHTML = `
      <div class="dt-row dt-row-between">
        <span class="dt-badge dt-badge-${badgeVariant}">${escapeHtml(item.category === 'best-practice' ? 'BEST-PRACTICE' : item.impact.toUpperCase())}</span>
        <a href="${escapeHtml(item.helpUrl)}" target="_blank" rel="noopener noreferrer">Deque Docs</a>
      </div>
      <div class="dt-meta-line"><strong><code class="dt-code">${escapeHtml(item.ruleId)}</code></strong></div>
      <div class="dt-meta-line">${escapeHtml(item.help)}</div>
      <div class="dt-meta-line dt-muted"><strong>Selector:</strong> <code class="dt-code">${escapeHtml(item.selector)}</code></div>
      ${
        showSourceBtns
          ? `<div class="dt-meta-line dt-muted">${srcInfo.src ? `<strong>Source:</strong> <code class="dt-code">${escapeHtml(srcInfo.src.raw)}</code>` : ''}</div>
             <div class="dt-row">${renderSourceActionButtonsHtml(srcInfo, '', false)}</div>`
          : ''
      }
      ${item.failureSummary ? `<div class="dt-summary">${escapeHtml(item.failureSummary)}</div>` : ''}
    `

    if (showSourceBtns) {
      bindSourceActionButtons(detailEl, srcInfo, config, shell.setToast)
    }
  }

  const focusItem = (idx: number, shouldScroll: boolean): void => {
    if (filteredFindings.length === 0) {
      activeIndex = -1
      renderDetail()
      drawOutlines()
      return
    }
    activeIndex = ((idx % filteredFindings.length) + filteredFindings.length) % filteredFindings.length
    const targetEl = filteredFindings[activeIndex].element
    if (shouldScroll && targetEl && document.body.contains(targetEl)) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' })
    }
    renderDetail()
    drawOutlines()
  }

  const applyFilter = (shouldScroll: boolean): void => {
    const includeBp = showBpCheck.checked
    filteredFindings = allFindings.filter((item) => {
      if (!includeBp && item.category === 'best-practice') {
        return false
      }
      if (selectedRule !== 'all' && item.ruleId !== selectedRule) {
        return false
      }
      return true
    })
    updateBadge()
    focusItem(0, shouldScroll && filteredFindings.length > 0)
  }

  const populateRuleDropdown = (): void => {
    const counts = new Map<string, number>()
    for (const item of allFindings) {
      if (!showBpCheck.checked && item.category === 'best-practice') {
        continue
      }
      counts.set(item.ruleId, (counts.get(item.ruleId) || 0) + 1)
    }

    const prev = selectedRule
    ruleSelect.innerHTML = ''
    const total = Array.from(counts.values()).reduce((a, b) => a + b, 0)
    const allOpt = document.createElement('option')
    allOpt.value = 'all'
    allOpt.textContent = `All Rules (${total})`
    ruleSelect.appendChild(allOpt)

    const sorted = Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    for (const [ruleId, count] of sorted) {
      const opt = document.createElement('option')
      opt.value = ruleId
      opt.textContent = `${ruleId} (${count})`
      ruleSelect.appendChild(opt)
    }

    if (prev !== 'all' && counts.has(prev)) {
      ruleSelect.value = prev
    } else {
      selectedRule = 'all'
      ruleSelect.value = 'all'
    }
  }

  const runScan = async (scrollToFirst: boolean): Promise<void> => {
    rescanBtn.disabled = true
    if (active) {
      shell.setHeaderBadge('Scanning...', 'default')
    }
    try {
      const axe = await loadAxeCore(config)
      const results = await axe.run(
        { exclude: [[`#${shell.overlayId}`]] },
        {
          runOnly: {
            type: 'tag',
            values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'],
          },
        },
      )

      const next: OverlayFinding[] = []
      for (const v of results.violations) {
        const isWcag = v.tags.some((t) => WCAG_TAGS.has(t))
        const category = isWcag ? 'wcag21aa' : 'best-practice'
        const impact = normalizeImpact(v.impact)

        for (const node of v.nodes) {
          const selector = Array.isArray(node.target) ? node.target.join(' ') : ''
          let element: HTMLElement | null = null
          if (selector) {
            try {
              element = document.querySelector<HTMLElement>(selector)
            } catch {
              element = null
            }
          }
          next.push({
            ruleId: v.id,
            impact,
            category,
            help: v.help,
            helpUrl: v.helpUrl,
            selector: selector || '(document)',
            failureSummary: node.failureSummary || '',
            element,
          })
        }
      }

      allFindings = next
      hasScanned = true
      if (
        selectedRule !== 'all' &&
        allFindings.some((f) => f.ruleId === selectedRule && f.category === 'best-practice')
      ) {
        showBpCheck.checked = true
      }
      populateRuleDropdown()
      applyFilter(scrollToFirst)
    } catch (err) {
      hasScanned = true
      if (active) {
        shell.setHeaderBadge('Error', 'err')
      }
      detailEl.innerHTML = `<div class="dt-meta-line">Scan failed: ${escapeHtml(err instanceof Error ? err.message : String(err))}</div>`
    } finally {
      rescanBtn.disabled = false
    }
  }

  ruleSelect.addEventListener('change', () => {
    selectedRule = ruleSelect.value
    applyFilter(true)
  })
  showBpCheck.addEventListener('change', () => {
    populateRuleDropdown()
    applyFilter(false)
  })
  toggleOutlinesBtn.addEventListener('click', () => {
    outlinesVisible = !outlinesVisible
    toggleOutlinesBtn.textContent = outlinesVisible ? 'Hide Outlines' : 'Show Outlines'
    drawOutlines()
  })
  prevBtn.addEventListener('click', () => focusItem(activeIndex - 1, true))
  nextBtn.addEventListener('click', () => focusItem(activeIndex + 1, true))
  rescanBtn.addEventListener('click', () => void runScan(false))

  return {
    activate: () => {
      active = true
      if (!hasScanned) {
        void runScan(Boolean(initialRuleFilter))
      } else {
        updateBadge()
        drawOutlines()
      }
    },
    deactivate: () => {
      active = false
      shell.clearHighlights()
    },
    destroy: () => {
      active = false
    },
  }
}
