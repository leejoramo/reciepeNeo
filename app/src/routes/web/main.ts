/**
 * @file Web UI main routes: Home dashboard (`/`) and full-text Search (`/search`).
 */

import { Elysia } from 'elysia'
import { listSectionItems } from '@/content/bundleStorage'
import { canReadContentItem, scopeFor, userHasPermissionForScope } from '@/content/contentService'
import { listSections } from '@/content/sectionRegistry'
import { type AuthUser, requirePermission } from '@/guards/auth'
import { listUserNotifications } from '@/modules/notifications/notificationService'
import { computeCollectionStats } from '@/modules/recipes/analytics'
import { getCategoryMetadata, listRecipeSummaries } from '@/modules/recipes/storage'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

/**
 * Elysia router for `/` (Workspace Hub) and `/search`.
 */
export const webMainRoutes = new Elysia()
  .get(
    '/',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const recipes = listRecipeSummaries().filter((r) =>
        canReadContentItem(user, scopeFor('recipes', r.category, r.slug), r.status, r.author),
      )
      const stats = computeCollectionStats()
      const recentRecipes = [...recipes]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 6)

      const categoryCards = stats.categories.map((c) => ({
        ...getCategoryMetadata(c.name),
        count: c.count,
      }))

      // 1. Urgent notifications & pending confirmations for signed-in user
      const urgentNotifications =
        user && user.id > 0
          ? listUserNotifications(user, { tab: 'needs_ack', limit: 5 })
          : []

      // 2. Readable content sections & recent blog/non-recipe updates
      const readableSections = listSections().filter((s) =>
        userHasPermissionForScope(user, 'content:read', s.scopePath),
      )
      const sectionCards = readableSections.map((sec) => {
        const count =
          sec.sectionId === 'recipes'
            ? recipes.length
            : listSectionItems(sec.sectionId).filter((i) =>
                canReadContentItem(user, i.scopePath, i.status, i.author),
              ).length
        return {
          id: sec.sectionId,
          title: sec.title,
          description: sec.description,
          href: `/${sec.sectionId}`,
          count,
        }
      })

      const recentBlogPosts = listSectionItems('blog')
        .filter((i) => canReadContentItem(user, i.scopePath, i.status, i.author))
        .slice(0, 4)

      const recentOtherUpdates = readableSections
        .filter((s) => s.sectionId !== 'recipes' && s.sectionId !== 'blog')
        .flatMap((s) =>
          listSectionItems(s.sectionId)
            .filter((i) => canReadContentItem(user, i.scopePath, i.status, i.author))
            .map((i) => ({ ...i, sectionTitle: s.title })),
        )
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 6)

      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('index.pug', {
        title: 'Home',
        urgentNotifications,
        recentBlogPosts,
        sectionCards,
        recentOtherUpdates,
        recentRecipes,
        canCreateRecipe: userHasPermissionForScope(user, 'content:create', '/recipes'),
        stats,
        categoryCards,
      })
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .get(
    '/search',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const q = typeof ctx.query.q === 'string' ? ctx.query.q.trim() : ''
      const lowered = q.toLowerCase()
      const all = listRecipeSummaries().filter((r) =>
        canReadContentItem(user, scopeFor('recipes', r.category, r.slug), r.status, r.author),
      )
      const results = lowered
        ? all.filter(
            (r) =>
              r.title.toLowerCase().includes(lowered) ||
              r.description.toLowerCase().includes(lowered) ||
              r.category.toLowerCase().includes(lowered) ||
              r.tags.some((t) => t.toLowerCase().includes(lowered)),
          )
        : []

      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('recipes.pug', {
        title: q ? `Search: ${q}` : 'Search Recipes',
        recipes: results,
        canCreateRecipe: userHasPermissionForScope(user, 'content:create', '/recipes'),
        categories: Array.from(new Set(all.map((r) => r.category))).sort(),
        activeCategory: '',
        activeTag: '',
        searchQuery: q,
        page: 1,
        totalPages: 1,
        totalCount: results.length,
      })
    },
    { beforeHandle: requirePermission('content:read') },
  )
