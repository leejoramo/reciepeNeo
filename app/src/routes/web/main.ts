/**
 * @file Web UI main routes: Home dashboard (`/`) and full-text Search (`/search`).
 */

import { Elysia } from 'elysia'
import { canReadContentItem, scopeFor } from '@/content/contentService'
import { type AuthUser, requirePermission } from '@/guards/auth'
import { computeCollectionStats } from '@/modules/recipes/analytics'
import { getCategoryMetadata, listRecipeSummaries } from '@/modules/recipes/storage'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

/**
 * Elysia router for `/` and `/search`.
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
      const recent = [...recipes]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 6)

      const categoryCards = stats.categories.map((c) => ({
        ...getCategoryMetadata(c.name),
        count: c.count,
      }))

      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('index.pug', {
        title: 'Home',
        recentRecipes: recent,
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
