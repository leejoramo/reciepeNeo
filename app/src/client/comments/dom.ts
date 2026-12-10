/**
 * @file DOM builders and incremental UI update helpers for the commenting system.
 * Constructs GitHub Discussions-style 3-zone `.comment-card` elements, `.comment-thread`
 * wrappers, reaction pills, and Tiptap inline editor shells without any inline event handlers.
 */

/** Allowed single-choice reaction emojis matching the server-side `COMMENT_REACTION_EMOJIS`. */
export const REACTION_EMOJIS = ['👍', '❤️', '🎉', '👀'] as const

/** Serialized per-user response payload on a Confirmation or interactive comment. */
export interface RenderedCommentResponseDto {
  username: string
  displayName: string
  initials: string
  avatarUrl: string | null
  isActive?: boolean
  status: string
  timestamp?: string
  relativeTime?: string
}

/** Progress summary returned for interactive comment types. */
export interface CommentResponseSummaryDto {
  total: number
  completed: number
  pending: number
  allCompleted: boolean
  label: string
}

/** Serialized comment payload returned by `/api/comments/...` endpoints. */
export interface RenderedCommentDto {
  id: string
  parentId?: string
  commentType?: string
  timestamp: string
  relativeTime?: string
  author: string
  authorDisplayName?: string
  authorInitials?: string
  authorAvatarUrl?: string | null
  isContentAuthor?: boolean
  editedAt?: string
  isResolved?: boolean
  resolvedBy?: string
  resolvedAt?: string
  bodyMarkdown: string
  bodyHtml: string
  mentions: string[]
  reactions?: Record<string, string[]>
  userReaction?: string | null
  responses?: RenderedCommentResponseDto[]
  responseSummary?: CommentResponseSummaryDto
  canRespond?: boolean
  userResponseStatus?: string | null
  canResolve?: boolean
  canManageSigners?: boolean
  allowReactions?: boolean
  canEdit: boolean
  canDelete: boolean
  needsAck: boolean
  eventId?: number
  acknowledgedBy: string[]
}

/**
 * Re-renders a comment card's reaction pills and syncs the `☺+` picker active state.
 *
 * @param card - Target `.comment-card` element
 * @param reactions - Map of emoji -> usernames
 * @param userReaction - Current user's active reaction emoji or null
 * @param isArchived - Whether the parent content item is archived
 */
export function renderCardReactions(
  card: HTMLElement,
  reactions: Record<string, string[]>,
  userReaction: string | null,
  isArchived: boolean,
): void {
  const container = card.querySelector<HTMLElement>('[data-comment-reactions="true"]')
  if (container) {
    container.innerHTML = ''
    for (const emoji of REACTION_EMOJIS) {
      const users = Array.isArray(reactions[emoji]) ? reactions[emoji] : []
      if (users.length === 0) {
        continue
      }
      const isMine = userReaction === emoji
      const userList = users.map((u) => `@${u}`).join(', ')
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = isMine
        ? 'outline comment-reaction-pill is-active'
        : 'outline comment-reaction-pill'
      btn.dataset.action = 'toggle-reaction'
      btn.dataset.emoji = emoji
      btn.setAttribute('aria-pressed', String(isMine))
      btn.setAttribute('aria-label', `${users.length} ${emoji} reactions: ${userList}`)
      btn.title = `${emoji} ${userList}`
      btn.disabled = isArchived

      const emojiSpan = document.createElement('span')
      emojiSpan.setAttribute('aria-hidden', 'true')
      emojiSpan.textContent = emoji

      const countSpan = document.createElement('span')
      countSpan.className = 'comment-reaction-count'
      countSpan.textContent = String(users.length)

      btn.appendChild(emojiSpan)
      btn.appendChild(countSpan)
      container.appendChild(btn)
    }
  }

  const picker = card.querySelector<HTMLDetailsElement>('[data-react-picker="true"]')
  if (picker) {
    const opts = picker.querySelectorAll<HTMLButtonElement>('.comment-react-option')
    for (const opt of opts) {
      const isMine = opt.dataset.emoji === userReaction
      opt.classList.toggle('is-active', isMine)
      opt.setAttribute('aria-pressed', String(isMine))
    }
    picker.open = false
  }
}

/**
 * Builds a Tiptap `comment`-preset editor shell DOM subtree for inline editing or replying.
 *
 * @param fieldId - Unique DOM ID for the backing textarea
 * @param initialValue - Initial Markdown value
 * @param toolbarLabel - Accessible toolbar label
 * @returns `{ shell, textarea }`
 */
export function buildInlineTiptapShell(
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
 * Builds the `...` overflow menu `<details>` for a comment card header.
 *
 * @param comment - Rendered comment payload
 * @returns Constructed `<details class="comment-menu">` element
 */
function createOverflowMenu(comment: RenderedCommentDto): HTMLDetailsElement {
  const menuDetails = document.createElement('details')
  menuDetails.className = 'comment-menu'
  menuDetails.dataset.commentMenu = 'true'

  const menuSummary = document.createElement('summary')
  menuSummary.className = 'comment-menu-trigger'
  menuSummary.setAttribute('aria-label', 'Comment actions')
  menuSummary.title = 'More actions'
  const dotsSpan = document.createElement('span')
  dotsSpan.setAttribute('aria-hidden', 'true')
  dotsSpan.textContent = '⋯'
  menuSummary.appendChild(dotsSpan)
  menuDetails.appendChild(menuSummary)

  const menuList = document.createElement('div')
  menuList.className = 'comment-menu-list'
  menuList.setAttribute('role', 'menu')

  const copyBtn = document.createElement('button')
  copyBtn.type = 'button'
  copyBtn.className = 'comment-menu-item'
  copyBtn.setAttribute('role', 'menuitem')
  copyBtn.dataset.action = 'copy-comment-link'
  copyBtn.textContent = 'Copy link'
  menuList.appendChild(copyBtn)

  if (comment.canManageSigners) {
    const signersBtn = document.createElement('button')
    signersBtn.type = 'button'
    signersBtn.className = 'comment-menu-item'
    signersBtn.setAttribute('role', 'menuitem')
    signersBtn.dataset.action = 'manage-signers'
    signersBtn.textContent = 'Manage Signers'
    menuList.appendChild(signersBtn)
  }

  if (comment.canEdit) {
    const editBtn = document.createElement('button')
    editBtn.type = 'button'
    editBtn.className = 'comment-menu-item'
    editBtn.setAttribute('role', 'menuitem')
    editBtn.dataset.action = 'edit-comment'
    editBtn.textContent = 'Edit'
    menuList.appendChild(editBtn)
  }

  if (comment.canDelete) {
    const delBtn = document.createElement('button')
    delBtn.type = 'button'
    delBtn.className = 'comment-menu-item is-danger'
    delBtn.setAttribute('role', 'menuitem')
    delBtn.dataset.action = 'delete-comment'
    delBtn.textContent = 'Delete'
    menuList.appendChild(delBtn)
  }

  menuDetails.appendChild(menuList)
  return menuDetails
}

/**
 * Builds the `☺+` emoji reaction picker `<details>` for a comment card footer.
 *
 * @returns Constructed `<details class="comment-react-picker">` element
 */
function createReactionPicker(): HTMLDetailsElement {
  const picker = document.createElement('details')
  picker.className = 'comment-react-picker'
  picker.dataset.reactPicker = 'true'

  const pickerSummary = document.createElement('summary')
  pickerSummary.className = 'comment-react-trigger'
  pickerSummary.setAttribute('aria-label', 'Add reaction')
  pickerSummary.title = 'Add reaction'
  const smileSpan = document.createElement('span')
  smileSpan.setAttribute('aria-hidden', 'true')
  smileSpan.textContent = '☺+'
  pickerSummary.appendChild(smileSpan)
  picker.appendChild(pickerSummary)

  const popover = document.createElement('div')
  popover.className = 'comment-react-popover'
  popover.setAttribute('role', 'group')
  popover.setAttribute('aria-label', 'Choose a reaction')

  for (const emoji of REACTION_EMOJIS) {
    const opt = document.createElement('button')
    opt.type = 'button'
    opt.className = 'comment-react-option'
    opt.dataset.action = 'toggle-reaction'
    opt.dataset.emoji = emoji
    opt.setAttribute('aria-pressed', 'false')
    opt.setAttribute('aria-label', `React with ${emoji}`)
    opt.title = `React with ${emoji}`
    const eSpan = document.createElement('span')
    eSpan.setAttribute('aria-hidden', 'true')
    eSpan.textContent = emoji
    opt.appendChild(eSpan)
    popover.appendChild(opt)
  }

  picker.appendChild(popover)
  return picker
}

/**
 * Builds or updates the Confirmation user-pill bar and progress badge on a `.comment-card`.
 *
 * @param card - Target `.comment-card` element
 * @param comment - Updated comment payload from the server
 */
export function renderConfirmationBar(card: HTMLElement, comment: RenderedCommentDto): void {
  const progressBadge = card.querySelector<HTMLElement>('[data-comment-progress-badge="true"]')
  if (progressBadge && comment.responseSummary) {
    progressBadge.textContent = comment.responseSummary.label
    progressBadge.classList.toggle('is-complete', comment.responseSummary.allCompleted)
  }

  card.classList.toggle('is-action-needed', Boolean(comment.canRespond))
  card.dataset.pendingCount = String(comment.responseSummary?.pending ?? 0)
  if (Array.isArray(comment.responses)) {
    card.dataset.responsesJson = JSON.stringify(comment.responses)
  }

  const bodyWrap = card.querySelector<HTMLElement>('.comment-body-wrap')
  if (!bodyWrap || !Array.isArray(comment.responses) || comment.responses.length === 0) {
    return
  }

  let bar = card.querySelector<HTMLElement>('[data-comment-confirmation-bar="true"]')
  if (!bar) {
    bar = document.createElement('div')
    bar.className = 'comment-confirmation-bar'
    bar.dataset.commentConfirmationBar = 'true'
    const bodyEl = bodyWrap.querySelector('[data-comment-body="true"]')
    if (bodyEl && bodyEl.nextSibling) {
      bodyWrap.insertBefore(bar, bodyEl.nextSibling)
    } else {
      bodyWrap.appendChild(bar)
    }
  }
  bar.innerHTML = ''

  const pillsWrap = document.createElement('div')
  pillsWrap.className = 'comment-confirmation-pills'
  pillsWrap.dataset.commentConfirmationPills = 'true'

  for (const r of comment.responses) {
    const isConfirmed = r.status === 'confirmed'
    const isInactive = r.isActive === false
    const pill = document.createElement('span')
    const pillClasses = ['comment-confirm-pill', isConfirmed ? 'is-confirmed' : 'is-pending']
    if (isInactive) {
      pillClasses.push('is-inactive')
    }
    pill.className = pillClasses.join(' ')
    pill.title =
      isConfirmed && r.timestamp
        ? `Confirmed ${r.timestamp}`
        : isInactive
          ? 'Inactive user'
          : 'Pending confirmation'

    if (r.avatarUrl) {
      const img = document.createElement('img')
      img.className = 'comment-confirm-avatar-img'
      img.src = r.avatarUrl
      img.alt = ''
      img.width = 22
      img.height = 22
      pill.appendChild(img)
    } else {
      const av = document.createElement('span')
      av.className = 'comment-confirm-avatar'
      av.setAttribute('aria-hidden', 'true')
      av.textContent = r.initials
      pill.appendChild(av)
    }

    const nameSpan = document.createElement('span')
    nameSpan.className = 'comment-confirm-name'
    nameSpan.textContent = isInactive ? `${r.displayName} (inactive)` : r.displayName
    pill.appendChild(nameSpan)

    const statusIcon = document.createElement('span')
    statusIcon.className = 'comment-confirm-status'
    statusIcon.setAttribute('aria-hidden', 'true')
    statusIcon.textContent = isConfirmed ? '✓' : '○'
    pill.appendChild(statusIcon)

    const sr = document.createElement('span')
    sr.className = 'sr-only'
    sr.textContent = isConfirmed ? ' (confirmed)' : ' (pending)'
    pill.appendChild(sr)

    pillsWrap.appendChild(pill)
  }

  bar.appendChild(pillsWrap)

  if (comment.canRespond) {
    const confirmBtn = document.createElement('button')
    confirmBtn.type = 'button'
    confirmBtn.className = 'comment-confirm-btn'
    confirmBtn.dataset.action = 'confirm-comment'
    confirmBtn.textContent = 'Confirm'
    bar.appendChild(confirmBtn)
  }
}

/**
 * Creates a GitHub Discussions-style 3-zone `<article class="comment-card">` DOM element.
 *
 * @param comment - Rendered comment payload from the server
 * @param isArchived - Whether the parent content item is archived
 * @returns Constructed `<article>` element
 */
export function createCommentCardElement(
  comment: RenderedCommentDto,
  isArchived: boolean,
): HTMLElement {
  const isReply = Boolean(comment.parentId)
  const commentType = !isReply && comment.commentType ? comment.commentType : 'comment'
  const isConfirmation = !isReply && commentType === 'confirmation'
  const canResolve =
    comment.canResolve !== undefined ? Boolean(comment.canResolve) : !isReply && !isArchived
  const allowReactions =
    comment.allowReactions !== undefined ? Boolean(comment.allowReactions) : !isConfirmation
  const article = document.createElement('article')
  const classes = ['comment-card']
  if (isReply) {
    classes.push('is-reply')
  }
  if (isConfirmation) {
    classes.push('is-confirmation')
  }
  if (isConfirmation && comment.canRespond) {
    classes.push('is-action-needed')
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
  article.dataset.commentType = commentType
  article.dataset.commentMarkdown = comment.bodyMarkdown
  article.dataset.resolved = !isReply && comment.isResolved ? 'true' : 'false'

  // 1. Header Bar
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

  if (
    comment.authorDisplayName &&
    comment.authorDisplayName.toLowerCase() !== comment.author.toLowerCase()
  ) {
    const handleEl = document.createElement('span')
    handleEl.className = 'comment-author-handle'
    handleEl.textContent = `@${comment.author}`
    authorMeta.appendChild(handleEl)
  }

  if (comment.isContentAuthor) {
    const authorBadge = document.createElement('span')
    authorBadge.className = 'comment-author-badge'
    authorBadge.textContent = 'Author'
    authorMeta.appendChild(authorBadge)
  }

  if (isConfirmation) {
    const typeBadge = document.createElement('span')
    typeBadge.className = 'comment-type-badge'
    typeBadge.textContent = 'Confirmation'
    authorMeta.appendChild(typeBadge)

    if (comment.responseSummary) {
      const progressBadge = document.createElement('span')
      progressBadge.className = comment.responseSummary.allCompleted
        ? 'comment-progress-badge is-complete'
        : 'comment-progress-badge'
      progressBadge.setAttribute('data-comment-progress-badge', 'true')
      progressBadge.textContent = comment.responseSummary.label
      authorMeta.appendChild(progressBadge)
    }
  }

  if (!isReply && comment.isResolved) {
    const badge = document.createElement('span')
    badge.className = 'comment-resolved-badge'
    badge.setAttribute('data-comment-resolved-badge', 'true')
    badge.textContent = '✓ Resolved'
    authorMeta.appendChild(badge)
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

  header.appendChild(authorMeta)

  const headerActions = document.createElement('div')
  headerActions.className = 'comment-header-actions'

  if (comment.needsAck && comment.eventId) {
    const ackBtn = document.createElement('button')
    ackBtn.type = 'button'
    ackBtn.className = 'comment-ack-btn'
    ackBtn.dataset.action = 'ack-comment'
    ackBtn.dataset.eventId = String(comment.eventId)
    ackBtn.textContent = 'Acknowledge @mention'
    headerActions.appendChild(ackBtn)
  }

  headerActions.appendChild(createOverflowMenu(comment))
  header.appendChild(headerActions)
  article.appendChild(header)

  // 2. Body Area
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

  if (comment.acknowledgedBy && comment.acknowledgedBy.length > 0 && !isConfirmation) {
    const footer = document.createElement('footer')
    footer.className = 'comment-ack-receipts'
    const small = document.createElement('small')
    small.textContent = `✓ Seen by ${comment.acknowledgedBy.map((u) => `@${u}`).join(', ')}`
    footer.appendChild(small)
    bodyWrap.appendChild(footer)
  }

  article.appendChild(bodyWrap)

  if (isConfirmation && Array.isArray(comment.responses) && comment.responses.length > 0) {
    renderConfirmationBar(article, comment)
  }

  // 3. Footer / Engagement Bar
  const footerBar = document.createElement('footer')
  footerBar.className = 'comment-card-footer'

  const footerLeft = document.createElement('div')
  footerLeft.className = 'comment-footer-left'

  if (allowReactions) {
    const reactionsEl = document.createElement('div')
    reactionsEl.className = 'comment-reactions'
    reactionsEl.dataset.commentReactions = 'true'
    footerLeft.appendChild(reactionsEl)

    if (!isArchived) {
      footerLeft.appendChild(createReactionPicker())
    }
  }

  footerBar.appendChild(footerLeft)

  if (!isReply && !isArchived && canResolve) {
    const footerRight = document.createElement('div')
    footerRight.className = 'comment-footer-right'
    const resolveBtn = document.createElement('button')
    resolveBtn.type = 'button'
    resolveBtn.className = 'comment-resolve-btn'
    resolveBtn.dataset.action = 'toggle-resolve'
    resolveBtn.textContent = comment.isResolved ? 'Reopen' : 'Resolve'
    footerRight.appendChild(resolveBtn)
    footerBar.appendChild(footerRight)
  }

  article.appendChild(footerBar)

  if (allowReactions) {
    renderCardReactions(article, comment.reactions || {}, comment.userReaction ?? null, isArchived)
  }
  return article
}

/**
 * Wraps a newly created top-level comment card in a `.comment-thread` container with
 * an attached shaded `.comment-subthread` tray ready for 1-level replies.
 *
 * @param comment - Newly created top-level comment
 * @param isArchived - Whether the parent content item is archived
 * @param viewerAvatarNode - Optional avatar DOM node cloned from the top-level composer
 * @returns `.comment-thread` wrapper element
 */
export function createCommentThreadElement(
  comment: RenderedCommentDto,
  isArchived: boolean,
  viewerAvatarNode?: HTMLElement | null,
): HTMLElement {
  const thread = document.createElement('div')
  thread.className = comment.isResolved ? 'comment-thread is-resolved' : 'comment-thread'
  thread.dataset.threadId = comment.id
  thread.appendChild(createCommentCardElement(comment, isArchived))

  const subthread = document.createElement('div')
  subthread.className = 'comment-subthread'
  subthread.dataset.threadSubthread = comment.id
  subthread.hidden = isArchived || Boolean(comment.isResolved)

  const repliesWrap = document.createElement('div')
  repliesWrap.className = 'comment-replies'
  repliesWrap.dataset.threadReplies = comment.id
  repliesWrap.hidden = true
  subthread.appendChild(repliesWrap)

  if (!isArchived) {
    const subFooter = document.createElement('div')
    subFooter.className = 'comment-subthread-footer'
    subFooter.dataset.subthreadReplyFooter = 'true'
    subFooter.hidden = Boolean(comment.isResolved)

    const collapsedRow = document.createElement('div')
    collapsedRow.className = 'comment-composer-collapsed'

    if (viewerAvatarNode) {
      collapsedRow.appendChild(viewerAvatarNode.cloneNode(true))
    } else {
      const fallback = document.createElement('span')
      fallback.className = 'comment-avatar'
      fallback.setAttribute('aria-hidden', 'true')
      fallback.textContent = comment.authorInitials || comment.author.slice(0, 2).toUpperCase()
      collapsedRow.appendChild(fallback)
    }

    const trigger = document.createElement('button')
    trigger.type = 'button'
    trigger.className = 'comment-composer-trigger'
    trigger.dataset.action = 'reply-comment'
    trigger.textContent = 'Add a comment or @mention someone...'
    collapsedRow.appendChild(trigger)
    subFooter.appendChild(collapsedRow)
    subthread.appendChild(subFooter)
  }

  thread.appendChild(subthread)
  return thread
}

/**
 * Unhides any intermediate collapsed replies inside a thread container.
 *
 * @param threadEl - `.comment-thread` container
 */
export function expandCollapsedRepliesInThread(threadEl: HTMLElement): void {
  const hiddenReplies = threadEl.querySelectorAll<HTMLElement>('[data-collapsed-reply="true"]')
  for (const r of hiddenReplies) {
    r.hidden = false
    r.removeAttribute('data-collapsed-reply')
  }
  threadEl.querySelector('[data-action="expand-hidden-replies"]')?.remove()
}

/** Resolution metadata returned by the `/resolve` endpoint. */
export interface ResolvedThreadState {
  isResolved: boolean
  resolvedBy?: string
  resolvedAt?: string
}

/**
 * Updates a thread's DOM classes, badges, subthread visibility, and Resolve/Reopen button
 * after toggling its resolved state.
 *
 * @param card - Top-level `.comment-card` element
 * @param threadEl - Parent `.comment-thread` container
 * @param resolveBtn - Clicked Resolve/Reopen button
 * @param activeListEl - Active comments list container (used when reopening an older thread)
 * @param state - Updated resolution metadata from the server
 */
export function applyResolvedStateToThread(
  card: HTMLElement,
  threadEl: HTMLElement,
  resolveBtn: HTMLButtonElement | null,
  activeListEl: HTMLElement | null,
  state: ResolvedThreadState,
): void {
  const { isResolved, resolvedBy, resolvedAt } = state
  card.dataset.resolved = String(isResolved)
  card.classList.toggle('is-resolved', isResolved)
  threadEl.classList.toggle('is-resolved', isResolved)
  if (resolveBtn) {
    resolveBtn.textContent = isResolved ? 'Reopen' : 'Resolve'
  }

  const subthreadEl = threadEl.querySelector<HTMLElement>('[data-thread-subthread]')
  const subFooter = threadEl.querySelector<HTMLElement>('[data-subthread-reply-footer="true"]')
  const hasReplies = threadEl.querySelectorAll('.comment-replies .comment-card').length > 0
  if (subFooter) {
    subFooter.hidden = isResolved
  }
  if (subthreadEl) {
    subthreadEl.hidden = isResolved && !hasReplies
  }
  if (isResolved) {
    threadEl.querySelector('.comment-reply-form')?.remove()
    card.querySelector('.comment-confirm-btn')?.remove()
    card.classList.remove('is-action-needed')
    const manageBtn = card.querySelector<HTMLElement>('[data-action="manage-signers"]')
    if (manageBtn) {
      manageBtn.hidden = true
    }
  } else {
    const manageBtn = card.querySelector<HTMLElement>('[data-action="manage-signers"]')
    if (manageBtn) {
      manageBtn.hidden = false
    }
  }

  const authorMeta = card.querySelector('.comment-author-meta')
  const existingBadge = card.querySelector('[data-comment-resolved-badge="true"]')
  const bodyWrap = card.querySelector('.comment-body-wrap')
  const existingMeta = card.querySelector('[data-comment-resolved-meta="true"]')

  if (isResolved && resolvedBy) {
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
    if (resolvedAt) {
      small.title = resolvedAt
    }
    small.textContent = `✓ Resolved by @${resolvedBy} · just now`
    footer.appendChild(small)
    if (!existingMeta && bodyWrap) {
      bodyWrap.appendChild(footer)
    }
  } else {
    existingBadge?.remove()
    existingMeta?.remove()
    if (activeListEl && threadEl.parentElement !== activeListEl) {
      activeListEl.appendChild(threadEl)
    }
  }
}
