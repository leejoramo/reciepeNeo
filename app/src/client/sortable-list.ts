/**
 * @file Reusable vertical drag-and-drop list reorder controller (`[data-sortable-list]`).
 * Supports pointer drag via `[data-sort-handle]`, accessible `[data-sort-move="up"|"down"]`
 * fallback buttons, optimistic DOM reordering with rollback on error, and automatic
 * CSRF-protected `POST` persistence via `apiClient`.
 */

import { apiClient } from './apiClient'

function showSortStatus(
  statusEl: HTMLElement | null,
  message: string,
  isError = false,
): void {
  if (!statusEl) {
    return
  }
  statusEl.hidden = false
  statusEl.classList.toggle('is-error', isError)
  statusEl.textContent = message
  if (!isError) {
    window.setTimeout(() => {
      if (statusEl.textContent === message) {
        statusEl.hidden = true
      }
    }, 3000)
  }
}

function getDirectSortItems(container: HTMLElement): HTMLElement[] {
  return Array.from(container.children).filter(
    (el): el is HTMLElement => el instanceof HTMLElement && Boolean(el.dataset.sortItem),
  )
}

function attachSortableContainer(container: HTMLElement): void {
  const endpoint = container.dataset.sortableList
  if (!endpoint) {
    return
  }
  const statusSelector = container.dataset.sortableStatus
  const statusEl = statusSelector ? document.querySelector<HTMLElement>(statusSelector) : null

  let draggedItem: HTMLElement | null = null
  let snapshotOrder: HTMLElement[] = []
  let handleArmed = false

  const persistOrder = async (rollbackItems: HTMLElement[]): Promise<void> => {
    const orderedIds = getDirectSortItems(container).map((el) => el.dataset.sortItem || '')
    showSortStatus(statusEl, 'Saving order...')
    const res = await apiClient.post<{ ok: boolean; order?: string[] }>(endpoint, {
      order: orderedIds,
    })
    if (res.ok) {
      showSortStatus(statusEl, 'Navigation order saved.')
    } else {
      for (const el of rollbackItems) {
        container.appendChild(el)
      }
      showSortStatus(statusEl, res.error || 'Failed to save navigation order.', true)
    }
  }

  // Prevent <summary> toggle when clicking drag handle or move buttons inside a <details> card
  container.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null
    if (!target) {
      return
    }
    const handle = target.closest('[data-sort-handle]')
    if (handle) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    const moveBtn = target.closest<HTMLElement>('[data-sort-move]')
    if (!moveBtn) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const item = moveBtn.closest<HTMLElement>('[data-sort-item]')
    if (!item || item.parentElement !== container) {
      return
    }
    const items = getDirectSortItems(container)
    const idx = items.indexOf(item)
    if (idx === -1) {
      return
    }
    const dir = moveBtn.dataset.sortMove
    if (dir === 'up' && idx > 0) {
      const rollback = [...items]
      container.insertBefore(item, items[idx - 1])
      void persistOrder(rollback)
    } else if (dir === 'down' && idx < items.length - 1) {
      const rollback = [...items]
      container.insertBefore(items[idx + 1], item)
      void persistOrder(rollback)
    }
  })

  // Only arm draggable when pointer presses down on the grip handle
  container.addEventListener('pointerdown', (event) => {
    const target = event.target as HTMLElement | null
    const handle = target?.closest('[data-sort-handle]')
    const item = handle?.closest<HTMLElement>('[data-sort-item]')
    if (item && item.parentElement === container) {
      handleArmed = true
      item.draggable = true
    } else {
      handleArmed = false
    }
  })

  container.addEventListener('pointerup', () => {
    handleArmed = false
    for (const item of getDirectSortItems(container)) {
      item.draggable = false
    }
  })

  container.addEventListener('dragstart', (event) => {
    const item = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-sort-item]')
    if (!item || item.parentElement !== container || !handleArmed) {
      event.preventDefault()
      return
    }
    draggedItem = item
    snapshotOrder = getDirectSortItems(container)
    item.classList.add('is-dragging')
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('text/plain', item.dataset.sortItem || '')
    }
  })

  container.addEventListener('dragover', (event) => {
    if (!draggedItem) {
      return
    }
    event.preventDefault()
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move'
    }
    const targetItem = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-sort-item]')
    if (!targetItem || targetItem === draggedItem || targetItem.parentElement !== container) {
      return
    }
    const rect = targetItem.getBoundingClientRect()
    const insertAfter = event.clientY > rect.top + rect.height / 2
    if (insertAfter) {
      container.insertBefore(draggedItem, targetItem.nextSibling)
    } else {
      container.insertBefore(draggedItem, targetItem)
    }
  })

  container.addEventListener('drop', (event) => {
    if (!draggedItem) {
      return
    }
    event.preventDefault()
    const currentOrder = getDirectSortItems(container)
    const changed = currentOrder.some((el, idx) => el !== snapshotOrder[idx])
    if (changed) {
      void persistOrder(snapshotOrder)
    }
  })

  container.addEventListener('dragend', () => {
    handleArmed = false
    if (draggedItem) {
      draggedItem.classList.remove('is-dragging')
      draggedItem.draggable = false
      draggedItem = null
    }
    snapshotOrder = []
  })
}

function initSortableLists(): void {
  const containers = document.querySelectorAll<HTMLElement>('[data-sortable-list]')
  for (const container of containers) {
    attachSortableContainer(container)
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initSortableLists)
  } else {
    initSortableLists()
  }
}
