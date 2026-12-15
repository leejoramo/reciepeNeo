/**
 * @file Web UI routes for the Notification Hub (`/notifications`) and private per-user
 * Atom 1.0 RSS feeds (`/feeds/notifications/:token.atom`).
 */

import { Elysia } from 'elysia'
import { getUserGrants } from '@/auth/rbacService'
import { buildAppUrl, getConfig } from '@/config'
import { listSections } from '@/content/sectionRegistry'
import { type AuthUser, type Permission, requireAuth } from '@/guards/auth'
import { createRateLimitGuard } from '@/guards/dosGuards'
import { listAllConfirmationsForUser } from '@/modules/comments/commentsService'
import {
  getUnreadCounts,
  getUserByFeedToken,
  hasUserFeedToken,
  isFeedLoginFresh,
  listUserNotifications,
  renderAtomFeedXml,
  renderAtomReauthNoticeXml,
  revokeUserFeedToken,
  rotateUserFeedToken,
} from '@/modules/notifications/notificationService'
import { redirectWithFlash } from '@/utils/flash'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

function formatNotificationMonthDay(rawTimestamp?: string | null): string {
  const raw = (rawTimestamp || '').trim()
  if (!raw) {
    return ''
  }
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)
    ? `${raw.replace(' ', 'T')}Z`
    : raw
  const d = new Date(normalized)
  if (Number.isNaN(d.getTime())) {
    return raw
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Denver',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d)
  const mm = parts.find((p) => p.type === 'month')?.value || ''
  const dd = parts.find((p) => p.type === 'day')?.value || ''
  return mm && dd ? `${mm}/${dd}` : raw
}

/**
 * Elysia router for `/notifications` and `/feeds/notifications/:tokenFile`.
 */
export const webNotificationRoutes = new Elysia()
  .get(
    '/notifications',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      const rawTab = typeof ctx.query.tab === 'string' ? ctx.query.tab.trim().toLowerCase() : 'needs_ack'
      const tab: 'needs_ack' | 'all' = rawTab === 'all' ? 'all' : 'needs_ack'
      const filterType =
        typeof ctx.query.type === 'string' ? ctx.query.type.trim().toLowerCase() : 'all'

      const sectionTitleMap = new Map<string, string>(
        listSections().map((s) => [s.sectionId.toLowerCase(), s.title]),
      )

      const rawItems = listUserNotifications(user, { tab, filterType, limit: 100 })
      const items = rawItems.map((item) => {
        const isUrgent = Boolean(item.requiresAck && !item.isAcked)
        const secKey = (item.content_type || '').toLowerCase()
        const sectionTitle =
          sectionTitleMap.get(secKey) || (secKey === 'recipes' ? 'Recipes' : item.content_type)
        const actionLabel: 'Sign-Off' | '@mention' | 'View' = isUrgent
          ? item.event_type === 'confirmation'
            ? 'Sign-Off'
            : '@mention'
          : 'View'
        return {
          ...item,
          sectionTitle,
          updatedMmDd: formatNotificationMonthDay(item.created_at),
          isUrgent,
          actionLabel,
        }
      })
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
    { beforeHandle: requireAuth() },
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
    { beforeHandle: requireAuth() },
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
    { beforeHandle: requireAuth() },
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
