/**
 * @file Web routes for the Inventory Dashboard (`/inventory`) and Item Detail (`/inventory/:slug`).
 */

import { Elysia } from 'elysia'
import { getDatabase } from '@/database/sqlite'
import { type AuthUser, requirePermission, userHasPermission } from '@/guards/auth'
import {
  getInventoryItemBySlug,
  getUnmatchedInbox,
  listIgnoredLines,
  listInventoryItems,
  listLocations,
  syncAllPublishedRecipes,
} from '@/modules/inventory/inventoryService'

function ensureInitialRecipeSync(): void {
  const db = getDatabase()
  const row = db
    .query<{ count: number }, []>('SELECT COUNT(*) AS count FROM recipe_ingredient_links')
    .get()
  if (!row || row.count === 0) {
    syncAllPublishedRecipes(db)
  }
}

/**
 * Elysia web router for `/inventory` and `/inventory/:slug`.
 */
export const webInventoryRoutes = new Elysia()
  .get(
    '/inventory',
    (ctx) => {
      ensureInitialRecipeSync()
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const tab = ctx.query.tab === 'unmatched' ? 'unmatched' : 'stock'
      const stockFilter =
        ctx.query.stock === 'low' || ctx.query.stock === 'out' ? ctx.query.stock : 'all'
      const q = typeof ctx.query.q === 'string' ? ctx.query.q.trim() : ''

      const allItems = listInventoryItems({ itemType: 'ingredient' })
      const items = listInventoryItems({ itemType: 'ingredient', stockFilter, q })
      const lowCount = allItems.filter((i) => i.status === 'low' || i.status === 'out').length
      const unmatchedEntries = getUnmatchedInbox()
      const ignoredLines = listIgnoredLines()
      const locations = listLocations()

      const renderPug = (
        ctx as unknown as { renderPug: (v: string, d?: Record<string, unknown>) => string }
      ).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('inventory.pug', {
        title: 'Inventory',
        items,
        allItems,
        totalCount: allItems.length,
        lowCount,
        unmatchedEntries,
        ignoredLines,
        locations,
        activeTab: tab,
        stockFilter,
        q,
        canWrite: userHasPermission(user, 'inventory:write'),
        canManage: userHasPermission(user, 'inventory:manage'),
        canEditRecipes: userHasPermission(user, 'content:edit'),
      })
    },
    { beforeHandle: requirePermission('inventory:read') },
  )
  .get(
    '/inventory/:slug',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      let slug = ''
      try {
        slug = decodeURIComponent(ctx.params.slug)
      } catch {
        ctx.set.status = 400
        return 'Invalid item slug'
      }

      const detail = getInventoryItemBySlug(slug)
      if (!detail) {
        ctx.set.status = 404
        return 'Inventory item not found'
      }

      const locations = listLocations()
      const otherItems = listInventoryItems({ itemType: detail.item.item_type }).filter(
        (i) => i.slug !== detail.item.slug,
      )
      const renderPug = (
        ctx as unknown as { renderPug: (v: string, d?: Record<string, unknown>) => string }
      ).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('inventory_detail.pug', {
        title: `${detail.item.name} · Inventory`,
        detail,
        otherItems,
        locations,
        canWrite: userHasPermission(user, 'inventory:write'),
        canManage: userHasPermission(user, 'inventory:manage'),
      })
    },
    { beforeHandle: requirePermission('inventory:read') },
  )
