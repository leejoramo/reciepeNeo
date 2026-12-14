/**
 * @file Web UI routes for the Notification Hub (`/notifications`) and private per-user
 * Atom 1.0 RSS feeds (`/feeds/notifications/:token.atom`).
 */

import { Elysia } from 'elysia'
import { getUserGrants } from '@/auth/rbacService'
import { buildAppUrl, getConfig } from '@/config'
import { type AuthUser, type Permission, requirePermission } from '@/guards/auth'
import { createRateLimitGuard } from '@/guards/dosGuards'
import { listAllConfirmationsForUser } from '@/modules/comments/commentsService'
import {
  acknowledgeNotification,
  getUnreadCounts,
  getUserByFeedToken,
  hasUserFeedToken,
  isConfirmationNotificationEvent,
  isFeedLoginFresh,
  listUserNotifications,
  markCategoryRead,
  renderAtomFeedXml,
  renderAtomReauthNoticeXml,
  revokeUserFeedToken,
  rotateUserFeedToken,
} from '@/modules/notifications/notificationService'
import { redirectWithFlash } from '@/utils/flash'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

/**
 * Elysia router for `/notifications` and `/feeds/notifications/:tokenFile`.
 */
export const webNotificationRoutes = new Elysia()
  .get(
    '/notifications',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      const rawTab = typeof ctx.query.tab === 'string' ? ctx.query.tab.trim().toLowerCase() : 'unread'
      const tab: 'needs_ack' | 'unread' | 'read' | 'all' =
        rawTab === 'needs_ack' || rawTab === 'read' || rawTab === 'all' ? rawTab : 'unread'
      const filterType =
        typeof ctx.query.type === 'string' ? ctx.query.type.trim().toLowerCase() : 'all'

      const items = listUserNotifications(user, { tab, filterType, limit: 100 })
      const counts = getUnreadCounts(user)
      const pendingConfirmationsCount =
        user && user.id > 0 ? listAllConfirmationsForUser(user).needsMyConfirmation.length : 0
      const hasFeedToken = user && user.id > 0 ? hasUserFeedToken(user.id) : false

      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('notifications.pug', {
        title: 'Notifications',
        tab,
        filterType,
        items,
        counts,
        pendingConfirmationsCount,
        hasFeedToken,
      })
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/notifications/mark-read',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      if (user && user.id > 0) {
        markCategoryRead(user.id, 'comment')
      }
      return redirectWithFlash(
        buildAppUrl('/notifications?tab=unread'),
        'Marked general comments as read (direct @mentions still require acknowledgment).',
        'info',
      )
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/notifications/:id/ack',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const eventId = Number(ctx.params.id)
      if (user && user.id > 0 && Number.isInteger(eventId)) {
        if (isConfirmationNotificationEvent(eventId)) {
          return redirectWithFlash(
            buildAppUrl('/notifications?tab=needs_ack'),
            'Please open the page to review and confirm this item.',
            'warning',
          )
        }
        acknowledgeNotification(user.id, eventId)
      }
      return redirectWithFlash(
        buildAppUrl('/notifications?tab=needs_ack'),
        'Acknowledged @mention.',
        'success',
      )
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/notifications/feed-token/rotate',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      if (!user || user.id <= 0) {
        return redirectWithFlash(
          buildAppUrl('/notifications'),
          'Sign in with a real user account to generate a private RSS/Atom feed.',
          'warning',
        )
      }
      const token = rotateUserFeedToken(user.id)
      const origin = new URL(ctx.request.url).origin
      const feedUrl = `${origin}${buildAppUrl(`/feeds/notifications/${token}.atom`)}`
      return redirectWithFlash(
        buildAppUrl('/notifications'),
        `Generated private Atom feed URL (copy now, shown once): ${feedUrl}`,
        'success',
      )
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/notifications/feed-token/revoke',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      if (user && user.id > 0) {
        revokeUserFeedToken(user.id)
      }
      return redirectWithFlash(
        buildAppUrl('/notifications'),
        'Revoked private Atom feed URL.',
        'info',
      )
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .get(
    '/feeds/notifications/:tokenFile',
    (ctx) => {
    const rawFile = decodeURIComponent(ctx.params.tokenFile || '')
    const token = rawFile.endsWith('.atom') ? rawFile.slice(0, -5) : rawFile
    const userRow = getUserByFeedToken(token)
    if (!userRow) {
      ctx.set.status = 404
      return 'Feed not found'
    }

    const { groups, grants } = getUserGrants(userRow.id)
    const feedUser: AuthUser = {
      id: userRow.id,
      username: userRow.username,
      email: userRow.email,
      displayName: userRow.display_name || userRow.username,
      groups,
      roles: Array.from(new Set(grants.map((g) => g.roleName))),
      permissions: new Set<Permission>(
        grants.flatMap((g) => g.permissions as Permission[]),
      ),
      grants,
    }

    const urlObj = new URL(ctx.request.url)
    const maxInactiveDays = getConfig().feedMaxInactiveDays
    if (!isFeedLoginFresh(userRow.last_login_at, maxInactiveDays)) {
      const loginUrl = `${urlObj.origin}${buildAppUrl('/login')}`
      const noticeXml = renderAtomReauthNoticeXml(
        { id: userRow.id, username: userRow.username, lastLoginAt: userRow.last_login_at },
        loginUrl,
        urlObj.toString(),
        maxInactiveDays,
      )
      return new Response(noticeXml, {
        headers: {
          'Content-Type': 'application/atom+xml; charset=utf-8',
          'Cache-Control': 'private, no-store',
        },
      })
    }

    const filterType =
      typeof ctx.query.type === 'string' ? ctx.query.type.trim().toLowerCase() : 'all'
    const items = listUserNotifications(feedUser, { tab: 'all', filterType, limit: 50 })
    const xml = renderAtomFeedXml(feedUser, items, urlObj.origin, urlObj.toString())

    return new Response(xml, {
      headers: {
        'Content-Type': 'application/atom+xml; charset=utf-8',
        'Cache-Control': 'private, no-store',
      },
    })
    },
    { beforeHandle: createRateLimitGuard('feeds', 60, 60_000) },
  )
