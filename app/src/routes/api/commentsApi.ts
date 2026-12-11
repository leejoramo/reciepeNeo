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
  listAssignableTargets,
  listMentionableUsers,
  listRenderedComments,
  type ParentContentInfo,
  resolveParentContent,
  submitCommentResponse,
  toggleCommentReaction,
  toggleCommentResolved,
  updateConfirmationSigners,
} from '@/modules/comments/commentsService'
import { getUnreadCounts } from '@/modules/notifications/notificationService'

type CommentRouteCtx = {
  params?: Record<string, string | undefined>
  query?: Record<string, string | undefined>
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

  let contentType: string | null = null
  let contentId: string | null = null

  if (ctx.query?.section && ctx.query?.id) {
    contentType = ctx.query.section.trim()
    contentId = ctx.query.id.trim().replace(/^\/+|\/+$/g, '')
  } else {
    contentType = safeDecodeParam(ctx.params?.contentType)
    const category = safeDecodeParam(ctx.params?.category)
    const slug = safeDecodeParam(ctx.params?.slug)
    if (category && slug) {
      contentId = `${category}/${slug}`
    }
  }

  if (!contentType || !contentId) {
    return { ok: false, status: 400, error: 'Invalid content path parameters' }
  }

  let commentId: string | undefined
  if (ctx.params?.commentId !== undefined) {
    const decoded = safeDecodeParam(ctx.params.commentId)
    if (!decoded) {
      return { ok: false, status: 400, error: 'Invalid comment ID parameter' }
    }
    commentId = decoded
  }

  const parent = resolveParentContent(contentType, contentId)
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
    '/assignable-targets',
    (ctx) => {
      const contentType =
        typeof ctx.query.contentType === 'string' ? ctx.query.contentType.trim() : ''
      const contentId =
        typeof ctx.query.contentId === 'string' ? ctx.query.contentId.trim() : ''
      const parent =
        contentType && contentId ? resolveParentContent(contentType, contentId) : null
      return listAssignableTargets(undefined, parent)
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .get(
    '/item',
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
    '/item',
    async (ctx) => {
      const target = resolveAuthorizedTarget(ctx, true)
      if (!target.ok || !target.user) {
        ctx.set.status = target.ok ? 401 : target.status
        return { error: target.ok ? 'Authentication required' : target.error }
      }
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const markdown = typeof body.body === 'string' ? body.body : ''
      const parentId = typeof body.parentId === 'string' ? body.parentId.trim() : undefined
      const commentType =
        typeof body.commentType === 'string' ? body.commentType.trim().toLowerCase() : undefined
      const targetUsernames = Array.isArray(body.targetUsernames)
        ? body.targetUsernames.filter((u): u is string => typeof u === 'string')
        : undefined
      const targetGroupIds = Array.isArray(body.targetGroupIds)
        ? body.targetGroupIds
            .map((id) => Number(id))
            .filter((id) => Number.isInteger(id) && id > 0)
        : undefined
      const allActiveUsers = body.allActiveUsers === true

      try {
        const created = await addComment(target.user, target.parent, markdown, undefined, parentId, {
          commentType,
          targetUsernames,
          targetGroupIds,
          allActiveUsers,
        })
        ctx.set.status = 201
        return { comment: created, counts: getUnreadCounts(target.user) }
      } catch (err) {
        return sendError(ctx, err, 'Failed to post comment')
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .put(
    '/item/:commentId',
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
    '/item/:commentId',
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
    '/item/:commentId/reactions',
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
    '/item/:commentId/resolve',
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
  .post(
    '/item/:commentId/respond',
    async (ctx) => {
      const target = resolveAuthorizedTarget(ctx, true)
      if (!target.ok || !target.user || !target.commentId) {
        ctx.set.status = target.ok ? 401 : target.status
        return { error: target.ok ? 'Authentication required' : target.error }
      }
      const payload =
        ctx.body && typeof ctx.body === 'object' ? (ctx.body as Record<string, unknown>) : undefined
      try {
        return await submitCommentResponse(target.user, target.parent, target.commentId, payload)
      } catch (err) {
        return sendError(ctx, err, 'Failed to record response')
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .put(
    '/item/:commentId/signers',
    async (ctx) => {
      const target = resolveAuthorizedTarget(ctx, true)
      if (!target.ok || !target.user || !target.commentId) {
        ctx.set.status = target.ok ? 401 : target.status
        return { error: target.ok ? 'Authentication required' : target.error }
      }
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const targetUsernames = Array.isArray(body.targetUsernames)
        ? body.targetUsernames.filter((u): u is string => typeof u === 'string')
        : undefined
      const targetGroupIds = Array.isArray(body.targetGroupIds)
        ? body.targetGroupIds
            .map((id) => Number(id))
            .filter((id) => Number.isInteger(id) && id > 0)
        : undefined
      const allActiveUsers = body.allActiveUsers === true
      try {
        return await updateConfirmationSigners(target.user, target.parent, target.commentId, {
          targetUsernames,
          targetGroupIds,
          allActiveUsers,
        })
      } catch (err) {
        return sendError(ctx, err, 'Failed to update signers')
      }
    },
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
      const commentType =
        typeof body.commentType === 'string' ? body.commentType.trim().toLowerCase() : undefined
      const targetUsernames = Array.isArray(body.targetUsernames)
        ? body.targetUsernames.filter((u): u is string => typeof u === 'string')
        : undefined
      const targetGroupIds = Array.isArray(body.targetGroupIds)
        ? body.targetGroupIds
            .map((id) => Number(id))
            .filter((id) => Number.isInteger(id) && id > 0)
        : undefined
      const allActiveUsers = body.allActiveUsers === true

      try {
        const created = await addComment(target.user, target.parent, markdown, undefined, parentId, {
          commentType,
          targetUsernames,
          targetGroupIds,
          allActiveUsers,
        })
        ctx.set.status = 201
        return { comment: created, counts: getUnreadCounts(target.user) }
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
  .post(
    '/:contentType/:category/:slug/:commentId/respond',
    async (ctx) => {
      const target = resolveAuthorizedTarget(ctx, true)
      if (!target.ok || !target.user || !target.commentId) {
        ctx.set.status = target.ok ? 401 : target.status
        return { error: target.ok ? 'Authentication required' : target.error }
      }

      const payload =
        ctx.body && typeof ctx.body === 'object' ? (ctx.body as Record<string, unknown>) : undefined

      try {
        return await submitCommentResponse(
          target.user,
          target.parent,
          target.commentId,
          payload,
        )
      } catch (err) {
        return sendError(ctx, err, 'Failed to record response')
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .put(
    '/:contentType/:category/:slug/:commentId/signers',
    async (ctx) => {
      const target = resolveAuthorizedTarget(ctx, true)
      if (!target.ok || !target.user || !target.commentId) {
        ctx.set.status = target.ok ? 401 : target.status
        return { error: target.ok ? 'Authentication required' : target.error }
      }

      const body = (ctx.body ?? {}) as Record<string, unknown>
      const targetUsernames = Array.isArray(body.targetUsernames)
        ? body.targetUsernames.filter((u): u is string => typeof u === 'string')
        : undefined
      const targetGroupIds = Array.isArray(body.targetGroupIds)
        ? body.targetGroupIds
            .map((id) => Number(id))
            .filter((id) => Number.isInteger(id) && id > 0)
        : undefined
      const allActiveUsers = body.allActiveUsers === true

      try {
        return await updateConfirmationSigners(target.user, target.parent, target.commentId, {
          targetUsernames,
          targetGroupIds,
          allActiveUsers,
        })
      } catch (err) {
        return sendError(ctx, err, 'Failed to update signers')
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
