/**
 * @file Standalone progressive-enhancement controller for the schema-driven `tag-chips`
 * field widget (`src/templates/fields/tagChips.pug`).
 *
 * Supports multiple independent `[data-tag-chips-editor="true"]` instances per page,
 * case-insensitive deduplication, comma/Enter tokenization, datalist autocomplete,
 * and readonly rendering without remove buttons.
 */

/**
 * Enhances a single `[data-tag-chips-editor="true"]` container.
 *
 * @param container - Root element rendered by `src/templates/fields/tagChips.pug`
 */
function enhanceTagChipsEditor(container: HTMLElement): void {
  if (container.dataset.initialized === 'true') {
    return
  }
  container.dataset.initialized = 'true'

  const chipList = container.querySelector<HTMLElement>('[data-tag-chips-list="true"]')
  const chipInput = container.querySelector<HTMLInputElement>('[data-tag-chips-input="true"]')
  const hiddenInput = container.querySelector<HTMLInputElement>('[data-tag-hidden="true"]')
  const isReadonly = container.dataset.readonly === 'true'

  const tags: string[] = (hiddenInput?.value || '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)

  const syncTags = (): void => {
    if (hiddenInput) {
      hiddenInput.value = tags.join(', ')
    }
    if (!chipList) {
      return
    }
    chipList.innerHTML = ''
    tags.forEach((tag, idx) => {
      const span = document.createElement('span')
      span.className = isReadonly ? 'chip' : 'chip is-removable'

      const labelSpan = document.createElement('span')
      labelSpan.className = 'chip-label'
      labelSpan.textContent = `#${tag}`
      span.appendChild(labelSpan)

      if (!isReadonly) {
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
      }

      chipList.appendChild(span)
    })
  }

  const addTagFromInput = (): void => {
    if (!chipInput || isReadonly) {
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

  if (chipInput && !isReadonly) {
    chipInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ',') {
        event.preventDefault()
        addTagFromInput()
      }
    })
    chipInput.addEventListener('blur', addTagFromInput)
  }

  syncTags()
}

/**
 * Discovers and initializes all `tag-chips` widgets on the current document.
 */
export function initTagChipsEditors(): void {
  const containers = document.querySelectorAll<HTMLElement>('[data-tag-chips-editor="true"]')
  for (const container of containers) {
    enhanceTagChipsEditor(container)
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initTagChipsEditors)
  } else {
    initTagChipsEditors()
  }
}
