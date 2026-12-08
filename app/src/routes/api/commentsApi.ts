/**
 * @file REST API routes for comments CRUD and active `@mention` user lookup.
 */

import { Elysia } from 'elysia'
import { type AuthUser, canReadContentItem, requirePermission } from '@/guards/auth'
import {
  addComment,
  deleteComment,
  editComment,
  listMentionableUsers,
  listRenderedComments,
  resolveParentContent,
  toggleCommentReaction,
  toggleCommentResolved,
  toggleCommentThumb,
} from '@/modules/comments/commentsService'

/**
 * Elysia router mounted under `/api/comments`.
 */
export const commentsApi = new Elysia({ prefix: '/api/comments' })
  .get(
    '/mentionable-users',
    () => ({
      users: listMentionableUsers(),
    }),
    { beforeHandle: requirePermission('content:read') },
  )
  .get(
    '/:contentType/:category/:slug',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const contentType = decodeURIComponent(ctx.params.contentType)
      const contentId = `${decodeURIComponent(ctx.params.category)}/${decodeURIComponent(ctx.params.slug)}`
      const parent = resolveParentContent(contentType, contentId)
      if (
        !parent ||
        !canReadContentItem(user, parent.scopePath, parent.status, parent.author)
      ) {
        ctx.set.status = 404
        return { error: 'Content item not found' }
      }
      const comments = listRenderedComments(user, parent)
      return {
        comments,
        canPost: !parent.isArchived,
        isArchived: parent.isArchived,
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/:contentType/:category/:slug',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      if (!user) {
        ctx.set.status = 401
        return { error: 'Authentication required' }
      }
      const contentType = decodeURIComponent(ctx.params.contentType)
      const contentId = `${decodeURIComponent(ctx.params.category)}/${decodeURIComponent(ctx.params.slug)}`
      const parent = resolveParentContent(contentType, contentId)
      if (
        !parent ||
        !canReadContentItem(user, parent.scopePath, parent.status, parent.author)
      ) {
        ctx.set.status = 404
        return { error: 'Content item not found' }
      }

      const body = (ctx.body ?? {}) as Record<string, unknown>
      const markdown = typeof body.body === 'string' ? body.body : ''
      const parentId = typeof body.parentId === 'string' ? body.parentId.trim() : undefined

      try {
        const created = await addComment(user, parent, markdown, undefined, parentId)
        ctx.set.status = 201
        return { comment: created }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to post comment'
        const lower = msg.toLowerCase()
        ctx.set.status = lower.includes('forbidden')
          ? 403
          : lower.includes('not found')
            ? 404
            : lower.includes('archived') || lower.includes('resolved')
              ? 409
              : 400
        return { error: msg }
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .put(
    '/:contentType/:category/:slug/:commentId',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      if (!user) {
        ctx.set.status = 401
        return { error: 'Authentication required' }
      }
      const contentType = decodeURIComponent(ctx.params.contentType)
      const contentId = `${decodeURIComponent(ctx.params.category)}/${decodeURIComponent(ctx.params.slug)}`
      const commentId = decodeURIComponent(ctx.params.commentId)
      const parent = resolveParentContent(contentType, contentId)
      if (
        !parent ||
        !canReadContentItem(user, parent.scopePath, parent.status, parent.author)
      ) {
        ctx.set.status = 404
        return { error: 'Content item not found' }
      }

      const body = (ctx.body ?? {}) as Record<string, unknown>
      const markdown = typeof body.body === 'string' ? body.body : ''

      try {
        const updated = await editComment(user, parent, commentId, markdown)
        return { comment: updated }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to update comment'
        ctx.set.status = msg.toLowerCase().includes('forbidden')
          ? 403
          : msg.toLowerCase().includes('not found')
            ? 404
            : msg.toLowerCase().includes('archived')
              ? 409
              : 400
        return { error: msg }
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .delete(
    '/:contentType/:category/:slug/:commentId',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      if (!user) {
        ctx.set.status = 401
        return { error: 'Authentication required' }
      }
      const contentType = decodeURIComponent(ctx.params.contentType)
      const contentId = `${decodeURIComponent(ctx.params.category)}/${decodeURIComponent(ctx.params.slug)}`
      const commentId = decodeURIComponent(ctx.params.commentId)
      const parent = resolveParentContent(contentType, contentId)
      if (
        !parent ||
        !canReadContentItem(user, parent.scopePath, parent.status, parent.author)
      ) {
        ctx.set.status = 404
        return { error: 'Content item not found' }
      }

      try {
        await deleteComment(user, parent, commentId)
        return { deleted: true, commentId }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to delete comment'
        ctx.set.status = msg.toLowerCase().includes('forbidden')
          ? 403
          : msg.toLowerCase().includes('not found')
            ? 404
            : msg.toLowerCase().includes('archived')
              ? 409
              : 400
        return { error: msg }
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/:contentType/:category/:slug/:commentId/thumbs',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      if (!user) {
        ctx.set.status = 401
        return { error: 'Authentication required' }
      }
      const contentType = decodeURIComponent(ctx.params.contentType)
      const contentId = `${decodeURIComponent(ctx.params.category)}/${decodeURIComponent(ctx.params.slug)}`
      const commentId = decodeURIComponent(ctx.params.commentId)
      const parent = resolveParentContent(contentType, contentId)
      if (
        !parent ||
        !canReadContentItem(user, parent.scopePath, parent.status, parent.author)
      ) {
        ctx.set.status = 404
        return { error: 'Content item not found' }
      }

      try {
        return await toggleCommentThumb(user, parent, commentId)
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to toggle thumbs-up'
        ctx.set.status = msg.toLowerCase().includes('forbidden')
          ? 403
          : msg.toLowerCase().includes('not found')
            ? 404
            : msg.toLowerCase().includes('archived')
              ? 409
              : 400
        return { error: msg }
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/:contentType/:category/:slug/:commentId/reactions',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      if (!user) {
        ctx.set.status = 401
        return { error: 'Authentication required' }
      }
      const contentType = decodeURIComponent(ctx.params.contentType)
      const contentId = `${decodeURIComponent(ctx.params.category)}/${decodeURIComponent(ctx.params.slug)}`
      const commentId = decodeURIComponent(ctx.params.commentId)
      const parent = resolveParentContent(contentType, contentId)
      if (
        !parent ||
        !canReadContentItem(user, parent.scopePath, parent.status, parent.author)
      ) {
        ctx.set.status = 404
        return { error: 'Content item not found' }
      }

      const body = (ctx.body ?? {}) as Record<string, unknown>
      const emoji = typeof body.emoji === 'string' ? body.emoji.trim() : ''

      try {
        return await toggleCommentReaction(user, parent, commentId, emoji)
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to toggle reaction'
        const lower = msg.toLowerCase()
        ctx.set.status = lower.includes('forbidden')
          ? 403
          : lower.includes('not found')
            ? 404
            : lower.includes('archived')
              ? 409
              : 400
        return { error: msg }
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/:contentType/:category/:slug/:commentId/resolve',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      if (!user) {
        ctx.set.status = 401
        return { error: 'Authentication required' }
      }
      const contentType = decodeURIComponent(ctx.params.contentType)
      const contentId = `${decodeURIComponent(ctx.params.category)}/${decodeURIComponent(ctx.params.slug)}`
      const commentId = decodeURIComponent(ctx.params.commentId)
      const parent = resolveParentContent(contentType, contentId)
      if (
        !parent ||
        !canReadContentItem(user, parent.scopePath, parent.status, parent.author)
      ) {
        ctx.set.status = 404
        return { error: 'Content item not found' }
      }

      try {
        return await toggleCommentResolved(user, parent, commentId)
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to toggle resolved state'
        ctx.set.status = msg.toLowerCase().includes('forbidden')
          ? 403
          : msg.toLowerCase().includes('not found')
            ? 404
            : msg.toLowerCase().includes('archived')
              ? 409
              : 400
        return { error: msg }
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
