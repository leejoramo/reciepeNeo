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
import { getUnitOptionsForItem, resolveDefaultUnit } from '@/modules/inventory/units'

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
      const isBulkMode = tab === 'stock' && ctx.query.mode === 'bulk'
      const stockFilter =
        ctx.query.stock === 'low' || ctx.query.stock === 'out' ? ctx.query.stock : 'all'
      const q = typeof ctx.query.q === 'string' ? ctx.query.q.trim() : ''

      const enrichItem = <T extends ReturnType<typeof listInventoryItems>[number]>(it: T) => ({
        ...it,
        unitOptions: getUnitOptionsForItem(it.base_unit, it.conversions ?? []),
        defaultReceiveUnit: resolveDefaultUnit(
          it.base_unit,
          'add',
          it.default_receive_unit,
          it.default_count_unit,
        ),
        defaultCountUnit: resolveDefaultUnit(
          it.base_unit,
          'set',
          it.default_receive_unit,
          it.default_count_unit,
        ),
      })

      const allItems = listInventoryItems({ itemType: 'ingredient' })
      const items = listInventoryItems({ itemType: 'ingredient', stockFilter, q }).map(enrichItem)
      const lowCount = allItems.filter((i) => i.status === 'low' || i.status === 'out').length
      const unmatchedEntries = getUnmatchedInbox()
      const ignoredLines = listIgnoredLines()
      const locations = listLocations()

      const renderPug = (
        ctx as unknown as { renderPug: (v: string, d?: Record<string, unknown>) => string }
      ).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('inventory.pug', {
        title: isBulkMode ? 'Bulk Update · Inventory' : 'Inventory',
        items,
        allItems,
        totalCount: allItems.length,
        lowCount,
        unmatchedEntries,
        ignoredLines,
        locations,
        activeTab: tab,
        isBulkMode,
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
      const unitOptions = getUnitOptionsForItem(detail.item.base_unit, detail.conversions)
      const defaultReceiveUnit = resolveDefaultUnit(
        detail.item.base_unit,
        'add',
        detail.item.default_receive_unit,
        detail.item.default_count_unit,
      )
      const defaultCountUnit = resolveDefaultUnit(
        detail.item.base_unit,
        'set',
        detail.item.default_receive_unit,
        detail.item.default_count_unit,
      )
      const renderPug = (
        ctx as unknown as { renderPug: (v: string, d?: Record<string, unknown>) => string }
      ).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('inventory_detail.pug', {
        title: `${detail.item.name} · Inventory`,
        detail,
        otherItems,
        unitOptions,
        defaultReceiveUnit,
        defaultCountUnit,
        locations,
        canWrite: userHasPermission(user, 'inventory:write'),
        canManage: userHasPermission(user, 'inventory:manage'),
      })
    },
    { beforeHandle: requirePermission('inventory:read') },
  )
