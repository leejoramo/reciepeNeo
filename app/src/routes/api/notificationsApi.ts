/**
 * @file REST API routes for the extensible Notification Hub (unread counts, explicit @mention
 * acknowledgment, bulk category read watermarks, per-item mute, and Atom feed token management).
 */

import { Elysia } from 'elysia'
import { buildAppUrl } from '@/config'
import { type AuthUser, requirePermission } from '@/guards/auth'
import {
  acknowledgeNotification,
  getUnreadCounts,
  isConfirmationNotificationEvent,
  markCategoryRead,
  type NotificationEventType,
  revokeUserFeedToken,
  rotateUserFeedToken,
  toggleMuteTarget,
} from '@/modules/notifications/notificationService'

const VALID_CATEGORIES = new Set<NotificationEventType>([
  'comment',
  'confirmation',
  'task',
  'calendar',
  'content_updated',
])

/**
 * Elysia router mounted under `/api/notifications`.
 */
export const notificationsApi = new Elysia({ prefix: '/api/notifications' })
  .get(
    '/count',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      return getUnreadCounts(user)
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/:id/ack',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const eventId = Number(ctx.params.id)
      if (!user || user.id <= 0 || !Number.isInteger(eventId)) {
        ctx.set.status = 400
        return { error: 'Invalid user or notification ID' }
      }
      if (isConfirmationNotificationEvent(eventId)) {
        ctx.set.status = 400
        return {
          error: 'Confirmations must be reviewed and confirmed directly on the content page.',
        }
      }
      acknowledgeNotification(user.id, eventId)
      return { acknowledged: true, eventId, counts: getUnreadCounts(user) }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/mark-read',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      if (!user || user.id <= 0) {
        ctx.set.status = 400
        return { error: 'Authenticated user required' }
      }
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const rawCat = typeof body.category === 'string' ? body.category.trim().toLowerCase() : 'comment'
      const category: NotificationEventType = VALID_CATEGORIES.has(rawCat as NotificationEventType)
        ? (rawCat as NotificationEventType)
        : 'comment'
      markCategoryRead(user.id, category)
      return { ok: true, category, counts: getUnreadCounts(user) }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/mute',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      if (!user || user.id <= 0) {
        ctx.set.status = 400
        return { error: 'Authenticated user required' }
      }
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const contentType = String(body.contentType ?? '').trim()
      const contentId = String(body.contentId ?? '').trim()
      if (!contentType || !contentId) {
        ctx.set.status = 400
        return { error: 'contentType and contentId are required' }
      }
      const muted = toggleMuteTarget(user.id, contentType, contentId)
      return { muted, contentType, contentId }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/feed-token/rotate',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      if (!user || user.id <= 0) {
        ctx.set.status = 400
        return { error: 'Authenticated user required' }
      }
      const token = rotateUserFeedToken(user.id)
      const origin = new URL(ctx.request.url).origin
      const feedPath = buildAppUrl(`/feeds/notifications/${token}.atom`)
      return {
        token,
        feedUrl: `${origin}${feedPath}`,
        mentionsFeedUrl: `${origin}${feedPath}?type=mention`,
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/feed-token/revoke',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      if (!user || user.id <= 0) {
        ctx.set.status = 400
        return { error: 'Authenticated user required' }
      }
      revokeUserFeedToken(user.id)
      return { revoked: true }
    },
    { beforeHandle: requirePermission('content:read') },
  )
