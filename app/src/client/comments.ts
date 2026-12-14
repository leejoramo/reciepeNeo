/**
 * @file Thin event-delegation controller for `+commentsSection`.
 * Delegates DOM construction to `./comments/dom` and inline Tiptap editors to `./comments/editors`.
 */

import { apiClient } from './apiClient'
import {
  applyResolvedStateToThread,
  createCommentThreadElement,
  expandCollapsedRepliesInThread,
  renderCardReactions,
  renderConfirmationBar,
  type RenderedCommentDto,
} from './comments/dom'
import {
  bindCtrlEnterSubmit,
  openInlineCommentEditor,
  openInlineReplyComposer,
} from './comments/editors'
import { updateNotificationBadge } from './core'
import { clearTiptapEditor, getTiptapEditor, mountTiptapShell } from './tiptap-editor'

/**
 * Builds the encoded comments API URL. Uses the legacy 2-segment path for `recipes`
 * (`<category>/<slug>`) and the depth-agnostic `/api/comments/item?section=&id=` endpoint
 * for all arbitrary-depth Plone-lite sections (`blog`, `policies`, `operating`, `maintenance`).
 *
 * @param contentType - Content section identifier (e.g. `recipes`, `policies`)
 * @param contentId - Relative bundle path (e.g. `main-dish/filled-bell-pepper` or `food-safety/allergens/nut-policy`)
 * @returns Encoded API endpoint base + optional query suffix helper
 */
function buildCommentsApiEndpoints(
  contentType: string,
  contentId: string,
): {
  collectionUrl: string
  itemUrl: (commentId: string, suffix?: string) => string
} {
  const segments = contentId.split('/').filter(Boolean)
  if (contentType === 'recipes' && segments.length === 2) {
    const base = `/api/comments/${encodeURIComponent(contentType)}/${segments.map((s) => encodeURIComponent(s)).join('/')}`
    return {
      collectionUrl: base,
      itemUrl: (commentId: string, suffix?: string) =>
        `${base}/${encodeURIComponent(commentId)}${suffix ? `/${suffix}` : ''}`,
    }
  }
  const qs = new URLSearchParams({ section: contentType, id: contentId }).toString()
  return {
    collectionUrl: `/api/comments/item?${qs}`,
    itemUrl: (commentId: string, suffix?: string) =>
      `/api/comments/item/${encodeURIComponent(commentId)}${suffix ? `/${suffix}` : ''}?${qs}`,
  }
}

/**
 * Highlights and scrolls to a `#comment-<id>` deep-link target, automatically opening
 * `<details class="comments-resolved">` and expanding collapsed intermediate replies if needed.
 *
 * @param section - Comments section root element
 */
function focusDeepLinkedComment(section: HTMLElement): void {
  const hash = window.location.hash
  if (!hash || !hash.startsWith('#comment-')) {
    return
  }
  const target = document.getElementById(hash.slice(1))
  if (!target || !section.contains(target)) {
    return
  }
  const resolvedDetails = target.closest<HTMLDetailsElement>('[data-comments-resolved-wrap="true"]')
  if (resolvedDetails && !resolvedDetails.open) {
    resolvedDetails.open = true
  }
  const threadEl = target.closest<HTMLElement>('.comment-thread')
  if (threadEl && target.hasAttribute('data-collapsed-reply')) {
    expandCollapsedRepliesInThread(threadEl)
  }
  target.classList.add('is-highlight')
  target.scrollIntoView({ behavior: 'smooth', block: 'center' })
  window.setTimeout(() => {
    target.classList.remove('is-highlight')
  }, 2500)
}

/**
 * Closes all open `.comment-menu` and `.comment-react-picker` popovers inside `section`
 * except an optional element to keep open.
 *
 * @param section - Comments section root element
 * @param except - Optional `<details>` element to leave untouched
 */
function closeAllCommentPopovers(section: HTMLElement, except?: Element | null): void {
  const openMenus = section.querySelectorAll<HTMLDetailsElement>(
    'details[data-comment-menu="true"][open], details[data-react-picker="true"][open]',
  )
  for (const d of openMenus) {
    if (d !== except) {
      d.open = false
    }
  }
}

/**
 * Initializes event handlers on a `[data-comments-section="true"]` container.
 *
 * @param section - Comments section root element
 */
function initCommentsSection(section: HTMLElement): void {
  const contentType = section.dataset.contentType || ''
  const contentId = section.dataset.contentId || ''
  const isArchived = section.dataset.isArchived === 'true'
  if (!contentType || !contentId) {
    return
  }
  const endpoints = buildCommentsApiEndpoints(contentType, contentId)
  const activeListEl = section.querySelector<HTMLElement>('[data-comments-list="true"]')
  const resolvedWrapEl = section.querySelector<HTMLDetailsElement>(
    '[data-comments-resolved-wrap="true"]',
  )
  const resolvedSummaryEl = section.querySelector<HTMLElement>(
    '[data-comments-resolved-summary="true"]',
  )
  const resolvedListEl = section.querySelector<HTMLElement>('[data-comments-resolved-list="true"]')
  const statusEl = section.querySelector<HTMLElement>('[data-comments-status="true"]')
  const headingSpan = section.querySelector<HTMLElement>('#comments-heading span')
  const collapsedComposer = section.querySelector<HTMLElement>('[data-composer-collapsed="true"]')
  const composerForm = section.querySelector<HTMLFormElement>('[data-comment-form="true"]')
  const typeInput = composerForm?.querySelector<HTMLInputElement>('[data-comment-type-input="true"]')
  const confirmationPickerEl = composerForm?.querySelector<HTMLElement>(
    '[data-confirmation-picker="true"]',
  )
  const pickerGroupsEl = composerForm?.querySelector<HTMLElement>('[data-picker-groups="true"]')
  const pickerUsersEl = composerForm?.querySelector<HTMLElement>('[data-picker-users="true"]')
  const pickerCountEl = composerForm?.querySelector<HTMLElement>('[data-picker-count="true"]')
  const allActiveBtn = composerForm?.querySelector<HTMLButtonElement>(
    '[data-action="toggle-all-active"]',
  )
  const submitCommentBtn = composerForm?.querySelector<HTMLButtonElement>(
    '[data-comment-submit-btn="true"]',
  )
  const mentionHintEl = composerForm?.querySelector<HTMLElement>('[data-mention-hint="true"]')
  const resolveWarningDialog = section.querySelector<HTMLDialogElement>(
    '[data-resolve-warning-dialog="true"]',
  )
  const resolveWarningBody = section.querySelector<HTMLElement>(
    '[data-resolve-warning-body="true"]',
  )
  const manageSignersDialog = section.querySelector<HTMLDialogElement>(
    '[data-manage-signers-dialog="true"]',
  )
  const modalGroupsEl = section.querySelector<HTMLElement>('[data-signers-modal-groups="true"]')
  const modalUsersEl = section.querySelector<HTMLElement>('[data-signers-modal-users="true"]')
  const modalCountEl = section.querySelector<HTMLElement>('[data-signers-modal-count="true"]')
  const modalAllActiveBtn = section.querySelector<HTMLButtonElement>(
    '[data-action="modal-toggle-all-active"]',
  )

  interface AssignableTargetsDto {
    users: Array<{
      id: number
      username: string
      displayName: string
      initials: string
      avatarUrl: string | null
    }>
    groups: Array<{
      id: number
      name: string
      activeMemberCount: number
      memberUsernames: string[]
    }>
  }

  let assignableTargets: AssignableTargetsDto | null = null
  let targetsLoading = false
  const selectedUsernames = new Set<string>()
  let allActiveSelected = false

  let pendingResolveContext: {
    card: HTMLElement
    threadEl: HTMLElement
    btn: HTMLButtonElement
    commentId: string
  } | null = null

  let manageSignersCard: HTMLElement | null = null
  const modalLockedUsernames = new Set<string>()
  const modalSelectedUsernames = new Set<string>()
  let modalAllActiveSelected = false

  const fetchAssignableTargets = async (): Promise<AssignableTargetsDto | null> => {
    if (assignableTargets) {
      return assignableTargets
    }
    const qs = new URLSearchParams({ contentType, contentId }).toString()
    const res = await apiClient.get<AssignableTargetsDto>(
      `/api/comments/assignable-targets?${qs}`,
    )
    if (!res.ok || !res.data) {
      return null
    }
    assignableTargets = res.data
    return assignableTargets
  }

  const syncModalPickerUi = () => {
    if (!manageSignersDialog) {
      return
    }
    if (modalAllActiveBtn) {
      modalAllActiveBtn.setAttribute('aria-pressed', String(modalAllActiveSelected))
      modalAllActiveBtn.classList.toggle('is-active', modalAllActiveSelected)
    }
    const userBtns = manageSignersDialog.querySelectorAll<HTMLButtonElement>(
      '[data-action="modal-toggle-picker-user"]',
    )
    for (const ub of userBtns) {
      const uname = ub.dataset.username || ''
      const locked = modalLockedUsernames.has(uname)
      const active = locked || modalSelectedUsernames.has(uname)
      ub.classList.toggle('is-selected', active)
      ub.setAttribute('aria-pressed', String(active))
      ub.disabled = locked
    }
    const groupBtns = manageSignersDialog.querySelectorAll<HTMLButtonElement>(
      '[data-action="modal-toggle-picker-group"]',
    )
    for (const gb of groupBtns) {
      const members = (gb.dataset.members || '').split(',').filter(Boolean)
      const allInGroup =
        members.length > 0 &&
        members.every((m) => modalLockedUsernames.has(m) || modalSelectedUsernames.has(m))
      gb.classList.toggle('is-selected', allInGroup)
      gb.setAttribute('aria-pressed', String(allInGroup))
    }
    if (modalCountEl) {
      const total = new Set([...modalLockedUsernames, ...modalSelectedUsernames]).size
      modalCountEl.textContent = `${total} selected`
    }
  }

  const openManageSignersModal = async (card: HTMLElement) => {
    if (!manageSignersDialog || !modalUsersEl) {
      return
    }
    manageSignersCard = card
    modalLockedUsernames.clear()
    modalSelectedUsernames.clear()
    modalAllActiveSelected = false

    try {
      const parsed = JSON.parse(card.dataset.responsesJson || '[]') as Array<{
        username: string
        status: string
      }>
      for (const r of parsed) {
        const uname = r.username.toLowerCase()
        if (r.status === 'confirmed') {
          modalLockedUsernames.add(uname)
        } else {
          modalSelectedUsernames.add(uname)
        }
      }
    } catch {
      // Ignore malformed dataset
    }

    modalUsersEl.textContent = 'Loading eligible users...'
    manageSignersDialog.showModal()

    const targets = await fetchAssignableTargets()
    if (!targets) {
      modalUsersEl.textContent = 'Could not load eligible users.'
      return
    }

    if (modalGroupsEl) {
      modalGroupsEl.innerHTML = ''
      if (targets.groups.length > 0) {
        modalGroupsEl.hidden = false
        for (const g of targets.groups) {
          const btn = document.createElement('button')
          btn.type = 'button'
          btn.className = 'comment-picker-group-chip'
          btn.dataset.action = 'modal-toggle-picker-group'
          btn.dataset.groupId = String(g.id)
          btn.dataset.members = g.memberUsernames.join(',')
          btn.setAttribute('aria-pressed', 'false')
          btn.textContent = `${g.name} (${g.activeMemberCount})`
          modalGroupsEl.appendChild(btn)
        }
      } else {
        modalGroupsEl.hidden = true
      }
    }

    modalUsersEl.innerHTML = ''
    for (const u of targets.users) {
      const isLocked = modalLockedUsernames.has(u.username)
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = isLocked
        ? 'comment-picker-user-pill is-selected is-locked'
        : 'comment-picker-user-pill'
      btn.dataset.action = 'modal-toggle-picker-user'
      btn.dataset.username = u.username
      btn.setAttribute('aria-pressed', String(isLocked || modalSelectedUsernames.has(u.username)))
      if (isLocked) {
        btn.disabled = true
        btn.title = 'Already confirmed (cannot be removed)'
      }
      if (u.avatarUrl) {
        const img = document.createElement('img')
        img.className = 'comment-confirm-avatar-img'
        img.src = u.avatarUrl
        img.alt = ''
        img.width = 22
        img.height = 22
        btn.appendChild(img)
      } else {
        const av = document.createElement('span')
        av.className = 'comment-confirm-avatar'
        av.setAttribute('aria-hidden', 'true')
        av.textContent = u.initials
        btn.appendChild(av)
      }
      const nameSpan = document.createElement('span')
      nameSpan.textContent = isLocked ? `${u.displayName} ✓` : u.displayName
      btn.appendChild(nameSpan)
      modalUsersEl.appendChild(btn)
    }
    syncModalPickerUi()
  }

  const syncPickerUi = () => {
    if (!confirmationPickerEl) {
      return
    }
    if (allActiveBtn) {
      allActiveBtn.setAttribute('aria-pressed', String(allActiveSelected))
      allActiveBtn.classList.toggle('is-active', allActiveSelected)
    }
    const userBtns = confirmationPickerEl.querySelectorAll<HTMLButtonElement>(
      '[data-action="toggle-picker-user"]',
    )
    for (const ub of userBtns) {
      const uname = ub.dataset.username || ''
      const active = selectedUsernames.has(uname)
      ub.classList.toggle('is-selected', active)
      ub.setAttribute('aria-pressed', String(active))
    }
    const groupBtns = confirmationPickerEl.querySelectorAll<HTMLButtonElement>(
      '[data-action="toggle-picker-group"]',
    )
    for (const gb of groupBtns) {
      const members = (gb.dataset.members || '').split(',').filter(Boolean)
      const allInGroup = members.length > 0 && members.every((m) => selectedUsernames.has(m))
      gb.classList.toggle('is-selected', allInGroup)
      gb.setAttribute('aria-pressed', String(allInGroup))
    }
    if (pickerCountEl) {
      const count = selectedUsernames.size
      pickerCountEl.textContent = `${count} selected`
    }
  }

  const loadAssignableTargets = async () => {
    if (assignableTargets || targetsLoading || !pickerUsersEl) {
      return
    }
    targetsLoading = true
    pickerUsersEl.textContent = 'Loading eligible users...'
    const targets = await fetchAssignableTargets()
    targetsLoading = false
    if (!targets) {
      pickerUsersEl.textContent = 'Could not load eligible users.'
      return
    }

    if (pickerGroupsEl) {
      pickerGroupsEl.innerHTML = ''
      if (targets.groups.length > 0) {
        pickerGroupsEl.hidden = false
        for (const g of targets.groups) {
          const btn = document.createElement('button')
          btn.type = 'button'
          btn.className = 'comment-picker-group-chip'
          btn.dataset.action = 'toggle-picker-group'
          btn.dataset.groupId = String(g.id)
          btn.dataset.members = g.memberUsernames.join(',')
          btn.setAttribute('aria-pressed', 'false')
          btn.textContent = `${g.name} (${g.activeMemberCount})`
          pickerGroupsEl.appendChild(btn)
        }
      } else {
        pickerGroupsEl.hidden = true
      }
    }

    pickerUsersEl.innerHTML = ''
    for (const u of targets.users) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'comment-picker-user-pill'
      btn.dataset.action = 'toggle-picker-user'
      btn.dataset.username = u.username
      btn.setAttribute('aria-pressed', 'false')
      if (u.avatarUrl) {
        const img = document.createElement('img')
        img.className = 'comment-confirm-avatar-img'
        img.src = u.avatarUrl
        img.alt = ''
        img.width = 22
        img.height = 22
        btn.appendChild(img)
      } else {
        const av = document.createElement('span')
        av.className = 'comment-confirm-avatar'
        av.setAttribute('aria-hidden', 'true')
        av.textContent = u.initials
        btn.appendChild(av)
      }
      const nameSpan = document.createElement('span')
      nameSpan.textContent = u.displayName
      btn.appendChild(nameSpan)
      pickerUsersEl.appendChild(btn)
    }
    syncPickerUi()
  }

  const setComposerCommentType = (nextType: string) => {
    const normalized = nextType === 'confirmation' ? 'confirmation' : 'comment'
    if (typeInput) {
      typeInput.value = normalized
    }
    if (composerForm) {
      const tabs = composerForm.querySelectorAll<HTMLButtonElement>(
        '[data-action="select-comment-type"]',
      )
      for (const tab of tabs) {
        const isActive = tab.dataset.commentType === normalized
        tab.classList.toggle('is-active', isActive)
        tab.setAttribute('aria-pressed', String(isActive))
      }
    }
    if (confirmationPickerEl) {
      confirmationPickerEl.hidden = normalized !== 'confirmation'
    }
    if (mentionHintEl) {
      mentionHintEl.hidden = normalized === 'confirmation'
    }
    if (submitCommentBtn) {
      submitCommentBtn.textContent =
        normalized === 'confirmation' ? 'Post Confirmation' : 'Post Comment'
    }
    if (normalized === 'confirmation') {
      void loadAssignableTargets()
    }
  }

  const announce = (msg: string, isError = false) => {
    if (!statusEl) {
      return
    }
    statusEl.textContent = msg
    statusEl.classList.toggle('sr-only', !isError)
    statusEl.classList.toggle('field-error', isError)
  }

  const updateCounts = () => {
    const totalCount = section.querySelectorAll('.comment-card').length
    const resolvedThreadCount = resolvedListEl
      ? resolvedListEl.querySelectorAll('.comment-thread').length
      : 0

    if (headingSpan) {
      headingSpan.textContent = ` Comments (${totalCount})`
    }
    if (resolvedWrapEl && resolvedSummaryEl) {
      resolvedSummaryEl.textContent = `Older Resolved (${resolvedThreadCount})`
      resolvedWrapEl.hidden = resolvedThreadCount === 0
    }
    if (activeListEl) {
      const emptyEl = activeListEl.querySelector('[data-comments-empty="true"]')
      if (totalCount === 0 && !emptyEl) {
        const p = document.createElement('p')
        p.className = 'comments-empty'
        p.dataset.commentsEmpty = 'true'
        p.textContent = 'No comments yet. Start the conversation below!'
        activeListEl.appendChild(p)
      } else if (totalCount > 0 && emptyEl) {
        emptyEl.remove()
      }
    }
  }

  const expandComposer = () => {
    if (!composerForm) {
      return
    }
    if (collapsedComposer) {
      collapsedComposer.hidden = true
    }
    composerForm.hidden = false
    const shell = composerForm.querySelector<HTMLElement>('.tiptap-shell')
    if (shell) {
      const editor = getTiptapEditor(shell) ?? mountTiptapShell(shell)
      editor?.commands.focus()
    }
  }

  const collapseComposer = () => {
    if (!composerForm) {
      return
    }
    const shell = composerForm.querySelector<HTMLElement>('.tiptap-shell')
    if (shell) {
      clearTiptapEditor(shell)
    }
    selectedUsernames.clear()
    allActiveSelected = false
    setComposerCommentType('comment')
    syncPickerUi()
    composerForm.hidden = true
    if (collapsedComposer) {
      collapsedComposer.hidden = false
    }
  }

  if (composerForm && activeListEl) {
    bindCtrlEnterSubmit(composerForm)
    composerForm.addEventListener('submit', async (event) => {
      event.preventDefault()
      const textarea = composerForm.querySelector<HTMLTextAreaElement>('textarea[name="body"]')
      const submitBtn = composerForm.querySelector<HTMLButtonElement>('button[type="submit"]')
      const body = textarea?.value.trim() || ''
      if (!body) {
        announce('Please enter a comment before posting.', true)
        return
      }
      const commentType = typeInput?.value || 'comment'
      if (commentType === 'confirmation' && !allActiveSelected && selectedUsernames.size === 0) {
        announce('Select at least one active user or group to confirm.', true)
        return
      }
      if (submitBtn) {
        submitBtn.disabled = true
      }
      const payload: Record<string, unknown> = { body }
      if (commentType === 'confirmation') {
        payload.commentType = 'confirmation'
        if (allActiveSelected) {
          payload.allActiveUsers = true
        } else {
          payload.targetUsernames = Array.from(selectedUsernames)
        }
      }
      const res = await apiClient.post<{
        comment: RenderedCommentDto
        counts?: { totalBadgeCount: number; needsAckCount: number }
      }>(endpoints.collectionUrl, payload)
      if (submitBtn) {
        submitBtn.disabled = false
      }
      if (!res.ok || !res.data?.comment) {
        announce(res.error || 'Failed to post comment.', true)
        return
      }
      const viewerAvatar = collapsedComposer?.querySelector<HTMLElement>(
        '.comment-avatar-img, .comment-avatar',
      )
      const thread = createCommentThreadElement(res.data.comment, isArchived, viewerAvatar)
      activeListEl.appendChild(thread)
      if (res.data.counts) {
        updateNotificationBadge(res.data.counts)
      }
      collapseComposer()
      updateCounts()
      announce(commentType === 'confirmation' ? 'Confirmation posted.' : 'Comment posted.')
    })
  }

  // Close open overflow / reaction popovers when clicking outside or pressing Escape
  document.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null
    const insidePopover = target?.closest(
      'details[data-comment-menu="true"], details[data-react-picker="true"]',
    )
    closeAllCommentPopovers(section, insidePopover)
  })
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeAllCommentPopovers(section)
    }
  })

  section.addEventListener('click', async (event) => {
    const btn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-action]')
    if (!btn) {
      return
    }
    const action = btn.dataset.action

    if (action === 'expand-composer') {
      expandComposer()
      return
    }
    if (action === 'collapse-composer') {
      collapseComposer()
      return
    }
    if (action === 'select-comment-type') {
      setComposerCommentType(btn.dataset.commentType || 'comment')
      return
    }
    if (action === 'toggle-all-active') {
      allActiveSelected = !allActiveSelected
      selectedUsernames.clear()
      if (allActiveSelected && assignableTargets) {
        for (const u of assignableTargets.users) {
          selectedUsernames.add(u.username)
        }
      }
      syncPickerUi()
      return
    }
    if (action === 'toggle-picker-group') {
      const members = (btn.dataset.members || '').split(',').filter(Boolean)
      const allInGroup = members.length > 0 && members.every((m) => selectedUsernames.has(m))
      allActiveSelected = false
      for (const m of members) {
        if (allInGroup) {
          selectedUsernames.delete(m)
        } else {
          selectedUsernames.add(m)
        }
      }
      syncPickerUi()
      return
    }
    if (action === 'toggle-picker-user') {
      const uname = btn.dataset.username || ''
      if (uname) {
        allActiveSelected = false
        if (selectedUsernames.has(uname)) {
          selectedUsernames.delete(uname)
        } else {
          selectedUsernames.add(uname)
        }
        syncPickerUi()
      }
      return
    }
    if (action === 'cancel-resolve-warning') {
      pendingResolveContext = null
      resolveWarningDialog?.close()
      return
    }
    if (action === 'confirm-resolve-warning') {
      const ctx = pendingResolveContext
      pendingResolveContext = null
      resolveWarningDialog?.close()
      if (!ctx) {
        return
      }
      ctx.btn.disabled = true
      const res = await apiClient.post<{
        commentId: string
        isResolved: boolean
        resolvedBy?: string
        resolvedAt?: string
        counts?: { totalBadgeCount: number; needsAckCount: number }
      }>(endpoints.itemUrl(ctx.commentId, 'resolve'), {})
      ctx.btn.disabled = false
      if (res.ok && res.data) {
        applyResolvedStateToThread(ctx.card, ctx.threadEl, ctx.btn, activeListEl, res.data)
        if (res.data.counts) {
          updateNotificationBadge(res.data.counts)
        }
        updateCounts()
        announce('Confirmation resolved and pending notifications cleared.')
      } else {
        announce(res.error || 'Failed to update resolved state.', true)
      }
      return
    }
    if (action === 'cancel-manage-signers') {
      manageSignersCard = null
      manageSignersDialog?.close()
      return
    }
    if (action === 'modal-toggle-all-active') {
      modalAllActiveSelected = !modalAllActiveSelected
      modalSelectedUsernames.clear()
      if (modalAllActiveSelected && assignableTargets) {
        for (const u of assignableTargets.users) {
          if (!modalLockedUsernames.has(u.username)) {
            modalSelectedUsernames.add(u.username)
          }
        }
      }
      syncModalPickerUi()
      return
    }
    if (action === 'modal-toggle-picker-group') {
      const members = (btn.dataset.members || '')
        .split(',')
        .filter((m) => Boolean(m) && !modalLockedUsernames.has(m))
      const allInGroup = members.length > 0 && members.every((m) => modalSelectedUsernames.has(m))
      modalAllActiveSelected = false
      for (const m of members) {
        if (allInGroup) {
          modalSelectedUsernames.delete(m)
        } else {
          modalSelectedUsernames.add(m)
        }
      }
      syncModalPickerUi()
      return
    }
    if (action === 'modal-toggle-picker-user') {
      const uname = btn.dataset.username || ''
      if (uname && !modalLockedUsernames.has(uname)) {
        modalAllActiveSelected = false
        if (modalSelectedUsernames.has(uname)) {
          modalSelectedUsernames.delete(uname)
        } else {
          modalSelectedUsernames.add(uname)
        }
        syncModalPickerUi()
      }
      return
    }
    if (action === 'save-manage-signers') {
      const targetCard = manageSignersCard
      const commentId = targetCard?.dataset.commentId || ''
      if (!targetCard || !commentId) {
        manageSignersDialog?.close()
        return
      }
      const combined = Array.from(new Set([...modalLockedUsernames, ...modalSelectedUsernames]))
      if (combined.length === 0) {
        announce('A Confirmation must have at least one signer.', true)
        return
      }
      btn.disabled = true
      const res = await apiClient.put<{
        comment: RenderedCommentDto
        counts?: { totalBadgeCount: number; needsAckCount: number }
      }>(endpoints.itemUrl(commentId, 'signers'), {
        targetUsernames: combined,
      })
      btn.disabled = false
      if (res.ok && res.data?.comment) {
        renderConfirmationBar(targetCard, res.data.comment)
        const threadEl = targetCard.closest<HTMLElement>('.comment-thread')
        if (res.data.comment.isResolved && threadEl) {
          const resolveBtn = targetCard.querySelector<HTMLButtonElement>(
            '[data-action="toggle-resolve"]',
          )
          applyResolvedStateToThread(targetCard, threadEl, resolveBtn, activeListEl, {
            isResolved: true,
            resolvedBy: res.data.comment.resolvedBy,
            resolvedAt: res.data.comment.resolvedAt,
          })
          updateCounts()
        }
        if (res.data.counts) {
          updateNotificationBadge(res.data.counts)
        }
        manageSignersCard = null
        manageSignersDialog?.close()
        announce('Signers updated.')
      } else {
        announce(res.error || 'Failed to update signers.', true)
      }
      return
    }

    if (action === 'toggle-mute-thread') {
      btn.disabled = true
      const res = await apiClient.post<{ muted: boolean }>('/api/notifications/mute', {
        contentType,
        contentId,
      })
      btn.disabled = false
      if (res.ok && res.data) {
        btn.setAttribute('aria-pressed', String(res.data.muted))
        btn.textContent = res.data.muted ? 'Unmute Thread' : 'Mute Thread'
        announce(res.data.muted ? 'Thread muted.' : 'Thread unmuted.')
      }
      return
    }
    if (action === 'expand-hidden-replies') {
      const threadEl = btn.closest<HTMLElement>('.comment-thread')
      if (threadEl) {
        expandCollapsedRepliesInThread(threadEl)
        announce('Showing all replies.')
      }
      return
    }
    if (action === 'reply-comment') {
      const threadEl = btn.closest<HTMLElement>('.comment-thread')
      const parentId = threadEl?.dataset.threadId || ''
      if (!parentId || !threadEl || threadEl.classList.contains('is-resolved')) {
        return
      }
      openInlineReplyComposer(
        threadEl,
        parentId,
        endpoints.collectionUrl,
        isArchived,
        updateCounts,
        announce,
      )
      return
    }

    const card = btn.closest<HTMLElement>('.comment-card')
    if (!card) {
      return
    }

    if (action === 'copy-comment-link') {
      const commentId = card.dataset.commentId || ''
      closeAllCommentPopovers(section)
      if (!commentId) {
        return
      }
      const deepUrl = `${window.location.origin}${window.location.pathname}#comment-${commentId}`
      try {
        await navigator.clipboard.writeText(deepUrl)
        announce('Comment link copied.')
      } catch {
        window.location.hash = `comment-${commentId}`
        announce('Navigated to comment link.')
      }
      return
    }

    if (action === 'toggle-reaction') {
      const commentId = card.dataset.commentId || ''
      const emoji = btn.dataset.emoji || ''
      if (!commentId || !emoji) {
        return
      }
      btn.disabled = true
      const res = await apiClient.post<{
        commentId: string
        reactions: Record<string, string[]>
        userReaction: string | null
      }>(endpoints.itemUrl(commentId, 'reactions'), { emoji })
      btn.disabled = false
      if (res.ok && res.data) {
        renderCardReactions(card, res.data.reactions, res.data.userReaction, isArchived)
        announce(
          res.data.userReaction
            ? `Reacted with ${res.data.userReaction}.`
            : `Removed ${emoji} reaction.`,
        )
      } else {
        announce(res.error || 'Failed to update reaction.', true)
      }
      return
    }

    if (action === 'manage-signers') {
      closeAllCommentPopovers(section)
      void openManageSignersModal(card)
      return
    }

    if (action === 'toggle-resolve') {
      const commentId = card.dataset.commentId || ''
      const threadEl = card.closest<HTMLElement>('.comment-thread')
      if (!commentId || !threadEl) {
        return
      }
      const isConfirmation = card.dataset.commentType === 'confirmation'
      const currentlyResolved = card.dataset.resolved === 'true'
      const pendingCount = Number(card.dataset.pendingCount || '0')
      if (isConfirmation && !currentlyResolved && pendingCount > 0 && resolveWarningDialog) {
        pendingResolveContext = { card, threadEl, btn, commentId }
        if (resolveWarningBody) {
          resolveWarningBody.textContent = `${pendingCount} assigned ${pendingCount === 1 ? 'user has' : 'users have'} not confirmed yet. Resolving this Confirmation will lock further sign-offs and clear their pending notifications. Continue?`
        }
        resolveWarningDialog.showModal()
        return
      }
      btn.disabled = true
      const res = await apiClient.post<{
        commentId: string
        isResolved: boolean
        resolvedBy?: string
        resolvedAt?: string
        counts?: { totalBadgeCount: number; needsAckCount: number }
      }>(endpoints.itemUrl(commentId, 'resolve'), {})
      btn.disabled = false
      if (res.ok && res.data) {
        applyResolvedStateToThread(card, threadEl, btn, activeListEl, res.data)
        if (res.data.counts) {
          updateNotificationBadge(res.data.counts)
        }
        updateCounts()
        announce(res.data.isResolved ? 'Comment resolved.' : 'Comment reopened.')
      } else {
        announce(res.error || 'Failed to update resolved state.', true)
      }
      return
    }

    if (action === 'confirm-comment') {
      const commentId = card.dataset.commentId || ''
      const threadEl = card.closest<HTMLElement>('.comment-thread')
      if (!commentId) {
        return
      }
      btn.disabled = true
      const res = await apiClient.post<{
        comment: RenderedCommentDto
        counts?: { totalBadgeCount: number; needsAckCount: number }
      }>(endpoints.itemUrl(commentId, 'respond'), { status: 'confirmed' })
      btn.disabled = false
      if (res.ok && res.data?.comment) {
        renderConfirmationBar(card, res.data.comment)
        if (res.data.comment.isResolved && threadEl) {
          const resolveBtn = card.querySelector<HTMLButtonElement>('[data-action="toggle-resolve"]')
          applyResolvedStateToThread(card, threadEl, resolveBtn, activeListEl, {
            isResolved: true,
            resolvedBy: res.data.comment.resolvedBy,
            resolvedAt: res.data.comment.resolvedAt,
          })
          updateCounts()
        }
        if (res.data.counts) {
          updateNotificationBadge(res.data.counts)
        }
        announce('Confirmation recorded.')
      } else {
        announce(res.error || 'Failed to record confirmation.', true)
      }
      return
    }

    if (action === 'ack-comment') {
      const eventId = Number(btn.dataset.eventId || 0)
      if (!Number.isInteger(eventId) || eventId <= 0) {
        return
      }
      btn.disabled = true
      const res = await apiClient.post<{
        acknowledged: boolean
        counts?: { totalBadgeCount: number; needsAckCount: number }
      }>(`/api/notifications/${eventId}/ack`, {})
      btn.disabled = false
      if (res.ok) {
        btn.remove()
        card.classList.remove('is-needs-ack')
        const viewerUsername = (section.dataset.viewerUsername || '').trim().toLowerCase()
        if (viewerUsername) {
          const mentionPills = card.querySelectorAll<HTMLElement>(
            `[data-mention="${CSS.escape(viewerUsername)}"]`,
          )
          for (const pill of mentionPills) {
            pill.classList.remove('is-pending')
            pill.classList.add('is-acked')
            pill.title = `@${viewerUsername} · Acknowledged`
            const statusEl = pill.querySelector<HTMLElement>('.mention-ack-status')
            if (statusEl) {
              statusEl.textContent = '✓'
            }
            const srEl = pill.querySelector<HTMLElement>('.sr-only')
            if (srEl) {
              srEl.textContent = ' (acknowledged)'
            }
          }
        }
        if (res.data?.counts) {
          updateNotificationBadge(res.data.counts)
        }
        announce('Mention acknowledged.')
      }
      return
    }

    if (action === 'edit-comment') {
      closeAllCommentPopovers(section)
      const commentId = card.dataset.commentId || ''
      if (commentId) {
        openInlineCommentEditor(card, endpoints.itemUrl(commentId), announce)
      }
      return
    }

    if (action === 'delete-comment') {
      const commentId = card.dataset.commentId || ''
      closeAllCommentPopovers(section)
      if (!commentId) {
        return
      }
      const isReply = card.dataset.isReply === 'true'
      const threadEl = card.closest<HTMLElement>('.comment-thread')
      const replyCount =
        !isReply && threadEl
          ? threadEl.querySelectorAll('.comment-replies .comment-card').length
          : 0
      const confirmMsg = isReply
        ? 'Delete this reply?'
        : replyCount > 0
          ? `Delete this comment and its ${replyCount} ${replyCount === 1 ? 'reply' : 'replies'}?`
          : 'Delete this comment?'

      if (!window.confirm(confirmMsg)) {
        return
      }
      btn.disabled = true
      const res = await apiClient.delete(endpoints.itemUrl(commentId))
      btn.disabled = false
      if (res.ok) {
        if (!isReply && threadEl) {
          threadEl.remove()
        } else {
          const repliesWrap = card.closest<HTMLElement>('.comment-replies')
          card.remove()
          if (repliesWrap && repliesWrap.querySelectorAll('.comment-card').length === 0) {
            repliesWrap.hidden = true
          }
        }
        updateCounts()
        announce(isReply ? 'Reply deleted.' : 'Comment deleted.')
      } else {
        announce(res.error || 'Failed to delete comment.', true)
      }
    }
  })

  focusDeepLinkedComment(section)
  window.addEventListener('hashchange', () => focusDeepLinkedComment(section))
}

function initAllCommentSections(): void {
  const sections = document.querySelectorAll<HTMLElement>('[data-comments-section="true"]')
  for (const section of sections) {
    initCommentsSection(section)
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAllCommentSections)
  } else {
    initAllCommentSections()
  }
}
