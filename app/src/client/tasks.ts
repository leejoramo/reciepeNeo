/**
 * @file Mobile-first Today controller for `/tasks`.
 *
 * Manages Active Checklists, Assist-First Par Check rows, Tasks & Prep Queue (`Mine · Prep · All`),
 * bottom-anchored action sheets, idempotent set-state mutations with version conflict handling,
 * `sessionStorage` offline retry queue, 5-second Undo toasts, and background freshness polling.
 */

import type {
  ChecklistRun,
  TodayTasksPayload,
  WorkItem,
  WorkItemState,
} from '@/modules/tasks/types'
import { apiClient } from './apiClient'
import { buildClientUrl } from './core'

interface TasksPageConfig {
  today: TodayTasksPayload
  canWork: boolean
  canAssign: boolean
  canManage: boolean
  currentUserId: number
  currentUserGroups: string[]
}

interface QueuedMutation {
  id: string
  itemId: number
  endpoint: string
  method: 'PUT' | 'POST'
  body: Record<string, unknown>
  attempts: number
}

const RETRY_STORAGE_KEY = 'recipeneo_tasks_retry_queue_v1'

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function loadConfig(): TasksPageConfig | null {
  const el = document.getElementById('tasks-page-config')
  if (!el?.textContent) {
    return null
  }
  try {
    return JSON.parse(el.textContent) as TasksPageConfig
  } catch {
    return null
  }
}

function loadQueue(): QueuedMutation[] {
  try {
    const raw = window.sessionStorage.getItem(RETRY_STORAGE_KEY)
    if (!raw) {
      return []
    }
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as QueuedMutation[]) : []
  } catch {
    return []
  }
}

function saveQueue(queue: QueuedMutation[]): void {
  try {
    if (queue.length === 0) {
      window.sessionStorage.removeItem(RETRY_STORAGE_KEY)
    } else {
      window.sessionStorage.setItem(RETRY_STORAGE_KEY, JSON.stringify(queue))
    }
  } catch {
    // Ignore storage quota errors
  }
}

function buildUserPillHtml(user: { username: string; displayName: string; avatarUrl: string | null }): string {
  const avatar = user.avatarUrl
    ? `<img class="user-pill-avatar" src="${escapeHtml(user.avatarUrl)}" alt="" loading="lazy">`
    : `<span class="user-pill-avatar is-initials">${escapeHtml((user.displayName || user.username).slice(0, 1).toUpperCase())}</span>`
  return `<span class="user-pill">${avatar}<span class="user-pill-name">${escapeHtml(user.displayName || user.username)}</span></span>`
}

function buildLinkChipHtml(item: WorkItem): string {
  if (!item.link_type || !item.link_target) {
    return ''
  }
  if (item.link_type === 'recipe') {
    const scale = item.batches || item.link_meta.scale || 1
    const sep = item.link_target.includes('?') ? '&' : '?'
    const href = buildClientUrl(
      `${item.link_target}${sep}scale=${encodeURIComponent(String(scale))}&workItemId=${item.id}`,
    )
    const label = item.link_meta.label || item.link_meta.recipeTitle || 'Open Recipe'
    return `<a class="tasks-link-chip" href="${escapeHtml(href)}">🍳 ${escapeHtml(label)}${scale !== 1 ? ` · ${scale}x` : ''}</a>`
  }
  if (item.link_type === 'inventory_location') {
    const href = buildClientUrl(`/inventory?location=${encodeURIComponent(item.link_target)}`)
    const label = item.link_meta.locationName || item.link_meta.label || 'Inventory Location'
    return `<a class="tasks-link-chip" href="${escapeHtml(href)}">📦 ${escapeHtml(label)}</a>`
  }
  if (item.link_type === 'inventory_item' && item.link_target.startsWith('/inventory/')) {
    const href = buildClientUrl(item.link_target)
    const label = item.link_meta.label || 'View in Inventory'
    return `<a class="tasks-link-chip" href="${escapeHtml(href)}">📦 ${escapeHtml(label)}</a>`
  }
  if (item.link_type === 'document') {
    const href = buildClientUrl(item.link_target)
    const label = item.link_meta.label || 'Open Guide'
    return `<a class="tasks-link-chip" href="${escapeHtml(href)}">📄 ${escapeHtml(label)}</a>`
  }
  return ''
}

function initTasksToday(): void {
  const page = document.querySelector<HTMLElement>('[data-tasks-page="today"]')
  if (!page) {
    return
  }
  const loaded = loadConfig()
  if (!loaded) {
    return
  }
  const config: TasksPageConfig = loaded

  let today: TodayTasksPayload = config.today
  let activeFilter: 'mine' | 'prep' | 'all' = 'all'
  const expandedRuns = new Set<number>(
    today.runs.filter((r) => r.status === 'open').slice(0, 2).map((r) => r.id),
  )
  const itemSyncState = new Map<number, 'saving' | 'failed'>()
  const parInputDrafts = new Map<number, string>()
  let retryQueue = loadQueue()
  let undoTimer: number | null = null
  let pendingUndoAction: (() => Promise<void>) | null = null

  const checklistsEl = page.querySelector<HTMLElement>('[data-checklists-container]')
  const tasksEl = page.querySelector<HTMLElement>('[data-tasks-container]')
  const carryoverBanner = page.querySelector<HTMLElement>('[data-carryover-banner]')
  const carryoverCountEl = page.querySelector<HTMLElement>('[data-carryover-count]')
  const dateLabelEl = page.querySelector<HTMLElement>('[data-tasks-date-label]')
  const syncBannerEl = page.querySelector<HTMLElement>('[data-tasks-sync-banner]')
  const sheetBackdrop = page.querySelector<HTMLElement>('[data-tasks-sheet-backdrop]')
  const sheetTitleEl = page.querySelector<HTMLElement>('[data-sheet-title]')
  const sheetBodyEl = page.querySelector<HTMLElement>('[data-sheet-body]')
  const toastEl = page.querySelector<HTMLElement>('[data-tasks-toast]')
  const toastMsgEl = page.querySelector<HTMLElement>('[data-toast-message]')
  const toastUndoBtn = page.querySelector<HTMLButtonElement>('[data-action="undo-toast"]')

  function findWorkItem(itemId: number): WorkItem | null {
    for (const r of today.runs) {
      const found = r.items.find((i) => i.id === itemId)
      if (found) {
        return found
      }
    }
    const t = today.tasks.find((i) => i.id === itemId)
    if (t) {
      return t
    }
    return today.carryoverPrep.find((i) => i.id === itemId) ?? null
  }

  function updateGlobalBadges(count: number): void {
    document.querySelectorAll<HTMLElement>('[data-tasks-badge]').forEach((el) => {
      el.textContent = count > 0 ? String(count) : ''
      el.hidden = count <= 0
    })
  }

  function showToast(message: string, undoFn?: () => Promise<void>): void {
    if (!toastEl || !toastMsgEl || !toastUndoBtn) {
      return
    }
    if (undoTimer !== null) {
      window.clearTimeout(undoTimer)
    }
    toastMsgEl.textContent = message
    pendingUndoAction = undoFn ?? null
    toastUndoBtn.hidden = !undoFn
    toastEl.hidden = false
    undoTimer = window.setTimeout(() => {
      toastEl.hidden = true
      pendingUndoAction = null
    }, 5000)
  }

  function showSyncMessage(message: string, isError = false): void {
    if (!syncBannerEl) {
      return
    }
    syncBannerEl.textContent = message
    syncBannerEl.classList.toggle('is-error', isError)
    syncBannerEl.hidden = !message
  }

  function openSheet(title: string, bodyHtml: string): void {
    if (!sheetBackdrop || !sheetTitleEl || !sheetBodyEl) {
      return
    }
    sheetTitleEl.textContent = title
    sheetBodyEl.innerHTML = bodyHtml
    sheetBackdrop.hidden = false
  }

  function closeSheet(): void {
    if (sheetBackdrop) {
      sheetBackdrop.hidden = true
    }
  }

  function renderParRow(item: WorkItem): string {
    const pc = item.parContext
    const isPrepared = pc?.itemType === 'prepared'
    const actionLabel = isPrepared ? '+ Prep' : '+ Restock'
    const doneLabel = isPrepared ? 'In Prep Queue' : 'In Restock Queue'
    const syncStatus = itemSyncState.get(item.id)
    const syncTag =
      syncStatus === 'saving'
        ? '<span class="tasks-sync-tag">⟳ Saving…</span>'
        : syncStatus === 'failed'
          ? `<button type="button" class="tasks-sync-tag is-error" data-action="retry-queue">⚠ Not saved — tap to retry</button>`
          : ''

    const draftVal =
      parInputDrafts.get(item.id) ??
      (pc?.currentInFriendlyUnit !== null && pc?.currentInFriendlyUnit !== undefined
        ? String(pc.currentInFriendlyUnit)
        : '')
    const numericDraft = draftVal !== '' && !Number.isNaN(Number(draftVal)) ? Number(draftVal) : null
    const isBelowPar =
      pc && pc.parInFriendlyUnit !== null && numericDraft !== null
        ? numericDraft < pc.parInFriendlyUnit
        : Boolean(pc?.isBelowPar)

    const parMeta = pc
      ? `${pc.formattedPar ? `Par ${pc.formattedPar}` : 'No par set'} · Last ${pc.formattedQty}`
      : ''

    const isActioned = item.state !== 'open'
    const belowBadge =
      !isActioned && isBelowPar ? '<span class="tasks-pill is-warn">Below par</span>' : ''
    const earlierBadge =
      !isActioned && pc?.checkedEarlierToday
        ? `<span class="tasks-pill is-ok">✓ Checked ${escapeHtml(pc.checkedEarlierToday.doneAtDisplay)} by ${escapeHtml(pc.checkedEarlierToday.actorName)} · ${escapeHtml(pc.checkedEarlierToday.outcomeLabel)}</span>`
        : ''
    const outcomeBadge =
      item.state === 'prep_added'
        ? `<span class="tasks-pill is-accent">${doneLabel}</span>`
        : item.state === 'good'
          ? '<span class="tasks-pill is-ok">✓ Good</span>'
          : item.state === 'skipped'
            ? `<span class="tasks-pill is-muted">Skipped${item.reason_label ? ` · ${escapeHtml(item.reason_label)}` : ''}</span>`
            : ''

    const setupUnitLink =
      !pc?.friendlyUnit && pc?.itemSlug && !isActioned
        ? `<a class="tasks-link-chip" href="${escapeHtml(buildClientUrl(`/inventory/${encodeURIComponent(pc.itemSlug)}`))}" title="Set a friendly count unit (e.g. bottle, lb) so staff can count this item">Set count unit →</a>`
        : ''

    const countHtml =
      pc?.friendlyUnit && config.canWork && !isActioned
        ? `<div class="tasks-par-stepper">
            <button type="button" class="tasks-step-btn" data-action="par-dec" data-item-id="${item.id}" aria-label="Decrease count">−</button>
            <input class="tasks-par-input" type="number" step="any" min="0" inputmode="decimal" data-par-input="${item.id}" value="${escapeHtml(draftVal)}" placeholder="0">
            <button type="button" class="tasks-step-btn" data-action="par-inc" data-item-id="${item.id}" aria-label="Increase count">+</button>
            <span class="tasks-par-unit">${escapeHtml(pc.friendlyUnit.unitName)}</span>
          </div>`
        : setupUnitLink

    const buttonsHtml = config.canWork
      ? isActioned
        ? `<button type="button" class="outline tasks-btn-sm" data-action="reopen-item" data-item-id="${item.id}">Undo</button>`
        : `<div class="tasks-par-actions">
            <button type="button" class="tasks-btn-good ${!isBelowPar ? 'is-suggested' : ''}" data-action="par-good" data-item-id="${item.id}">✓ Good</button>
            <button type="button" class="tasks-btn-prep ${isBelowPar ? 'is-suggested' : ''}" data-action="par-prep" data-item-id="${item.id}">${actionLabel}</button>
          </div>`
      : ''

    return `<li class="tasks-item-row is-par is-${item.state}" data-work-item-id="${item.id}">
      <div class="tasks-par-top">
        <div class="tasks-item-main">
          <div class="tasks-item-meta">
            <strong class="tasks-item-title">${escapeHtml(item.title)}</strong>
            ${belowBadge}
            ${earlierBadge}
            ${outcomeBadge}
          </div>
          ${parMeta ? `<small class="tasks-muted">${escapeHtml(parMeta)}</small>` : ''}
          ${item.reason_label && item.state === 'good' ? `<small class="tasks-muted">· ${escapeHtml(item.reason_label)}</small>` : ''}
          ${syncTag}
        </div>
        ${item.doneByUser ? `<div class="tasks-item-who">${buildUserPillHtml(item.doneByUser)}</div>` : ''}
      </div>
      <div class="tasks-par-controls">
        ${countHtml}
        ${buttonsHtml}
      </div>
    </li>`
  }

  function renderStandardRow(item: WorkItem, isStandalone: boolean): string {
    const isDone = item.state !== 'open'
    const syncStatus = itemSyncState.get(item.id)
    const syncTag =
      syncStatus === 'saving'
        ? '<span class="tasks-sync-tag">⟳ Saving…</span>'
        : syncStatus === 'failed'
          ? `<button type="button" class="tasks-sync-tag is-error" data-action="retry-queue">⚠ Not saved — tap to retry</button>`
          : ''

    const pills: string[] = []
    if (item.kind === 'prep') {
      pills.push(
        `<span class="tasks-pill is-accent">Prep${item.batches ? ` · ${item.batches} batch${item.batches === 1 ? '' : 'es'}` : ''}</span>`,
      )
    }
    if (item.priority === 'urgent' && !isDone) {
      pills.push('<span class="tasks-pill is-danger">Urgent</span>')
    }
    if (item.isOverdue) {
      pills.push(`<span class="tasks-pill is-warn">Overdue · ${escapeHtml(item.due_date || '')}</span>`)
    } else if (item.due_date && !isDone && isStandalone) {
      pills.push(`<span class="tasks-pill is-muted">Due ${escapeHtml(item.due_date)}</span>`)
    }
    if (item.state === 'skipped') {
      pills.push(
        `<span class="tasks-pill is-muted">Skipped${item.reason_label ? ` · ${escapeHtml(item.reason_label)}` : ''}</span>`,
      )
    }
    if (item.isAdhocStep) {
      pills.push('<span class="tasks-pill is-muted">Today only</span>')
    }

    const linkHtml = buildLinkChipHtml(item)

    let rightHtml = ''
    if (isDone && item.doneByUser) {
      rightHtml = `<div class="tasks-item-who">${buildUserPillHtml(item.doneByUser)}${item.done_at_display ? `<small class="tasks-muted">${escapeHtml(item.done_at_display)}</small>` : ''}</div>`
    } else if (!isDone) {
      const claimBtn =
        config.canWork && !item.claimedByUser
          ? `<button type="button" class="outline tasks-btn-sm" data-action="claim-item" data-item-id="${item.id}">Claim</button>`
          : ''
      const whoPill = item.claimedByUser
        ? `<button type="button" class="tasks-pill-btn" data-action="release-item" data-item-id="${item.id}" title="Tap to release">${buildUserPillHtml(item.claimedByUser)}</button>`
        : item.assigneeUser
          ? buildUserPillHtml(item.assigneeUser)
          : item.assignee_group_name
            ? `<span class="tasks-pill is-muted">${escapeHtml(item.assignee_group_name)}</span>`
            : ''
      const skipBtn =
        config.canWork && !isStandalone
          ? `<button type="button" class="outline tasks-btn-sm" data-action="open-skip" data-item-id="${item.id}" title="Skip step">Skip</button>`
          : ''
      rightHtml = `<div class="tasks-item-right">${whoPill}${claimBtn}${skipBtn}</div>`
    }

    const checkBtn = config.canWork
      ? `<button type="button" class="tasks-check-btn ${isDone ? 'is-checked' : ''}" data-action="toggle-done" data-item-id="${item.id}" aria-label="${isDone ? 'Reopen' : 'Mark done'}">${item.state === 'skipped' ? '—' : isDone ? '✓' : ''}</button>`
      : `<span class="tasks-check-btn is-readonly ${isDone ? 'is-checked' : ''}">${isDone ? '✓' : ''}</span>`

    return `<li class="tasks-item-row is-${item.state}" data-work-item-id="${item.id}">
      ${checkBtn}
      <div class="tasks-item-main">
        <span class="tasks-item-title">${escapeHtml(item.title)}</span>
        ${item.notes ? `<small class="tasks-muted">${escapeHtml(item.notes)}</small>` : ''}
        <div class="tasks-item-meta">${pills.join('')}${linkHtml}${syncTag}</div>
      </div>
      ${rightHtml}
    </li>`
  }

  function renderRunCard(run: ChecklistRun): string {
    const isExpanded = expandedRuns.has(run.id)
    const donePct = run.totalCount > 0 ? Math.round((run.doneCount / run.totalCount) * 100) : 0
    const skipPct = run.totalCount > 0 ? Math.round((run.skippedCount / run.totalCount) * 100) : 0
    const completed = run.status === 'completed'

    let itemsListHtml = ''
    if (isExpanded) {
      const distinctLocs = new Set(
        run.items
          .filter((it) => it.kind === 'par_check' && it.parContext?.locationPath)
          .map((it) => it.parContext!.locationPath!),
      )
      const showLocHeaders = distinctLocs.size > 1
      let lastLoc: string | null = '__init__'
      const rowsHtml: string[] = []
      for (const it of run.items) {
        if (showLocHeaders && it.kind === 'par_check') {
          const curLoc = it.parContext?.locationPath || 'Unassigned location'
          if (curLoc !== lastLoc) {
            rowsHtml.push(`<li class="tasks-loc-divider">📦 ${escapeHtml(curLoc)}</li>`)
            lastLoc = curLoc
          }
        }
        rowsHtml.push(it.kind === 'par_check' ? renderParRow(it) : renderStandardRow(it, false))
      }
      itemsListHtml = `<ul class="tasks-item-list">${rowsHtml.join('')}</ul>`
    }

    const itemsHtml = isExpanded
      ? `${itemsListHtml}
        ${
          config.canWork
            ? `<form class="tasks-adhoc-form" data-adhoc-form="${run.id}">
                <input type="text" name="title" placeholder="+ Add step (today only)..." autocomplete="off">
                <button type="submit" class="outline tasks-btn-sm">Add</button>
              </form>`
            : ''
        }`
      : ''

    return `<article class="tasks-run-card ${completed ? 'is-completed' : ''}" data-run-id="${run.id}">
      <button type="button" class="tasks-run-header" data-action="toggle-run" data-run-id="${run.id}" aria-expanded="${isExpanded ? 'true' : 'false'}">
        <div class="tasks-run-title-group">
          <strong>${escapeHtml(run.title)}</strong>
          <span class="tasks-pill is-muted">${escapeHtml(run.shift_window.replace('_', '-'))}</span>
        </div>
        <div class="tasks-run-progress">
          <span class="tasks-run-count">${run.doneCount + run.skippedCount}/${run.totalCount}</span>
          <span class="tasks-chevron">${isExpanded ? '▾' : '▸'}</span>
        </div>
      </button>
      <div class="tasks-progress-track" aria-hidden="true">
        <div class="tasks-progress-done" style="width:${donePct}%"></div>
        <div class="tasks-progress-skip" style="width:${skipPct}%"></div>
      </div>
      ${itemsHtml}
    </article>`
  }

  function isMine(item: WorkItem): boolean {
    if (item.assignee_user_id === config.currentUserId || item.claimed_by_user_id === config.currentUserId) {
      return true
    }
    if (item.assignee_group_name && config.currentUserGroups.includes(item.assignee_group_name)) {
      return true
    }
    return false
  }

  function render(): void {
    if (dateLabelEl) {
      dateLabelEl.textContent = ` · ${today.businessDateLabel}`
    }
    if (carryoverBanner && carryoverCountEl) {
      carryoverBanner.hidden = today.carryoverPrep.length === 0
      carryoverCountEl.textContent = `${today.carryoverPrep.length} prep item${today.carryoverPrep.length === 1 ? '' : 's'} from yesterday`
    }

    if (checklistsEl) {
      if (today.runs.length === 0) {
        checklistsEl.innerHTML = `<p class="tasks-empty">No checklists scheduled for today.${config.canManage ? ` <a href="${escapeHtml(buildClientUrl('/tasks/templates/new'))}">Create a template →</a>` : ''}</p>`
      } else {
        const openRuns = today.runs.filter((r) => r.status !== 'completed')
        const doneRuns = today.runs.filter((r) => r.status === 'completed')
        checklistsEl.innerHTML = [...openRuns, ...doneRuns].map(renderRunCard).join('')
      }
    }

    if (tasksEl) {
      const filtered = today.tasks.filter((t) => {
        if (activeFilter === 'mine') {
          return isMine(t)
        }
        if (activeFilter === 'prep') {
          return t.kind === 'prep'
        }
        return true
      })
      const openTasks = filtered.filter((t) => t.state === 'open')
      const doneTasks = filtered.filter((t) => t.state !== 'open')

      const openHtml =
        openTasks.length > 0
          ? `<ul class="tasks-item-list">${openTasks.map((t) => renderStandardRow(t, true)).join('')}</ul>`
          : `<p class="tasks-empty">${activeFilter === 'mine' ? 'Nothing assigned to or claimed by you right now.' : activeFilter === 'prep' ? 'Prep queue is clear.' : 'No open tasks right now.'}</p>`

      const doneHtml =
        doneTasks.length > 0
          ? `<details class="tasks-done-drawer">
              <summary>Done today (${doneTasks.length})</summary>
              <ul class="tasks-item-list">${doneTasks.map((t) => renderStandardRow(t, true)).join('')}</ul>
            </details>`
          : ''

      tasksEl.innerHTML = openHtml + doneHtml
    }

    updateGlobalBadges(today.badgeCount)
  }

  async function refreshToday(): Promise<void> {
    const res = await apiClient.get<TodayTasksPayload>('/api/tasks/today')
    if (res.ok && res.data) {
      today = res.data
      render()
    }
  }

  async function sendStateMutation(
    item: WorkItem,
    body: Record<string, unknown>,
    toastLabel: string,
    undoState?: WorkItemState,
  ): Promise<boolean> {
    const mutation: QueuedMutation = {
      id: `${item.id}-${Date.now()}`,
      itemId: item.id,
      endpoint: `/api/tasks/items/${item.id}/state`,
      method: 'PUT',
      body: { version: item.version, ...body },
      attempts: 0,
    }

    itemSyncState.set(item.id, 'saving')
    render()

    const res = await apiClient.put<{
      item?: WorkItem
      duplicatePrep?: WorkItem | null
      error?: string
    }>(mutation.endpoint, mutation.body)

    if (res.ok && res.data?.item) {
      itemSyncState.delete(item.id)
      const dup = res.data.duplicatePrep
      await refreshToday()
      if (dup) {
        openDuplicatePrepSheet(item, dup)
      } else {
        const updatedItem = res.data.item
        showToast(
          toastLabel,
          undoState
            ? async () => {
                await sendStateMutation(updatedItem, { state: undoState }, 'Undone')
              }
            : undefined,
        )
      }
      return true
    }

    if (res.status === 409) {
      itemSyncState.delete(item.id)
      showToast(res.error || 'Already updated by a coworker — refreshed.')
      await refreshToday()
      return false
    }

    // Network/offline error -> queue for retry
    itemSyncState.set(item.id, 'failed')
    retryQueue = [...retryQueue.filter((q) => q.itemId !== item.id), mutation]
    saveQueue(retryQueue)
    showSyncMessage('Offline or slow connection — unsaved taps will retry automatically.', true)
    render()
    return false
  }

  async function flushRetryQueue(): Promise<void> {
    if (retryQueue.length === 0) {
      return
    }
    const remaining: QueuedMutation[] = []
    for (const q of retryQueue) {
      itemSyncState.set(q.itemId, 'saving')
      const res = await apiClient.put(q.endpoint, q.body)
      if (res.ok || res.status === 409) {
        itemSyncState.delete(q.itemId)
      } else {
        itemSyncState.set(q.itemId, 'failed')
        remaining.push({ ...q, attempts: q.attempts + 1 })
      }
    }
    retryQueue = remaining
    saveQueue(retryQueue)
    if (retryQueue.length === 0) {
      showSyncMessage('')
      await refreshToday()
    } else {
      render()
    }
  }

  function openSkipSheet(item: WorkItem, isOverride = false, spotCount?: number): void {
    const chipsHtml = today.reasons
      .map(
        (r) =>
          `<button type="button" class="tasks-reason-chip" data-action="confirm-reason" data-item-id="${item.id}" data-target-state="${isOverride ? 'good' : 'skipped'}" data-reason-code="${escapeHtml(r.code)}" data-spot-count="${spotCount ?? ''}">${escapeHtml(r.label)}</button>`,
      )
      .join('')
    openSheet(
      isOverride ? `Skip prep for ${item.title}?` : `Skip: ${item.title}`,
      `<p class="tasks-muted">${isOverride ? 'Below par — optionally tap why you are skipping prep today:' : 'Optionally tap a reason (counts toward completion):'}</p>
      <div class="tasks-reason-chips">${chipsHtml}</div>
      <div class="tasks-sheet-footer">
        <button type="button" class="outline" data-action="confirm-reason" data-item-id="${item.id}" data-target-state="${isOverride ? 'good' : 'skipped'}" data-reason-code="" data-spot-count="${spotCount ?? ''}">${isOverride ? 'Just mark Good' : 'Skip without reason'}</button>
      </div>`,
    )
  }

  function openPrepBatchesSheet(item: WorkItem, spotCount?: number): void {
    const pc = item.parContext
    const presets = pc?.recipeDefaultScales && pc.recipeDefaultScales.length > 0
      ? pc.recipeDefaultScales
      : []
    const defaultBatch = presets[0] ?? pc?.suggestedBatches ?? 1
    const shortfallLine = pc?.shortfallDisplay
      ? `Need ~${pc.shortfallDisplay} (${pc.formattedPar ? `Par ${pc.formattedPar}` : ''}${pc.formattedQty ? `, Have ${pc.formattedQty}` : ''})`
      : 'Getting ahead of par'
    const yieldLine = pc?.batchLabel ? `<small class="tasks-muted">${escapeHtml(pc.batchLabel)}</small>` : ''
    const presetsHtml =
      presets.length > 0
        ? `<div class="tasks-reason-chips" aria-label="Recipe default scales">${presets
            .map(
              (sc) =>
                `<button type="button" class="tasks-reason-chip" data-action="set-batch-preset" data-scale="${sc}">${sc}×</button>`,
            )
            .join('')}</div>`
        : ''

    openSheet(
      `Add to Prep: ${item.title}`,
      `<p class="tasks-muted">${escapeHtml(shortfallLine)}</p>
      ${yieldLine}
      ${presetsHtml}
      <div class="tasks-batch-picker">
        <button type="button" class="tasks-step-btn" data-action="batch-dec">−</button>
        <input type="number" step="0.5" min="0.5" value="${defaultBatch}" data-batch-input="true" class="tasks-par-input">
        <button type="button" class="tasks-step-btn" data-action="batch-inc">+</button>
        <span>batch(es)</span>
      </div>
      <div class="tasks-sheet-footer">
        <button type="button" class="outline" data-action="close-sheet">Cancel</button>
        <button type="button" class="tasks-btn-primary" data-action="confirm-prep-add" data-item-id="${item.id}" data-spot-count="${spotCount ?? ''}">+ Add to Prep Queue</button>
      </div>`,
    )
  }

  function openDuplicatePrepSheet(parItem: WorkItem, existingPrep: WorkItem): void {
    openSheet(
      'Already in Prep Queue',
      `<p><strong>${escapeHtml(existingPrep.title)}</strong> is already open in today's Prep Queue${existingPrep.batches ? ` (${existingPrep.batches} batch${existingPrep.batches === 1 ? '' : 'es'})` : ''}.</p>
      <div class="tasks-sheet-footer">
        <button type="button" class="outline" data-action="close-sheet">Keep as is</button>
        <button type="button" class="tasks-btn-primary" data-action="merge-prep-batch" data-item-id="${parItem.id}">+ Add 1 more batch</button>
      </div>`,
    )
  }

  function openAddToStockSheet(item: WorkItem): void {
    const pc = item.parContext
    const unitLabel = pc?.friendlyUnit?.unitName || pc?.baseUnit || ''
    const defaultQty = pc?.defaultProducedInFriendlyUnit ?? ''
    openSheet(
      `Add ${pc?.itemName || item.title} to stock?`,
      `<p class="tasks-muted">Log finished stock so tomorrow's par check stays accurate.</p>
      <div class="tasks-batch-picker">
        <input type="number" step="any" min="0" inputmode="decimal" value="${defaultQty}" data-produced-input="true" class="tasks-par-input" placeholder="Amount">
        <span>${escapeHtml(unitLabel)}</span>
      </div>
      <div class="tasks-sheet-footer">
        <button type="button" class="outline" data-action="confirm-prep-done" data-item-id="${item.id}" data-add-stock="0">Not now (just Done)</button>
        <button type="button" class="tasks-btn-primary" data-action="confirm-prep-done" data-item-id="${item.id}" data-add-stock="1">✓ Add &amp; Mark Done</button>
      </div>`,
    )
  }

  function openCarryoverSheet(): void {
    if (today.carryoverPrep.length === 0) {
      closeSheet()
      return
    }
    const rows = today.carryoverPrep
      .map(
        (item) => `<li class="tasks-carryover-row">
          <div>
            <strong>${escapeHtml(item.title)}</strong>
            <small class="tasks-muted">From ${escapeHtml(item.business_date)}${item.batches ? ` · ${item.batches} batch` : ''}</small>
          </div>
          <div class="tasks-carryover-actions">
            <button type="button" class="tasks-btn-primary tasks-btn-sm" data-action="carryover-decide" data-item-id="${item.id}" data-decision="keep">Keep</button>
            <button type="button" class="outline tasks-btn-sm" data-action="carryover-decide" data-item-id="${item.id}" data-decision="drop">Drop</button>
          </div>
        </li>`,
      )
      .join('')
    openSheet('Prep items from yesterday', `<ul class="tasks-carryover-list">${rows}</ul>`)
  }

  // Event delegation across page + bottom sheet
  page.addEventListener('click', async (event) => {
    const target = event.target as HTMLElement | null
    if (!target) {
      return
    }

    if (target === sheetBackdrop) {
      closeSheet()
      return
    }

    const filterBtn = target.closest<HTMLButtonElement>('[data-task-filter]')
    if (filterBtn) {
      activeFilter = (filterBtn.dataset.taskFilter as 'mine' | 'prep' | 'all') || 'all'
      page.querySelectorAll<HTMLButtonElement>('[data-task-filter]').forEach((b) => {
        const active = b.dataset.taskFilter === activeFilter
        b.classList.toggle('is-active', active)
        b.setAttribute('aria-selected', active ? 'true' : 'false')
      })
      render()
      return
    }

    const actionEl = target.closest<HTMLElement>('[data-action]')
    if (!actionEl) {
      return
    }
    const action = actionEl.dataset.action

    if (action === 'close-sheet') {
      closeSheet()
      return
    }
    if (action === 'dismiss-handoff') {
      page.querySelector<HTMLElement>('[data-handoff-card]')?.setAttribute('hidden', 'true')
      return
    }
    if (action === 'toggle-start-menu') {
      const menu = page.querySelector<HTMLElement>('[data-start-menu]')
      if (menu) {
        menu.hidden = !menu.hidden
      }
      return
    }
    if (action === 'start-checklist') {
      const tplId = Number(actionEl.dataset.templateId)
      const menu = page.querySelector<HTMLElement>('[data-start-menu]')
      if (menu) {
        menu.hidden = true
      }
      const res = await apiClient.post<{ runId: number }>(`/api/tasks/templates/${tplId}/start`, {})
      if (res.ok && res.data?.runId) {
        expandedRuns.add(res.data.runId)
        await refreshToday()
        showToast('Checklist started')
      } else {
        showToast(res.error || 'Could not start checklist')
      }
      return
    }
    if (action === 'toggle-run') {
      const runId = Number(actionEl.dataset.runId)
      if (expandedRuns.has(runId)) {
        expandedRuns.delete(runId)
      } else {
        expandedRuns.add(runId)
      }
      render()
      return
    }
    if (action === 'open-carryover') {
      openCarryoverSheet()
      return
    }
    if (action === 'carryover-decide') {
      const id = Number(actionEl.dataset.itemId)
      const decision = actionEl.dataset.decision as 'keep' | 'drop'
      const res = await apiClient.post(`/api/tasks/items/${id}/carryover`, { decision })
      if (res.ok) {
        await refreshToday()
        openCarryoverSheet()
        showToast(decision === 'keep' ? 'Moved to today’s Prep Queue' : 'Dropped')
      }
      return
    }
    if (action === 'undo-toast' && pendingUndoAction) {
      const fn = pendingUndoAction
      pendingUndoAction = null
      if (toastEl) {
        toastEl.hidden = true
      }
      await fn()
      return
    }
    if (action === 'retry-queue') {
      await flushRetryQueue()
      return
    }
    if (action === 'set-batch-preset') {
      const inp = sheetBodyEl?.querySelector<HTMLInputElement>('[data-batch-input]')
      const sc = Number(actionEl.dataset.scale)
      if (inp && Number.isFinite(sc) && sc > 0) {
        inp.value = String(sc)
      }
      return
    }
    if (action === 'batch-dec' || action === 'batch-inc') {
      const inp = sheetBodyEl?.querySelector<HTMLInputElement>('[data-batch-input]')
      if (inp) {
        const cur = Number(inp.value) || 1
        inp.value = String(Math.max(0.5, cur + (action === 'batch-inc' ? 0.5 : -0.5)))
      }
      return
    }

    const itemId = Number(actionEl.dataset.itemId)
    const item = itemId ? findWorkItem(itemId) : null
    if (!item) {
      return
    }

    if (action === 'par-dec' || action === 'par-inc') {
      const inp = page.querySelector<HTMLInputElement>(`[data-par-input="${item.id}"]`)
      if (inp) {
        const cur = Number(inp.value) || 0
        const next = Math.max(0, Math.round((cur + (action === 'par-inc' ? 1 : -1)) * 100) / 100)
        inp.value = String(next)
        parInputDrafts.set(item.id, inp.value)
        render()
      }
      return
    }

    if (action === 'toggle-done') {
      if (item.state !== 'open') {
        await sendStateMutation(item, { state: 'open' }, `Reopened "${item.title}"`)
      } else if (item.kind === 'prep' && item.inventory_item_id) {
        openAddToStockSheet(item)
      } else {
        await sendStateMutation(item, { state: 'done' }, `Done: ${item.title}`, 'open')
      }
      return
    }

    if (action === 'reopen-item') {
      await sendStateMutation(item, { state: 'open' }, `Reopened "${item.title}"`)
      return
    }

    if (action === 'open-skip') {
      openSkipSheet(item, false)
      return
    }

    if (action === 'par-good') {
      const inp = page.querySelector<HTMLInputElement>(`[data-par-input="${item.id}"]`)
      const spotCount = inp && inp.value.trim() !== '' ? Number(inp.value) : undefined
      const pc = item.parContext
      const below =
        pc && pc.parInFriendlyUnit !== null && spotCount !== undefined
          ? spotCount < pc.parInFriendlyUnit
          : Boolean(pc?.isBelowPar)
      if (below) {
        openSkipSheet(item, true, spotCount)
      } else {
        await sendStateMutation(
          item,
          { state: 'good', ...(spotCount !== undefined ? { spotCount } : {}) },
          `Marked good: ${item.title}`,
          'open',
        )
      }
      return
    }

    if (action === 'par-prep') {
      const inp = page.querySelector<HTMLInputElement>(`[data-par-input="${item.id}"]`)
      const spotCount = inp && inp.value.trim() !== '' ? Number(inp.value) : undefined
      if (item.parContext?.itemType === 'prepared') {
        openPrepBatchesSheet(item, spotCount)
      } else {
        // Purchased items spawn a Restock task in 1 tap (no batch-count modal)
        await sendStateMutation(
          item,
          { state: 'prep_added', ...(spotCount !== undefined ? { spotCount } : {}) },
          `Added to Restock: ${item.title}`,
          'open',
        )
      }
      return
    }

    if (action === 'confirm-reason') {
      const targetState = (actionEl.dataset.targetState as WorkItemState) || 'skipped'
      const reasonCode = actionEl.dataset.reasonCode || null
      const rawSpot = actionEl.dataset.spotCount
      const spotCount = rawSpot && rawSpot !== '' ? Number(rawSpot) : undefined
      closeSheet()
      await sendStateMutation(
        item,
        {
          state: targetState,
          reasonCode,
          ...(spotCount !== undefined ? { spotCount } : {}),
        },
        targetState === 'good' ? `Marked good: ${item.title}` : `Skipped: ${item.title}`,
        'open',
      )
      return
    }

    if (action === 'confirm-prep-add') {
      const batchInput = sheetBodyEl?.querySelector<HTMLInputElement>('[data-batch-input]')
      const batches = batchInput ? Number(batchInput.value) || 1 : 1
      const rawSpot = actionEl.dataset.spotCount
      const spotCount = rawSpot && rawSpot !== '' ? Number(rawSpot) : undefined
      closeSheet()
      await sendStateMutation(
        item,
        {
          state: 'prep_added',
          batches,
          ...(spotCount !== undefined ? { spotCount } : {}),
        },
        `Added to Prep Queue: ${item.title}`,
        'open',
      )
      return
    }

    if (action === 'merge-prep-batch') {
      closeSheet()
      await sendStateMutation(
        item,
        { state: 'prep_added', mergeAddBatches: 1 },
        `Added 1 batch to ${item.title}`,
      )
      return
    }

    if (action === 'confirm-prep-done') {
      const addStock = actionEl.dataset.addStock === '1'
      const prodInput = sheetBodyEl?.querySelector<HTMLInputElement>('[data-produced-input]')
      const producedQty = addStock && prodInput && prodInput.value ? Number(prodInput.value) : undefined
      closeSheet()
      await sendStateMutation(
        item,
        { state: 'done', ...(producedQty && producedQty > 0 ? { producedQty } : {}) },
        producedQty ? `Done & added to stock: ${item.title}` : `Done: ${item.title}`,
        'open',
      )
      return
    }

    if (action === 'claim-item' || action === 'release-item') {
      const claimed = action === 'claim-item'
      const res = await apiClient.put(`/api/tasks/items/${item.id}/claim`, { claimed })
      if (res.ok) {
        await refreshToday()
        showToast(claimed ? `Claimed: ${item.title}` : `Released: ${item.title}`)
      } else {
        showToast(res.error || 'Could not update claim')
      }
      return
    }
  })

  // Track par count drafts as user types
  page.addEventListener('input', (event) => {
    const inp = (event.target as HTMLElement | null)?.closest<HTMLInputElement>('[data-par-input]')
    if (inp) {
      const id = Number(inp.dataset.parInput)
      if (id) {
        parInputDrafts.set(id, inp.value)
      }
    }
  })

  // Quick-add standalone task & today-only checklist step forms
  page.addEventListener('submit', async (event) => {
    const form = event.target as HTMLFormElement | null
    if (!form) {
      return
    }
    if (form.matches('[data-quick-add-form]')) {
      event.preventDefault()
      const fd = new FormData(form)
      const title = String(fd.get('title') || '').trim()
      if (!title) {
        return
      }
      const res = await apiClient.post('/api/tasks/items', {
        title,
        kind: fd.get('isPrep') ? 'prep' : 'task',
        priority: fd.get('isUrgent') ? 'urgent' : 'normal',
        dueDate: String(fd.get('dueDate') || '').trim() || null,
        assigneeUserId: fd.get('assigneeUserId') ? Number(fd.get('assigneeUserId')) : null,
        assigneeGroupId: fd.get('assigneeGroupId') ? Number(fd.get('assigneeGroupId')) : null,
      })
      if (res.ok) {
        form.reset()
        await refreshToday()
        showToast(`Added: ${title}`)
      } else {
        showToast(res.error || 'Failed to add task')
      }
      return
    }

    if (form.matches('[data-adhoc-form]')) {
      event.preventDefault()
      const runId = Number(form.dataset.adhocForm)
      const fd = new FormData(form)
      const title = String(fd.get('title') || '').trim()
      if (!title || !runId) {
        return
      }
      const res = await apiClient.post('/api/tasks/items', { title, runId, kind: 'step' })
      if (res.ok) {
        form.reset()
        await refreshToday()
        showToast(`Added today-only step: ${title}`)
      } else {
        showToast(res.error || 'Failed to add step')
      }
    }
  })

  // Background freshness: wake on screen focus + poll while visible + flush on online
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void flushRetryQueue().then(() => refreshToday())
    }
  })
  window.addEventListener('online', () => {
    void flushRetryQueue()
  })
  const pollMs = Math.max(10, today.pollSeconds || 30) * 1000
  window.setInterval(() => {
    if (document.visibilityState === 'visible' && retryQueue.length === 0) {
      void refreshToday()
    }
  }, pollMs)

  render()
  if (retryQueue.length > 0) {
    void flushRetryQueue()
  }
}

document.addEventListener('DOMContentLoaded', initTasksToday)
