/**
 * @file REST API routes for the unified Inventory System (`/api/inventory/*`):
 * item CRUD, fast stock adjustments, undo, aliases, custom unit conversions, hierarchical
 * locations, Unmatched Review Inbox, 1-click recipe line fixes, and scale-aware "Made This"
 * production preview & deduction.
 */

import { Elysia } from 'elysia'
import { type AuthUser, requirePermission } from '@/guards/auth'
import {
  addInventoryAlias,
  adjustInventoryStock,
  applyRecipeLineFix,
  bulkAdjustInventoryStock,
  type BulkAdjustEntry,
  createInventoryItem,
  createLocation,
  deleteInventoryItem,
  getInventoryItemBySlug,
  getUnmatchedInbox,
  ignoreUnmatchedLine,
  InventoryServiceError,
  listIgnoredLines,
  listInventoryItems,
  listLocations,
  logRecipeProduction,
  mergeInventoryItems,
  previewRecipeProduction,
  type ProductionDeductionSelection,
  type ProductionOutputInput,
  removeInventoryAlias,
  removeUnitConversion,
  replaceUnitConversionsFromText,
  syncAllPublishedRecipes,
  undoInventoryTransactions,
  unignoreLine,
  updateInventoryItem,
  upsertUnitConversion,
} from '@/modules/inventory/inventoryService'
import {
  applyLocationsMarkdownSync,
  deleteLocation,
  exportLocationsToMarkdown,
  listLocationsWithCounts,
  previewLocationsMarkdownSync,
  renameLocation,
  reorderLocations,
} from '@/modules/inventory/locationService'
import type { BaseStockUnit, InventoryItemType, LocationType } from '@/modules/inventory/types'

function sendInventoryError(
  set: { status?: number | string },
  err: unknown,
  fallback: string,
): { error: string } {
  if (err instanceof InventoryServiceError) {
    set.status = err.statusCode
    return { error: err.message }
  }
  set.status = 400
  return { error: err instanceof Error ? err.message : fallback }
}

function safeDecode(raw: string | undefined): string | null {
  if (!raw) {
    return null
  }
  try {
    return decodeURIComponent(raw)
  } catch {
    return null
  }
}

/**
 * Elysia router mounted under `/api/inventory`.
 */
export const inventoryApi = new Elysia({ prefix: '/api/inventory' })
  .get(
    '/items',
    ({ query }) => {
      const itemType =
        typeof query.type === 'string' &&
        ['ingredient', 'prepared', 'consumable', 'tool'].includes(query.type)
          ? (query.type as InventoryItemType)
          : undefined
      const stockFilter =
        query.stock === 'low' || query.stock === 'out' ? query.stock : 'all'
      const q = typeof query.q === 'string' ? query.q : undefined
      return { items: listInventoryItems({ itemType, stockFilter, q }) }
    },
    { beforeHandle: requirePermission('inventory:read', '/inventory') },
  )
  .post(
    '/items',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const body = (ctx.body ?? {}) as Record<string, unknown>
      try {
        const item = createInventoryItem(
          {
            name: String(body.name ?? ''),
            itemType:
              typeof body.itemType === 'string'
                ? (body.itemType as InventoryItemType)
                : 'ingredient',
            baseUnit:
              typeof body.baseUnit === 'string' ? (body.baseUnit as BaseStockUnit) : 'g',
            initialQty:
              typeof body.initialQty === 'number'
                ? body.initialQty
                : body.initialQty !== undefined && body.initialQty !== '' && !Number.isNaN(Number(body.initialQty))
                  ? Number(body.initialQty)
                  : 0,
            initialQtyExpression:
              typeof body.initialQtyExpression === 'string' ? body.initialQtyExpression : undefined,
            parQty:
              typeof body.parQty === 'number'
                ? body.parQty
                : body.parQty !== undefined &&
                    body.parQty !== '' &&
                    body.parQty !== null &&
                    !Number.isNaN(Number(body.parQty))
                  ? Number(body.parQty)
                  : undefined,
            parExpression:
              typeof body.parExpression === 'string' ? body.parExpression : undefined,
            lowStockThreshold:
              typeof body.lowStockThreshold === 'number'
                ? body.lowStockThreshold
                : body.lowStockThreshold !== undefined &&
                    body.lowStockThreshold !== '' &&
                    body.lowStockThreshold !== null &&
                    !Number.isNaN(Number(body.lowStockThreshold))
                  ? Number(body.lowStockThreshold)
                  : null,
            lowStockExpression:
              typeof body.lowStockExpression === 'string' ? body.lowStockExpression : undefined,
            sourceRecipeId:
              typeof body.sourceRecipeId === 'string' ? body.sourceRecipeId : null,
            batchYieldBaseQty:
              typeof body.batchYieldBaseQty === 'number'
                ? body.batchYieldBaseQty
                : body.batchYieldBaseQty !== undefined &&
                    body.batchYieldBaseQty !== '' &&
                    body.batchYieldBaseQty !== null &&
                    !Number.isNaN(Number(body.batchYieldBaseQty))
                  ? Number(body.batchYieldBaseQty)
                  : null,
            batchLabel: typeof body.batchLabel === 'string' ? body.batchLabel : '',
            locationId:
              body.locationId !== undefined &&
              body.locationId !== '' &&
              body.locationId !== null
                ? Number(body.locationId)
                : null,
            notes: typeof body.notes === 'string' ? body.notes : '',
            extraAliases: Array.isArray(body.extraAliases)
              ? body.extraAliases.map((a) => String(a))
              : [],
          },
          user?.id ?? null,
        )
        ctx.set.status = 201
        return { item }
      } catch (err) {
        return sendInventoryError(ctx.set, err, 'Failed to create inventory item')
      }
    },
    { beforeHandle: requirePermission('inventory:write', '/inventory') },
  )
  .get(
    '/items/:slug',
    ({ params, set }) => {
      const slug = safeDecode(params.slug)
      if (!slug) {
        set.status = 400
        return { error: 'Invalid item slug' }
      }
      const detail = getInventoryItemBySlug(slug)
      if (!detail) {
        set.status = 404
        return { error: 'Inventory item not found' }
      }
      return detail
    },
    { beforeHandle: requirePermission('inventory:read', '/inventory') },
  )
  .put(
    '/items/:slug',
    ({ params, body, set }) => {
      const slug = safeDecode(params.slug)
      if (!slug) {
        set.status = 400
        return { error: 'Invalid item slug' }
      }
      const payload = (body ?? {}) as Record<string, unknown>
      try {
        const rawWeekdayPars =
          payload.weekdayPars && typeof payload.weekdayPars === 'object'
            ? (payload.weekdayPars as Record<string, unknown>)
            : undefined
        let weekdayPars: Record<number, number | null> | undefined
        if (rawWeekdayPars) {
          weekdayPars = {}
          for (const [k, v] of Object.entries(rawWeekdayPars)) {
            const day = Number.parseInt(k, 10)
            if (Number.isInteger(day) && day >= 0 && day <= 6) {
              weekdayPars[day] =
                v === null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null
            }
          }
        }
        const item = updateInventoryItem(slug, {
          name: typeof payload.name === 'string' ? payload.name : undefined,
          itemType:
            typeof payload.itemType === 'string'
              ? (payload.itemType as InventoryItemType)
              : undefined,
          baseUnit:
            typeof payload.baseUnit === 'string' ? (payload.baseUnit as BaseStockUnit) : undefined,
          defaultReceiveQty:
            payload.defaultReceiveQty === undefined
              ? undefined
              : payload.defaultReceiveQty === null ||
                  payload.defaultReceiveQty === '' ||
                  String(payload.defaultReceiveQty).trim().toLowerCase() === 'x'
                ? null
                : Number(payload.defaultReceiveQty),
          defaultReceiveUnit:
            payload.defaultReceiveUnit === undefined
              ? undefined
              : payload.defaultReceiveUnit === null || payload.defaultReceiveUnit === ''
                ? null
                : String(payload.defaultReceiveUnit),
          defaultCountUnit:
            payload.defaultCountUnit === undefined
              ? undefined
              : payload.defaultCountUnit === null || payload.defaultCountUnit === ''
                ? null
                : String(payload.defaultCountUnit),
          unitFactor:
            payload.unitFactor !== undefined &&
            payload.unitFactor !== null &&
            payload.unitFactor !== '' &&
            Number.isFinite(Number(payload.unitFactor))
              ? Number(payload.unitFactor)
              : undefined,
          containerSizeExpression:
            typeof payload.containerSizeExpression === 'string'
              ? payload.containerSizeExpression
              : undefined,
          parQty:
            payload.parQty === undefined
              ? undefined
              : payload.parQty === null || payload.parQty === ''
                ? null
                : Number(payload.parQty),
          parExpression:
            typeof payload.parExpression === 'string' ? payload.parExpression : undefined,
          weekdayPars,
          lowStockThreshold:
            payload.lowStockThreshold === undefined
              ? undefined
              : payload.lowStockThreshold === null || payload.lowStockThreshold === ''
                ? null
                : Number(payload.lowStockThreshold),
          sourceRecipeId:
            payload.sourceRecipeId === undefined
              ? undefined
              : payload.sourceRecipeId === null || payload.sourceRecipeId === ''
                ? null
                : String(payload.sourceRecipeId),
          batchYieldBaseQty:
            payload.batchYieldBaseQty === undefined
              ? undefined
              : payload.batchYieldBaseQty === null || payload.batchYieldBaseQty === ''
                ? null
                : Number(payload.batchYieldBaseQty),
          batchLabel: typeof payload.batchLabel === 'string' ? payload.batchLabel : undefined,
          tags:
            payload.tags === undefined
              ? undefined
              : Array.isArray(payload.tags)
                ? payload.tags.map((t) => String(t))
                : String(payload.tags),
          locationId:
            payload.locationId === undefined
              ? undefined
              : payload.locationId === null || payload.locationId === ''
                ? null
                : Number(payload.locationId),
          notes: typeof payload.notes === 'string' ? payload.notes : undefined,
          isActive: typeof payload.isActive === 'boolean' ? payload.isActive : undefined,
        })
        return { item }
      } catch (err) {
        return sendInventoryError(set, err, 'Failed to update inventory item')
      }
    },
    { beforeHandle: requirePermission('inventory:manage', '/inventory') },
  )
  .delete(
    '/items/:slug',
    ({ params, set }) => {
      const slug = safeDecode(params.slug)
      if (!slug) {
        set.status = 400
        return { error: 'Invalid item slug' }
      }
      try {
        deleteInventoryItem(slug)
        return { deleted: true, slug }
      } catch (err) {
        return sendInventoryError(set, err, 'Failed to delete inventory item')
      }
    },
    { beforeHandle: requirePermission('inventory:manage', '/inventory') },
  )
  .post(
    '/items/:slug/adjust',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const slug = safeDecode(ctx.params.slug)
      if (!slug) {
        ctx.set.status = 400
        return { error: 'Invalid item slug' }
      }
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const mode =
        body.mode === 'add' || body.mode === 'use' || body.mode === 'set' ? body.mode : 'set'
      try {
        return adjustInventoryStock(
          slug,
          {
            mode,
            expression: typeof body.expression === 'string' ? body.expression : undefined,
            qty: typeof body.qty === 'number' ? body.qty : undefined,
            unit: typeof body.unit === 'string' ? body.unit : undefined,
            note: typeof body.note === 'string' ? body.note : undefined,
          },
          user?.id ?? null,
        )
      } catch (err) {
        return sendInventoryError(ctx.set, err, 'Failed to adjust stock')
      }
    },
    { beforeHandle: requirePermission('inventory:write', '/inventory') },
  )
  .post(
    '/items/:slug/aliases',
    ({ params, body, set }) => {
      const slug = safeDecode(params.slug)
      if (!slug) {
        set.status = 400
        return { error: 'Invalid item slug' }
      }
      const detail = getInventoryItemBySlug(slug)
      if (!detail) {
        set.status = 404
        return { error: 'Inventory item not found' }
      }
      const payload = (body ?? {}) as Record<string, unknown>
      try {
        return addInventoryAlias(detail.item.id, String(payload.alias ?? ''))
      } catch (err) {
        return sendInventoryError(set, err, 'Failed to add alias')
      }
    },
    { beforeHandle: requirePermission('inventory:write', '/inventory') },
  )
  .delete(
    '/aliases/:id',
    ({ params, set }) => {
      const id = Number(params.id)
      if (!Number.isInteger(id) || id <= 0) {
        set.status = 400
        return { error: 'Invalid alias ID' }
      }
      removeInventoryAlias(id)
      return { deleted: true, id }
    },
    { beforeHandle: requirePermission('inventory:manage', '/inventory') },
  )
  .post(
    '/items/:slug/conversions',
    ({ params, body, set }) => {
      const slug = safeDecode(params.slug)
      if (!slug) {
        set.status = 400
        return { error: 'Invalid item slug' }
      }
      const detail = getInventoryItemBySlug(slug)
      if (!detail) {
        set.status = 404
        return { error: 'Inventory item not found' }
      }
      const payload = (body ?? {}) as Record<string, unknown>
      try {
        const exprOrFactor =
          typeof payload.amountExpression === 'string' && payload.amountExpression.trim()
            ? payload.amountExpression.trim()
            : Number(payload.toBaseFactor)
        const conversion = upsertUnitConversion(
          detail.item.id,
          String(payload.unitName ?? ''),
          exprOrFactor,
          typeof payload.notes === 'string' ? payload.notes : '',
        )
        return { conversion }
      } catch (err) {
        return sendInventoryError(set, err, 'Failed to save unit conversion')
      }
    },
    { beforeHandle: requirePermission('inventory:write', '/inventory') },
  )
  .put(
    '/items/:slug/conversions',
    ({ params, body, set }) => {
      const slug = safeDecode(params.slug)
      if (!slug) {
        set.status = 400
        return { error: 'Invalid item slug' }
      }
      const detail = getInventoryItemBySlug(slug)
      if (!detail) {
        set.status = 404
        return { error: 'Inventory item not found' }
      }
      const payload = (body ?? {}) as Record<string, unknown>
      try {
        const conversions = replaceUnitConversionsFromText(
          detail.item.id,
          String(payload.text ?? ''),
        )
        return { conversions }
      } catch (err) {
        return sendInventoryError(set, err, 'Failed to save pack conversions')
      }
    },
    { beforeHandle: requirePermission('inventory:write', '/inventory') },
  )
  .delete(
    '/conversions/:id',
    ({ params, set }) => {
      const id = Number(params.id)
      if (!Number.isInteger(id) || id <= 0) {
        set.status = 400
        return { error: 'Invalid conversion ID' }
      }
      removeUnitConversion(id)
      return { deleted: true, id }
    },
    { beforeHandle: requirePermission('inventory:manage', '/inventory') },
  )
  .get(
    '/locations',
    () => ({ locations: listLocations() }),
    { beforeHandle: requirePermission('inventory:read', '/inventory') },
  )
  .get(
    '/locations/tree',
    () => ({
      locations: listLocationsWithCounts(),
      markdown: exportLocationsToMarkdown(),
    }),
    { beforeHandle: requirePermission('inventory:manage', '/inventory') },
  )
  .post(
    '/locations/markdown/preview',
    ({ body, set }) => {
      const payload = (body ?? {}) as Record<string, unknown>
      try {
        return previewLocationsMarkdownSync(String(payload.markdown ?? ''))
      } catch (err) {
        return sendInventoryError(set, err, 'Invalid Markdown location outline')
      }
    },
    { beforeHandle: requirePermission('inventory:manage', '/inventory') },
  )
  .put(
    '/locations/markdown',
    ({ body, set }) => {
      const payload = (body ?? {}) as Record<string, unknown>
      try {
        const res = applyLocationsMarkdownSync(
          String(payload.markdown ?? ''),
          Boolean(payload.confirmUnlink),
        )
        return { ...res, markdown: exportLocationsToMarkdown() }
      } catch (err) {
        return sendInventoryError(set, err, 'Failed to sync Markdown location outline')
      }
    },
    { beforeHandle: requirePermission('inventory:manage', '/inventory') },
  )
  .post(
    '/locations/reorder',
    ({ body, set }) => {
      const payload = (body ?? {}) as Record<string, unknown>
      const ids = Array.isArray(payload.orderedIds)
        ? payload.orderedIds.map((id) => Number(id))
        : []
      if (ids.length === 0) {
        set.status = 400
        return { error: 'orderedIds array is required' }
      }
      reorderLocations(ids)
      return { locations: listLocationsWithCounts(), markdown: exportLocationsToMarkdown() }
    },
    { beforeHandle: requirePermission('inventory:manage', '/inventory') },
  )
  .patch(
    '/locations/:id',
    ({ params, body, set }) => {
      const id = Number(params.id)
      if (!Number.isInteger(id) || id <= 0) {
        set.status = 400
        return { error: 'Invalid location ID' }
      }
      const payload = (body ?? {}) as Record<string, unknown>
      try {
        const locations = renameLocation(id, String(payload.name ?? ''))
        return { locations, markdown: exportLocationsToMarkdown() }
      } catch (err) {
        return sendInventoryError(set, err, 'Failed to rename location')
      }
    },
    { beforeHandle: requirePermission('inventory:manage', '/inventory') },
  )
  .delete(
    '/locations/:id',
    ({ params, query, set }) => {
      const id = Number(params.id)
      if (!Number.isInteger(id) || id <= 0) {
        set.status = 400
        return { error: 'Invalid location ID' }
      }
      try {
        const force = query.force === '1' || query.force === 'true'
        deleteLocation(id, force)
        return {
          deleted: true,
          id,
          locations: listLocationsWithCounts(),
          markdown: exportLocationsToMarkdown(),
        }
      } catch (err) {
        return sendInventoryError(set, err, 'Failed to delete location')
      }
    },
    { beforeHandle: requirePermission('inventory:manage', '/inventory') },
  )
  .post(
    '/locations',
    ({ body, set }) => {
      const payload = (body ?? {}) as Record<string, unknown>
      try {
        const location = createLocation({
          name: String(payload.name ?? ''),
          locationType:
            typeof payload.locationType === 'string'
              ? (payload.locationType as LocationType)
              : 'room',
          parentId:
            payload.parentId !== undefined && payload.parentId !== '' && payload.parentId !== null
              ? Number(payload.parentId)
              : null,
          notes: typeof payload.notes === 'string' ? payload.notes : '',
        })
        set.status = 201
        return { location }
      } catch (err) {
        return sendInventoryError(set, err, 'Failed to create location')
      }
    },
    { beforeHandle: requirePermission('inventory:manage', '/inventory') },
  )
  .get(
    '/unmatched',
    () => ({ entries: getUnmatchedInbox(), ignoredLines: listIgnoredLines() }),
    { beforeHandle: requirePermission('inventory:read', '/inventory') },
  )
  .post(
    '/unmatched/ignore',
    ({ body, set }) => {
      const payload = (body ?? {}) as Record<string, unknown>
      try {
        ignoreUnmatchedLine(
          String(payload.normalizedText ?? ''),
          String(payload.sampleRawLine ?? ''),
        )
        return { ignored: true }
      } catch (err) {
        return sendInventoryError(set, err, 'Failed to ignore line')
      }
    },
    { beforeHandle: requirePermission('inventory:write', '/inventory') },
  )
  .post(
    '/unmatched/unignore',
    ({ body, set }) => {
      const payload = (body ?? {}) as Record<string, unknown>
      try {
        unignoreLine(String(payload.normalizedText ?? ''))
        return { restored: true }
      } catch (err) {
        return sendInventoryError(set, err, 'Failed to restore ignored line')
      }
    },
    { beforeHandle: requirePermission('inventory:write', '/inventory') },
  )
  .post(
    '/unmatched/fix-recipe',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const payload = (ctx.body ?? {}) as Record<string, unknown>
      try {
        return await applyRecipeLineFix(
          String(payload.recipeId ?? ''),
          String(payload.rawLine ?? ''),
          String(payload.replacementLine ?? ''),
          user,
        )
      } catch (err) {
        return sendInventoryError(ctx.set, err, 'Failed to update recipe line')
      }
    },
    { beforeHandle: requirePermission('content:edit') },
  )
  .post(
    '/rescan',
    () => syncAllPublishedRecipes(),
    { beforeHandle: requirePermission('inventory:write', '/inventory') },
  )
  .post(
    '/bulk-adjust',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const payload = (ctx.body ?? {}) as Record<string, unknown>
      const rawEntries = Array.isArray(payload.entries) ? payload.entries : []
      const entries: BulkAdjustEntry[] = rawEntries.map((raw) => {
        const e = (raw ?? {}) as Record<string, unknown>
        const mode = e.mode === 'add' || e.mode === 'use' || e.mode === 'set' ? e.mode : 'set'
        return {
          slug: String(e.slug ?? ''),
          mode,
          qty: typeof e.qty === 'number' ? e.qty : undefined,
          unit: typeof e.unit === 'string' ? e.unit : undefined,
          expression: typeof e.expression === 'string' ? e.expression : undefined,
          note: typeof e.note === 'string' ? e.note : undefined,
        }
      })
      try {
        return bulkAdjustInventoryStock(entries, user?.id ?? null)
      } catch (err) {
        return sendInventoryError(ctx.set, err, 'Failed to apply bulk stock adjustments')
      }
    },
    { beforeHandle: requirePermission('inventory:write', '/inventory') },
  )
  .post(
    '/merge',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const payload = (ctx.body ?? {}) as Record<string, unknown>
      const sourceSlugs = Array.isArray(payload.sourceSlugs)
        ? payload.sourceSlugs.map((s) => String(s))
        : typeof payload.sourceSlug === 'string'
          ? [payload.sourceSlug]
          : []
      const targetSlug = typeof payload.targetSlug === 'string' ? payload.targetSlug : ''
      try {
        return mergeInventoryItems(sourceSlugs, targetSlug, user?.id ?? null)
      } catch (err) {
        return sendInventoryError(ctx.set, err, 'Failed to merge inventory items')
      }
    },
    { beforeHandle: requirePermission('inventory:manage', '/inventory') },
  )
  .post(
    '/undo',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const payload = (ctx.body ?? {}) as Record<string, unknown>
      const txIds = Array.isArray(payload.txIds)
        ? payload.txIds.map((id) => Number(id))
        : typeof payload.txId === 'number'
          ? [payload.txId]
          : []
      const undone = undoInventoryTransactions(txIds, user?.id ?? null)
      return { undone }
    },
    { beforeHandle: requirePermission('inventory:write', '/inventory') },
  )
  .get(
    '/recipes/:category/:slug/preview',
    ({ params, query, set }) => {
      const category = safeDecode(params.category)
      const slug = safeDecode(params.slug)
      if (!category || !slug) {
        set.status = 400
        return { error: 'Invalid recipe path' }
      }
      const scale = query.scale ? Number(query.scale) : 1
      return previewRecipeProduction(`${category}/${slug}`, scale)
    },
    { beforeHandle: requirePermission('inventory:read', '/inventory') },
  )
  .post(
    '/recipes/:category/:slug/produce',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const category = safeDecode(ctx.params.category)
      const slug = safeDecode(ctx.params.slug)
      if (!category || !slug) {
        ctx.set.status = 400
        return { error: 'Invalid recipe path' }
      }
      const payload = (ctx.body ?? {}) as Record<string, unknown>
      const scale = typeof payload.scale === 'number' ? payload.scale : 1
      const note = typeof payload.note === 'string' ? payload.note : ''
      const selections: ProductionDeductionSelection[] = Array.isArray(payload.selections)
        ? payload.selections.map((s) => {
            const obj = (s ?? {}) as Record<string, unknown>
            return {
              itemId: Number(obj.itemId),
              deductBaseQty: Number(obj.deductBaseQty),
              inputDisplay: typeof obj.inputDisplay === 'string' ? obj.inputDisplay : undefined,
            }
          })
        : []
      let produceOutput: ProductionOutputInput | null = null
      if (payload.produceOutput && typeof payload.produceOutput === 'object') {
        const po = payload.produceOutput as Record<string, unknown>
        const itemId = Number(po.itemId)
        const addBaseQty = Number(po.addBaseQty)
        if (Number.isInteger(itemId) && Number.isFinite(addBaseQty) && addBaseQty > 0) {
          produceOutput = {
            itemId,
            addBaseQty,
            inputDisplay: typeof po.inputDisplay === 'string' ? po.inputDisplay : undefined,
          }
        }
      }
      return logRecipeProduction(
        `${category}/${slug}`,
        scale,
        selections,
        user?.id ?? null,
        note,
        undefined,
        produceOutput,
      )
    },
    { beforeHandle: requirePermission('inventory:write', '/inventory') },
  )
