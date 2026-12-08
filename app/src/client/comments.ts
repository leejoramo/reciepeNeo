/**
 * @file Interactive client controller for the GitHub Discussions-inspired `+commentsSection`:
 * progressive-disclosure composer, 1-level inline Reply composer (from Level 1, Level 2, or
 * sub-thread footer), `Cmd/Ctrl + Enter` submit, 4-emoji single-choice reactions, `...` overflow
 * menu (`Copy link`, `Edit`, `Delete`), reply collapsing (`Show X previous replies`), cascade
 * deletion, Resolve/Reopen (7-day inline retention), `@mention` ack, thread mute, and deep-links.
 */

import { apiClient } from './apiClient'
import { updateNotificationBadge } from './core'
import { clearTiptapEditor, getTiptapEditor, mountTiptapShell } from './tiptap-editor'

const REACTION_EMOJIS = ['👍', '❤️', '🎉', '👀'] as const

interface RenderedCommentDto {
  id: string
  parentId?: string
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
function renderCardReactions(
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
 * Creates a GitHub Discussions-style 3-zone `<article class="comment-card">` DOM element.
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
  headerActions.appendChild(menuDetails)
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

  if (comment.acknowledgedBy && comment.acknowledgedBy.length > 0) {
    const footer = document.createElement('footer')
    footer.className = 'comment-ack-receipts'
    const small = document.createElement('small')
    small.textContent = `✓ Seen by ${comment.acknowledgedBy.map((u) => `@${u}`).join(', ')}`
    footer.appendChild(small)
    bodyWrap.appendChild(footer)
  }

  article.appendChild(bodyWrap)

  // 3. Footer / Engagement Bar
  const footerBar = document.createElement('footer')
  footerBar.className = 'comment-card-footer'

  const footerLeft = document.createElement('div')
  footerLeft.className = 'comment-footer-left'

  const reactionsEl = document.createElement('div')
  reactionsEl.className = 'comment-reactions'
  reactionsEl.dataset.commentReactions = 'true'
  footerLeft.appendChild(reactionsEl)

  if (!isArchived) {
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
    footerLeft.appendChild(picker)
  }

  footerBar.appendChild(footerLeft)

  if (!isReply && !isArchived) {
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

  renderCardReactions(article, comment.reactions || {}, comment.userReaction ?? null, isArchived)
  return article
}

/**
 * Wraps a newly created top-level comment card in a `.comment-thread` container with
 * an attached shaded `.comment-subthread` tray ready for 1-level replies.
 *
 * @param comment - Newly created top-level comment
 * @param isArchived - Whether the parent content item is archived
 * @returns `.comment-thread` wrapper element
 */
function createCommentThreadElement(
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
 * Opens an inline Tiptap (`comment` preset) reply composer at the bottom of a top-level thread.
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

  const subthreadEl = threadEl.querySelector<HTMLElement>(`[data-thread-subthread="${parentId}"]`)
  const repliesEl = threadEl.querySelector<HTMLElement>(`[data-thread-replies="${parentId}"]`)
  const subFooterEl = threadEl.querySelector<HTMLElement>('[data-subthread-reply-footer="true"]')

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
    if (subFooterEl && !threadEl.classList.contains('is-resolved')) {
      subFooterEl.hidden = false
    }
  })

  const postBtn = document.createElement('button')
  postBtn.type = 'submit'
  postBtn.textContent = 'Post Reply'

  buttons.appendChild(cancelBtn)
  buttons.appendChild(postBtn)
  btnRow.appendChild(buttons)
  form.appendChild(btnRow)

  if (subFooterEl) {
    subFooterEl.hidden = true
  }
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
    if (subthreadEl) {
      subthreadEl.hidden = false
    }
    if (repliesEl) {
      repliesEl.hidden = false
      repliesEl.appendChild(replyCard)
    }
    if (subFooterEl && !threadEl.classList.contains('is-resolved')) {
      subFooterEl.hidden = false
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
 * Unhides any intermediate collapsed replies inside a thread container.
 *
 * @param threadEl - `.comment-thread` container
 */
function expandCollapsedRepliesInThread(threadEl: HTMLElement): void {
  const hiddenReplies = threadEl.querySelectorAll<HTMLElement>('[data-collapsed-reply="true"]')
  for (const r of hiddenReplies) {
    r.hidden = false
    r.removeAttribute('data-collapsed-reply')
  }
  threadEl.querySelector('[data-action="expand-hidden-replies"]')?.remove()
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
    const insidePopover = target?.closest('details[data-comment-menu="true"], details[data-react-picker="true"]')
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
        const isResolved = res.data.isResolved
        card.dataset.resolved = String(isResolved)
        card.classList.toggle('is-resolved', isResolved)
        threadEl.classList.toggle('is-resolved', isResolved)
        btn.textContent = isResolved ? 'Reopen' : 'Resolve'

        // Hide or restore the subthread reply composer across the thread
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
        }

        const authorMeta = card.querySelector('.comment-author-meta')
        const existingBadge = card.querySelector('[data-comment-resolved-badge="true"]')
        const bodyWrap = card.querySelector('.comment-body-wrap')
        const existingMeta = card.querySelector('[data-comment-resolved-meta="true"]')

        if (isResolved && res.data.resolvedBy) {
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
          if (activeListEl && threadEl.parentElement !== activeListEl) {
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
