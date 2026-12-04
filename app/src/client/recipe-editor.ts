/**
 * @file Accessible Light DOM widgets for the Recipe Editor:
 * - Tag-chip input with datalist autocomplete
 * - Debounced `/api/check-recipe-path` collision warning
 * - Accessible `role="tablist"` live Markdown preview via `/api/parse`
 * - Drag-and-drop multi-image uploader with thumbnail previews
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

  // 1. Tag-chip widget
  const chipList = document.getElementById('tag-chips-list')
  const chipInput = document.getElementById('tag-chip-input') as HTMLInputElement | null
  const hiddenTags = document.getElementById('recipe-tags-hidden') as HTMLInputElement | null

  const tags: string[] = (hiddenTags?.value || '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)

  const syncTags = () => {
    if (hiddenTags) {
      hiddenTags.value = tags.join(', ')
    }
    if (!chipList) {
      return
    }
    chipList.innerHTML = ''
    tags.forEach((tag, idx) => {
      const span = document.createElement('span')
      span.className = 'chip'
      span.textContent = `#${tag}`

      const removeBtn = document.createElement('button')
      removeBtn.type = 'button'
      removeBtn.className = 'chip-remove'
      removeBtn.setAttribute('aria-label', `Remove tag ${tag}`)
      removeBtn.textContent = '×'
      removeBtn.addEventListener('click', () => {
        tags.splice(idx, 1)
        syncTags()
      })

      span.appendChild(removeBtn)
      chipList.appendChild(span)
    })
  }

  const addTagFromInput = () => {
    if (!chipInput) {
      return
    }
    const incoming = chipInput.value
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
    for (const item of incoming) {
      if (!tags.some((existing) => existing.toLowerCase() === item.toLowerCase())) {
        tags.push(item)
      }
    }
    chipInput.value = ''
    syncTags()
  }

  if (chipInput) {
    chipInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ',') {
        event.preventDefault()
        addTagFromInput()
      }
    })
    chipInput.addEventListener('blur', addTagFromInput)
  }
  syncTags()

  // 2. Debounced path collision checker
  const titleInput = document.getElementById('recipe-title') as HTMLInputElement | null
  const catSelect = document.getElementById('recipe-category') as HTMLSelectElement | null
  const newCatInput = document.getElementById('recipe-new-category') as HTMLInputElement | null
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
      const desc = (document.getElementById('recipe-description') as HTMLTextAreaElement | null)?.value || ''
      const ing = (document.getElementById('recipe-ingredients') as HTMLTextAreaElement | null)?.value || ''
      const inst = (document.getElementById('recipe-instructions') as HTMLTextAreaElement | null)?.value || ''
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

  // 4. Drag-and-drop image uploader with thumbnail previews
  const dropzone = document.getElementById('image-dropzone')
  const fileInput = document.getElementById('recipe-images') as HTMLInputElement | null
  const previewThumbs = document.getElementById('image-preview-thumbs')

  const renderThumbs = (files: FileList | null) => {
    if (!previewThumbs) {
      return
    }
    previewThumbs.innerHTML = ''
    if (!files) {
      return
    }
    for (const file of Array.from(files)) {
      if (!file.type.startsWith('image/')) {
        continue
      }
      const img = document.createElement('img')
      img.alt = file.name
      img.src = URL.createObjectURL(file)
      previewThumbs.appendChild(img)
    }
  }

  fileInput?.addEventListener('change', () => renderThumbs(fileInput.files))
  if (dropzone && fileInput) {
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault()
      dropzone.classList.add('is-dragover')
    })
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'))
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault()
      dropzone.classList.remove('is-dragover')
      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        fileInput.files = e.dataTransfer.files
        renderThumbs(fileInput.files)
      }
    })
  }

  // 5. Confirm delete recipe
  const deleteForm = document.getElementById('delete-recipe-form')
  deleteForm?.addEventListener('submit', (e) => {
    if (!window.confirm('Are you sure you want to permanently delete this recipe and its photos?')) {
      e.preventDefault()
    }
  })
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initRecipeEditor)
  } else {
    initRecipeEditor()
  }
}
