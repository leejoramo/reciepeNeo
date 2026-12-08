/**
 * @file Inline Tiptap (`comment` preset) reply composer and comment edit form lifecycle helpers.
 */

import { apiClient } from '../apiClient'
import { getTiptapEditor, mountTiptapShell } from '../tiptap-editor'
import {
  buildInlineTiptapShell,
  createCommentCardElement,
  type RenderedCommentDto,
} from './dom'

/**
 * Binds `Cmd/Ctrl + Enter` inside a form to submit it immediately.
 *
 * @param form - Form element containing a Tiptap comment editor
 */
export function bindCtrlEnterSubmit(form: HTMLFormElement): void {
  form.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault()
      form.requestSubmit()
    }
  })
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
export function openInlineReplyComposer(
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

  const escapedParentId = CSS.escape(parentId)
  const subthreadEl = threadEl.querySelector<HTMLElement>(
    `[data-thread-subthread="${escapedParentId}"]`,
  )
  const repliesEl = threadEl.querySelector<HTMLElement>(
    `[data-thread-replies="${escapedParentId}"]`,
  )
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
export function openInlineCommentEditor(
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
