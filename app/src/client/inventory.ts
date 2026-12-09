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

  const updateAddPlaceholders = (unit: string) => {
    if (!addForm) {
      return
    }
    const qtyInput = addForm.querySelector<HTMLInputElement>('input[name="initialQtyExpression"]')
    const lowInput = addForm.querySelector<HTMLInputElement>('input[name="lowStockExpression"]')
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
        baseUnit: String(fd.get('baseUnit') || 'g'),
        initialQtyExpression: String(fd.get('initialQtyExpression') || '').trim(),
        lowStockExpression: String(fd.get('lowStockExpression') || '').trim(),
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

  page.querySelector<HTMLFormElement>('[data-add-conversion-form]')?.addEventListener('submit', async (e) => {
    e.preventDefault()
    const form = e.currentTarget as HTMLFormElement
    const slug = form.dataset.addConversionForm || ''
    const fd = new FormData(form)
    const res = await apiClient.post(`/api/inventory/items/${encodeURIComponent(slug)}/conversions`, {
      unitName: String(fd.get('unitName') || ''),
      toBaseFactor: Number(fd.get('toBaseFactor') || 0),
    })
    if (res.ok) {
      window.location.reload()
    } else {
      showStatus(res.error || 'Failed to save conversion.', true)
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

  page.querySelector<HTMLFormElement>('[data-edit-item-form]')?.addEventListener('submit', async (e) => {
    e.preventDefault()
    const form = e.currentTarget as HTMLFormElement
    const slug = form.dataset.editItemForm || ''
    const fd = new FormData(form)
    const res = await apiClient.put(`/api/inventory/items/${encodeURIComponent(slug)}`, {
      name: String(fd.get('name') || ''),
      lowStockThreshold: fd.get('lowStockThreshold') ? Number(fd.get('lowStockThreshold')) : null,
      locationId: fd.get('locationId') ? Number(fd.get('locationId')) : null,
      notes: String(fd.get('notes') || ''),
    })
    if (res.ok) {
      window.location.reload()
    } else {
      showStatus(res.error || 'Failed to update settings.', true)
    }
  })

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
        showStatus('Line ignored across future rescans.')
      } else {
        showStatus(res.error || 'Failed to ignore line.', true)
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
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initInventoryUi)
  } else {
    initInventoryUi()
  }
}
