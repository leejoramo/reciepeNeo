/**
 * @file Unobtrusive client controller for `/inventory` and `/inventory/:slug`.
 * Handles quick stock adjustments, undo, adding/editing items, aliases, custom unit conversions,
 * recipe rescanning, and Unmatched Review Inbox 1-click actions.
 */

import { apiClient } from './apiClient'
import { buildClientUrl } from './core'

function showStatus(msg: string, isError = false, undoTxIds?: number[]): void {
  const bar = document.querySelector<HTMLElement>('[data-inventory-status="true"]')
  if (!bar) {
    return
  }
  bar.hidden = false
  bar.classList.toggle('is-error', isError)
  bar.innerHTML = ''
  const span = document.createElement('span')
  span.textContent = msg
  bar.appendChild(span)

  if (!isError && undoTxIds && undoTxIds.length > 0) {
    const undoBtn = document.createElement('button')
    undoBtn.type = 'button'
    undoBtn.className = 'outline unmatched-inline-btn'
    undoBtn.textContent = 'Undo'
    undoBtn.addEventListener('click', async () => {
      undoBtn.disabled = true
      const res = await apiClient.post<{ undone: number }>('/api/inventory/undo', {
        txIds: undoTxIds,
      })
      if (res.ok) {
        window.location.reload()
      } else {
        showStatus(res.error || 'Failed to undo.', true)
      }
    })
    bar.appendChild(undoBtn)
  }
}

function initInventoryUi(): void {
  const page = document.querySelector<HTMLElement>(
    '[data-inventory-page="true"], [data-inventory-detail]',
  )
  if (!page) {
    return
  }

  const addDialog = document.getElementById('add-inventory-dialog') as HTMLDialogElement | null
  const addForm = page.querySelector<HTMLFormElement>('[data-add-item-form="true"]')
  page.addEventListener('stock-adjusted', (event) => {
    const detail = (event as CustomEvent<{
      item: { name: string; formattedQty: string }
      transaction: { id: number; input_display: string }
    }>).detail
    if (detail) {
      showStatus(
        `Updated ${detail.item.name} (${detail.transaction.input_display} -> ${detail.item.formattedQty}).`,
        false,
        [detail.transaction.id],
      )
    }
  })

  page.addEventListener('stock-adjust-error', (event) => {
    const detail = (event as CustomEvent<{ error: string }>).detail
    showStatus(detail?.error || 'Failed to update stock.', true)
  })

  // Bulk Update Mode (/inventory?mode=bulk)
  const bulkShell = page.querySelector<HTMLElement>('[data-bulk-update-shell="true"]')
  if (bulkShell) {
    const changedCountEl = bulkShell.querySelector<HTMLElement>('[data-bulk-changed-count="true"]')
    const applyBtn = bulkShell.querySelector<HTMLButtonElement>('[data-bulk-apply-btn="true"]')

    const parseSimpleQty = (raw: string): number | null => {
      const cleaned = raw.trim().replace(',', '.')
      if (!cleaned) {
        return null
      }
      const mixed = cleaned.match(/^(\d+)\s+(\d+)\/(\d+)$/)
      if (mixed && Number(mixed[3]) !== 0) {
        return Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3])
      }
      const frac = cleaned.match(/^(\d+)\/(\d+)$/)
      if (frac && Number(frac[2]) !== 0) {
        return Number(frac[1]) / Number(frac[2])
      }
      const n = Number(cleaned)
      return Number.isFinite(n) && n >= 0 ? n : null
    }

    const formatBaseClient = (qty: number, baseUnit: string): string => {
      const round = (v: number) => {
        const r = Math.round(v * 100) / 100
        return Object.is(r, -0) ? '0' : String(r)
      }
      if (baseUnit === 'g') {
        return Math.abs(qty) >= 1000 ? `${round(qty / 1000)} kg` : `${round(qty)} g`
      }
      if (baseUnit === 'ml') {
        return Math.abs(qty) >= 1000 ? `${round(qty / 1000)} L` : `${round(qty)} ml`
      }
      return round(qty)
    }

    const refreshBulkPreviews = () => {
      const mode = (bulkShell.dataset.bulkMode || 'add') as 'add' | 'set' | 'use'
      const rows = bulkShell.querySelectorAll<HTMLTableRowElement>('[data-bulk-row]')
      let changed = 0
      for (const row of rows) {
        const qtyInput = row.querySelector<HTMLInputElement>('[data-bulk-qty="true"]')
        const unitSel = row.querySelector<HTMLSelectElement>('[data-bulk-unit="true"]')
        const previewEl = row.querySelector<HTMLElement>('[data-bulk-preview="true"]')
        const val = parseSimpleQty(qtyInput?.value || '')
        if (val === null) {
          row.classList.remove('is-bulk-dirty')
          if (previewEl) {
            previewEl.textContent = '—'
          }
          continue
        }
        changed++
        row.classList.add('is-bulk-dirty')
        const factor = Number(unitSel?.selectedOptions[0]?.dataset.factor || 1)
        const current = Number(row.dataset.currentQty || 0)
        const baseUnit = row.dataset.baseUnit || 'g'
        const deltaBase = val * factor
        const nextQty =
          mode === 'add' ? current + deltaBase : mode === 'use' ? current - deltaBase : deltaBase
        if (previewEl) {
          previewEl.textContent = `→ ${formatBaseClient(nextQty, baseUnit)}`
        }
      }
      if (changedCountEl) {
        changedCountEl.textContent = `${changed} ${changed === 1 ? 'item' : 'items'} changed`
      }
      if (applyBtn) {
        applyBtn.disabled = changed === 0
        applyBtn.textContent = `Apply All (${changed})`
      }
    }

    bulkShell.addEventListener('input', (e) => {
      if ((e.target as HTMLElement | null)?.matches('[data-bulk-qty="true"]')) {
        refreshBulkPreviews()
      }
    })
    bulkShell.addEventListener('change', (e) => {
      const target = e.target as HTMLSelectElement | null
      if (target?.matches('[data-bulk-unit="true"]')) {
        const row = target.closest<HTMLElement>('[data-bulk-row]')
        if (row) {
          row.dataset.unitTouched = 'true'
          const selected = target.selectedOptions[0]
          const qtyInput = row.querySelector<HTMLInputElement>('[data-bulk-qty="true"]')
          if (selected?.dataset.unitGroup === 'custom' && qtyInput) {
            const cur = qtyInput.value.trim()
            if (cur === '' || Number(cur) === 0) {
              qtyInput.value = '1'
            }
          }
        }
        refreshBulkPreviews()
      }
    })
    bulkShell.addEventListener('keydown', (e) => {
      const target = e.target as HTMLElement | null
      if (e.key === 'Enter' && target?.matches('[data-bulk-qty="true"]')) {
        e.preventDefault()
        const inputs = Array.from(
          bulkShell.querySelectorAll<HTMLInputElement>('[data-bulk-qty="true"]'),
        )
        const idx = inputs.indexOf(target as HTMLInputElement)
        if (idx >= 0 && idx + 1 < inputs.length) {
          inputs[idx + 1].focus()
        }
      }
    })
    bulkShell.addEventListener('click', async (e) => {
      const modeBtn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(
        '[data-bulk-mode-btn]',
      )
      if (modeBtn) {
        const nextMode = (modeBtn.dataset.bulkModeBtn || 'add') as 'add' | 'set' | 'use'
        bulkShell.dataset.bulkMode = nextMode
        for (const b of bulkShell.querySelectorAll<HTMLButtonElement>('[data-bulk-mode-btn]')) {
          const active = b.dataset.bulkModeBtn === nextMode
          b.classList.toggle('is-active', active)
          b.setAttribute('aria-pressed', String(active))
        }
        for (const row of bulkShell.querySelectorAll<HTMLTableRowElement>('[data-bulk-row]')) {
          if (row.dataset.unitTouched === 'true') {
            continue
          }
          const sel = row.querySelector<HTMLSelectElement>('[data-bulk-unit="true"]')
          const targetUnit =
            nextMode === 'add'
              ? row.dataset.defaultReceiveUnit || ''
              : row.dataset.defaultCountUnit || ''
          if (sel && targetUnit && Array.from(sel.options).some((o) => o.value === targetUnit)) {
            sel.value = targetUnit
          }
        }
        refreshBulkPreviews()
        return
      }

      const actionBtn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-action]')
      if (!actionBtn) {
        return
      }
      if (actionBtn.dataset.action === 'bulk-fill-default') {
        const row = actionBtn.closest<HTMLTableRowElement>('[data-bulk-row]')
        if (!row) {
          return
        }
        const defQty = Number(row.dataset.defaultReceiveQty || 0)
        const defUnit = row.dataset.defaultReceiveUnit || ''
        const qtyInput = row.querySelector<HTMLInputElement>('[data-bulk-qty="true"]')
        const unitSel = row.querySelector<HTMLSelectElement>('[data-bulk-unit="true"]')
        if (unitSel && defUnit && Array.from(unitSel.options).some((o) => o.value === defUnit)) {
          unitSel.value = defUnit
        }
        if (qtyInput && defQty > 0) {
          const cur = parseSimpleQty(qtyInput.value) ?? 0
          const next = Math.round((cur + defQty) * 1000) / 1000
          qtyInput.value = String(next)
        }
        refreshBulkPreviews()
        return
      }
      if (actionBtn.dataset.action === 'clear-bulk-update') {
        for (const inp of bulkShell.querySelectorAll<HTMLInputElement>('[data-bulk-qty="true"]')) {
          inp.value = ''
        }
        refreshBulkPreviews()
        return
      }
      if (actionBtn.dataset.action === 'apply-bulk-update') {
        const mode = (bulkShell.dataset.bulkMode || 'add') as 'add' | 'set' | 'use'
        const entries: Array<{ slug: string; mode: 'add' | 'set' | 'use'; expression: string }> = []
        for (const row of bulkShell.querySelectorAll<HTMLTableRowElement>('[data-bulk-row]')) {
          const slug = row.dataset.bulkRow || ''
          const rawQty = row.querySelector<HTMLInputElement>('[data-bulk-qty="true"]')?.value.trim() || ''
          const unit = row.querySelector<HTMLSelectElement>('[data-bulk-unit="true"]')?.value || ''
          if (slug && rawQty) {
            entries.push({ slug, mode, expression: unit ? `${rawQty} ${unit}` : rawQty })
          }
        }
        if (entries.length === 0) {
          return
        }
        actionBtn.disabled = true
        const res = await apiClient.post<{
          updatedItems: Array<{ slug: string; current_qty: number; formattedQty: string }>
          transactionIds: number[]
          adjustedCount: number
        }>('/api/inventory/bulk-adjust', { entries })
        actionBtn.disabled = false
        if (!res.ok || !res.data) {
          showStatus(res.error || 'Failed to apply bulk updates.', true)
          return
        }
        for (const u of res.data.updatedItems) {
          const row = bulkShell.querySelector<HTMLTableRowElement>(
            `[data-bulk-row="${CSS.escape(u.slug)}"]`,
          )
          if (row) {
            row.dataset.currentQty = String(u.current_qty)
            const curCell = row.children[1]
            if (curCell) {
              curCell.textContent = u.formattedQty
            }
            const inp = row.querySelector<HTMLInputElement>('[data-bulk-qty="true"]')
            if (inp) {
              inp.value = ''
            }
          }
        }
        refreshBulkPreviews()
        showStatus(
          `Updated ${res.data.adjustedCount} inventory ${res.data.adjustedCount === 1 ? 'item' : 'items'}.`,
          false,
          res.data.transactionIds,
        )
      }
    })
  }

  const bulkBar = page.querySelector<HTMLElement>('[data-bulk-merge-bar="true"]')
  const bulkCountEl = page.querySelector<HTMLElement>('[data-bulk-merge-count="true"]')
  const bulkSubmitBtn = page.querySelector<HTMLButtonElement>('[data-bulk-merge-submit="true"]')
  const bulkClearBtn = page.querySelector<HTMLButtonElement>('[data-bulk-merge-clear="true"]')

  const syncBulkBar = () => {
    if (!bulkBar || !bulkCountEl) {
      return
    }
    const checked = page.querySelectorAll<HTMLInputElement>('[data-bulk-select-item]:checked')
    bulkCountEl.textContent =
      checked.length > 0 ? `${checked.length} selected` : 'Check items below to merge'
    if (bulkSubmitBtn) {
      bulkSubmitBtn.disabled = checked.length === 0
    }
    if (bulkClearBtn) {
      bulkClearBtn.hidden = checked.length === 0
    }
  }

  page.addEventListener('change', (event) => {
    const target = event.target as HTMLElement | null
    if (target?.matches('[data-bulk-select-item]')) {
      syncBulkBar()
    }
  })

  const updateAddPlaceholders = (unit: string) => {
    if (!addForm) {
      return
    }
    const qtyInput = addForm.querySelector<HTMLInputElement>('input[name="initialQtyExpression"]')
    const lowInput = addForm.querySelector<HTMLInputElement>('input[name="parExpression"]')
    if (unit === 'ml') {
      if (qtyInput) {
        qtyInput.placeholder = 'e.g. 1 gal, 2 L, 500 ml'
      }
      if (lowInput) {
        lowInput.placeholder = 'e.g. 1 qt, 500 ml'
      }
    } else if (unit === 'each') {
      if (qtyInput) {
        qtyInput.placeholder = 'e.g. 12, 2 dozen'
      }
      if (lowInput) {
        lowInput.placeholder = 'e.g. 6'
      }
    } else {
      if (qtyInput) {
        qtyInput.placeholder = 'e.g. 2.5 kg, 5 lb, 500 g'
      }
      if (lowInput) {
        lowInput.placeholder = 'e.g. 500 g, 1 lb'
      }
    }
  }

  addForm
    ?.querySelector<HTMLSelectElement>('select[name="baseUnit"]')
    ?.addEventListener('change', (e) => {
      updateAddPlaceholders((e.currentTarget as HTMLSelectElement).value)
    })

  const openAddDialog = (prefillName?: string, prefillUnit?: string) => {
    if (!addDialog || !addForm) {
      return
    }
    const nameInput = addForm.querySelector<HTMLInputElement>('input[name="name"]')
    const unitSelect = addForm.querySelector<HTMLSelectElement>('select[name="baseUnit"]')
    if (nameInput) {
      nameInput.value = prefillName || ''
    }
    if (unitSelect && prefillUnit) {
      unitSelect.value = prefillUnit
    }
    updateAddPlaceholders(unitSelect?.value || 'g')
    addDialog.showModal()
    nameInput?.focus()
  }

  addForm?.addEventListener('submit', async (event) => {
    event.preventDefault()
    const fd = new FormData(addForm)
    const res = await apiClient.post<{ item: { slug: string; name: string } }>(
      '/api/inventory/items',
      {
        name: String(fd.get('name') || ''),
        itemType: String(fd.get('itemType') || 'ingredient'),
        baseUnit: String(fd.get('baseUnit') || 'g'),
        initialQtyExpression: String(fd.get('initialQtyExpression') || '').trim(),
        parExpression: String(fd.get('parExpression') || '').trim(),
        notes: String(fd.get('notes') || ''),
      },
    )
    if (!res.ok) {
      showStatus(res.error || 'Failed to create ingredient.', true)
      return
    }
    addDialog?.close()
    window.location.reload()
  })

  page.querySelector<HTMLFormElement>('[data-pack-textarea-form]')?.addEventListener('submit', async (e) => {
    e.preventDefault()
    const form = e.currentTarget as HTMLFormElement
    const slug = form.dataset.packTextareaForm || ''
    const fd = new FormData(form)
    const res = await apiClient.put(`/api/inventory/items/${encodeURIComponent(slug)}/conversions`, {
      text: String(fd.get('text') || ''),
    })
    if (res.ok) {
      window.location.reload()
    } else {
      showStatus(res.error || 'Failed to save pack conversions.', true)
    }
  })

  page.querySelector<HTMLFormElement>('[data-add-alias-form]')?.addEventListener('submit', async (e) => {
    e.preventDefault()
    const form = e.currentTarget as HTMLFormElement
    const slug = form.dataset.addAliasForm || ''
    const fd = new FormData(form)
    const res = await apiClient.post(`/api/inventory/items/${encodeURIComponent(slug)}/aliases`, {
      alias: String(fd.get('alias') || ''),
    })
    if (res.ok) {
      window.location.reload()
    } else {
      showStatus(res.error || 'Failed to add alias.', true)
    }
  })

  const editForm = page.querySelector<HTMLFormElement>('[data-edit-item-form]')
  if (editForm) {
    const typeSelect = editForm.querySelector<HTMLSelectElement>('[data-item-type-select]')
    const unitSelect = editForm.querySelector<HTMLSelectElement>('[data-primary-unit-select]')
    const purchasedSec = editForm.querySelector<HTMLElement>('[data-item-type-section="purchased"]')
    const preparedSec = editForm.querySelector<HTMLElement>('[data-item-type-section="prepared"]')

    const syncTypeSections = () => {
      const t = typeSelect?.value || 'ingredient'
      if (purchasedSec) {
        purchasedSec.hidden = t !== 'ingredient' && t !== 'consumable'
      }
      if (preparedSec) {
        preparedSec.hidden = t !== 'prepared'
      }
    }

    const syncUnitLabels = () => {
      if (!unitSelect) {
        return
      }
      const opt = unitSelect.options[unitSelect.selectedIndex]
      const unitName = opt?.dataset.unitName || editForm.dataset.baseUnit || 'unit'
      const factor = Number(opt?.dataset.factor || 1) || 1
      editForm.dataset.unitFactor = String(factor)
      const parLbl = editForm.querySelector<HTMLElement>('[data-unit-label-par]')
      const wdLbl = editForm.querySelector<HTMLElement>('[data-unit-label-weekday]')
      const yieldLbl = editForm.querySelector<HTMLElement>('[data-unit-label-yield]')
      const sizeLbl = editForm.querySelector<HTMLElement>('[data-unit-label-size]')
      if (parLbl) {
        parLbl.textContent = `Default Par (in ${unitName})`
      }
      if (wdLbl) {
        wdLbl.textContent = `Different par by day of week (in ${unitName})`
      }
      if (yieldLbl) {
        yieldLbl.textContent = `1× Batch Yield (in ${unitName})`
      }
      if (sizeLbl) {
        sizeLbl.textContent = `Size per ${unitName} (optional)`
      }
    }

    typeSelect?.addEventListener('change', syncTypeSections)
    unitSelect?.addEventListener('change', syncUnitLabels)

    editForm.addEventListener('submit', async (e) => {
      e.preventDefault()
      const slug = editForm.dataset.editItemForm || ''
      const fd = new FormData(editForm)
      const rawDefQty = String(fd.get('defaultReceiveQty') || '').trim()
      const rawParQty = String(fd.get('parQty') || '').trim()
      const rawBatchYield = String(fd.get('batchYieldBaseQty') || '').trim()
      const unitFactor = Number(editForm.dataset.unitFactor || 1) || 1
      const weekdayPars: Record<number, number | null> = {}
      for (let day = 0; day <= 6; day++) {
        const rawDay = String(fd.get(`weekdayPar_${day}`) || '').trim()
        weekdayPars[day] = rawDay ? Number(rawDay) : null
      }
      const res = await apiClient.put(`/api/inventory/items/${encodeURIComponent(slug)}`, {
        name: String(fd.get('name') || ''),
        itemType: String(fd.get('itemType') || 'ingredient'),
        defaultReceiveQty:
          !rawDefQty || rawDefQty.toLowerCase() === 'x' ? null : Number(rawDefQty),
        defaultReceiveUnit: String(fd.get('defaultReceiveUnit') || '') || null,
        defaultCountUnit: String(fd.get('defaultCountUnit') || '') || null,
        unitFactor,
        containerSizeExpression: String(fd.get('containerSizeExpression') || '').trim(),
        parQty: rawParQty ? Number(rawParQty) : null,
        weekdayPars,
        sourceRecipeId: String(fd.get('sourceRecipeId') || '').trim() || null,
        batchYieldBaseQty: rawBatchYield ? Number(rawBatchYield) : null,
        locationId: fd.get('locationId') ? Number(fd.get('locationId')) : null,
        tags: String(fd.get('tags') || ''),
        notes: String(fd.get('notes') || ''),
      })
      if (res.ok) {
        window.location.reload()
      } else {
        showStatus(res.error || 'Failed to update settings.', true)
      }
    })
  }

  page.addEventListener('click', async (event) => {
    const btn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-action]')
    if (!btn) {
      return
    }
    const action = btn.dataset.action

    if (action === 'open-add-item') {
      openAddDialog()
      return
    }
    if (action === 'close-add-item') {
      addDialog?.close()
      return
    }
    if (action === 'prefill-create-item') {
      openAddDialog(btn.dataset.name, btn.dataset.baseUnit)
      return
    }
    if (action === 'rescan-recipes') {
      btn.disabled = true
      const res = await apiClient.post<{ recipesScanned: number; totalLines: number }>(
        '/api/inventory/rescan',
        {},
      )
      btn.disabled = false
      if (res.ok && res.data) {
        showStatus(`Rescanned ${res.data.recipesScanned} published recipes.`)
        window.setTimeout(() => window.location.reload(), 400)
      } else {
        showStatus(res.error || 'Failed to rescan recipes.', true)
      }
      return
    }
    if (action === 'quick-adjust') {
      const slug = btn.dataset.slug || ''
      const mode = (btn.dataset.mode || 'set') as 'add' | 'use' | 'set'
      const form = btn.closest<HTMLFormElement>('[data-quick-adjust-form]')
      const input = form?.querySelector<HTMLInputElement>('input[name="expression"]')
      const expression = input?.value.trim() || ''
      if (!slug || !expression) {
        showStatus('Enter a quantity (e.g. 500g, 2 bags, or 6) first.', true)
        input?.focus()
        return
      }
      btn.disabled = true
      const res = await apiClient.post<{
        item: { slug: string; name: string; formattedQty: string; status: string }
        transaction: { id: number; input_display: string }
      }>(`/api/inventory/items/${encodeURIComponent(slug)}/adjust`, { mode, expression })
      btn.disabled = false

      if (!res.ok || !res.data) {
        showStatus(res.error || 'Failed to update stock.', true)
        return
      }
      if (input) {
        input.value = ''
      }
      const qtyCell = page.querySelector<HTMLElement>(
        `[data-item-qty="${CSS.escape(slug)}"] strong, [data-detail-qty="true"]`,
      )
      if (qtyCell) {
        qtyCell.textContent = res.data.item.formattedQty
      }
      const statusPill = page.querySelector<HTMLElement>(
        `[data-item-status="${CSS.escape(slug)}"] .inventory-status-pill, [data-detail-status="true"]`,
      )
      if (statusPill) {
        statusPill.className = `inventory-status-pill is-${res.data.item.status}`
        statusPill.textContent =
          res.data.item.status === 'out'
            ? 'Out'
            : res.data.item.status === 'low'
              ? 'Low'
              : 'In Stock'
      }
      showStatus(
        `Updated ${res.data.item.name} (${res.data.transaction.input_display} -> ${res.data.item.formattedQty}).`,
        false,
        [res.data.transaction.id],
      )
      return
    }
    if (action === 'link-alias') {
      const card = btn.closest<HTMLElement>('[data-unmatched-card="true"]')
      const sel = card?.querySelector<HTMLSelectElement>('[data-alias-select="true"]')
      const slug = sel?.value || ''
      const alias = btn.dataset.alias || ''
      if (!slug || !alias) {
        showStatus('Choose an ingredient to link this alias to.', true)
        return
      }
      btn.disabled = true
      const res = await apiClient.post(`/api/inventory/items/${encodeURIComponent(slug)}/aliases`, {
        alias,
      })
      btn.disabled = false
      if (res.ok) {
        card?.remove()
        showStatus(`Linked "${alias}" as an alias.`)
      } else {
        showStatus(res.error || 'Failed to link alias.', true)
      }
      return
    }
    if (action === 'ignore-unmatched') {
      const card = btn.closest<HTMLElement>('[data-unmatched-card="true"]')
      btn.disabled = true
      const res = await apiClient.post('/api/inventory/unmatched/ignore', {
        normalizedText: btn.dataset.normalized || '',
        sampleRawLine: btn.dataset.sample || '',
      })
      btn.disabled = false
      if (res.ok) {
        card?.remove()
        showStatus('Added to "Ignore Always" across future rescans.')
      } else {
        showStatus(res.error || 'Failed to ignore line.', true)
      }
      return
    }
    if (action === 'unignore-line') {
      const normalizedText = btn.dataset.normalized || ''
      if (!normalizedText) {
        return
      }
      btn.disabled = true
      const res = await apiClient.post('/api/inventory/unmatched/unignore', { normalizedText })
      btn.disabled = false
      if (res.ok) {
        window.location.reload()
      } else {
        showStatus(res.error || 'Failed to restore line.', true)
      }
      return
    }
    if (action === 'fix-recipe-line') {
      btn.disabled = true
      const res = await apiClient.post('/api/inventory/unmatched/fix-recipe', {
        recipeId: btn.dataset.recipeId || '',
        rawLine: btn.dataset.rawLine || '',
        replacementLine: btn.dataset.replacement || '',
      })
      btn.disabled = false
      if (res.ok) {
        showStatus(`Fixed line in ${btn.dataset.recipeId}.`)
        window.setTimeout(() => window.location.reload(), 300)
      } else {
        showStatus(res.error || 'Failed to fix recipe line.', true)
      }
      return
    }
    if (action === 'toggle-merge-mode') {
      const nextOpen = !page.classList.contains('is-merge-mode')
      page.classList.toggle('is-merge-mode', nextOpen)
      if (bulkBar) {
        bulkBar.hidden = !nextOpen
      }
      const toggleBtn = page.querySelector<HTMLButtonElement>('[data-merge-toggle-btn="true"]')
      if (toggleBtn) {
        toggleBtn.setAttribute('aria-pressed', String(nextOpen))
        toggleBtn.textContent = nextOpen ? 'Done Merging' : 'Merge'
      }
      if (!nextOpen) {
        for (const cb of page.querySelectorAll<HTMLInputElement>('[data-bulk-select-item]:checked')) {
          cb.checked = false
        }
        syncBulkBar()
      }
      return
    }
    if (action === 'clear-bulk-select') {
      const boxes = page.querySelectorAll<HTMLInputElement>('[data-bulk-select-item]:checked')
      for (const cb of boxes) {
        cb.checked = false
      }
      syncBulkBar()
      return
    }
    if (action === 'bulk-merge-items') {
      const checked = Array.from(
        page.querySelectorAll<HTMLInputElement>('[data-bulk-select-item]:checked'),
      )
      const targetSel = page.querySelector<HTMLSelectElement>('[data-bulk-merge-target="true"]')
      const targetSlug = targetSel?.value || ''
      if (!targetSlug) {
        showStatus('Choose a target item to merge into.', true)
        targetSel?.focus()
        return
      }
      const sources = checked
        .map((cb) => ({
          slug: cb.dataset.bulkSelectItem || '',
          name: cb.dataset.bulkItemName || '',
        }))
        .filter((s) => s.slug && s.slug !== targetSlug)
      if (sources.length === 0) {
        showStatus('Select at least one other item (different from the target) to merge.', true)
        return
      }
      const targetLabel = targetSel?.selectedOptions[0]?.textContent || targetSlug
      const msg = `Merge ${sources.map((s) => `"${s.name}"`).join(', ')} into "${targetLabel}"?\n\nAliases, recipe links, compatible stock, conversions, and history will move to the target item.`
      if (!window.confirm(msg)) {
        return
      }
      btn.disabled = true
      const res = await apiClient.post<{
        target: { slug: string; name: string }
        mergedCount: number
        unitWarnings: string[]
      }>('/api/inventory/merge', {
        sourceSlugs: sources.map((s) => s.slug),
        targetSlug,
      })
      btn.disabled = false
      if (res.ok && res.data) {
        window.location.href = buildClientUrl(`/inventory/${encodeURIComponent(res.data.target.slug)}`)
      } else {
        showStatus(res.error || 'Failed to merge items.', true)
      }
      return
    }
    if (action === 'merge-single-item') {
      const sourceSlug = btn.dataset.sourceSlug || ''
      const sourceName = btn.dataset.sourceName || sourceSlug
      const targetSel = page.querySelector<HTMLSelectElement>('[data-merge-target-select="true"]')
      const targetSlug = targetSel?.value || ''
      if (!sourceSlug || !targetSlug) {
        showStatus('Choose a target item to merge into.', true)
        targetSel?.focus()
        return
      }
      const targetLabel = targetSel?.selectedOptions[0]?.textContent || targetSlug
      const msg = `Merge "${sourceName}" into "${targetLabel}"?\n\nIts aliases, recipe links, compatible stock, conversions, and history will move to the target item, and "${sourceName}" will be removed.`
      if (!window.confirm(msg)) {
        return
      }
      btn.disabled = true
      const res = await apiClient.post<{
        target: { slug: string; name: string }
        mergedCount: number
        unitWarnings: string[]
      }>('/api/inventory/merge', {
        sourceSlugs: [sourceSlug],
        targetSlug,
      })
      btn.disabled = false
      if (res.ok && res.data) {
        window.location.href = buildClientUrl(`/inventory/${encodeURIComponent(res.data.target.slug)}`)
      } else {
        showStatus(res.error || 'Failed to merge item.', true)
      }
      return
    }
    if (action === 'delete-item') {
      const slug = btn.dataset.slug || ''
      if (!slug || !window.confirm('Delete this inventory item?')) {
        return
      }
      const res = await apiClient.delete(`/api/inventory/items/${encodeURIComponent(slug)}`)
      if (res.ok) {
        window.location.href = buildClientUrl('/inventory')
      } else {
        showStatus(res.error || 'Failed to delete item.', true)
      }
      return
    }
    if (action === 'delete-conversion') {
      const id = btn.dataset.id || ''
      const res = await apiClient.delete(`/api/inventory/conversions/${encodeURIComponent(id)}`)
      if (res.ok) {
        window.location.reload()
      }
      return
    }
    if (action === 'delete-alias') {
      const id = btn.dataset.id || ''
      const res = await apiClient.delete(`/api/inventory/aliases/${encodeURIComponent(id)}`)
      if (res.ok) {
        window.location.reload()
      }
      return
    }
    if (action === 'undo-tx') {
      const txId = Number(btn.dataset.txId || 0)
      if (!txId) {
        return
      }
      btn.disabled = true
      const res = await apiClient.post('/api/inventory/undo', { txIds: [txId] })
      if (res.ok) {
        window.location.reload()
      } else {
        btn.disabled = false
        showStatus(res.error || 'Failed to undo transaction.', true)
      }
    }
  })

  // Locations Manager (Visual Tree + Markdown Outline) on /inventory?tab=locations
  const locManager = page.querySelector<HTMLElement>('[data-locations-manager="true"]')
  if (locManager) {
    const treePanel = locManager.querySelector<HTMLElement>('[data-loc-panel="tree"]')
    const mdPanel = locManager.querySelector<HTMLElement>('[data-loc-panel="markdown"]')
    const mdForm = locManager.querySelector<HTMLFormElement>('[data-locations-md-form="true"]')
    const mdTextarea = mdForm?.querySelector<HTMLTextAreaElement>('textarea[name="markdown"]')
    const mdPreviewEl = locManager.querySelector<HTMLElement>('[data-loc-md-preview="true"]')
    const treeList = locManager.querySelector<HTMLElement>('[data-locations-tree-list="true"]')

    locManager.addEventListener('click', async (event) => {
      const target = event.target as HTMLElement | null
      if (!target) {
        return
      }
      const modeTab = target.closest<HTMLButtonElement>('[data-loc-mode-tab]')
      if (modeTab) {
        const mode = modeTab.dataset.locModeTab
        locManager.querySelectorAll<HTMLButtonElement>('[data-loc-mode-tab]').forEach((b) => {
          const active = b.dataset.locModeTab === mode
          b.classList.toggle('is-active', active)
          b.setAttribute('aria-selected', active ? 'true' : 'false')
        })
        if (treePanel) {
          treePanel.hidden = mode !== 'tree'
        }
        if (mdPanel) {
          mdPanel.hidden = mode !== 'markdown'
        }
        return
      }

      const btn = target.closest<HTMLButtonElement>('[data-action]')
      if (!btn) {
        return
      }
      const action = btn.dataset.action

      if (action === 'preview-loc-md' && mdTextarea && mdPreviewEl) {
        const res = await apiClient.post<{
          added: string[]
          kept: string[]
          removedEmpty: Array<{ fullPath: string }>
          removedInUse: Array<{ fullPath: string; itemCount: number; templateCount: number }>
          totalInOutline: number
        }>('/api/inventory/locations/markdown/preview', { markdown: mdTextarea.value })
        if (!res.ok || !res.data) {
          showStatus(res.error || 'Could not preview outline.', true)
          return
        }
        const d = res.data
        const parts: string[] = [
          `<strong>${d.totalInOutline} location(s) in outline</strong>`,
          `+${d.added.length} new`,
          `${d.kept.length} kept`,
        ]
        if (d.removedEmpty.length > 0) {
          parts.push(`−${d.removedEmpty.length} empty removed`)
        }
        let warnHtml = ''
        if (d.removedInUse.length > 0) {
          const list = d.removedInUse
            .map((r) => `${r.fullPath} (${r.itemCount} items, ${r.templateCount} checklists)`)
            .join('; ')
          warnHtml = `<div class="tasks-pill is-warn" style="margin-top:0.4rem;">⚠ In-use locations removed (will unassign items): ${list}</div>`
        }
        mdPreviewEl.innerHTML = `${parts.join(' · ')}${warnHtml}`
        mdPreviewEl.hidden = false
        return
      }

      const locId = Number(btn.dataset.locId || 0)
      if (!locId) {
        return
      }

      if (action === 'loc-rename') {
        const currentName = btn.dataset.locName || ''
        const nextName = window.prompt('Rename location (preserves all linked items):', currentName)
        if (!nextName || nextName.trim() === currentName) {
          return
        }
        const res = await apiClient.patch(`/api/inventory/locations/${locId}`, { name: nextName.trim() })
        if (res.ok) {
          window.location.reload()
        } else {
          showStatus(res.error || 'Failed to rename location.', true)
        }
        return
      }

      if (action === 'loc-add-child') {
        const parentName = btn.dataset.locName || 'location'
        const depth = Number(btn.dataset.locDepth || 1)
        const nextType = depth === 1 ? 'unit' : depth === 2 ? 'shelf' : 'bin'
        const childName = window.prompt(`Add sub-location inside "${parentName}":`)
        if (!childName || !childName.trim()) {
          return
        }
        const res = await apiClient.post('/api/inventory/locations', {
          name: childName.trim(),
          locationType: nextType,
          parentId: locId,
        })
        if (res.ok) {
          window.location.reload()
        } else {
          showStatus(res.error || 'Failed to add sub-location.', true)
        }
        return
      }

      if (action === 'loc-delete') {
        const locPath = btn.dataset.locPath || 'this location'
        let res = await apiClient.delete(`/api/inventory/locations/${locId}`)
        if (res.status === 409) {
          if (!window.confirm(`${res.error || `Delete "${locPath}"?`}\n\nProceed and unassign affected items?`)) {
            return
          }
          res = await apiClient.delete(`/api/inventory/locations/${locId}?force=1`)
        }
        if (res.ok) {
          window.location.reload()
        } else {
          showStatus(res.error || 'Failed to delete location.', true)
        }
        return
      }

      if ((action === 'loc-move-up' || action === 'loc-move-down') && treeList) {
        const rows = Array.from(treeList.querySelectorAll<HTMLElement>('[data-location-id]'))
        const idx = rows.findIndex((r) => Number(r.dataset.locationId) === locId)
        if (idx < 0) {
          return
        }
        const swapIdx = action === 'loc-move-up' ? idx - 1 : idx + 1
        if (swapIdx < 0 || swapIdx >= rows.length) {
          return
        }
        const orderedIds = rows.map((r) => Number(r.dataset.locationId))
        const tmp = orderedIds[idx]!
        orderedIds[idx] = orderedIds[swapIdx]!
        orderedIds[swapIdx] = tmp
        const res = await apiClient.post('/api/inventory/locations/reorder', { orderedIds })
        if (res.ok) {
          window.location.reload()
        } else {
          showStatus(res.error || 'Failed to reorder locations.', true)
        }
      }
    })

    locManager
      .querySelector<HTMLFormElement>('[data-add-root-location-form="true"]')
      ?.addEventListener('submit', async (event) => {
        event.preventDefault()
        const form = event.currentTarget as HTMLFormElement
        const fd = new FormData(form)
        const name = String(fd.get('name') || '').trim()
        if (!name) {
          return
        }
        const res = await apiClient.post('/api/inventory/locations', { name, locationType: 'room' })
        if (res.ok) {
          window.location.reload()
        } else {
          showStatus(res.error || 'Failed to create room.', true)
        }
      })

    mdForm?.addEventListener('submit', async (event) => {
      event.preventDefault()
      if (!mdTextarea) {
        return
      }
      let res = await apiClient.put('/api/inventory/locations/markdown', {
        markdown: mdTextarea.value,
        confirmUnlink: false,
      })
      if (res.status === 409) {
        if (!window.confirm(`${res.error || 'Some removed locations have items assigned.'}\n\nSave anyway and unassign those items?`)) {
          return
        }
        res = await apiClient.put('/api/inventory/locations/markdown', {
          markdown: mdTextarea.value,
          confirmUnlink: true,
        })
      }
      if (res.ok) {
        window.location.reload()
      } else {
        showStatus(res.error || 'Failed to save Markdown outline.', true)
      }
    })
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initInventoryUi)
  } else {
    initInventoryUi()
  }
}
