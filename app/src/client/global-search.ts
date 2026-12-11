/**
 * @file Accessible Ctrl+K / Cmd+K Global Command Palette using native `<dialog>`.
 */

import { apiClient } from './apiClient'

interface SearchItem {
  id: string
  title: string
  subtitle: string
  keywords: string
  url: string
}

let cachedItems: SearchItem[] | null = null
let activeIndex = 0
let filteredItems: SearchItem[] = []

/**
 * Fetches and caches the search index from `/api/search/index`.
 */
async function ensureIndexLoaded(): Promise<SearchItem[]> {
  if (cachedItems) {
    return cachedItems
  }
  const res = await apiClient.get<{ items: SearchItem[] }>('/api/search/index')
  cachedItems = res.ok && res.data?.items ? res.data.items : []
  return cachedItems
}

/**
 * Renders the filtered command palette items into the listbox with ARIA active-descendant support.
 */
function renderResults(
  listEl: HTMLUListElement,
  inputEl: HTMLInputElement,
  statusEl: HTMLElement | null,
): void {
  listEl.innerHTML = ''
  if (filteredItems.length === 0) {
    const empty = document.createElement('li')
    empty.textContent = 'No matching recipes, categories, or tags.'
    listEl.appendChild(empty)
    inputEl.removeAttribute('aria-activedescendant')
    if (statusEl) {
      statusEl.textContent = '0 results found'
    }
    return
  }

  activeIndex = Math.max(0, Math.min(activeIndex, filteredItems.length - 1))

  filteredItems.slice(0, 15).forEach((item, idx) => {
    const li = document.createElement('li')
    li.setAttribute('role', 'none')
    li.className = idx === activeIndex ? 'cmd-palette-item is-active' : 'cmd-palette-item'

    const link = document.createElement('a')
    link.id = `cmd-option-${idx}`
    link.setAttribute('role', 'option')
    link.setAttribute('aria-selected', String(idx === activeIndex))
    link.tabIndex = -1
    link.href = item.url

    const strong = document.createElement('strong')
    strong.textContent = item.title
    link.appendChild(strong)

    const sub = document.createElement('span')
    sub.className = 'cmd-palette-subtitle'
    sub.textContent = item.subtitle
    link.appendChild(sub)

    li.appendChild(link)
    listEl.appendChild(li)
  })

  inputEl.setAttribute('aria-activedescendant', `cmd-option-${activeIndex}`)
  if (statusEl) {
    statusEl.textContent = `${filteredItems.length} result${filteredItems.length === 1 ? '' : 's'} available`
  }
}

function initGlobalSearch(): void {
  const dialog = document.getElementById('global-search-dialog') as HTMLDialogElement | null
  const input = document.getElementById('global-search-input') as HTMLInputElement | null
  const list = document.getElementById('global-search-results') as HTMLUListElement | null
  const status = document.getElementById('global-search-status')
  const mobileDialog = document.getElementById('mobile-nav-dialog') as HTMLDialogElement | null

  if (!dialog || !input || !list) {
    return
  }

  const updateFilter = async () => {
    const items = await ensureIndexLoaded()
    const terms = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean)
    filteredItems =
      terms.length === 0
        ? items.slice(0, 12)
        : items.filter((item) => terms.every((term) => item.keywords.includes(term)))
    activeIndex = 0
    renderResults(list, input, status)
  }

  const openSearch = async () => {
    if (mobileDialog?.open) {
      mobileDialog.close()
    }
    dialog.showModal()
    input.value = ''
    await updateFilter()
    input.focus()
  }

  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault()
      if (dialog.open) {
        dialog.close()
      } else {
        void openSearch()
      }
    }
  })

  dialog.addEventListener('click', (event) => {
    // Allow tapping/clicking the backdrop outside the modal article to close it
    if (event.target === dialog) {
      dialog.close()
    }
  })

  document.addEventListener('click', (event) => {
    const trigger = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-action]')
    if (!trigger) {
      return
    }
    if (trigger.dataset.action === 'open-search') {
      void openSearch()
    } else if (trigger.dataset.action === 'close-search') {
      dialog.close()
    }
  })

  input.addEventListener('input', () => {
    void updateFilter()
  })

  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      activeIndex = Math.min(activeIndex + 1, Math.min(filteredItems.length, 15) - 1)
      renderResults(list, input, status)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      activeIndex = Math.max(activeIndex - 1, 0)
      renderResults(list, input, status)
    } else if (event.key === 'Enter' && filteredItems[activeIndex]) {
      event.preventDefault()
      window.location.href = filteredItems[activeIndex].url
    }
  })
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initGlobalSearch)
  } else {
    initGlobalSearch()
  }
}
