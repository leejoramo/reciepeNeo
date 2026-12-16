/**
 * @file Interactive client controller for recipe page inventory highlights (click-to-inspect/adjust
 * popover) and the 1-click scale-aware "Made This" production deduction dialog with Undo.
 */

import { apiClient } from './apiClient'
import { buildClientUrl } from './core'
import { configureStockAdjuster, type DynamicUnitOption } from './stock-adjuster'

const STANDARD_UNITS_CLIENT: Record<string, DynamicUnitOption[]> = {
  g: [
    { value: 'kg', label: 'kg', toBaseFactor: 1000, group: 'standard' },
    { value: 'g', label: 'g', toBaseFactor: 1, group: 'standard' },
    { value: 'lb', label: 'lb', toBaseFactor: 453.59237, group: 'standard' },
    { value: 'oz', label: 'oz', toBaseFactor: 28.349523125, group: 'standard' },
  ],
  ml: [
    { value: 'l', label: 'L', toBaseFactor: 1000, group: 'standard' },
    { value: 'ml', label: 'ml', toBaseFactor: 1, group: 'standard' },
    { value: 'gal', label: 'gal', toBaseFactor: 3785.411784, group: 'standard' },
    { value: 'qt', label: 'qt', toBaseFactor: 946.352946, group: 'standard' },
    { value: 'cup', label: 'cup', toBaseFactor: 236.5882365, group: 'standard' },
    { value: 'fl oz', label: 'fl oz', toBaseFactor: 29.5735295625, group: 'standard' },
    { value: 'tbsp', label: 'tbsp', toBaseFactor: 14.78676478125, group: 'standard' },
    { value: 'tsp', label: 'tsp', toBaseFactor: 4.92892159375, group: 'standard' },
  ],
  each: [
    { value: 'each', label: 'each', toBaseFactor: 1, group: 'standard' },
    { value: 'dozen', label: 'dozen', toBaseFactor: 12, group: 'standard' },
  ],
}

interface PreviewLineDto {
  linkId: number
  itemId: number
  itemSlug: string
  itemName: string
  baseUnit: string
  rawLine: string
  scaledAmountDisplay: string
  deductBaseQty: number | null
  deductFormatted: string | null
  currentQty: number
  currentFormatted: string
  projectedQty: number | null
  projectedFormatted: string | null
  altGroup: string | null
  isDefault: boolean
  isOptional: boolean
  unestimatedReason: string | null
}

function getBasePath(): string {
  return document.querySelector<HTMLMetaElement>('meta[name="app-base-path"]')?.content || ''
}

function showRecipeInvBanner(msg: string, isError = false, undoTxIds?: number[]): void {
  const banner = document.querySelector<HTMLElement>('[data-recipe-inv-banner="true"]')
  if (!banner) {
    return
  }
  banner.hidden = false
  banner.classList.toggle('is-error', isError)
  banner.innerHTML = ''
  const text = document.createElement('span')
  text.textContent = msg
  banner.appendChild(text)

  if (!isError && undoTxIds && undoTxIds.length > 0) {
    const undoBtn = document.createElement('button')
    undoBtn.type = 'button'
    undoBtn.className = 'outline unmatched-inline-btn'
    undoBtn.textContent = 'Undo'
    undoBtn.addEventListener('click', async () => {
      undoBtn.disabled = true
      const res = await apiClient.post('/api/inventory/undo', { txIds: undoTxIds })
      if (res.ok) {
        window.location.reload()
      } else {
        showRecipeInvBanner(res.error || 'Failed to undo.', true)
      }
    })
    banner.appendChild(undoBtn)
  }
}

function initRecipeInventory(): void {
  const inspectDialog = document.getElementById(
    'ingredient-inspect-dialog',
  ) as HTMLDialogElement | null
  const madeThisDialog = document.getElementById(
    'made-this-dialog',
  ) as HTMLDialogElement | null
  const madeThisBody = document.querySelector<HTMLElement>('[data-made-this-body="true"]')
  const madeThisForm = document.querySelector<HTMLFormElement>('[data-made-this-form="true"]')

  let activeRecipeId = ''
  let activeScale = 1

  inspectDialog?.addEventListener('stock-adjusted', (event) => {
    const detail = (event as CustomEvent<{
      item: { slug: string; name: string; formattedQty: string; status: string }
      transaction: { id: number }
    }>).detail
    if (!detail) {
      return
    }
    inspectDialog.close()
    const pills = document.querySelectorAll<HTMLButtonElement>(
      `[data-inv-slug="${CSS.escape(detail.item.slug)}"]`,
    )
    for (const p of pills) {
      p.dataset.invQty = detail.item.formattedQty
      p.dataset.invStatus = detail.item.status
      p.className = `inv-ingredient-hl is-${detail.item.status}`
      p.title = `${detail.item.name} · ${detail.item.status === 'out' ? 'Out of stock' : `${detail.item.formattedQty} on hand`}`
      const existingIcon = p.querySelector('.inv-out-icon')
      if (detail.item.status === 'out' && !existingIcon) {
        p.insertAdjacentHTML(
          'beforeend',
          '<svg class="inv-out-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="5.6" y1="5.6" x2="18.4" y2="18.4"/></svg>',
        )
      } else if (detail.item.status !== 'out' && existingIcon) {
        existingIcon.remove()
      }
    }
    showRecipeInvBanner(
      `Updated ${detail.item.name} -> ${detail.item.formattedQty}.`,
      false,
      [detail.transaction.id],
    )
  })

  inspectDialog?.addEventListener('stock-adjust-error', (event) => {
    const detail = (event as CustomEvent<{ error: string }>).detail
    showRecipeInvBanner(detail?.error || 'Failed to adjust stock.', true)
  })

  document.addEventListener('click', async (event) => {
    const btn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-action]')
    if (!btn) {
      return
    }
    const action = btn.dataset.action

    if (action === 'inspect-ingredient' && inspectDialog) {
      const slug = btn.dataset.invSlug || ''
      const name = btn.dataset.invName || ''
      const qty = btn.dataset.invQty || ''
      const status = btn.dataset.invStatus || 'ok'
      const baseUnit = btn.dataset.invUnit || 'g'
      const loc = btn.dataset.invLocation || ''

      const titleEl = inspectDialog.querySelector<HTMLElement>('[data-inspect-title="true"]')
      const metaEl = inspectDialog.querySelector<HTMLElement>('[data-inspect-meta="true"]')
      const linkEl = inspectDialog.querySelector<HTMLAnchorElement>('[data-inspect-link="true"]')
      const adjusterForm = inspectDialog.querySelector<HTMLFormElement>(
        '[data-stock-adjuster="true"]',
      )

      if (titleEl) {
        titleEl.textContent = name
      }
      if (metaEl) {
        const statusText = status === 'out' ? 'Out of stock' : status === 'low' ? 'Low stock' : 'In stock'
        metaEl.textContent = `${qty} on hand · ${statusText}${loc ? ` · ${loc}` : ''}`
      }
      if (linkEl) {
        linkEl.href = `${getBasePath()}/inventory/${encodeURIComponent(slug)}`
      }

      if (adjusterForm) {
        const fallbackUnit = baseUnit === 'g' ? 'kg' : baseUnit === 'ml' ? 'l' : 'each'
        configureStockAdjuster(adjusterForm, {
          slug,
          defaultMode: 'set',
          defaultReceiveUnit: fallbackUnit,
          defaultCountUnit: fallbackUnit,
          unitOptions: STANDARD_UNITS_CLIENT[baseUnit] ?? STANDARD_UNITS_CLIENT.each,
        })
      }

      inspectDialog.showModal()

      // Lazily hydrate custom pack units and configured defaults from API
      if (adjusterForm && slug) {
        const res = await apiClient.get<{
          item: {
            base_unit: string
            default_receive_unit: string | null
            default_count_unit: string | null
          }
          conversions: Array<{ unit_name: string; to_base_factor: number; display_amount: string }>
        }>(`/api/inventory/items/${encodeURIComponent(slug)}`)
        if (res.ok && res.data) {
          const bUnit = res.data.item.base_unit
          const fallbackUnit = bUnit === 'g' ? 'kg' : bUnit === 'ml' ? 'l' : 'each'
          const customOpts: DynamicUnitOption[] = res.data.conversions.map((c) => ({
            value: c.unit_name,
            label: c.unit_name.includes('(')
              ? c.unit_name
              : `${c.unit_name} (${c.display_amount || `${c.to_base_factor} ${bUnit}`})`,
            toBaseFactor: c.to_base_factor,
            group: 'custom',
          }))
          const customNames = new Set(customOpts.map((c) => c.value))
          const stdOpts = (STANDARD_UNITS_CLIENT[bUnit] ?? STANDARD_UNITS_CLIENT.each).filter(
            (u) => !customNames.has(u.value),
          )
          configureStockAdjuster(adjusterForm, {
            slug,
            defaultMode: 'set',
            defaultReceiveUnit: res.data.item.default_receive_unit || fallbackUnit,
            defaultCountUnit: res.data.item.default_count_unit || fallbackUnit,
            unitOptions: [...customOpts, ...stdOpts],
          })
        }
      }
      return
    }

    if (action === 'close-inspect-ingredient') {
      inspectDialog?.close()
      return
    }

    if (action === 'open-made-this' && madeThisDialog && madeThisBody) {
      activeRecipeId = btn.dataset.recipeId || ''
      activeScale = Number(btn.dataset.scale || 1)
      if (!activeRecipeId) {
        return
      }
      madeThisBody.innerHTML = '<p>Calculating estimated usage...</p>'
      madeThisDialog.showModal()

      const segments = activeRecipeId.split('/').map((s) => encodeURIComponent(s))
      const res = await apiClient.get<{
        scale: number
        lines: PreviewLineDto[]
        producedItem?: {
          itemId: number
          itemName: string
          baseUnit: string
          friendlyUnitName: string
          friendlyUnitFactor: number
          suggestedAddBaseQty: number | null
          suggestedAddInFriendlyUnit: number | null
          suggestedAddFormatted: string | null
          batchLabel: string
        } | null
      }>(
        `/api/inventory/recipes/${segments.join('/')}/preview?scale=${encodeURIComponent(String(activeScale))}`,
      )
      if (!res.ok || !res.data) {
        madeThisBody.innerHTML = `<p class="field-error">${res.error || 'Could not load preview.'}</p>`
        return
      }

      const convertible = res.data.lines.filter((l) => l.deductBaseQty !== null)
      const unestimated = res.data.lines.filter((l) => l.deductBaseQty === null)
      madeThisBody.innerHTML = ''

      const intro = document.createElement('p')
      intro.className = 'inventory-help-text'
      intro.textContent = `Scale: ${res.data.scale}× · Uncheck anything you skipped, or click Deduct & Log.`
      madeThisBody.appendChild(intro)

      if (res.data.producedItem) {
        const pi = res.data.producedItem
        const prodWrap = document.createElement('div')
        prodWrap.className = 'made-this-produced-box'
        const prodLabel = document.createElement('label')
        prodLabel.className = 'made-this-row'
        const prodCb = document.createElement('input')
        prodCb.type = 'checkbox'
        prodCb.checked = Boolean(pi.suggestedAddInFriendlyUnit && pi.suggestedAddInFriendlyUnit > 0)
        prodCb.dataset.produceOutput = 'true'
        prodCb.dataset.itemId = String(pi.itemId)
        prodCb.dataset.unitFactor = String(pi.friendlyUnitFactor || 1)
        prodCb.dataset.unitName = pi.friendlyUnitName || pi.baseUnit
        prodLabel.appendChild(prodCb)

        const prodText = document.createElement('span')
        prodText.textContent = `Add finished ${pi.itemName} to stock: `
        prodLabel.appendChild(prodText)

        const prodQty = document.createElement('input')
        prodQty.type = 'number'
        prodQty.step = 'any'
        prodQty.min = '0'
        prodQty.value =
          pi.suggestedAddInFriendlyUnit !== null ? String(pi.suggestedAddInFriendlyUnit) : ''
        prodQty.dataset.produceQty = 'true'
        prodQty.className = 'tasks-par-input'
        prodLabel.appendChild(prodQty)

        const unitSpan = document.createElement('span')
        unitSpan.textContent = ` ${pi.friendlyUnitName || pi.baseUnit}`
        prodLabel.appendChild(unitSpan)

        prodWrap.appendChild(prodLabel)
        madeThisBody.appendChild(prodWrap)
      }

      if (convertible.length === 0) {
        const empty = document.createElement('p')
        empty.textContent = 'No convertible matched ingredients found for this recipe yet.'
        madeThisBody.appendChild(empty)
      } else {
        const list = document.createElement('ul')
        list.className = 'made-this-list'
        for (const line of convertible) {
          const li = document.createElement('li')
          const label = document.createElement('label')
          label.className = 'made-this-row'

          const cb = document.createElement('input')
          cb.type = 'checkbox'
          cb.checked = line.isDefault && !line.isOptional
          cb.dataset.itemId = String(line.itemId)
          cb.dataset.deductBase = String(line.deductBaseQty)
          cb.dataset.inputDisplay = `-${line.scaledAmountDisplay}`
          label.appendChild(cb)

          const info = document.createElement('span')
          const optTag = line.isOptional ? ' (optional)' : ''
          info.textContent = `${line.itemName}${optTag}: −${line.deductFormatted} (${line.currentFormatted} → ${line.projectedFormatted})`
          label.appendChild(info)

          li.appendChild(label)
          list.appendChild(li)
        }
        madeThisBody.appendChild(list)
      }

      if (unestimated.length > 0) {
        const noteHeading = document.createElement('p')
        noteHeading.className = 'inventory-help-text'
        noteHeading.textContent = 'Not estimated (no deduction):'
        madeThisBody.appendChild(noteHeading)

        const ul = document.createElement('ul')
        ul.className = 'made-this-unestimated'
        for (const u of unestimated) {
          const li = document.createElement('li')
          li.textContent = `${u.itemName} (${u.unestimatedReason || 'unmeasured'})`
          ul.appendChild(li)
        }
        madeThisBody.appendChild(ul)
      }
      return
    }

    if (action === 'close-made-this') {
      madeThisDialog?.close()
    }
  })

  madeThisForm?.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (!activeRecipeId || !madeThisBody) {
      return
    }
    const checked = Array.from(
      madeThisBody.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked'),
    ).filter((cb) => !cb.dataset.produceOutput)
    const selections = checked.map((cb) => ({
      itemId: Number(cb.dataset.itemId),
      deductBaseQty: Number(cb.dataset.deductBase),
      inputDisplay: cb.dataset.inputDisplay || '',
    }))

    const prodCb = madeThisBody.querySelector<HTMLInputElement>('input[data-produce-output="true"]')
    const prodQtyInput = madeThisBody.querySelector<HTMLInputElement>('input[data-produce-qty="true"]')
    const prodEnteredQty = prodQtyInput ? Number(prodQtyInput.value) : 0
    const prodFactor = Number(prodCb?.dataset.unitFactor || 1) || 1
    const prodUnitName = prodCb?.dataset.unitName || ''
    const produceOutput =
      prodCb?.checked && prodEnteredQty > 0
        ? {
            itemId: Number(prodCb.dataset.itemId),
            addBaseQty: Math.round(prodEnteredQty * prodFactor * 1000) / 1000,
            inputDisplay: prodUnitName ? `+${prodEnteredQty} ${prodUnitName}` : undefined,
          }
        : null

    const submitBtn = madeThisForm.querySelector<HTMLButtonElement>('button[type="submit"]')
    if (submitBtn) {
      submitBtn.disabled = true
    }
    const segments = activeRecipeId.split('/').map((s) => encodeURIComponent(s))
    const res = await apiClient.post<{
      transactionIds: number[]
      deductedCount: number
      producedTxId?: number | null
    }>(
      `/api/inventory/recipes/${segments.join('/')}/produce`,
      { scale: activeScale, selections, ...(produceOutput ? { produceOutput } : {}) },
    )
    if (submitBtn) {
      submitBtn.disabled = false
    }
    madeThisDialog?.close()

    if (res.ok && res.data) {
      const stockMsg = res.data.producedTxId ? ' + added finished item to stock' : ''
      showRecipeInvBanner(
        `Logged production (${activeScale}×) — deducted ${res.data.deductedCount} ingredient${res.data.deductedCount === 1 ? '' : 's'}${stockMsg}.`,
        false,
        res.data.transactionIds,
      )
    } else {
      showRecipeInvBanner(res.error || 'Failed to log production.', true)
    }
  })

  // Render active task banner when arriving from /tasks (?workItemId=<id>)
  const workItemParam = new URLSearchParams(window.location.search).get('workItemId')
  const workItemId = workItemParam ? Number.parseInt(workItemParam, 10) : 0
  if (Number.isInteger(workItemId) && workItemId > 0) {
    void apiClient
      .get<{ item: { id: number; title: string; state: string; version: number; batches: number | null } }>(
        `/api/tasks/items/${workItemId}`,
      )
      .then((res) => {
        if (!res.ok || !res.data?.item) {
          return
        }
        const item = res.data.item
        const main = document.querySelector('main')
        if (!main) {
          return
        }
        const banner = document.createElement('div')
        banner.className = 'recipe-task-banner'
        const label = document.createElement('span')
        label.innerHTML = `<strong>Active Task:</strong> ${item.title}${item.batches ? ` (${item.batches} batch${item.batches === 1 ? '' : 'es'})` : ''}`
        const actions = document.createElement('div')
        actions.style.display = 'flex'
        actions.style.gap = '0.45rem'

        const backLink = document.createElement('a')
        backLink.href = buildClientUrl('/tasks')
        backLink.className = 'outline tasks-btn-sm'
        backLink.textContent = '← Tasks'
        actions.appendChild(backLink)

        if (item.state === 'open') {
          const doneBtn = document.createElement('button')
          doneBtn.type = 'button'
          doneBtn.className = 'tasks-btn-primary tasks-btn-sm'
          doneBtn.textContent = '✓ Mark Task Done'
          doneBtn.addEventListener('click', async () => {
            doneBtn.disabled = true
            const doneRes = await apiClient.put(`/api/tasks/items/${item.id}/state`, {
              state: 'done',
              version: item.version,
            })
            if (doneRes.ok) {
              doneBtn.textContent = '✓ Done!'
            } else {
              doneBtn.disabled = false
            }
          })
          actions.appendChild(doneBtn)
        }
        banner.appendChild(label)
        banner.appendChild(actions)
        main.prepend(banner)
      })
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initRecipeInventory)
  } else {
    initRecipeInventory()
  }
}
