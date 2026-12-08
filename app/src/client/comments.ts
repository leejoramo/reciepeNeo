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
 * Builds the encoded `/api/comments/:contentType/:category/:slug` base URL.
 *
 * @param contentType - Content type identifier (e.g. `recipes`)
 * @param contentId - Content identifier (e.g. `main-dish/filled-bell-pepper`)
 * @returns Encoded API endpoint path
 */
function buildCommentsApiUrl(contentType: string, contentId: string): string {
  const segments = contentId
    .split('/')
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
  return `/api/comments/${encodeURIComponent(contentType)}/${segments.join('/')}`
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
  const baseApi = buildCommentsApiUrl(contentType, contentId)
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
      if (submitBtn) {
        submitBtn.disabled = true
      }
      const res = await apiClient.post<{ comment: RenderedCommentDto }>(baseApi, { body })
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
      collapseComposer()
      updateCounts()
      announce('Comment posted.')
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
      openInlineReplyComposer(threadEl, parentId, baseApi, isArchived, updateCounts, announce)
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
      }>(`${baseApi}/${encodeURIComponent(commentId)}/reactions`, { emoji })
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

    if (action === 'toggle-resolve') {
      const commentId = card.dataset.commentId || ''
      const threadEl = card.closest<HTMLElement>('.comment-thread')
      if (!commentId || !threadEl) {
        return
      }
      btn.disabled = true
      const res = await apiClient.post<{
        commentId: string
        isResolved: boolean
        resolvedBy?: string
        resolvedAt?: string
      }>(`${baseApi}/${encodeURIComponent(commentId)}/resolve`, {})
      btn.disabled = false
      if (res.ok && res.data) {
        applyResolvedStateToThread(card, threadEl, btn, activeListEl, res.data)
        updateCounts()
        announce(res.data.isResolved ? 'Comment resolved.' : 'Comment reopened.')
      } else {
        announce(res.error || 'Failed to update resolved state.', true)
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
        if (res.data?.counts) {
          updateNotificationBadge(res.data.counts)
        }
        announce('Mention acknowledged.')
      }
      return
    }

    if (action === 'edit-comment') {
      closeAllCommentPopovers(section)
      openInlineCommentEditor(card, baseApi, announce)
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
      const res = await apiClient.delete(`${baseApi}/${encodeURIComponent(commentId)}`)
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
