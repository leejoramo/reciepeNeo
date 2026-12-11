/**
 * @file Web UI route for the cross-document `/confirmations` compliance overview page.
 */

import { Elysia } from 'elysia'
import { type AuthUser, requirePermission } from '@/guards/auth'
import { listAllConfirmationsForUser } from '@/modules/comments/commentsService'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

/**
 * Elysia router mounted for `/confirmations`.
 */
export const webConfirmationRoutes = new Elysia().get(
  '/confirmations',
  (ctx) => {
    const user = (ctx as unknown as { user?: AuthUser | null }).user
    const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
    const { needsMyConfirmation, open, resolved } = listAllConfirmationsForUser(user)

    const rawTab =
      typeof ctx.query.tab === 'string' ? ctx.query.tab.trim().toLowerCase() : ''
    const defaultTab: 'needs_me' | 'open' | 'resolved' =
      needsMyConfirmation.length > 0 ? 'needs_me' : 'open'
    const tab: 'needs_me' | 'open' | 'resolved' =
      rawTab === 'needs_me' || rawTab === 'open' || rawTab === 'resolved'
        ? rawTab
        : defaultTab

    const items =
      tab === 'needs_me' ? needsMyConfirmation : tab === 'resolved' ? resolved : open

    ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
    return renderPug('confirmations.pug', {
      title: 'Confirmations · Notifications',
      tab,
      items,
      pendingConfirmationsCount: needsMyConfirmation.length,
      counts: {
        needsMe: needsMyConfirmation.length,
        open: open.length,
        resolved: resolved.length,
      },
    })
  },
  { beforeHandle: requirePermission('content:read') },
)
