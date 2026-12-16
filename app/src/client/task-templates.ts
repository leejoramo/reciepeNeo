/**
 * @file Checklist template manager & step-builder controller for `/tasks/templates`.
 */

import type { ChecklistTemplate, TaskLinkOptions, WorkLinkType } from '@/modules/tasks/types'
import { apiClient } from './apiClient'
import { buildClientUrl } from './core'

interface DraftStep {
  title: string
  notes: string
  linkType: WorkLinkType | null
  linkTarget: string | null
  linkMeta: Record<string, unknown>
}

interface EditorConfig {
  template: ChecklistTemplate | null
  linkOptions: TaskLinkOptions
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function showBanner(el: HTMLElement | null, msg: string, isError = false): void {
  if (!el) {
    return
  }
  el.textContent = msg
  el.classList.toggle('is-error', isError)
  el.hidden = !msg
}

function initTemplatesList(): void {
  const page = document.querySelector<HTMLElement>('[data-tasks-page="templates"]')
  if (!page) {
    return
  }
  const statusEl = page.querySelector<HTMLElement>('[data-tpl-status]')
  const listEl = page.querySelector<HTMLElement>('[data-sortable-templates]')

  // Lightweight drag-and-drop reorder on template cards
  if (listEl) {
    let dragged: HTMLElement | null = null
    listEl.querySelectorAll<HTMLElement>('[data-template-id]').forEach((card) => {
      card.draggable = true
      card.addEventListener('dragstart', () => {
        dragged = card
        card.classList.add('is-dragging')
      })
      card.addEventListener('dragend', async () => {
        card.classList.remove('is-dragging')
        dragged = null
        const orderedIds = Array.from(listEl.querySelectorAll<HTMLElement>('[data-template-id]'))
          .map((el) => Number(el.dataset.templateId))
          .filter((n) => n > 0)
        const res = await apiClient.post('/api/tasks/templates/reorder', { orderedIds })
        if (res.ok) {
          showBanner(statusEl, 'Order saved')
        } else {
          showBanner(statusEl, res.error || 'Failed to save order', true)
        }
      })
      card.addEventListener('dragover', (e) => {
        e.preventDefault()
        if (!dragged || dragged === card) {
          return
        }
        const rect = card.getBoundingClientRect()
        const after = e.clientY > rect.top + rect.height / 2
        if (after) {
          card.after(dragged)
        } else {
          card.before(dragged)
        }
      })
    })
  }

  page.addEventListener('click', async (event) => {
    const btn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-action]')
    if (!btn) {
      return
    }
    const action = btn.dataset.action
    const id = Number(btn.dataset.templateId)

    if (action === 'start-template' && id) {
      const res = await apiClient.post(`/api/tasks/templates/${id}/start`, {})
      if (res.ok) {
        window.location.href = buildClientUrl('/tasks')
      } else {
        showBanner(statusEl, res.error || 'Could not start checklist', true)
      }
      return
    }

    if (action === 'toggle-template-active' && id) {
      const nextActive = btn.dataset.active !== '1'
      const res = await apiClient.patch(`/api/tasks/templates/${id}`, { isActive: nextActive })
      if (res.ok) {
        window.location.reload()
      } else {
        showBanner(statusEl, res.error || 'Failed to update template', true)
      }
      return
    }

    if (action === 'delete-template' && id) {
      const title = btn.dataset.title || 'this checklist'
      if (!window.confirm(`Delete "${title}"? Past completion history will be kept.`)) {
        return
      }
      const res = await apiClient.delete(`/api/tasks/templates/${id}`)
      if (res.ok) {
        window.location.reload()
      } else {
        showBanner(statusEl, res.error || 'Failed to delete template', true)
      }
      return
    }

    if (action === 'delete-reason') {
      const code = btn.dataset.code || ''
      if (!code) {
        return
      }
      const res = await apiClient.delete(`/api/tasks/reasons/${encodeURIComponent(code)}`)
      if (res.ok) {
        window.location.reload()
      } else {
        showBanner(statusEl, res.error || 'Failed to remove reason', true)
      }
    }
  })

  page
    .querySelector<HTMLFormElement>('[data-add-reason-form]')
    ?.addEventListener('submit', async (event) => {
      event.preventDefault()
      const form = event.currentTarget as HTMLFormElement
      const fd = new FormData(form)
      const label = String(fd.get('label') || '').trim()
      if (!label) {
        return
      }
      const res = await apiClient.post('/api/tasks/reasons', { label })
      if (res.ok) {
        window.location.reload()
      } else {
        showBanner(statusEl, res.error || 'Failed to add reason', true)
      }
    })
}

function initTemplateEditor(): void {
  const page = document.querySelector<HTMLElement>('[data-tasks-page="template-editor"]')
  if (!page) {
    return
  }
  const cfgEl = document.getElementById('template-editor-config')
  if (!cfgEl?.textContent) {
    return
  }
  const config = JSON.parse(cfgEl.textContent) as EditorConfig
  const form = page.querySelector<HTMLFormElement>('[data-template-editor-form]')
  const statusEl = page.querySelector<HTMLElement>('[data-tpl-status]')
  const stepListEl = page.querySelector<HTMLElement>('[data-step-list]')
  const newStepInput = page.querySelector<HTMLInputElement>('[data-new-step-input]')
  const daysPicker = page.querySelector<HTMLElement>('[data-days-picker]')
  const onDemandOpt = page.querySelector<HTMLElement>('[data-ondemand-opt]')
  const dynamicPanel = page.querySelector<HTMLElement>('[data-dynamic-panel]')
  const manualPanel = page.querySelector<HTMLElement>('[data-manual-panel]')
  const dynamicPreviewEl = page.querySelector<HTMLElement>('[data-dynamic-preview]')

  const steps: DraftStep[] = (config.template?.items ?? []).map((it) => ({
    title: it.title,
    notes: it.notes || '',
    linkType: it.link_type,
    linkTarget: it.link_target,
    linkMeta: (it.link_meta as Record<string, unknown>) || {},
  }))

  function buildLinkSelectOptions(step: DraftStep): string {
    const current = step.linkType && step.linkTarget ? `${step.linkType}::${step.linkTarget}` : ''
    const groups: string[] = ['<option value="">No link</option>']

    if (config.linkOptions.recipes.length > 0) {
      groups.push(
        `<optgroup label="Recipes">${config.linkOptions.recipes
          .map((r) => {
            const val = `recipe::${r.href}`
            return `<option value="${escapeHtml(val)}" ${current === val ? 'selected' : ''}>${escapeHtml(r.title)}</option>`
          })
          .join('')}</optgroup>`,
      )
    }
    if (config.linkOptions.locations.length > 0) {
      groups.push(
        `<optgroup label="Inventory Locations">${config.linkOptions.locations
          .map((l) => {
            const val = `inventory_location::${l.id}`
            return `<option value="${escapeHtml(val)}" ${current === val ? 'selected' : ''}>${escapeHtml(l.fullPath)}</option>`
          })
          .join('')}</optgroup>`,
      )
    }
    if (config.linkOptions.inventoryItems.length > 0) {
      groups.push(
        `<optgroup label="Par Check Item">${config.linkOptions.inventoryItems
          .map((i) => {
            const val = `inventory_item::${i.id}`
            return `<option value="${escapeHtml(val)}" ${current === val ? 'selected' : ''}>${escapeHtml(i.name)} (${escapeHtml(i.itemType)})</option>`
          })
          .join('')}</optgroup>`,
      )
    }
    if (config.linkOptions.documents.length > 0) {
      groups.push(
        `<optgroup label="Procedures & Docs">${config.linkOptions.documents
          .map((d) => {
            const val = `document::${d.href}`
            return `<option value="${escapeHtml(val)}" ${current === val ? 'selected' : ''}>${escapeHtml(d.section)}: ${escapeHtml(d.title)}</option>`
          })
          .join('')}</optgroup>`,
      )
    }
    return groups.join('')
  }

  function renderSteps(): void {
    if (!stepListEl) {
      return
    }
    if (steps.length === 0) {
      stepListEl.innerHTML = '<p class="tasks-empty">No steps yet. Type a step below or use Bulk Paste.</p>'
      return
    }
    stepListEl.innerHTML = steps
      .map(
        (step, idx) => `<div class="tasks-step-editor-row" data-step-index="${idx}">
          <span class="tasks-step-num">${idx + 1}</span>
          <input type="text" class="tasks-step-title-input" data-step-title="${idx}" value="${escapeHtml(step.title)}" placeholder="Step description">
          <select class="tasks-step-link-select" data-step-link="${idx}" aria-label="Optional link">${buildLinkSelectOptions(step)}</select>
          <div class="tasks-step-row-btns">
            <button type="button" class="outline tasks-btn-sm" data-action="step-up" data-idx="${idx}" ${idx === 0 ? 'disabled' : ''}>↑</button>
            <button type="button" class="outline tasks-btn-sm" data-action="step-down" data-idx="${idx}" ${idx === steps.length - 1 ? 'disabled' : ''}>↓</button>
            <button type="button" class="outline tasks-btn-sm is-danger" data-action="step-remove" data-idx="${idx}">✕</button>
          </div>
        </div>`,
      )
      .join('')
  }

  async function refreshDynamicPreview(): Promise<void> {
    if (!form || !dynamicPreviewEl) {
      return
    }
    const fd = new FormData(form)
    const types = fd.getAll('sourceItemTypes').map((v) => String(v))
    const loc = String(fd.get('sourceLocationId') || '')
    const rawTags = String(fd.get('sourceTags') || '')
    const tags = rawTags
      .split(',')
      .map((t) => t.replace(/^#+/, '').trim())
      .filter(Boolean)
    const cats = fd.getAll('sourceRecipeCategories').map((c) => String(c))
    const res = await apiClient.post<{
      itemCount: number
      missingParCount: number
      missingYieldCount: number
      missingCountUnitCount?: number
      sampleNames: string[]
    }>('/api/tasks/templates/preview-dynamic', {
      sourceItemTypes: types,
      sourceLocationId: loc ? Number(loc) : null,
      sourceTags: tags,
      sourceRecipeCategories: cats,
    })
    if (res.ok && res.data) {
      const d = res.data
      const warnings: string[] = []
      if (d.missingParCount > 0) {
        warnings.push(`${d.missingParCount} missing par`)
      }
      if (d.missingYieldCount > 0) {
        warnings.push(`${d.missingYieldCount} missing batch yield`)
      }
      if (d.missingCountUnitCount && d.missingCountUnitCount > 0) {
        warnings.push(`${d.missingCountUnitCount} missing count unit`)
      }
      dynamicPreviewEl.innerHTML = `<strong>Matches ${d.itemCount} active item${d.itemCount === 1 ? '' : 's'}</strong>${warnings.length > 0 ? ` · <span class="tasks-pill is-warn">${escapeHtml(warnings.join(', '))}</span> <a href="${escapeHtml(buildClientUrl('/inventory'))}">Set in Inventory →</a>` : ''}${d.sampleNames.length > 0 ? `<div class="tasks-muted">${escapeHtml(d.sampleNames.join(', '))}${d.itemCount > d.sampleNames.length ? '…' : ''}</div>` : ''}`
    }
  }

  function addSingleStep(): void {
    if (!newStepInput) {
      return
    }
    const title = newStepInput.value.trim()
    if (!title) {
      return
    }
    steps.push({ title, notes: '', linkType: null, linkTarget: null, linkMeta: {} })
    newStepInput.value = ''
    renderSteps()
    newStepInput.focus()
  }

  newStepInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      addSingleStep()
    }
  })

  form?.addEventListener('change', (e) => {
    const target = e.target as HTMLInputElement | HTMLSelectElement | null
    if (!target) {
      return
    }
    if (target.name === 'scheduleType') {
      if (daysPicker) {
        daysPicker.hidden = target.value !== 'weekly'
      }
      if (onDemandOpt) {
        onDemandOpt.hidden = target.value !== 'on_demand'
      }
    }
    if (target.name === 'sourceMode') {
      const isDyn = target.value === 'inventory_par'
      if (dynamicPanel) {
        dynamicPanel.hidden = !isDyn
      }
      if (manualPanel) {
        manualPanel.hidden = isDyn
      }
      if (isDyn) {
        void refreshDynamicPreview()
      }
    }
    if (
      target.name === 'sourceItemTypes' ||
      target.name === 'sourceLocationId' ||
      target.name === 'sourceTags' ||
      target.name === 'sourceRecipeCategories'
    ) {
      void refreshDynamicPreview()
    }
    if (target.dataset.stepLink !== undefined) {
      const idx = Number(target.dataset.stepLink)
      const val = target.value
      const step = steps[idx]
      if (step) {
        if (!val) {
          step.linkType = null
          step.linkTarget = null
          step.linkMeta = {}
        } else {
          const [lt, ...rest] = val.split('::')
          const ltTyped = lt as WorkLinkType
          const targetVal = rest.join('::')
          step.linkType = ltTyped
          step.linkTarget = targetVal
          const optText =
            target instanceof HTMLSelectElement
              ? target.options[target.selectedIndex]?.textContent || ''
              : ''
          step.linkMeta = optText ? { label: optText } : {}
        }
      }
    }
  })

  form?.addEventListener('input', (e) => {
    const target = e.target as HTMLInputElement | null
    if (target?.dataset.stepTitle !== undefined) {
      const idx = Number(target.dataset.stepTitle)
      if (steps[idx]) {
        steps[idx]!.title = target.value
      }
    }
  })

  page.addEventListener('click', (event) => {
    const btn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-action]')
    if (!btn) {
      return
    }
    const action = btn.dataset.action
    if (action === 'toggle-tag-chip') {
      const tag = btn.dataset.tag || ''
      const tagInput = form?.querySelector<HTMLInputElement>('input[name="sourceTags"]')
      if (tag && tagInput) {
        const current = tagInput.value
          .split(',')
          .map((t) => t.replace(/^#+/, '').trim().toLowerCase())
          .filter(Boolean)
        const next = current.includes(tag)
          ? current.filter((t) => t !== tag)
          : [...current, tag]
        tagInput.value = next.join(', ')
        void refreshDynamicPreview()
      }
      return
    }
    if (action === 'add-step') {
      addSingleStep()
      return
    }
    if (action === 'import-bulk-steps') {
      const ta = page.querySelector<HTMLTextAreaElement>('[data-bulk-paste-text]')
      if (!ta?.value.trim()) {
        return
      }
      const lines = ta.value
        .split(/\r?\n/)
        .map((l) => l.replace(/^\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '').trim())
        .filter(Boolean)
      for (const title of lines) {
        steps.push({ title, notes: '', linkType: null, linkTarget: null, linkMeta: {} })
      }
      ta.value = ''
      renderSteps()
      return
    }
    const idx = Number(btn.dataset.idx)
    if (action === 'step-remove' && Number.isInteger(idx)) {
      steps.splice(idx, 1)
      renderSteps()
      return
    }
    if (action === 'step-up' && idx > 0) {
      const [moved] = steps.splice(idx, 1)
      steps.splice(idx - 1, 0, moved!)
      renderSteps()
      return
    }
    if (action === 'step-down' && idx < steps.length - 1) {
      const [moved] = steps.splice(idx, 1)
      steps.splice(idx + 1, 0, moved!)
      renderSteps()
    }
  })

  form?.addEventListener('submit', async (event) => {
    event.preventDefault()
    const fd = new FormData(form)
    const templateId = form.dataset.templateId ? Number(form.dataset.templateId) : null
    const payload = {
      title: String(fd.get('title') || '').trim(),
      description: String(fd.get('description') || '').trim(),
      category: String(fd.get('category') || 'shift'),
      shiftWindow: String(fd.get('shiftWindow') || 'anytime'),
      scheduleType: String(fd.get('scheduleType') || 'daily'),
      scheduleDays: fd.getAll('scheduleDays').map((d) => Number(d)),
      staffCanStart: Boolean(fd.get('staffCanStart')),
      sourceMode: String(fd.get('sourceMode') || 'manual'),
      sourceLocationId: fd.get('sourceLocationId') ? Number(fd.get('sourceLocationId')) : null,
      sourceItemTypes: fd.getAll('sourceItemTypes').map((t) => String(t)),
      sourceTags: String(fd.get('sourceTags') || '')
        .split(',')
        .map((t) => t.replace(/^#+/, '').trim())
        .filter(Boolean),
      sourceRecipeCategories: fd.getAll('sourceRecipeCategories').map((c) => String(c)),
      items: steps.filter((s) => s.title.trim().length > 0),
    }

    const res = templateId
      ? await apiClient.patch(`/api/tasks/templates/${templateId}`, payload)
      : await apiClient.post('/api/tasks/templates', payload)

    if (res.ok) {
      window.location.href = buildClientUrl('/tasks/templates')
    } else {
      showBanner(statusEl, res.error || 'Failed to save checklist template', true)
    }
  })

  renderSteps()
  if (config.template?.source_mode === 'inventory_par') {
    void refreshDynamicPreview()
  }
}

document.addEventListener('DOMContentLoaded', () => {
  initTemplatesList()
  initTemplateEditor()
})
