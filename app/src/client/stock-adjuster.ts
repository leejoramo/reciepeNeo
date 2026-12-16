/**
 * @file Interactive client controller for the reusable `+stockAdjuster` component.
 * Manages segmented `+` / `−` / `=` mode toggles, mode-aware default unit switching,
 * fast keyboard submission, and live DOM balance updates with custom `stock-adjusted` events.
 */

import { apiClient } from './apiClient'

/** Minimal unit option shape used to dynamically configure a `+stockAdjuster` form. */
export interface DynamicUnitOption {
  value: string
  label: string
  toBaseFactor: number
  group: 'custom' | 'standard'
}

/** Configuration payload for `configureStockAdjuster()`. */
export interface StockAdjusterConfig {
  slug: string
  defaultMode: 'add' | 'use' | 'set'
  defaultReceiveUnit: string
  defaultCountUnit: string
  unitOptions: DynamicUnitOption[]
}

function setFormMode(form: HTMLFormElement, mode: 'add' | 'use' | 'set' | ''): void {
  form.dataset.mode = mode
  const buttons = form.querySelectorAll<HTMLButtonElement>('[data-sa-mode]')
  for (const b of buttons) {
    const active = mode !== '' && b.dataset.saMode === mode
    b.classList.toggle('is-active', active)
    b.setAttribute('aria-checked', String(active))
  }

  const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]')
  if (submitBtn) {
    submitBtn.disabled = !mode
    submitBtn.title = !mode ? 'Select +, −, or = first' : 'Apply update'
  }

  // Auto-switch unit to the item's preferred receive or count unit unless user explicitly chose one
  if (mode && form.dataset.unitTouched !== 'true') {
    const unitSel = form.querySelector<HTMLSelectElement>('select[name="unit"]')
    const targetUnit =
      mode === 'add' ? form.dataset.defaultReceiveUnit || '' : form.dataset.defaultCountUnit || ''
    if (unitSel && targetUnit) {
      const hasOpt = Array.from(unitSel.options).some((o) => o.value === targetUnit)
      if (hasOpt) {
        unitSel.value = targetUnit
      }
    }
  }
}

/**
 * Dynamically populates a `+stockAdjuster` form (used by modal popovers such as the recipe
 * ingredient inspector that reuse a single dialog across multiple items).
 *
 * @param form - Target `[data-stock-adjuster="true"]` form element
 * @param config - Item slug, default mode, default units, and selectable unit options
 */
export function configureStockAdjuster(
  form: HTMLFormElement,
  config: StockAdjusterConfig,
): void {
  form.dataset.slug = config.slug
  form.dataset.defaultReceiveUnit = config.defaultReceiveUnit
  form.dataset.defaultCountUnit = config.defaultCountUnit
  form.dataset.unitTouched = 'false'

  const qtyInput = form.querySelector<HTMLInputElement>('input[name="qty"]')
  if (qtyInput) {
    qtyInput.value = ''
  }

  const unitSel = form.querySelector<HTMLSelectElement>('select[name="unit"]')
  if (unitSel) {
    unitSel.innerHTML = ''
    const custom = config.unitOptions.filter((u) => u.group === 'custom')
    const standard = config.unitOptions.filter((u) => u.group !== 'custom')

    const appendOpts = (parent: HTMLElement, list: DynamicUnitOption[]) => {
      for (const u of list) {
        const opt = document.createElement('option')
        opt.value = u.value
        opt.textContent = u.label
        opt.dataset.factor = String(u.toBaseFactor)
        opt.dataset.unitGroup = u.group
        parent.appendChild(opt)
      }
    }

    if (custom.length > 0) {
      const cg = document.createElement('optgroup')
      cg.label = 'Pack Units'
      appendOpts(cg, custom)
      unitSel.appendChild(cg)

      const sg = document.createElement('optgroup')
      sg.label = 'Standard Units'
      appendOpts(sg, standard)
      unitSel.appendChild(sg)
    } else {
      appendOpts(unitSel, standard)
    }
  }

  setFormMode(form, config.defaultMode)
}

function initStockAdjusters(): void {
  if (document.documentElement.dataset.stockAdjusterBound === 'true') {
    return
  }
  document.documentElement.dataset.stockAdjusterBound = 'true'

  document.addEventListener('click', (event) => {
    const fillBtn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>(
      '[data-sa-fill-default="true"]',
    )
    if (fillBtn) {
      const form = fillBtn.closest<HTMLFormElement>('[data-stock-adjuster="true"]')
      if (!form) {
        return
      }
      setFormMode(form, 'add')
      const defQty = Number(form.dataset.defaultReceiveQty || 0)
      const defUnit = form.dataset.defaultReceiveUnit || ''
      const qtyInput = form.querySelector<HTMLInputElement>('input[name="qty"]')
      const unitSel = form.querySelector<HTMLSelectElement>('select[name="unit"]')
      if (unitSel && defUnit && Array.from(unitSel.options).some((o) => o.value === defUnit)) {
        unitSel.value = defUnit
      }
      if (qtyInput && defQty > 0) {
        const cur = Number(qtyInput.value.trim().replace(',', '.'))
        const base = Number.isFinite(cur) && cur > 0 ? cur : 0
        qtyInput.value = String(Math.round((base + defQty) * 1000) / 1000)
        qtyInput.focus()
      }
      return
    }

    const modeBtn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>(
      '[data-sa-mode]',
    )
    if (!modeBtn) {
      return
    }
    const form = modeBtn.closest<HTMLFormElement>('[data-stock-adjuster="true"]')
    if (!form) {
      return
    }
    const mode = (modeBtn.dataset.saMode || 'add') as 'add' | 'use' | 'set'
    setFormMode(form, mode)
    form.querySelector<HTMLInputElement>('input[name="qty"]')?.focus()
  })

  document.addEventListener('input', (event) => {
    const target = event.target as HTMLElement | null
    if (!target?.matches('[data-stock-adjuster="true"] input[name="qty"]')) {
      return
    }
    const form = target.closest<HTMLFormElement>('[data-stock-adjuster="true"]')
    if (form) {
      form.dataset.qtyTouched = 'true'
    }
  })

  document.addEventListener('change', (event) => {
    const target = event.target as HTMLSelectElement | null
    if (!target?.matches('[data-stock-adjuster="true"] select[name="unit"]')) {
      return
    }
    const form = target.closest<HTMLFormElement>('[data-stock-adjuster="true"]')
    if (form) {
      form.dataset.unitTouched = 'true'
      const selected = target.selectedOptions[0]
      const qtyInput = form.querySelector<HTMLInputElement>('input[name="qty"]')
      if (selected?.dataset.unitGroup === 'custom' && qtyInput) {
        const cur = qtyInput.value.trim()
        if (cur === '' || Number(cur) === 0) {
          qtyInput.value = '1'
          qtyInput.focus()
          qtyInput.select()
        }
      }
    }
  })

  document.addEventListener('submit', async (event) => {
    const form = (event.target as HTMLElement | null)?.closest<HTMLFormElement>(
      '[data-stock-adjuster="true"]',
    )
    if (!form) {
      return
    }
    event.preventDefault()

    const slug = form.dataset.slug || ''
    const rawMode = form.dataset.mode || ''
    if (rawMode !== 'add' && rawMode !== 'use' && rawMode !== 'set') {
      return
    }
    const mode: 'add' | 'use' | 'set' = rawMode
    const qtyInput = form.querySelector<HTMLInputElement>('input[name="qty"]')
    const unitSel = form.querySelector<HTMLSelectElement>('select[name="unit"]')
    const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]')

    const rawQty = qtyInput?.value.trim() || ''
    const unit = unitSel?.value || ''
    if (!slug || !rawQty) {
      qtyInput?.focus()
      return
    }

    const expression = unit ? `${rawQty} ${unit}` : rawQty
    if (submitBtn) {
      submitBtn.disabled = true
    }

    const res = await apiClient.post<{
      item: { slug: string; name: string; formattedQty: string; status: string; current_qty: number }
      transaction: { id: number; input_display: string }
    }>(`/api/inventory/items/${encodeURIComponent(slug)}/adjust`, {
      mode,
      expression,
    })

    if (submitBtn) {
      submitBtn.disabled = false
    }

    if (!res.ok || !res.data) {
      form.dispatchEvent(
        new CustomEvent('stock-adjust-error', {
          bubbles: true,
          detail: { error: res.error || 'Failed to update stock.' },
        }),
      )
      return
    }

    if (qtyInput) {
      qtyInput.value = ''
    }
    form.dataset.unitTouched = 'false'
    form.dataset.qtyTouched = 'false'
    if (form.dataset.resetModeOnSubmit === 'true') {
      setFormMode(form, '')
    }

    const { item, transaction } = res.data
    const escaped = CSS.escape(slug)
    const qtyEl = document.querySelector<HTMLElement>(
      `[data-item-qty="${escaped}"] strong, [data-detail-qty="true"]`,
    )
    if (qtyEl) {
      qtyEl.textContent = item.formattedQty
    }
    const statusEl = document.querySelector<HTMLElement>(
      `[data-item-status="${escaped}"] .inventory-status-pill, [data-detail-status="true"]`,
    )
    if (statusEl) {
      statusEl.className = `inventory-status-pill is-${item.status}`
      statusEl.textContent =
        item.status === 'out' ? 'Out' : item.status === 'low' ? 'Low' : 'In Stock'
    }

    form.dispatchEvent(
      new CustomEvent('stock-adjusted', {
        bubbles: true,
        detail: { item, transaction },
      }),
    )
  })
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initStockAdjusters)
  } else {
    initStockAdjusters()
  }
}
