/**
 * @file Web routes for the Inventory Dashboard (`/inventory`) and Item Detail (`/inventory/:slug`).
 */

import { Elysia } from 'elysia'
import { userHasPermissionForScope } from '@/content/contentService'
import { getDatabase } from '@/database/sqlite'
import { type AuthUser, requirePermission } from '@/guards/auth'
import {
  formatPrimaryAndSecondaryQty,
  getInventoryItemBySlug,
  getUnmatchedInbox,
  listIgnoredLines,
  listInventoryItems,
  listLocations,
  resolvePrimaryDisplayUnit,
  syncAllPublishedRecipes,
} from '@/modules/inventory/inventoryService'
import { formatStockQuantity, getUnitOptionsForItem, normalizeUnitName, resolveDefaultUnit } from '@/modules/inventory/units'
import { listRecipeSummaries } from '@/modules/recipes/storage'
import {
  exportLocationsToMarkdown,
  listLocationsWithCounts,
} from '@/modules/inventory/locationService'
import { getDescendantLocationIds } from '@/modules/tasks/checklistService'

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
      const canWrite = userHasPermissionForScope(user, 'inventory:write', '/inventory')
      const canManage = userHasPermissionForScope(user, 'inventory:manage', '/inventory')
      const canEditRecipes = userHasPermissionForScope(user, 'content:edit', '/recipes')
      const canReviewUnmatched = canWrite || canEditRecipes
      const tab =
        ctx.query.tab === 'unmatched' && canReviewUnmatched
          ? 'unmatched'
          : ctx.query.tab === 'locations' && canManage
            ? 'locations'
            : 'stock'
      const isBulkMode = tab === 'stock' && canWrite && ctx.query.mode === 'bulk'
      const stockFilter =
        ctx.query.stock === 'low' || ctx.query.stock === 'out' || ctx.query.stock === 'setup'
          ? ctx.query.stock
          : 'all'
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

      const locationParam =
        typeof ctx.query.location === 'string' && ctx.query.location.trim()
          ? Number.parseInt(ctx.query.location, 10)
          : null
      const locationFilterIds =
        locationParam && Number.isInteger(locationParam) && locationParam > 0
          ? new Set(getDescendantLocationIds(locationParam))
          : null

      const allItems = listInventoryItems({})
      const items = listInventoryItems({ stockFilter, q })
        .filter((it) => !locationFilterIds || (it.location_id !== null && locationFilterIds.has(it.location_id)))
        .map(enrichItem)
      const lowCount = allItems.filter((i) => i.status === 'low' || i.status === 'out').length
      const setupIssueCount = allItems.filter((i) => (i.setupIssues?.length ?? 0) > 0).length
      const unmatchedEntries = getUnmatchedInbox()
      const ignoredLines = listIgnoredLines()
      const locations = listLocations()
      const locationTree = canManage ? listLocationsWithCounts() : []
      const locationsMarkdown = canManage ? exportLocationsToMarkdown() : ''

      const renderPug = (
        ctx as unknown as { renderPug: (v: string, d?: Record<string, unknown>) => string }
      ).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('inventory.pug', {
        title: isBulkMode ? 'Bulk Update · Inventory' : tab === 'locations' ? 'Locations · Inventory' : 'Inventory',
        items,
        allItems,
        totalCount: allItems.length,
        lowCount,
        setupIssueCount,
        unmatchedEntries,
        ignoredLines,
        locations,
        locationTree,
        locationsMarkdown,
        activeTab: tab,
        isBulkMode,
        stockFilter,
        q,
        canWrite,
        canManage,
        canEditRecipes,
        canReviewUnmatched,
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
      const primaryUnit = resolvePrimaryDisplayUnit(detail.item, detail.conversions)
      const qtyDisplay = formatPrimaryAndSecondaryQty(
        detail.item.current_qty,
        detail.item.base_unit,
        primaryUnit,
      )
      const toPrimary = (baseVal: number | null | undefined): number | null =>
        baseVal !== null && baseVal !== undefined && primaryUnit.toBaseFactor > 0
          ? Math.round((baseVal / primaryUnit.toBaseFactor) * 100) / 100
          : null

      const parLevels = detail.item.par_levels ?? []
      const defaultParRow = parLevels.find((p) => p.weekday === null)
      const defaultParInPrimary = toPrimary(defaultParRow?.par_qty ?? null)
      const weekdayParsInPrimary: Record<number, number | null> = {}
      for (let d = 0; d <= 6; d++) {
        const row = parLevels.find((p) => p.weekday === d)
        weekdayParsInPrimary[d] = toPrimary(row?.par_qty ?? null)
      }
      const batchYieldInPrimary = toPrimary(detail.item.batch_yield_base_qty)
      const matchingConv = !primaryUnit.isBaseUnit
        ? detail.conversions.find(
            (c) =>
              normalizeUnitName(c.unit_name.split(' (')[0]) ===
              normalizeUnitName(primaryUnit.unitName),
          )
        : null
      const containerSizeDisplay =
        matchingConv && detail.item.base_unit !== 'each'
          ? matchingConv.display_amount ||
            formatStockQuantity(matchingConv.to_base_factor, detail.item.base_unit)
          : ''

      const isPrepared = detail.item.item_type === 'prepared'
      const defaultReceiveUnit = isPrepared
        ? primaryUnit.unitName
        : resolveDefaultUnit(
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
      const recipeOptions = listRecipeSummaries()
        .map((r) => ({ id: r.id, title: r.title }))
        .sort((a, b) => a.title.localeCompare(b.title))

      const renderPug = (
        ctx as unknown as { renderPug: (v: string, d?: Record<string, unknown>) => string }
      ).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('inventory_detail.pug', {
        title: `${detail.item.name} · Inventory`,
        detail,
        otherItems,
        unitOptions,
        primaryUnit,
        qtyDisplay,
        defaultParInPrimary,
        weekdayParsInPrimary,
        batchYieldInPrimary,
        containerSizeDisplay,
        recipeOptions,
        defaultReceiveUnit,
        defaultCountUnit,
        quickAddQty: isPrepared ? batchYieldInPrimary : detail.item.default_receive_qty,
        locations,
        canWrite: userHasPermissionForScope(user, 'inventory:write', '/inventory'),
        canManage: userHasPermissionForScope(user, 'inventory:manage', '/inventory'),
      })
    },
    { beforeHandle: requirePermission('inventory:read') },
  )
