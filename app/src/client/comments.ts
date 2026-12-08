/**
 * @file Interactive client controller for the reusable `+commentsSection` component:
 * handles progressive-disclosure composer, 1-level inline Reply composer, `Cmd/Ctrl + Enter`
 * submit, inline Tiptap editing, cascade deletion, thumbs-up reactions, Resolve/Reopen
 * toggling (keeping freshly resolved threads visible inline for 7 days), inline `@mention`
 * acknowledgment, per-item thread muting, and `#comment-<id>` deep-link highlighting.
 */

import { apiClient } from './apiClient'
import { updateNotificationBadge } from './core'
import { clearTiptapEditor, getTiptapEditor, mountTiptapShell } from './tiptap-editor'

interface RenderedCommentDto {
  id: string
  parentId?: string
  timestamp: string
  relativeTime?: string
  author: string
  authorDisplayName?: string
  authorInitials?: string
  authorAvatarUrl?: string | null
  editedAt?: string
  isResolved?: boolean
  resolvedBy?: string
  resolvedAt?: string
  bodyMarkdown: string
  bodyHtml: string
  mentions: string[]
  thumbs?: string[]
  hasThumbedUp?: boolean
  canEdit: boolean
  canDelete: boolean
  needsAck: boolean
  eventId?: number
  acknowledgedBy: string[]
}

/**
 * Formats the accessible hover tooltip for a comment's thumbs-up list.
 *
 * @param thumbs - List of usernames who thumbed up the comment
 * @returns Human-readable title string
 */
function formatThumbsTitle(thumbs: string[]): string {
  return thumbs.length > 0
    ? `Thumbs up: ${thumbs.map((u) => `@${u}`).join(', ')}`
    : 'Thumbs up this comment'
}

/**
 * Updates a thumbs-up toggle button's count, active state, tooltip, and ARIA attributes.
 *
 * @param btn - Target `.comment-thumb-btn` button
 * @param thumbs - Updated usernames list
 * @param hasThumbedUp - Whether the current user has thumbed up
 */
function syncThumbButton(btn: HTMLButtonElement, thumbs: string[], hasThumbedUp: boolean): void {
  const title = formatThumbsTitle(thumbs)
  const ariaLabel =
    thumbs.length > 0
      ? `${thumbs.length} thumbs up: ${thumbs.map((u) => `@${u}`).join(', ')}`
      : 'Thumbs up this comment'
  btn.setAttribute('aria-pressed', String(hasThumbedUp))
  btn.setAttribute('aria-label', ariaLabel)
  btn.title = title
  btn.classList.toggle('is-active', hasThumbedUp)
  const countSpan = btn.querySelector<HTMLElement>('.comment-thumb-count')
  if (countSpan) {
    countSpan.textContent = thumbs.length > 0 ? ` ${thumbs.length}` : ''
  }
}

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
 * Binds `Cmd/Ctrl + Enter` inside a form to submit it immediately.
 *
 * @param form - Form element containing a Tiptap comment editor
 */
function bindCtrlEnterSubmit(form: HTMLFormElement): void {
  form.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault()
      form.requestSubmit()
    }
  })
}

/**
 * Builds a Tiptap `comment`-preset editor shell DOM subtree for inline editing or replying.
 *
 * @param fieldId - Unique DOM ID for the backing textarea
 * @param initialValue - Initial Markdown value
 * @param toolbarLabel - Accessible toolbar label
 * @returns `{ shell, textarea }`
 */
function buildInlineTiptapShell(
  fieldId: string,
  initialValue: string,
  toolbarLabel: string,
): { shell: HTMLElement; textarea: HTMLTextAreaElement } {
  const shell = document.createElement('div')
  shell.className = 'tiptap-shell'
  shell.dataset.tiptapEditor = 'true'
  shell.dataset.fieldId = fieldId
  shell.dataset.preset = 'comment'
  shell.dataset.readonly = 'false'
  shell.dataset.tiptapConfig = JSON.stringify({ preset: 'comment' })

  const toolbar = document.createElement('div')
  toolbar.className = 'tiptap-toolbar'
  toolbar.setAttribute('role', 'toolbar')
  toolbar.setAttribute('aria-label', toolbarLabel)
  shell.appendChild(toolbar)

  const surface = document.createElement('div')
  surface.className = 'tiptap-surface'
  shell.appendChild(surface)

  const textarea = document.createElement('textarea')
  textarea.id = fieldId
  textarea.name = 'body'
  textarea.className = 'tiptap-source'
  textarea.rows = 3
  textarea.value = initialValue
  shell.appendChild(textarea)

  return { shell, textarea }
}

/**
 * Creates a comment `<article class="comment-card">` DOM element from an API response.
 *
 * @param comment - Rendered comment payload from the server
 * @param isArchived - Whether the parent content item is archived
 * @returns Constructed `<article>` element
 */
function createCommentCardElement(comment: RenderedCommentDto, isArchived: boolean): HTMLElement {
  const isReply = Boolean(comment.parentId)
  const article = document.createElement('article')
  const classes = ['comment-card']
  if (isReply) {
    classes.push('is-reply')
  }
  if (comment.needsAck) {
    classes.push('is-needs-ack')
  }
  if (!isReply && comment.isResolved) {
    classes.push('is-resolved')
  }
  article.className = classes.join(' ')
  article.id = `comment-${comment.id}`
  article.dataset.commentId = comment.id
  if (comment.parentId) {
    article.dataset.parentId = comment.parentId
  }
  article.dataset.isReply = String(isReply)
  article.dataset.commentMarkdown = comment.bodyMarkdown
  article.dataset.resolved = !isReply && comment.isResolved ? 'true' : 'false'

  const header = document.createElement('header')
  header.className = 'comment-card-header'

  if (comment.authorAvatarUrl) {
    const img = document.createElement('img')
    img.className = 'comment-avatar-img'
    img.src = comment.authorAvatarUrl
    img.alt = ''
    img.width = 28
    img.height = 28
    header.appendChild(img)
  } else {
    const avatar = document.createElement('span')
    avatar.className = 'comment-avatar'
    avatar.setAttribute('aria-hidden', 'true')
    avatar.textContent = comment.authorInitials || comment.author.slice(0, 2).toUpperCase()
    header.appendChild(avatar)
  }

  const authorMeta = document.createElement('div')
  authorMeta.className = 'comment-author-meta'

  const displayName = comment.authorDisplayName || `@${comment.author}`
  const nameEl = document.createElement('strong')
  nameEl.className = 'comment-author-name'
  nameEl.textContent = displayName
  authorMeta.appendChild(nameEl)

  if (comment.authorDisplayName && comment.authorDisplayName.toLowerCase() !== comment.author.toLowerCase()) {
    const handleEl = document.createElement('span')
    handleEl.className = 'comment-author-handle'
    handleEl.textContent = `@${comment.author}`
    authorMeta.appendChild(handleEl)
  }

  const time = document.createElement('time')
  time.className = 'comment-time'
  time.title = comment.timestamp
  time.setAttribute('datetime', comment.timestamp)
  time.textContent = comment.relativeTime || comment.timestamp
  authorMeta.appendChild(time)

  if (comment.editedAt) {
    const edited = document.createElement('small')
    edited.className = 'comment-edited'
    edited.title = `Edited ${comment.editedAt}`
    edited.textContent = '(edited)'
    authorMeta.appendChild(edited)
  }

  if (!isReply && comment.isResolved) {
    const badge = document.createElement('span')
    badge.className = 'comment-resolved-badge'
    badge.setAttribute('data-comment-resolved-badge', 'true')
    badge.textContent = '✓ Resolved'
    authorMeta.appendChild(badge)
  }

  header.appendChild(authorMeta)

  const actions = document.createElement('div')
  actions.className = 'comment-actions'

  const thumbList = Array.isArray(comment.thumbs) ? comment.thumbs : []
  const thumbBtn = document.createElement('button')
  thumbBtn.type = 'button'
  thumbBtn.className = 'outline comment-action-btn comment-thumb-btn'
  thumbBtn.dataset.action = 'toggle-thumb'
  thumbBtn.disabled = isArchived
  const thumbIcon = document.createElement('span')
  thumbIcon.setAttribute('aria-hidden', 'true')
  thumbIcon.textContent = '👍'
  const thumbCount = document.createElement('span')
  thumbCount.className = 'comment-thumb-count'
  thumbBtn.appendChild(thumbIcon)
  thumbBtn.appendChild(thumbCount)
  syncThumbButton(thumbBtn, thumbList, Boolean(comment.hasThumbedUp))
  actions.appendChild(thumbBtn)

  if (!isReply && !isArchived) {
    const replyBtn = document.createElement('button')
    replyBtn.type = 'button'
    replyBtn.className = 'outline comment-action-btn'
    replyBtn.dataset.action = 'reply-comment'
    replyBtn.textContent = 'Reply'
    if (comment.isResolved) {
      replyBtn.hidden = true
    }
    actions.appendChild(replyBtn)

    const resolveBtn = document.createElement('button')
    resolveBtn.type = 'button'
    resolveBtn.className = 'outline comment-action-btn'
    resolveBtn.dataset.action = 'toggle-resolve'
    resolveBtn.textContent = comment.isResolved ? 'Reopen' : 'Resolve'
    actions.appendChild(resolveBtn)
  }

  if (comment.needsAck && comment.eventId) {
    const ackBtn = document.createElement('button')
    ackBtn.type = 'button'
    ackBtn.className = 'comment-ack-btn'
    ackBtn.dataset.action = 'ack-comment'
    ackBtn.dataset.eventId = String(comment.eventId)
    ackBtn.textContent = 'Acknowledge @mention'
    actions.appendChild(ackBtn)
  }

  if (comment.canEdit) {
    const editBtn = document.createElement('button')
    editBtn.type = 'button'
    editBtn.className = 'outline comment-action-btn'
    editBtn.dataset.action = 'edit-comment'
    editBtn.textContent = 'Edit'
    actions.appendChild(editBtn)
  }

  if (comment.canDelete) {
    const delBtn = document.createElement('button')
    delBtn.type = 'button'
    delBtn.className = 'outline comment-action-btn'
    delBtn.dataset.action = 'delete-comment'
    delBtn.textContent = 'Delete'
    actions.appendChild(delBtn)
  }

  header.appendChild(actions)
  article.appendChild(header)

  const bodyWrap = document.createElement('div')
  bodyWrap.className = 'comment-body-wrap'

  const body = document.createElement('div')
  body.className = 'comment-body'
  body.dataset.commentBody = 'true'
  body.innerHTML = comment.bodyHtml
  bodyWrap.appendChild(body)

  if (!isReply && comment.isResolved && comment.resolvedBy) {
    const resFooter = document.createElement('footer')
    resFooter.className = 'comment-resolved-meta'
    resFooter.dataset.commentResolvedMeta = 'true'
    const small = document.createElement('small')
    if (comment.resolvedAt) {
      small.title = comment.resolvedAt
    }
    small.textContent = `✓ Resolved by @${comment.resolvedBy}`
    resFooter.appendChild(small)
    bodyWrap.appendChild(resFooter)
  }

  if (comment.acknowledgedBy && comment.acknowledgedBy.length > 0) {
    const footer = document.createElement('footer')
    footer.className = 'comment-ack-receipts'
    const small = document.createElement('small')
    small.textContent = `✓ Seen by ${comment.acknowledgedBy.map((u) => `@${u}`).join(', ')}`
    footer.appendChild(small)
    bodyWrap.appendChild(footer)
  }

  article.appendChild(bodyWrap)
  return article
}

/**
 * Wraps a newly created top-level comment card in a `.comment-thread` container with
 * an empty `.comment-replies` slot ready for 1-level replies.
 *
 * @param comment - Newly created top-level comment
 * @param isArchived - Whether the parent content item is archived
 * @returns `.comment-thread` wrapper element
 */
function createCommentThreadElement(comment: RenderedCommentDto, isArchived: boolean): HTMLElement {
  const thread = document.createElement('div')
  thread.className = comment.isResolved ? 'comment-thread is-resolved' : 'comment-thread'
  thread.dataset.threadId = comment.id
  thread.appendChild(createCommentCardElement(comment, isArchived))

  const repliesWrap = document.createElement('div')
  repliesWrap.className = 'comment-replies'
  repliesWrap.dataset.threadReplies = comment.id
  repliesWrap.hidden = true
  thread.appendChild(repliesWrap)

  return thread
}

/**
 * Opens an inline Tiptap (`comment` preset) reply composer beneath a top-level thread.
 *
 * @param threadEl - Target `.comment-thread` container
 * @param parentId - Top-level parent comment ID
 * @param baseApi - Encoded `/api/comments/...` base URL
 * @param isArchived - Whether the parent content item is archived
 * @param updateCounts - Count refresh callback
 * @param announce - Status announcement callback
 */
function openInlineReplyComposer(
  threadEl: HTMLElement,
  parentId: string,
  baseApi: string,
  isArchived: boolean,
  updateCounts: () => void,
  announce: (msg: string, isError?: boolean) => void,
): void {
  const existing = threadEl.querySelector<HTMLFormElement>('.comment-reply-form')
  if (existing) {
    const shell = existing.querySelector<HTMLElement>('.tiptap-shell')
    if (shell) {
      getTiptapEditor(shell)?.commands.focus()
    }
    return
  }

  const repliesEl = threadEl.querySelector<HTMLElement>(`[data-thread-replies="${parentId}"]`)
  const form = document.createElement('form')
  form.className = 'comment-reply-form'

  const fieldId = `reply_comment_${parentId}`
  const label = document.createElement('label')
  label.id = `${fieldId}_label`
  label.htmlFor = fieldId
  label.className = 'sr-only'
  label.textContent = 'Write a reply'
  form.appendChild(label)

  const { shell, textarea } = buildInlineTiptapShell(fieldId, '', 'Reply formatting')
  form.appendChild(shell)

  const btnRow = document.createElement('div')
  btnRow.className = 'comment-composer-actions'

  const hint = document.createElement('small')
  hint.textContent = 'Type @ to mention · Ctrl+Enter to reply'
  btnRow.appendChild(hint)

  const buttons = document.createElement('div')
  buttons.className = 'comment-composer-buttons'

  const cancelBtn = document.createElement('button')
  cancelBtn.type = 'button'
  cancelBtn.className = 'outline'
  cancelBtn.textContent = 'Cancel'
  cancelBtn.addEventListener('click', () => {
    form.remove()
  })

  const postBtn = document.createElement('button')
  postBtn.type = 'submit'
  postBtn.textContent = 'Post Reply'

  buttons.appendChild(cancelBtn)
  buttons.appendChild(postBtn)
  btnRow.appendChild(buttons)
  form.appendChild(btnRow)

  threadEl.appendChild(form)
  const editor = mountTiptapShell(shell)
  bindCtrlEnterSubmit(form)
  editor?.commands.focus()

  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    const body = textarea.value.trim()
    if (!body) {
      announce('Please enter a reply before posting.', true)
      return
    }
    postBtn.disabled = true
    const res = await apiClient.post<{ comment: RenderedCommentDto }>(baseApi, {
      body,
      parentId,
    })
    postBtn.disabled = false

    if (!res.ok || !res.data?.comment) {
      announce(res.error || 'Failed to post reply.', true)
      return
    }

    const replyCard = createCommentCardElement(res.data.comment, isArchived)
    if (repliesEl) {
      repliesEl.hidden = false
      repliesEl.appendChild(replyCard)
    }
    form.remove()
    updateCounts()
    announce('Reply posted.')
  })
}

/**
 * Opens an inline Tiptap (`comment` preset) editor inside a comment card.
 *
 * @param card - Target `.comment-card` element
 * @param baseApi - Encoded `/api/comments/...` base URL
 * @param announce - Status announcement callback
 */
function openInlineCommentEditor(
  card: HTMLElement,
  baseApi: string,
  announce: (msg: string, isError?: boolean) => void,
): void {
  if (card.querySelector('.comment-edit-form')) {
    return
  }
  const commentId = card.dataset.commentId || ''
  const existingMd = card.dataset.commentMarkdown || ''
  const bodyEl = card.querySelector<HTMLElement>('[data-comment-body="true"]')
  if (!commentId || !bodyEl) {
    return
  }

  bodyEl.hidden = true
  const form = document.createElement('form')
  form.className = 'comment-edit-form'

  const fieldId = `edit_comment_${commentId}`
  const label = document.createElement('label')
  label.id = `${fieldId}_label`
  label.htmlFor = fieldId
  label.className = 'sr-only'
  label.textContent = 'Edit comment'
  form.appendChild(label)

  const { shell, textarea } = buildInlineTiptapShell(
    fieldId,
    existingMd,
    'Edit comment formatting',
  )
  form.appendChild(shell)

  const btnRow = document.createElement('div')
  btnRow.className = 'comment-edit-actions'

  const saveBtn = document.createElement('button')
  saveBtn.type = 'submit'
  saveBtn.textContent = 'Save'

  const cancelBtn = document.createElement('button')
  cancelBtn.type = 'button'
  cancelBtn.className = 'outline'
  cancelBtn.textContent = 'Cancel'
  cancelBtn.addEventListener('click', () => {
    form.remove()
    bodyEl.hidden = false
  })

  btnRow.appendChild(saveBtn)
  btnRow.appendChild(cancelBtn)
  form.appendChild(btnRow)

  bodyEl.insertAdjacentElement('afterend', form)
  const editor = mountTiptapShell(shell)
  bindCtrlEnterSubmit(form)
  editor?.commands.focus('end')

  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    const nextMd = textarea.value.trim()
    if (!nextMd) {
      announce('Comment cannot be empty.', true)
      return
    }
    saveBtn.disabled = true
    const res = await apiClient.put<{ comment: RenderedCommentDto }>(
      `${baseApi}/${encodeURIComponent(commentId)}`,
      { body: nextMd },
    )
    saveBtn.disabled = false

    if (!res.ok || !res.data?.comment) {
      announce(res.error || 'Failed to update comment.', true)
      return
    }

    const updated = res.data.comment
    card.dataset.commentMarkdown = updated.bodyMarkdown
    bodyEl.innerHTML = updated.bodyHtml
    bodyEl.hidden = false

    const meta = card.querySelector('.comment-author-meta')
    if (meta && updated.editedAt) {
      let editedEl = meta.querySelector<HTMLElement>('.comment-edited')
      if (!editedEl) {
        editedEl = document.createElement('small')
        editedEl.className = 'comment-edited'
        meta.appendChild(editedEl)
      }
      editedEl.title = `Edited ${updated.editedAt}`
      editedEl.textContent = '(edited)'
    }

    form.remove()
    announce('Comment updated.')
  })
}

/**
 * Highlights and scrolls to a `#comment-<id>` deep-link target, automatically opening
 * `<details class="comments-resolved">` if the targeted comment or its parent is collapsed.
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
  target.classList.add('is-highlight')
  target.scrollIntoView({ behavior: 'smooth', block: 'center' })
  window.setTimeout(() => {
    target.classList.remove('is-highlight')
  }, 2500)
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
  const resolvedWrapEl = section.querySelector<HTMLDetailsElement>('[data-comments-resolved-wrap="true"]')
  const resolvedSummaryEl = section.querySelector<HTMLElement>('[data-comments-resolved-summary="true"]')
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
      const thread = createCommentThreadElement(res.data.comment, isArchived)
      activeListEl.appendChild(thread)
      collapseComposer()
      updateCounts()
      announce('Comment posted.')
    })
  }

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

    const card = btn.closest<HTMLElement>('.comment-card')
    if (!card) {
      return
    }

    if (action === 'reply-comment') {
      const parentId = card.dataset.commentId || ''
      const threadEl = card.closest<HTMLElement>('.comment-thread')
      if (!parentId || !threadEl) {
        return
      }
      openInlineReplyComposer(threadEl, parentId, baseApi, isArchived, updateCounts, announce)
      return
    }

    if (action === 'toggle-thumb') {
      const commentId = card.dataset.commentId || ''
      if (!commentId) {
        return
      }
      btn.disabled = true
      const res = await apiClient.post<{
        commentId: string
        thumbs: string[]
        hasThumbedUp: boolean
      }>(`${baseApi}/${encodeURIComponent(commentId)}/thumbs`, {})
      btn.disabled = false
      if (res.ok && res.data) {
        syncThumbButton(btn, res.data.thumbs, res.data.hasThumbedUp)
        announce(res.data.hasThumbedUp ? 'Added thumbs up.' : 'Removed thumbs up.')
      } else {
        announce(res.error || 'Failed to update thumbs up.', true)
      }
      return
    }

    if (action === 'toggle-resolve') {
      const commentId = card.dataset.commentId || ''
      const threadEl = card.closest<HTMLElement>('.comment-thread')
      if (!commentId) {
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
        const isResolved = res.data.isResolved
        card.dataset.resolved = String(isResolved)
        card.classList.toggle('is-resolved', isResolved)
        threadEl?.classList.toggle('is-resolved', isResolved)
        btn.textContent = isResolved ? 'Reopen' : 'Resolve'

        const replyBtn = card.querySelector<HTMLButtonElement>('[data-action="reply-comment"]')
        if (replyBtn) {
          replyBtn.hidden = isResolved
        }
        if (isResolved) {
          threadEl?.querySelector('.comment-reply-form')?.remove()
        }

        const authorMeta = card.querySelector('.comment-author-meta')
        const existingBadge = card.querySelector('[data-comment-resolved-badge="true"]')
        const bodyWrap = card.querySelector('.comment-body-wrap')
        const existingMeta = card.querySelector('[data-comment-resolved-meta="true"]')

        if (isResolved && res.data.resolvedBy) {
          // Keep freshly resolved threads inline for 7 days so they do not abruptly vanish
          if (!existingBadge && authorMeta) {
            const badge = document.createElement('span')
            badge.className = 'comment-resolved-badge'
            badge.setAttribute('data-comment-resolved-badge', 'true')
            badge.textContent = '✓ Resolved'
            authorMeta.appendChild(badge)
          }
          const footer = existingMeta ?? document.createElement('footer')
          footer.className = 'comment-resolved-meta'
          footer.setAttribute('data-comment-resolved-meta', 'true')
          footer.innerHTML = ''
          const small = document.createElement('small')
          if (res.data.resolvedAt) {
            small.title = res.data.resolvedAt
          }
          small.textContent = `✓ Resolved by @${res.data.resolvedBy} · just now`
          footer.appendChild(small)
          if (!existingMeta && bodyWrap) {
            bodyWrap.appendChild(footer)
          }
        } else {
          existingBadge?.remove()
          existingMeta?.remove()
          if (activeListEl && threadEl && threadEl.parentElement !== activeListEl) {
            activeListEl.appendChild(threadEl)
          }
        }
        updateCounts()
        announce(isResolved ? 'Comment resolved.' : 'Comment reopened.')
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
      openInlineCommentEditor(card, baseApi, announce)
      return
    }

    if (action === 'delete-comment') {
      const commentId = card.dataset.commentId || ''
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
