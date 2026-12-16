/**
 * @file Accessible Light DOM helpers specific to the Recipe Editor:
 * - Debounced `/api/check-recipe-path` collision warning
 * - Accessible `role="tablist"` live Markdown preview via `/api/parse`
 * - Delete confirmation guard
 *
 * Reusable field widgets (`tag-chips`, `scale-presets`, `tiptap`, `image-gallery`)
 * are self-registered via `WIDGET_SCRIPT_MAP` in `src/schemaEngine/htmlBuilder.ts`.
 */

import { apiClient } from './apiClient'
import { readPageConfig } from './core'

interface EditorConfig {
  mode: 'create' | 'edit'
  excludePath: string
  existingTags: string[]
}

function initRecipeEditor(): void {
  const config = readPageConfig<EditorConfig>('editor-config', {
    mode: 'create',
    excludePath: '',
    existingTags: [],
  })

  // 1. Debounced path collision checker
  const titleInput = document.getElementById('field_title') as HTMLInputElement | null
  const catSelect = document.getElementById('field_category') as HTMLSelectElement | null
  const newCatInput = document.getElementById('field_category_new') as HTMLInputElement | null
  const pathStatus = document.getElementById('path-check-status')

  let checkTimer: ReturnType<typeof setTimeout> | null = null
  const schedulePathCheck = () => {
    if (checkTimer) {
      clearTimeout(checkTimer)
    }
    checkTimer = setTimeout(async () => {
      const title = titleInput?.value.trim() || ''
      const category = newCatInput?.value.trim() || catSelect?.value.trim() || ''
      if (!title || !category || !pathStatus) {
        return
      }
      const res = await apiClient.post<{ path: string; exists: boolean }>('/api/check-recipe-path', {
        title,
        category,
        excludePath: config.excludePath,
      })
      if (res.ok && res.data) {
        pathStatus.textContent = res.data.exists
          ? `Warning: A recipe already exists at "${res.data.path}".`
          : `Target path: ${res.data.path}`
      }
    }, 300)
  }

  titleInput?.addEventListener('input', schedulePathCheck)
  catSelect?.addEventListener('change', schedulePathCheck)
  newCatInput?.addEventListener('input', schedulePathCheck)

  // 3. Accessible Edit / Live Preview tabs
  const tabEdit = document.getElementById('tab-edit')
  const tabPreview = document.getElementById('tab-preview')
  const panelEdit = document.getElementById('panel-edit')
  const panelPreview = document.getElementById('panel-preview')

  const switchTab = async (mode: 'edit' | 'preview') => {
    const isPreview = mode === 'preview'
    tabEdit?.setAttribute('aria-selected', String(!isPreview))
    tabPreview?.setAttribute('aria-selected', String(isPreview))
    tabEdit?.classList.toggle('outline', isPreview)
    tabPreview?.classList.toggle('outline', !isPreview)
    if (panelEdit) {
      panelEdit.hidden = isPreview
    }
    if (panelPreview) {
      panelPreview.hidden = !isPreview
    }

    if (isPreview) {
      const desc = (document.getElementById('field_description') as HTMLTextAreaElement | null)?.value || ''
      const ing = (document.getElementById('field_ingredients') as HTMLTextAreaElement | null)?.value || ''
      const inst = (document.getElementById('field_instructions') as HTMLTextAreaElement | null)?.value || ''
      const title = titleInput?.value.trim() || 'Untitled Recipe'
      const rawMd = `# ${title}\n\n## Description\n\n${desc}\n\n## Ingredients\n\n${ing}\n\n## Instructions\n\n${inst}`

      const res = await apiClient.post<{
        rendered: { descriptionHtml: string; ingredientsHtml: string; instructionsHtml: string }
      }>('/api/parse', { content: rawMd })

      const pTitle = document.getElementById('preview-title')
      const pDesc = document.getElementById('preview-description')
      const pIng = document.getElementById('preview-ingredients')
      const pInst = document.getElementById('preview-instructions')
      if (pTitle) {
        pTitle.textContent = title
      }
      if (res.ok && res.data?.rendered) {
        if (pDesc) {
          pDesc.innerHTML = res.data.rendered.descriptionHtml
        }
        if (pIng) {
          pIng.innerHTML = res.data.rendered.ingredientsHtml
        }
        if (pInst) {
          pInst.innerHTML = res.data.rendered.instructionsHtml
        }
      }
    }
  }

  tabEdit?.addEventListener('click', () => void switchTab('edit'))
  tabPreview?.addEventListener('click', () => void switchTab('preview'))

  // 4. Confirm delete recipe
  const deleteForm = document.getElementById('delete-recipe-form')
  deleteForm?.addEventListener('submit', (e) => {
    if (!window.confirm('Are you sure you want to permanently delete this recipe and its photos?')) {
      e.preventDefault()
    }
  })

  // 5. Sync Servings / Yield live into the Prepared Inventory Item preview & unit labels
  const servingsInput = document.querySelector<HTMLInputElement>('input[name="servings"]')
  const yieldPreview = document.querySelector<HTMLElement>('[data-prepared-yield-preview]')
  const parLabel = document.querySelector<HTMLElement>('[data-prepared-par-label]')
  const sizeLabel = document.querySelector<HTMLElement>('[data-prepared-size-label]')
  const unitSizeInput = document.querySelector<HTMLInputElement>('input[name="preparedUnitSize"]')

  const syncPreparedLabels = () => {
    if (!servingsInput || !yieldPreview) {
      return
    }
    const raw = servingsInput.value.trim().split(',')[0]?.trim() || ''
    const match = raw.match(/^([\d./\s]+)\s*(.*)$/)
    const countText = match ? match[1].trim() : ''
    const unitText = match ? match[2].trim() : ''
    const sizeText = unitSizeInput?.value.trim() || ''

    if (countText) {
      const unitDisplay = unitText || 'batch'
      yieldPreview.innerHTML = `<strong>1 batch = ${countText} ${unitDisplay}${sizeText ? ` (${sizeText} each)` : ''}</strong> (from Servings / Yield)`
      if (parLabel) {
        parLabel.textContent = `Default Par (in ${unitDisplay})`
      }
      if (sizeLabel) {
        const singular = unitDisplay.endsWith('s') && unitDisplay.length > 3 ? unitDisplay.slice(0, -1) : unitDisplay
        sizeLabel.textContent = `Size per ${singular} (optional)`
      }
    } else {
      yieldPreview.textContent = 'Set Servings / Yield above (e.g. "4 bottles" or "3 ninth pans") to auto-fill 1× batch yield.'
    }
  }

  if (servingsInput && yieldPreview) {
    servingsInput.addEventListener('input', syncPreparedLabels)
    unitSizeInput?.addEventListener('input', syncPreparedLabels)
    syncPreparedLabels()
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initRecipeEditor)
  } else {
    initRecipeEditor()
  }
}
