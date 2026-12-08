/**
 * @file REST API routes for comments CRUD, 4-emoji single-choice reactions, Resolve/Reopen,
 * and active `@mention` user lookup.
 */

import { Elysia } from 'elysia'
import { type AuthUser, canReadContentItem, requirePermission } from '@/guards/auth'
import {
  addComment,
  CommentServiceError,
  deleteComment,
  editComment,
  listMentionableUsers,
  listRenderedComments,
  type ParentContentInfo,
  resolveParentContent,
  toggleCommentReaction,
  toggleCommentResolved,
} from '@/modules/comments/commentsService'

type CommentRouteCtx = {
  params: Record<string, string | undefined>
  body?: unknown
  set: { status?: number | string }
}

function safeDecodeParam(raw: string | undefined): string | null {
  if (!raw) {
    return null
  }
  try {
    return decodeURIComponent(raw)
  } catch {
    return null
  }
}

function resolveAuthorizedTarget(
  ctx: CommentRouteCtx,
  requireAuthUser: boolean,
):
  | { ok: true; user: AuthUser | null; parent: ParentContentInfo; commentId?: string }
  | { ok: false; status: number; error: string } {
  const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
  if (requireAuthUser && !user) {
    return { ok: false, status: 401, error: 'Authentication required' }
  }

  const contentType = safeDecodeParam(ctx.params.contentType)
  const category = safeDecodeParam(ctx.params.category)
  const slug = safeDecodeParam(ctx.params.slug)
  if (!contentType || !category || !slug) {
    return { ok: false, status: 400, error: 'Invalid content path parameters' }
  }

  let commentId: string | undefined
  if (ctx.params.commentId !== undefined) {
    const decoded = safeDecodeParam(ctx.params.commentId)
    if (!decoded) {
      return { ok: false, status: 400, error: 'Invalid comment ID parameter' }
    }
    commentId = decoded
  }

  const parent = resolveParentContent(contentType, `${category}/${slug}`)
  if (!parent || !canReadContentItem(user, parent.scopePath, parent.status, parent.author)) {
    return { ok: false, status: 404, error: 'Content item not found' }
  }

  return { ok: true, user, parent, commentId }
}

function sendError(ctx: CommentRouteCtx, err: unknown, fallbackMessage: string): { error: string } {
  if (err instanceof CommentServiceError) {
    ctx.set.status = err.statusCode
    return { error: err.message }
  }
  ctx.set.status = 400
  return { error: err instanceof Error ? err.message : fallbackMessage }
}

/**
 * Elysia router mounted under `/api/comments`.
 */
export const commentsApi = new Elysia({ prefix: '/api/comments' })
  .get(
    '/mentionable-users',
    () => ({ users: listMentionableUsers() }),
    { beforeHandle: requirePermission('content:read') },
  )
  .get(
    '/:contentType/:category/:slug',
    (ctx) => {
      const target = resolveAuthorizedTarget(ctx, false)
      if (!target.ok) {
        ctx.set.status = target.status
        return { error: target.error }
      }
      return {
        comments: listRenderedComments(target.user, target.parent),
        canPost: !target.parent.isArchived,
        isArchived: target.parent.isArchived,
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/:contentType/:category/:slug',
    async (ctx) => {
      const target = resolveAuthorizedTarget(ctx, true)
      if (!target.ok || !target.user) {
        ctx.set.status = target.ok ? 401 : target.status
        return { error: target.ok ? 'Authentication required' : target.error }
      }

      const body = (ctx.body ?? {}) as Record<string, unknown>
      const markdown = typeof body.body === 'string' ? body.body : ''
      const parentId = typeof body.parentId === 'string' ? body.parentId.trim() : undefined

      try {
        const created = await addComment(target.user, target.parent, markdown, undefined, parentId)
        ctx.set.status = 201
        return { comment: created }
      } catch (err) {
        return sendError(ctx, err, 'Failed to post comment')
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .put(
    '/:contentType/:category/:slug/:commentId',
    async (ctx) => {
      const target = resolveAuthorizedTarget(ctx, true)
      if (!target.ok || !target.user || !target.commentId) {
        ctx.set.status = target.ok ? 401 : target.status
        return { error: target.ok ? 'Authentication required' : target.error }
      }

      const body = (ctx.body ?? {}) as Record<string, unknown>
      const markdown = typeof body.body === 'string' ? body.body : ''

      try {
        const updated = await editComment(target.user, target.parent, target.commentId, markdown)
        return { comment: updated }
      } catch (err) {
        return sendError(ctx, err, 'Failed to update comment')
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .delete(
    '/:contentType/:category/:slug/:commentId',
    async (ctx) => {
      const target = resolveAuthorizedTarget(ctx, true)
      if (!target.ok || !target.user || !target.commentId) {
        ctx.set.status = target.ok ? 401 : target.status
        return { error: target.ok ? 'Authentication required' : target.error }
      }

      try {
        await deleteComment(target.user, target.parent, target.commentId)
        return { deleted: true, commentId: target.commentId }
      } catch (err) {
        return sendError(ctx, err, 'Failed to delete comment')
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/:contentType/:category/:slug/:commentId/reactions',
    async (ctx) => {
      const target = resolveAuthorizedTarget(ctx, true)
      if (!target.ok || !target.user || !target.commentId) {
        ctx.set.status = target.ok ? 401 : target.status
        return { error: target.ok ? 'Authentication required' : target.error }
      }

      const body = (ctx.body ?? {}) as Record<string, unknown>
      const emoji = typeof body.emoji === 'string' ? body.emoji.trim() : ''

      try {
        return await toggleCommentReaction(target.user, target.parent, target.commentId, emoji)
      } catch (err) {
        return sendError(ctx, err, 'Failed to toggle reaction')
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/:contentType/:category/:slug/:commentId/resolve',
    async (ctx) => {
      const target = resolveAuthorizedTarget(ctx, true)
      if (!target.ok || !target.user || !target.commentId) {
        ctx.set.status = target.ok ? 401 : target.status
        return { error: target.ok ? 'Authentication required' : target.error }
      }

      try {
        return await toggleCommentResolved(target.user, target.parent, target.commentId)
      } catch (err) {
        return sendError(ctx, err, 'Failed to toggle resolved state')
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
