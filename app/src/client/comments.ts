/**
 * @file Interactive client controller for the reusable `+commentsSection` component:
 * handles posting comments, inline Tiptap editing, deletion, inline `@mention`
 * acknowledgment, and per-item thread muting.
 */

import { apiClient } from './apiClient'
import { updateNotificationBadge } from './core'
import { clearTiptapEditor, mountTiptapShell } from './tiptap-editor'

interface RenderedCommentDto {
  id: string
  timestamp: string
  author: string
  editedAt?: string
  bodyMarkdown: string
  bodyHtml: string
  mentions: string[]
  canEdit: boolean
  canDelete: boolean
  needsAck: boolean
  eventId?: number
  acknowledgedBy: string[]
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
 * Creates a comment `<article class="comment-card">` DOM element from an API response.
 *
 * @param comment - Rendered comment payload from the server
 * @returns Constructed `<article>` element
 */
function createCommentCardElement(comment: RenderedCommentDto): HTMLElement {
  const article = document.createElement('article')
  article.className = comment.needsAck ? 'comment-card is-needs-ack' : 'comment-card'
  article.id = `comment-${comment.id}`
  article.dataset.commentId = comment.id
  article.dataset.commentMarkdown = comment.bodyMarkdown

  const header = document.createElement('header')
  header.className = 'comment-card-header'

  const author = document.createElement('strong')
  author.className = 'comment-author'
  author.textContent = `@${comment.author}`
  header.appendChild(author)

  const time = document.createElement('time')
  time.className = 'comment-time'
  time.textContent = comment.timestamp
  header.appendChild(time)

  if (comment.editedAt) {
    const edited = document.createElement('small')
    edited.className = 'comment-edited'
    edited.textContent = `(edited ${comment.editedAt})`
    header.appendChild(edited)
  }

  const actions = document.createElement('div')
  actions.className = 'comment-actions'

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

  const body = document.createElement('div')
  body.className = 'comment-body'
  body.dataset.commentBody = 'true'
  body.innerHTML = comment.bodyHtml
  article.appendChild(body)

  if (comment.acknowledgedBy && comment.acknowledgedBy.length > 0) {
    const footer = document.createElement('footer')
    footer.className = 'comment-ack-receipts'
    const small = document.createElement('small')
    small.textContent = `✓ Seen by ${comment.acknowledgedBy.map((u) => `@${u}`).join(', ')}`
    footer.appendChild(small)
    article.appendChild(footer)
  }

  return article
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
  toolbar.setAttribute('aria-label', 'Edit comment formatting')
  shell.appendChild(toolbar)

  const surface = document.createElement('div')
  surface.className = 'tiptap-surface'
  shell.appendChild(surface)

  const textarea = document.createElement('textarea')
  textarea.id = fieldId
  textarea.name = 'body'
  textarea.className = 'tiptap-source'
  textarea.rows = 3
  textarea.value = existingMd
  shell.appendChild(textarea)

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
  mountTiptapShell(shell)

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

    const header = card.querySelector('.comment-card-header')
    if (header && updated.editedAt) {
      let editedEl = header.querySelector<HTMLElement>('.comment-edited')
      if (!editedEl) {
        editedEl = document.createElement('small')
        editedEl.className = 'comment-edited'
        const actions = header.querySelector('.comment-actions')
        if (actions) {
          header.insertBefore(editedEl, actions)
        } else {
          header.appendChild(editedEl)
        }
      }
      editedEl.textContent = `(edited ${updated.editedAt})`
    }

    form.remove()
    announce('Comment updated.')
  })
}

/**
 * Initializes event handlers on a `[data-comments-section="true"]` container.
 *
 * @param section - Comments section root element
 */
function initCommentsSection(section: HTMLElement): void {
  const contentType = section.dataset.contentType || ''
  const contentId = section.dataset.contentId || ''
  if (!contentType || !contentId) {
    return
  }
  const baseApi = buildCommentsApiUrl(contentType, contentId)
  const listEl = section.querySelector<HTMLElement>('[data-comments-list="true"]')
  const statusEl = section.querySelector<HTMLElement>('[data-comments-status="true"]')
  const headingSpan = section.querySelector<HTMLElement>('#comments-heading span')

  const announce = (msg: string, isError = false) => {
    if (!statusEl) {
      return
    }
    statusEl.textContent = msg
    statusEl.classList.toggle('sr-only', !isError)
    statusEl.classList.toggle('field-error', isError)
  }

  const updateCount = () => {
    if (!listEl) {
      return
    }
    const count = listEl.querySelectorAll('.comment-card').length
    if (headingSpan) {
      headingSpan.textContent = ` Comments (${count})`
    }
    const emptyEl = listEl.querySelector('[data-comments-empty="true"]')
    if (count === 0 && !emptyEl) {
      const p = document.createElement('p')
      p.className = 'comments-empty'
      p.dataset.commentsEmpty = 'true'
      p.textContent = 'No comments yet. Start the conversation below!'
      listEl.appendChild(p)
    } else if (count > 0 && emptyEl) {
      emptyEl.remove()
    }
  }

  const composerForm = section.querySelector<HTMLFormElement>('[data-comment-form="true"]')
  if (composerForm && listEl) {
    composerForm.addEventListener('submit', async (event) => {
      event.preventDefault()
      const textarea = composerForm.querySelector<HTMLTextAreaElement>('textarea[name="body"]')
      const submitBtn = composerForm.querySelector<HTMLButtonElement>('button[type="submit"]')
      const shell = composerForm.querySelector<HTMLElement>('.tiptap-shell')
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
      const card = createCommentCardElement(res.data.comment)
      listEl.appendChild(card)
      if (shell) {
        clearTiptapEditor(shell)
      } else if (textarea) {
        textarea.value = ''
      }
      updateCount()
      announce('Comment posted.')
    })
  }

  section.addEventListener('click', async (event) => {
    const btn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-action]')
    if (!btn) {
      return
    }
    const action = btn.dataset.action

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
      if (!window.confirm('Delete this comment?')) {
        return
      }
      btn.disabled = true
      const res = await apiClient.delete(`${baseApi}/${encodeURIComponent(commentId)}`)
      btn.disabled = false
      if (res.ok) {
        card.remove()
        updateCount()
        announce('Comment deleted.')
      } else {
        announce(res.error || 'Failed to delete comment.', true)
      }
    }
  })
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
