/**
 * @file Core Inventory Service for SQLite items, hierarchical locations, aliases, unit conversions,
 * atomic stock ledger, recipe ingredient syncing, sub-millisecond recipe highlights, 1-click
 * recipe line fixes, and scale-aware "Made This" production deductions.
 */

import type { Database } from 'bun:sqlite'
import { getDatabase } from '@/database/sqlite'
import type { AuthUser } from '@/guards/auth'
import { getStoredRecipe, listRecipeSummaries, saveRecipe } from '@/modules/recipes/storage'
import { parseYields } from '@/modules/recipes/parser'
import { resolveFriendlyCountUnit } from '@/modules/tasks/parMath'
import { getBusinessWeekday, getCurrentBusinessDate } from '@/utils/businessDay'
import { slugify } from '@/utils/pathSafety'
import { formatMountainTimestamp } from '@/utils/timeZone'
import {
  extractRecipeIngredientLines,
  findCloseSpellingSuggestion,
  normalizeIngredientName,
} from './extractor'
import type {
  BaseStockUnit,
  InventoryAlias,
  InventoryItem,
  InventoryItemType,
  InventoryLocation,
  InventoryParLevel,
  InventorySetupIssue,
  InventoryTransaction,
  InventoryTxType,
  InventoryUnitConversion,
  LocationType,
  RecipeIngredientHighlight,
  RecipeIngredientLink,
  StockStatus,
} from './types'
import {
  convertToBaseUnit,
  formatStockQuantity,
  normalizeUnitName,
  parsePackConversionExpression,
  parsePackLinesTextarea,
  parseQuantityExpression,
} from './units'

/** Typed service error carrying an explicit HTTP status code for API route handlers. */
export class InventoryServiceError extends Error {
  readonly statusCode: number

  /**
   * Creates a typed inventory service error.
   *
   * @param statusCode - HTTP status code (e.g. 400, 404, 409)
   * @param message - Human-readable error message
   */
  constructor(statusCode: number, message: string) {
    super(message)
    this.name = 'InventoryServiceError'
    this.statusCode = statusCode
  }
}

interface RawItemRow {
  id: number
  slug: string
  name: string
  item_type: InventoryItemType
  base_unit: BaseStockUnit
  default_receive_qty: number | null
  default_receive_unit: string | null
  default_count_unit: string | null
  current_qty: number
  location_id: number | null
  location_path?: string | null
  source_recipe_id: string | null
  batch_yield_base_qty: number | null
  batch_label: string
  notes: string
  is_active: number
  created_at: string
  updated_at: string
  recipe_count?: number
}

/**
 * Computes stock health status (`out` | `low` | `ok`) from current quantity and effective par level.
 *
 * @param currentQty - Current quantity in base unit
 * @param parQty - Optional effective par level in base unit
 * @returns StockStatus value
 */
export function computeStockStatus(
  currentQty: number,
  parQty: number | null | undefined,
): StockStatus {
  if (currentQty <= 0) {
    return 'out'
  }
  if (parQty !== null && parQty !== undefined && currentQty < parQty) {
    return 'low'
  }
  return 'ok'
}

/**
 * Resolves the effective par level (in base units) for an item on a given business date,
 * checking a day-of-week override first and falling back to the default (`weekday IS NULL`) row.
 *
 * @param itemId - Inventory item ID
 * @param businessDate - Optional `YYYY-MM-DD` business date (defaults to current business date)
 * @param db - Optional SQLite database
 * @returns Effective par quantity in base units, or `null` if unset
 */
export function getParLevel(
  itemId: number,
  businessDate?: string,
  db: Database = getDatabase(),
): number | null {
  const date = businessDate ?? getCurrentBusinessDate(db)
  const weekday = getBusinessWeekday(date)
  const rows = db
    .query<{ weekday: number | null; par_qty: number }, [number, number]>(
      `SELECT weekday, par_qty
         FROM inventory_par_levels
        WHERE item_id = ? AND (weekday = ? OR weekday IS NULL)`,
    )
    .all(itemId, weekday)

  const exact = rows.find((r) => r.weekday === weekday)
  if (exact) {
    return exact.par_qty
  }
  const fallback = rows.find((r) => r.weekday === null)
  return fallback ? fallback.par_qty : null
}

/**
 * Returns all configured par rows (default + day-of-week overrides) for a single inventory item.
 *
 * @param itemId - Inventory item ID
 * @param db - Optional SQLite database
 * @returns Array of InventoryParLevel rows (default first, then Sun..Sat)
 */
export function getParLevelsForItem(
  itemId: number,
  db: Database = getDatabase(),
): InventoryParLevel[] {
  return db
    .query<InventoryParLevel, [number]>(
      `SELECT id, item_id, weekday, par_qty
         FROM inventory_par_levels
        WHERE item_id = ?
        ORDER BY CASE WHEN weekday IS NULL THEN -1 ELSE weekday END ASC`,
    )
    .all(itemId)
}

/**
 * Batch-resolves effective par levels for all items on a given business date in a single query.
 *
 * @param businessDate - Business date `YYYY-MM-DD`
 * @param db - SQLite database
 * @returns Map of `item_id` to effective `par_qty`
 */
function getParMapForBusinessDate(
  businessDate: string,
  db: Database,
): Map<number, number> {
  const weekday = getBusinessWeekday(businessDate)
  const rows = db
    .query<{ item_id: number; weekday: number | null; par_qty: number }, [number]>(
      `SELECT item_id, weekday, par_qty
         FROM inventory_par_levels
        WHERE weekday IS NULL OR weekday = ?`,
    )
    .all(weekday)

  const defaults = new Map<number, number>()
  const overrides = new Map<number, number>()
  for (const r of rows) {
    if (r.weekday === weekday) {
      overrides.set(r.item_id, r.par_qty)
    } else if (r.weekday === null) {
      defaults.set(r.item_id, r.par_qty)
    }
  }
  const result = new Map<number, number>(defaults)
  for (const [id, qty] of overrides.entries()) {
    result.set(id, qty)
  }
  return result
}

/**
 * Replaces the default par level and/or day-of-week overrides for an inventory item atomically.
 *
 * @param itemId - Inventory item ID
 * @param defaultPar - Default par in base units (`null` clears default par; `undefined` leaves unchanged)
 * @param weekdayOverrides - Optional map of weekday `0..6` to par in base units (`null` clears that day)
 * @param db - Optional SQLite database
 * @returns Updated array of InventoryParLevel rows
 */
export function setParLevels(
  itemId: number,
  defaultPar: number | null | undefined,
  weekdayOverrides?: Record<number, number | null>,
  db: Database = getDatabase(),
): InventoryParLevel[] {
  db.transaction(() => {
    if (defaultPar !== undefined) {
      db.query('DELETE FROM inventory_par_levels WHERE item_id = ? AND weekday IS NULL').run(itemId)
      if (defaultPar !== null && Number.isFinite(defaultPar) && defaultPar >= 0) {
        db.query(
          'INSERT INTO inventory_par_levels (item_id, weekday, par_qty) VALUES (?, NULL, ?)',
        ).run(itemId, Math.round(defaultPar * 1000) / 1000)
      }
    }
    if (weekdayOverrides) {
      for (const [rawDay, qty] of Object.entries(weekdayOverrides)) {
        const day = Number.parseInt(rawDay, 10)
        if (!Number.isInteger(day) || day < 0 || day > 6) {
          continue
        }
        db.query('DELETE FROM inventory_par_levels WHERE item_id = ? AND weekday = ?').run(
          itemId,
          day,
        )
        if (qty !== null && Number.isFinite(qty) && qty >= 0) {
          db.query(
            'INSERT INTO inventory_par_levels (item_id, weekday, par_qty) VALUES (?, ?, ?)',
          ).run(itemId, day, Math.round(qty * 1000) / 1000)
        }
      }
    }
  })()

  return getParLevelsForItem(itemId, db)
}

/**
 * Computes data-setup gaps on an inventory item so managers can spot and fix missing
 * count units, par levels, batch yields, or source recipes across `/inventory` and `/tasks`.
 *
 * @param item - Minimal item fields
 * @param parQty - Effective par quantity (or null if unset)
 * @param conversions - Custom unit conversions configured on the item
 * @returns Array of InventorySetupIssue entries
 */
export function computeInventorySetupIssues(
  item: Pick<
    InventoryItem,
    'item_type' | 'base_unit' | 'default_count_unit' | 'source_recipe_id' | 'batch_yield_base_qty'
  >,
  parQty: number | null,
  conversions: readonly InventoryUnitConversion[] = [],
): InventorySetupIssue[] {
  const issues: InventorySetupIssue[] = []
  if (
    item.item_type !== 'tool' &&
    !resolveFriendlyCountUnit(item.base_unit, item.default_count_unit, conversions)
  ) {
    issues.push({ code: 'missing_count_unit', label: 'Needs count unit' })
  }
  if (item.item_type !== 'tool' && parQty === null) {
    issues.push({ code: 'missing_par', label: 'Needs par' })
  }
  if (item.item_type === 'prepared') {
    if (!item.source_recipe_id) {
      issues.push({ code: 'missing_source_recipe', label: 'Needs source recipe' })
    }
    if (!item.batch_yield_base_qty || item.batch_yield_base_qty <= 0) {
      issues.push({ code: 'missing_batch_yield', label: 'Needs batch yield' })
    }
  }
  return issues
}

/**
 * Normalizes a list or comma-separated string of inventory `#tags` into clean lowercase slugs.
 *
 * @param raw - Array of tag strings or comma-separated string
 * @returns Deduplicated sorted array of normalized tags (without leading `#`)
 */
export function normalizeInventoryTags(raw: string | readonly string[] | null | undefined): string[] {
  if (!raw) {
    return []
  }
  const parts = Array.isArray(raw) ? raw : String(raw).split(',')
  const set = new Set<string>()
  for (const part of parts) {
    const clean = slugify(String(part).replace(/^#+/, '').trim())
    if (clean) {
      set.add(clean)
    }
  }
  return Array.from(set).sort()
}

/**
 * Replaces all `#tags` on an inventory item atomically.
 *
 * @param itemId - Inventory item ID
 * @param tags - Raw tag array or comma-separated string
 * @param db - Optional SQLite database
 * @returns Saved normalized tags
 */
export function setInventoryItemTags(
  itemId: number,
  tags: string | readonly string[],
  db: Database = getDatabase(),
): string[] {
  const normalized = normalizeInventoryTags(tags)
  db.transaction(() => {
    db.query('DELETE FROM inventory_item_tags WHERE item_id = ?').run(itemId)
    const stmt = db.query('INSERT OR IGNORE INTO inventory_item_tags (item_id, tag) VALUES (?, ?)')
    for (const tag of normalized) {
      stmt.run(itemId, tag)
    }
  })()
  return normalized
}

/**
 * Lists all distinct inventory `#tags` currently in use across active items.
 *
 * @param db - Optional SQLite database
 * @returns Sorted array of tag strings
 */
export function listAllInventoryTags(db: Database = getDatabase()): string[] {
  return db
    .query<{ tag: string }, []>(
      `SELECT DISTINCT t.tag
         FROM inventory_item_tags t
         JOIN inventory_items i ON i.id = t.item_id AND i.is_active = 1
        ORDER BY t.tag ASC`,
    )
    .all()
    .map((r) => r.tag)
}

function hydrateItemRow(
  row: RawItemRow,
  parQty: number | null,
  conversions?: InventoryUnitConversion[],
  parLevels?: InventoryParLevel[],
  tags?: string[],
): InventoryItem {
  const convList = conversions ?? []
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    item_type: row.item_type,
    base_unit: row.base_unit,
    default_receive_qty: row.default_receive_qty ?? null,
    default_receive_unit: row.default_receive_unit ?? null,
    default_count_unit: row.default_count_unit ?? null,
    current_qty: row.current_qty,
    par_qty: parQty,
    ...(parLevels ? { par_levels: parLevels } : {}),
    location_id: row.location_id,
    location_path: row.location_path ?? null,
    source_recipe_id: row.source_recipe_id,
    batch_yield_base_qty: row.batch_yield_base_qty ?? null,
    batch_label: row.batch_label ?? '',
    notes: row.notes,
    is_active: row.is_active,
    created_at: row.created_at,
    updated_at: row.updated_at,
    formattedQty: formatStockQuantity(row.current_qty, row.base_unit),
    status: computeStockStatus(row.current_qty, parQty),
    recipeCount: row.recipe_count ?? 0,
    ...(conversions ? { conversions } : {}),
    ...(tags ? { tags } : {}),
    setupIssues: computeInventorySetupIssues(row, parQty, convList),
  }
}

/** Filter options for `listInventoryItems()`. */
export interface ListInventoryOptions {
  itemType?: InventoryItemType
  q?: string
  stockFilter?: 'all' | 'low' | 'out' | 'setup'
  includeInactive?: boolean
}

/**
 * Lists inventory items enriched with formatted quantities, stock status, location path,
 * and count of recipes referencing each item.
 *
 * @param opts - Optional filter criteria
 * @param db - Optional SQLite database
 * @returns Sorted array of InventoryItem records
 */
export function listInventoryItems(
  opts: ListInventoryOptions = {},
  db: Database = getDatabase(),
): InventoryItem[] {
  const where: string[] = []
  const params: (string | number)[] = []

  if (!opts.includeInactive) {
    where.push('i.is_active = 1')
  }
  if (opts.itemType) {
    where.push('i.item_type = ?')
    params.push(opts.itemType)
  }
  if (opts.q && opts.q.trim()) {
    const like = `%${opts.q.trim().toLowerCase()}%`
    where.push(
      '(lower(i.name) LIKE ? OR lower(i.slug) LIKE ? OR EXISTS (SELECT 1 FROM inventory_aliases a WHERE a.item_id = i.id AND a.alias_normalized LIKE ?))',
    )
    params.push(like, like, like)
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''
  const rows = db
    .query<RawItemRow, (string | number)[]>(
      `SELECT i.*, l.full_path AS location_path,
              (SELECT COUNT(DISTINCT r.recipe_id)
                 FROM recipe_ingredient_links r
                WHERE r.item_id = i.id AND r.status = 'matched') AS recipe_count
         FROM inventory_items i
         LEFT JOIN inventory_locations l ON l.id = i.location_id
         ${whereSql}
        ORDER BY lower(i.name) ASC`,
    )
    .all(...params)

  const allConvs = db
    .query<InventoryUnitConversion, []>(
      'SELECT * FROM inventory_unit_conversions ORDER BY unit_name ASC',
    )
    .all()
  const convByItem = new Map<number, InventoryUnitConversion[]>()
  for (const c of allConvs) {
    const list = convByItem.get(c.item_id) ?? []
    list.push(c)
    convByItem.set(c.item_id, list)
  }

  const allTags = db
    .query<{ item_id: number; tag: string }, []>(
      'SELECT item_id, tag FROM inventory_item_tags ORDER BY tag ASC',
    )
    .all()
  const tagsByItem = new Map<number, string[]>()
  for (const t of allTags) {
    const list = tagsByItem.get(t.item_id) ?? []
    list.push(t.tag)
    tagsByItem.set(t.item_id, list)
  }

  const businessDate = getCurrentBusinessDate(db)
  const parMap = getParMapForBusinessDate(businessDate, db)

  let items = rows.map((r) =>
    hydrateItemRow(
      r,
      parMap.get(r.id) ?? null,
      convByItem.get(r.id) ?? [],
      undefined,
      tagsByItem.get(r.id) ?? [],
    ),
  )
  if (opts.stockFilter === 'low') {
    items = items.filter((i) => i.status === 'low' || i.status === 'out')
  } else if (opts.stockFilter === 'out') {
    items = items.filter((i) => i.status === 'out')
  } else if (opts.stockFilter === 'setup') {
    items = items.filter((i) => (i.setupIssues?.length ?? 0) > 0)
  }
  return items
}

/** Full detail bundle for a single inventory item. */
export interface InventoryItemDetail {
  item: InventoryItem
  aliases: InventoryAlias[]
  conversions: InventoryUnitConversion[]
  recentTransactions: InventoryTransaction[]
  recipes: Array<{ recipeId: string; rawLine: string; amountFactor: number | null; amountUnit: string | null }>
}

/**
 * Loads full details for an inventory item by slug, including aliases, custom conversions,
 * recent stock transactions, and referencing recipes.
 *
 * @param slug - Item slug
 * @param db - Optional SQLite database
 * @returns InventoryItemDetail or null if not found
 */
export function getInventoryItemBySlug(
  slug: string,
  db: Database = getDatabase(),
): InventoryItemDetail | null {
  const row = db
    .query<RawItemRow, [string]>(
      `SELECT i.*, l.full_path AS location_path,
              (SELECT COUNT(DISTINCT r.recipe_id)
                 FROM recipe_ingredient_links r
                WHERE r.item_id = i.id AND r.status = 'matched') AS recipe_count
         FROM inventory_items i
         LEFT JOIN inventory_locations l ON l.id = i.location_id
        WHERE i.slug = ?`,
    )
    .get(slug.trim().toLowerCase())

  if (!row) {
    return null
  }

  const parLevels = getParLevelsForItem(row.id, db)
  const parQty = getParLevel(row.id, undefined, db)
  const conversions = db
    .query<InventoryUnitConversion, [number]>(
      'SELECT * FROM inventory_unit_conversions WHERE item_id = ? ORDER BY unit_name ASC',
    )
    .all(row.id)
  const tags = db
    .query<{ tag: string }, [number]>(
      'SELECT tag FROM inventory_item_tags WHERE item_id = ? ORDER BY tag ASC',
    )
    .all(row.id)
    .map((t) => t.tag)
  const item = hydrateItemRow(row, parQty, conversions, parLevels, tags)
  const aliases = db
    .query<InventoryAlias, [number]>(
      'SELECT * FROM inventory_aliases WHERE item_id = ? ORDER BY alias_normalized ASC',
    )
    .all(item.id)
  const recentTransactions = db
    .query<InventoryTransaction, [number]>(
      `SELECT t.*, u.username AS actor_username
         FROM inventory_transactions t
         LEFT JOIN users u ON u.id = t.actor_user_id
        WHERE t.item_id = ?
        ORDER BY t.id DESC
        LIMIT 30`,
    )
    .all(item.id)
  const recipes = db
    .query<
      { recipe_id: string; raw_line: string; amount_factor: number | null; amount_unit: string | null },
      [number]
    >(
      `SELECT recipe_id, raw_line, amount_factor, amount_unit
         FROM recipe_ingredient_links
        WHERE item_id = ? AND status = 'matched'
        ORDER BY recipe_id ASC`,
    )
    .all(item.id)
    .map((r) => ({
      recipeId: r.recipe_id,
      rawLine: r.raw_line,
      amountFactor: r.amount_factor,
      amountUnit: r.amount_unit,
    }))

  return { item, aliases, conversions, recentTransactions, recipes }
}

/** Input payload for creating a new inventory item. */
export interface CreateInventoryItemInput {
  name: string
  itemType?: InventoryItemType
  baseUnit?: BaseStockUnit
  initialQty?: number
  initialQtyExpression?: string
  /** Default par quantity in base units. */
  parQty?: number | null
  /** Natural expression for default par (e.g. `"4 bottles"`, `"1 qt"`). */
  parExpression?: string
  /** Legacy alias for `parQty`. */
  lowStockThreshold?: number | null
  /** Legacy alias for `parExpression`. */
  lowStockExpression?: string
  locationId?: number | null
  sourceRecipeId?: string | null
  batchYieldBaseQty?: number | null
  batchLabel?: string
  notes?: string
  extraAliases?: string[]
}

function resolveOptionalQtyInput(
  expression: string | undefined,
  numericFallback: number | null | undefined,
  baseUnit: BaseStockUnit,
  fieldLabel: string,
): { qty: number | null; display: string | null } {
  const trimmed = expression?.trim()
  if (trimmed) {
    const parsed = parseQuantityExpression(trimmed)
    if (!parsed) {
      throw new InventoryServiceError(400, `Could not parse ${fieldLabel} "${trimmed}".`)
    }
    const unitToConvert = parsed.unit ?? baseUnit
    const converted = convertToBaseUnit(parsed.factor, unitToConvert, baseUnit)
    if (!converted) {
      throw new InventoryServiceError(
        400,
        `${fieldLabel} unit "${unitToConvert}" is not compatible with base unit "${baseUnit}".`,
      )
    }
    return { qty: converted.baseQty, display: trimmed }
  }
  if (numericFallback !== undefined && numericFallback !== null && Number.isFinite(numericFallback)) {
    return { qty: Number(numericFallback), display: formatStockQuantity(Number(numericFallback), baseUnit) }
  }
  return { qty: null, display: null }
}

/**
 * Creates a new inventory item, registers its normalized canonical name as an alias,
 * records an initial stock transaction if `initialQty !== 0`, and auto-links any matching
 * unmatched lines in `recipe_ingredient_links`.
 *
 * @param input - Item creation fields
 * @param actorUserId - Optional acting user ID
 * @param db - Optional SQLite database
 * @returns Newly created InventoryItem
 */
export function createInventoryItem(
  input: CreateInventoryItemInput,
  actorUserId: number | null = null,
  db: Database = getDatabase(),
): InventoryItem {
  const name = input.name.trim()
  if (!name) {
    throw new InventoryServiceError(400, 'Item name is required.')
  }
  const baseUnit: BaseStockUnit = input.baseUnit ?? 'g'
  if (baseUnit !== 'g' && baseUnit !== 'ml' && baseUnit !== 'each') {
    throw new InventoryServiceError(400, 'baseUnit must be g, ml, or each.')
  }
  const itemType: InventoryItemType = input.itemType ?? 'ingredient'
  const slug = slugify(name)
  if (!slug) {
    throw new InventoryServiceError(400, 'Item name must contain letters or numbers.')
  }

  const existing = db
    .query<{ id: number }, [string]>('SELECT id FROM inventory_items WHERE slug = ?')
    .get(slug)
  if (existing) {
    throw new InventoryServiceError(409, `An inventory item named "${name}" already exists.`)
  }

  const now = formatMountainTimestamp()
  const resolvedInitial = resolveOptionalQtyInput(
    input.initialQtyExpression,
    input.initialQty,
    baseUnit,
    'Starting stock',
  )
  const initialQty = resolvedInitial.qty ?? 0
  const initialDisplay = resolvedInitial.display ?? formatStockQuantity(initialQty, baseUnit)

  const resolvedPar = resolveOptionalQtyInput(
    input.parExpression ?? input.lowStockExpression,
    input.parQty !== undefined ? input.parQty : input.lowStockThreshold,
    baseUnit,
    'Par level',
  )
  const defaultPar = resolvedPar.qty
  const batchYield =
    input.batchYieldBaseQty !== undefined &&
    input.batchYieldBaseQty !== null &&
    Number.isFinite(input.batchYieldBaseQty) &&
    input.batchYieldBaseQty > 0
      ? Math.round(input.batchYieldBaseQty * 1000) / 1000
      : null
  const batchLabel = (input.batchLabel ?? '').trim()
  const sourceRecipeId = input.sourceRecipeId?.trim() || null

  const createdId = db.transaction(() => {
    const res = db
      .query(
        `INSERT INTO inventory_items
          (slug, name, item_type, base_unit, current_qty, location_id, source_recipe_id,
           batch_yield_base_qty, batch_label, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        slug,
        name,
        itemType,
        baseUnit,
        initialQty,
        input.locationId ?? null,
        sourceRecipeId,
        batchYield,
        batchLabel,
        (input.notes ?? '').trim(),
        now,
        now,
      )
    const itemId = Number(res.lastInsertRowid)

    if (defaultPar !== null && defaultPar >= 0) {
      db.query(
        'INSERT INTO inventory_par_levels (item_id, weekday, par_qty) VALUES (?, NULL, ?)',
      ).run(itemId, defaultPar)
    }

    const canonicalNorm = normalizeIngredientName(name)
    if (canonicalNorm) {
      db.query(
        'INSERT OR IGNORE INTO inventory_aliases (item_id, alias_normalized, alias_display) VALUES (?, ?, ?)',
      ).run(itemId, canonicalNorm, name)
    }
    for (const extra of input.extraAliases ?? []) {
      const norm = normalizeIngredientName(extra)
      if (norm) {
        db.query(
          'INSERT OR IGNORE INTO inventory_aliases (item_id, alias_normalized, alias_display) VALUES (?, ?, ?)',
        ).run(itemId, norm, extra.trim())
      }
    }

    if (initialQty !== 0) {
      db.query(
        `INSERT INTO inventory_transactions
          (item_id, tx_type, delta_base_qty, resulting_qty, input_display, actor_user_id, note, created_at)
         VALUES (?, 'count', ?, ?, ?, ?, 'Initial stock', ?)`,
      ).run(
        itemId,
        initialQty,
        initialQty,
        initialDisplay,
        actorUserId && actorUserId > 0 ? actorUserId : null,
        now,
      )
    }

    relinkUnmatchedForItem(itemId, db)
    return itemId
  })()

  const row = db
    .query<RawItemRow, [number]>(
      `SELECT i.*, l.full_path AS location_path,
              (SELECT COUNT(DISTINCT r.recipe_id) FROM recipe_ingredient_links r WHERE r.item_id = i.id AND r.status = 'matched') AS recipe_count
         FROM inventory_items i
         LEFT JOIN inventory_locations l ON l.id = i.location_id
        WHERE i.id = ?`,
    )
    .get(createdId)!

  return hydrateItemRow(row, defaultPar)
}

/** Resolved primary display & count unit for an inventory item. */
export interface PrimaryDisplayUnit {
  unitName: string
  toBaseFactor: number
  isBaseUnit: boolean
}

/**
 * Resolves the single Primary Count Unit used consistently across `/inventory/:slug`,
 * Recipe Made This, and `/tasks` Par Checks. Uses `default_count_unit` or the first
 * custom pack conversion when available, falling back to `base_unit`.
 *
 * @param item - Inventory item (needs `base_unit` and `default_count_unit`)
 * @param conversions - Custom unit conversions configured on the item
 * @returns PrimaryDisplayUnit
 */
export function resolvePrimaryDisplayUnit(
  item: Pick<InventoryItem, 'base_unit' | 'default_count_unit'>,
  conversions: readonly InventoryUnitConversion[] = [],
): PrimaryDisplayUnit {
  const friendly = resolveFriendlyCountUnit(item.base_unit, item.default_count_unit, conversions)
  if (friendly && friendly.toBaseFactor > 0) {
    return {
      unitName: friendly.unitName,
      toBaseFactor: friendly.toBaseFactor,
      isBaseUnit: friendly.unitName === item.base_unit && friendly.toBaseFactor === 1,
    }
  }
  return {
    unitName: item.base_unit,
    toBaseFactor: 1,
    isBaseUnit: true,
  }
}

/**
 * Formats a base quantity in the item's Primary Count Unit plus a quiet secondary base hint
 * when the primary unit differs from `base_unit` (e.g. `{ primary: "4 bottle", secondary: "2 L" }`).
 *
 * @param baseQty - Quantity in `base_unit`
 * @param baseUnit - Item's `base_unit`
 * @param primary - Resolved PrimaryDisplayUnit
 * @returns `{ primary, secondary }` display strings
 */
export function formatPrimaryAndSecondaryQty(
  baseQty: number,
  baseUnit: BaseStockUnit,
  primary: PrimaryDisplayUnit,
): { primary: string; secondary: string | null } {
  if (primary.isBaseUnit) {
    return { primary: formatStockQuantity(baseQty, baseUnit), secondary: null }
  }
  const count = Math.round((baseQty / primary.toBaseFactor) * 100) / 100
  const secondary = baseUnit !== 'each' ? formatStockQuantity(baseQty, baseUnit) : null
  return {
    primary: `${count} ${primary.unitName}`,
    secondary,
  }
}

/** Input payload for updating an inventory item's metadata. */
export interface UpdateInventoryItemInput {
  name?: string
  itemType?: InventoryItemType
  baseUnit?: BaseStockUnit
  defaultReceiveQty?: number | null
  defaultReceiveUnit?: string | null
  defaultCountUnit?: string | null
  /** Optional factor converting submitted `parQty`, `weekdayPars`, and `batchYieldBaseQty` from Primary Count Unit into `base_unit`. */
  unitFactor?: number
  /** Optional container size expression for Prepared items (e.g. `"500 ml"` for `bottle`). */
  containerSizeExpression?: string
  parQty?: number | null
  parExpression?: string
  weekdayPars?: Record<number, number | null>
  /** Legacy alias for `parQty`. */
  lowStockThreshold?: number | null
  locationId?: number | null
  sourceRecipeId?: string | null
  batchYieldBaseQty?: number | null
  batchLabel?: string
  tags?: string | string[]
  notes?: string
  isActive?: boolean
}

/**
 * Updates metadata on an existing inventory item.
 *
 * @param slug - Target item slug
 * @param input - Fields to update
 * @param db - Optional SQLite database
 * @returns Updated InventoryItem
 */
export function updateInventoryItem(
  slug: string,
  input: UpdateInventoryItemInput,
  db: Database = getDatabase(),
): InventoryItem {
  const existing = db
    .query<RawItemRow, [string]>('SELECT * FROM inventory_items WHERE slug = ?')
    .get(slug.trim().toLowerCase())
  if (!existing) {
    throw new InventoryServiceError(404, 'Inventory item not found.')
  }

  const nextName = input.name !== undefined ? input.name.trim() : existing.name
  if (!nextName) {
    throw new InventoryServiceError(400, 'Item name cannot be empty.')
  }
  const nextItemType = input.itemType ?? existing.item_type
  const scaleFactor =
    input.unitFactor !== undefined && Number.isFinite(input.unitFactor) && input.unitFactor > 0
      ? input.unitFactor
      : 1

  let effectiveFactor = scaleFactor
  let containerSizeDisplay = ''
  const trimmedContainerSize = (input.containerSizeExpression ?? '').trim()
  let nextBaseUnit = input.baseUnit ?? existing.base_unit
  if (trimmedContainerSize && nextItemType === 'prepared') {
    const parsedSize = parseQuantityExpression(trimmedContainerSize)
    if (!parsedSize || !parsedSize.unit) {
      throw new InventoryServiceError(
        400,
        `Could not parse container size "${trimmedContainerSize}" (try e.g. "500 ml", "1 qt", or "450 g").`,
      )
    }
    const inferredBase = inferBaseUnitFromUnitName(parsedSize.unit)
    if (inferredBase !== 'each') {
      nextBaseUnit = inferredBase
      const conv = convertToBaseUnit(parsedSize.factor, parsedSize.unit, nextBaseUnit)
      if (!conv || conv.baseQty <= 0) {
        throw new InventoryServiceError(
          400,
          `Could not convert container size "${trimmedContainerSize}" to ${nextBaseUnit}.`,
        )
      }
      effectiveFactor = conv.baseQty
      containerSizeDisplay = trimmedContainerSize
    }
  }

  const nextDefaultReceiveQty =
    input.defaultReceiveQty === undefined
      ? existing.default_receive_qty
      : input.defaultReceiveQty !== null &&
          Number.isFinite(input.defaultReceiveQty) &&
          input.defaultReceiveQty > 0
        ? input.defaultReceiveQty
        : null
  const nextDefaultReceive =
    input.defaultReceiveUnit === undefined
      ? existing.default_receive_unit
      : input.defaultReceiveUnit === 'manual'
        ? 'manual'
        : input.defaultReceiveUnit
          ? input.defaultReceiveUnit.trim().includes('(')
            ? input.defaultReceiveUnit.trim()
            : normalizeUnitName(input.defaultReceiveUnit) || null
          : null
  const nextDefaultCount =
    input.defaultCountUnit === undefined
      ? existing.default_count_unit
      : input.defaultCountUnit
        ? input.defaultCountUnit.trim().includes('(')
          ? input.defaultCountUnit.trim()
          : normalizeUnitName(input.defaultCountUnit) || null
        : null
  const nextLocationId =
    input.locationId === undefined ? existing.location_id : input.locationId
  const nextSourceRecipeId =
    input.sourceRecipeId === undefined
      ? existing.source_recipe_id
      : input.sourceRecipeId?.trim() || null
  const nextBatchYield =
    input.batchYieldBaseQty === undefined
      ? existing.batch_yield_base_qty
      : input.batchYieldBaseQty !== null &&
          Number.isFinite(input.batchYieldBaseQty) &&
          input.batchYieldBaseQty > 0
        ? Math.round(input.batchYieldBaseQty * effectiveFactor * 1000) / 1000
        : null

  // Auto-generate Batch Label cleanly when batch yield or container size is updated
  let nextBatchLabel =
    input.batchLabel === undefined ? existing.batch_label : input.batchLabel.trim()
  if (
    input.batchLabel === undefined &&
    nextItemType === 'prepared' &&
    (input.batchYieldBaseQty !== undefined || Boolean(containerSizeDisplay)) &&
    nextBatchYield &&
    nextBatchYield > 0
  ) {
    const unitLabel = nextDefaultCount ? nextDefaultCount.split(' (')[0].trim() : nextBaseUnit
    const batchCount = Math.round((nextBatchYield / effectiveFactor) * 100) / 100
    nextBatchLabel = containerSizeDisplay
      ? `1 batch = ${batchCount} ${unitLabel} (${containerSizeDisplay} each)`
      : `1 batch = ${batchCount} ${unitLabel}`
  }

  const nextNotes = input.notes !== undefined ? input.notes.trim() : existing.notes
  const nextActive = input.isActive !== undefined ? (input.isActive ? 1 : 0) : existing.is_active
  const now = formatMountainTimestamp()

  let nextDefaultPar: number | null | undefined = undefined
  if (input.parExpression !== undefined && input.parExpression.trim()) {
    const resolved = resolveOptionalQtyInput(input.parExpression, null, nextBaseUnit, 'Par level')
    nextDefaultPar = resolved.qty
  } else if (input.parQty !== undefined) {
    nextDefaultPar =
      input.parQty !== null && Number.isFinite(input.parQty)
        ? Math.round(input.parQty * effectiveFactor * 1000) / 1000
        : null
  } else if (input.lowStockThreshold !== undefined) {
    nextDefaultPar = input.lowStockThreshold
  }

  let scaledWeekdayPars: Record<number, number | null> | undefined = undefined
  if (input.weekdayPars !== undefined) {
    scaledWeekdayPars = {}
    for (const [k, v] of Object.entries(input.weekdayPars)) {
      const day = Number(k)
      scaledWeekdayPars[day] =
        v !== null && Number.isFinite(v) ? Math.round(v * effectiveFactor * 1000) / 1000 : null
    }
  }

  db.transaction(() => {
    db.query(
      `UPDATE inventory_items
          SET name = ?, item_type = ?, base_unit = ?, default_receive_qty = ?,
              default_receive_unit = ?, default_count_unit = ?, location_id = ?,
              source_recipe_id = ?, batch_yield_base_qty = ?, batch_label = ?,
              notes = ?, is_active = ?, updated_at = ?
        WHERE id = ?`,
    ).run(
      nextName,
      nextItemType,
      nextBaseUnit,
      nextDefaultReceive === 'manual' ? null : nextDefaultReceiveQty,
      nextDefaultReceive,
      nextDefaultCount,
      nextLocationId,
      nextSourceRecipeId,
      nextBatchYield,
      nextBatchLabel,
      nextNotes,
      nextActive,
      now,
      existing.id,
    )

    if (containerSizeDisplay && nextDefaultCount) {
      const convName = nextDefaultCount.split(' (')[0].trim()
      if (convName && convName !== nextBaseUnit) {
        upsertUnitConversion(
          existing.id,
          convName,
          containerSizeDisplay,
          `${convName}, ${containerSizeDisplay}`,
          db,
        )
      }
    }

    if (nextDefaultPar !== undefined || scaledWeekdayPars !== undefined) {
      setParLevels(existing.id, nextDefaultPar, scaledWeekdayPars, db)
    }
    if (input.tags !== undefined) {
      setInventoryItemTags(existing.id, input.tags, db)
    }

    const norm = normalizeIngredientName(nextName)
    if (norm) {
      db.query(
        'INSERT OR IGNORE INTO inventory_aliases (item_id, alias_normalized, alias_display) VALUES (?, ?, ?)',
      ).run(existing.id, norm, nextName)
    }
  })()

  return getInventoryItemBySlug(existing.slug, db)!.item
}

/**
 * Deletes an inventory item and resets any linked recipe lines back to `unmatched`.
 *
 * @param slug - Target item slug
 * @param db - Optional SQLite database
 */
export function deleteInventoryItem(slug: string, db: Database = getDatabase()): void {
  const existing = db
    .query<{ id: number }, [string]>('SELECT id FROM inventory_items WHERE slug = ?')
    .get(slug.trim().toLowerCase())
  if (!existing) {
    throw new InventoryServiceError(404, 'Inventory item not found.')
  }
  db.transaction(() => {
    db.query(
      "UPDATE recipe_ingredient_links SET item_id = NULL, status = 'unmatched' WHERE item_id = ?",
    ).run(existing.id)
    db.query('DELETE FROM inventory_items WHERE id = ?').run(existing.id)
  })()
}

/** Result returned by `mergeInventoryItems()`. */
export interface MergeInventoryResult {
  target: InventoryItem
  mergedCount: number
  mergedNames: string[]
  unitWarnings: string[]
}

/**
 * Atomically merges one or more source inventory items into a single target item inside
 * one SQLite transaction: moves aliases, recipe links, non-conflicting unit conversions,
 * and transaction history; combines `current_qty` when `base_unit` matches; deletes sources.
 *
 * @param sourceSlugs - One or more source item slugs to fold into `targetSlug`
 * @param targetSlug - Surviving target item slug
 * @param actorUserId - Acting user ID
 * @param db - Optional SQLite database
 * @returns MergeInventoryResult with updated target item and any cross-unit warnings
 */
export function mergeInventoryItems(
  sourceSlugs: string[],
  targetSlug: string,
  actorUserId: number | null = null,
  db: Database = getDatabase(),
): MergeInventoryResult {
  const cleanTarget = targetSlug.trim().toLowerCase()
  const uniqueSources = Array.from(
    new Set(sourceSlugs.map((s) => s.trim().toLowerCase()).filter((s) => s && s !== cleanTarget)),
  )
  if (!cleanTarget) {
    throw new InventoryServiceError(400, 'Target item slug is required.')
  }
  if (uniqueSources.length === 0) {
    throw new InventoryServiceError(400, 'Select at least one other item to merge into the target.')
  }

  const targetRow = db
    .query<RawItemRow, [string]>('SELECT * FROM inventory_items WHERE slug = ?')
    .get(cleanTarget)
  if (!targetRow) {
    throw new InventoryServiceError(404, 'Target inventory item not found.')
  }

  const sourceRows: RawItemRow[] = []
  for (const slug of uniqueSources) {
    const row = db
      .query<RawItemRow, [string]>('SELECT * FROM inventory_items WHERE slug = ?')
      .get(slug)
    if (!row) {
      throw new InventoryServiceError(404, `Source inventory item "${slug}" not found.`)
    }
    sourceRows.push(row)
  }

  const now = formatMountainTimestamp()
  const unitWarnings: string[] = []
  const mergedNames: string[] = []

  db.transaction(() => {
    let runningQty = targetRow.current_qty

    for (const src of sourceRows) {
      mergedNames.push(src.name)

      // 1. Move aliases (avoiding unique conflicts) + ensure source name itself becomes an alias
      const srcAliases = db
        .query<InventoryAlias, [number]>('SELECT * FROM inventory_aliases WHERE item_id = ?')
        .all(src.id)
      db.query('DELETE FROM inventory_aliases WHERE item_id = ?').run(src.id)
      for (const a of srcAliases) {
        db.query(
          'INSERT OR IGNORE INTO inventory_aliases (item_id, alias_normalized, alias_display) VALUES (?, ?, ?)',
        ).run(targetRow.id, a.alias_normalized, a.alias_display)
      }
      const srcNorm = normalizeIngredientName(src.name)
      if (srcNorm) {
        db.query(
          'INSERT OR IGNORE INTO inventory_aliases (item_id, alias_normalized, alias_display) VALUES (?, ?, ?)',
        ).run(targetRow.id, srcNorm, src.name)
      }

      // 2. Re-point recipe ingredient links
      db.query('UPDATE recipe_ingredient_links SET item_id = ? WHERE item_id = ?').run(
        targetRow.id,
        src.id,
      )

      // 3. Move non-conflicting custom unit conversions
      const srcConvs = db
        .query<InventoryUnitConversion, [number]>(
          'SELECT * FROM inventory_unit_conversions WHERE item_id = ?',
        )
        .all(src.id)
      if (src.base_unit === targetRow.base_unit) {
        for (const c of srcConvs) {
          db.query(
            'INSERT OR IGNORE INTO inventory_unit_conversions (item_id, unit_name, to_base_factor, notes) VALUES (?, ?, ?, ?)',
          ).run(targetRow.id, c.unit_name, c.to_base_factor, c.notes)
        }
      }

      // 4. Preserve historical ledger entries on target
      db.query('UPDATE inventory_transactions SET item_id = ? WHERE item_id = ?').run(
        targetRow.id,
        src.id,
      )

      // 5. Combine stock when base units match; otherwise record warning without mixing units
      if (src.base_unit === targetRow.base_unit) {
        if (src.current_qty !== 0) {
          runningQty = Math.round((runningQty + src.current_qty) * 1000) / 1000
          db.query(
            `INSERT INTO inventory_transactions
              (item_id, tx_type, delta_base_qty, resulting_qty, input_display, ref_type, ref_id, actor_user_id, note, created_at)
             VALUES (?, 'transfer', ?, ?, ?, 'merge', ?, ?, ?, ?)`,
          ).run(
            targetRow.id,
            src.current_qty,
            runningQty,
            `+${formatStockQuantity(src.current_qty, src.base_unit)} (from ${src.name})`,
            src.slug,
            actorUserId && actorUserId > 0 ? actorUserId : null,
            `Merged "${src.name}" into "${targetRow.name}"`,
            now,
          )
        }
      } else if (src.current_qty !== 0) {
        unitWarnings.push(
          `${src.name} had ${formatStockQuantity(src.current_qty, src.base_unit)} (${src.base_unit}) which was not added to ${targetRow.name} (${targetRow.base_unit}).`,
        )
      }

      // 6. Remove now-merged source item
      db.query('DELETE FROM inventory_items WHERE id = ?').run(src.id)
    }

    db.query('UPDATE inventory_items SET current_qty = ?, updated_at = ? WHERE id = ?').run(
      runningQty,
      now,
      targetRow.id,
    )
    relinkUnmatchedForItem(targetRow.id, db)
  })()

  return {
    target: getInventoryItemBySlug(targetRow.slug, db)!.item,
    mergedCount: sourceRows.length,
    mergedNames,
    unitWarnings,
  }
}

function relinkUnmatchedForItem(itemId: number, db: Database): number {
  const aliases = db
    .query<{ alias_normalized: string }, [number]>(
      'SELECT alias_normalized FROM inventory_aliases WHERE item_id = ?',
    )
    .all(itemId)
  const aliasSet = new Set(aliases.map((a) => a.alias_normalized))
  if (aliasSet.size === 0) {
    return 0
  }

  const unmatched = db
    .query<{ id: number; parsed_name: string }, []>(
      "SELECT id, parsed_name FROM recipe_ingredient_links WHERE status = 'unmatched'",
    )
    .all()

  let linked = 0
  const updateStmt = db.query(
    "UPDATE recipe_ingredient_links SET item_id = ?, status = 'matched', classification = 'ingredient', suggested_fix = NULL WHERE id = ?",
  )
  for (const row of unmatched) {
    if (aliasSet.has(normalizeIngredientName(row.parsed_name))) {
      updateStmt.run(itemId, row.id)
      linked++
    }
  }
  return linked
}

/**
 * Adds a normalized alias to an inventory item and immediately links any matching
 * unmatched recipe lines.
 *
 * @param itemId - Target item ID
 * @param aliasDisplay - Human-readable alias (e.g. `Schmand`, `all purpose flour`)
 * @param db - Optional SQLite database
 * @returns `{ alias, linkedCount }`
 */
export function addInventoryAlias(
  itemId: number,
  aliasDisplay: string,
  db: Database = getDatabase(),
): { alias: InventoryAlias; linkedCount: number } {
  const trimmed = aliasDisplay.trim()
  const norm = normalizeIngredientName(trimmed)
  if (!norm) {
    throw new InventoryServiceError(400, 'Alias cannot be empty.')
  }
  const existing = db
    .query<{ item_id: number }, [string]>(
      'SELECT item_id FROM inventory_aliases WHERE alias_normalized = ?',
    )
    .get(norm)
  if (existing && existing.item_id !== itemId) {
    throw new InventoryServiceError(409, `Alias "${trimmed}" is already linked to another item.`)
  }
  db.query(
    'INSERT OR IGNORE INTO inventory_aliases (item_id, alias_normalized, alias_display) VALUES (?, ?, ?)',
  ).run(itemId, norm, trimmed)
  const linkedCount = relinkUnmatchedForItem(itemId, db)
  const alias = db
    .query<InventoryAlias, [string]>('SELECT * FROM inventory_aliases WHERE alias_normalized = ?')
    .get(norm)!
  return { alias, linkedCount }
}

/**
 * Removes an alias by ID.
 *
 * @param aliasId - Alias row ID
 * @param db - Optional SQLite database
 */
export function removeInventoryAlias(aliasId: number, db: Database = getDatabase()): void {
  db.query('DELETE FROM inventory_aliases WHERE id = ?').run(aliasId)
}

/**
 * Creates or updates a custom pack or cross-family unit conversion rule on an item
 * (accepting either a natural expression like `"50 lb"` / `"12 bags"` or numeric `toBaseFactor`).
 *
 * @param itemId - Target item ID
 * @param unitName - Custom unit name (singularized automatically)
 * @param toBaseFactorOrExpr - Positive multiplier in base unit OR natural amount string like `"50 lb"`
 * @param notes - Optional notes
 * @param db - Optional SQLite database
 * @returns Upserted InventoryUnitConversion
 */
export function upsertUnitConversion(
  itemId: number,
  unitName: string,
  toBaseFactorOrExpr: number | string,
  notes = '',
  db: Database = getDatabase(),
): InventoryUnitConversion {
  const norm = normalizeUnitName(unitName)
  if (!norm) {
    throw new InventoryServiceError(400, 'Unit name is required.')
  }

  const itemRow = db
    .query<{ base_unit: BaseStockUnit }, [number]>(
      'SELECT base_unit FROM inventory_items WHERE id = ?',
    )
    .get(itemId)
  if (!itemRow) {
    throw new InventoryServiceError(404, 'Inventory item not found.')
  }

  let toBaseFactor: number
  let displayAmount = ''

  if (typeof toBaseFactorOrExpr === 'string') {
    const existingConvs = db
      .query<InventoryUnitConversion, [number]>(
        'SELECT * FROM inventory_unit_conversions WHERE item_id = ?',
      )
      .all(itemId)
      .filter((c) => normalizeUnitName(c.unit_name) !== norm)
    const parsed = parsePackConversionExpression(
      toBaseFactorOrExpr,
      itemRow.base_unit,
      existingConvs,
    )
    if (!parsed) {
      throw new InventoryServiceError(
        400,
        `Could not convert "${toBaseFactorOrExpr}" into "${itemRow.base_unit}".`,
      )
    }
    toBaseFactor = parsed.toBaseFactor
    displayAmount = parsed.displayAmount
  } else {
    if (!Number.isFinite(toBaseFactorOrExpr) || toBaseFactorOrExpr <= 0) {
      throw new InventoryServiceError(400, 'Conversion factor must be a positive number.')
    }
    toBaseFactor = toBaseFactorOrExpr
    displayAmount = formatStockQuantity(toBaseFactor, itemRow.base_unit)
  }

  db.query(
    `INSERT INTO inventory_unit_conversions (item_id, unit_name, to_base_factor, display_amount, notes)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(item_id, unit_name) DO UPDATE
       SET to_base_factor = excluded.to_base_factor,
           display_amount = excluded.display_amount,
           notes = excluded.notes`,
  ).run(itemId, norm, toBaseFactor, displayAmount, notes.trim())

  return db
    .query<InventoryUnitConversion, [number, string]>(
      'SELECT * FROM inventory_unit_conversions WHERE item_id = ? AND unit_name = ?',
    )
    .get(itemId, norm)!
}

/**
 * Replaces all custom pack & unit conversions for an item from a multi-line textarea
 * (`bag, 50 lbs`, `case, 32`, `case, 6, 1 gal`, etc.) atomically inside one transaction.
 *
 * @param itemId - Target item ID
 * @param rawText - Multi-line conversion rules text
 * @param db - Optional SQLite database
 * @returns Updated array of InventoryUnitConversion rows
 */
export function replaceUnitConversionsFromText(
  itemId: number,
  rawText: string,
  db: Database = getDatabase(),
): InventoryUnitConversion[] {
  const itemRow = db
    .query<{ base_unit: BaseStockUnit }, [number]>(
      'SELECT base_unit FROM inventory_items WHERE id = ?',
    )
    .get(itemId)
  if (!itemRow) {
    throw new InventoryServiceError(404, 'Inventory item not found.')
  }

  const { rules, errors } = parsePackLinesTextarea(rawText, itemRow.base_unit)
  if (errors.length > 0) {
    throw new InventoryServiceError(400, errors.join(' '))
  }

  db.transaction(() => {
    db.query('DELETE FROM inventory_unit_conversions WHERE item_id = ?').run(itemId)
    const stmt = db.query(
      `INSERT INTO inventory_unit_conversions (item_id, unit_name, to_base_factor, display_amount, notes)
       VALUES (?, ?, ?, ?, ?)`,
    )
    for (const r of rules) {
      stmt.run(itemId, r.unitName, r.toBaseFactor, r.displayAmount, r.sourceLine)
    }
  })()

  return db
    .query<InventoryUnitConversion, [number]>(
      'SELECT * FROM inventory_unit_conversions WHERE item_id = ? ORDER BY id ASC',
    )
    .all(itemId)
}

/**
 * Removes a custom unit conversion rule by ID.
 *
 * @param conversionId - Conversion row ID
 * @param db - Optional SQLite database
 */
export function removeUnitConversion(conversionId: number, db: Database = getDatabase()): void {
  db.query('DELETE FROM inventory_unit_conversions WHERE id = ?').run(conversionId)
}

/**
 * Lists all hierarchical storage locations ordered by `full_path`.
 *
 * @param db - Optional SQLite database
 * @returns Array of InventoryLocation rows
 */
export function listLocations(db: Database = getDatabase()): InventoryLocation[] {
  return db
    .query<InventoryLocation, []>(
      'SELECT * FROM inventory_locations ORDER BY sort_order ASC, lower(full_path) ASC',
    )
    .all()
}

/**
 * Creates a hierarchical storage location (`room` -> `unit` -> `shelf` -> `bin`)
 * and precomputes its `full_path` breadcrumb.
 *
 * @param input - Location details
 * @param db - Optional SQLite database
 * @returns Newly created InventoryLocation
 */
export function createLocation(
  input: { name: string; locationType?: LocationType; parentId?: number | null; notes?: string },
  db: Database = getDatabase(),
): InventoryLocation {
  const name = input.name.trim()
  if (!name) {
    throw new InventoryServiceError(400, 'Location name is required.')
  }
  const locationType: LocationType = input.locationType ?? 'room'
  let fullPath = name
  if (input.parentId) {
    const parent = db
      .query<{ full_path: string }, [number]>(
        'SELECT full_path FROM inventory_locations WHERE id = ?',
      )
      .get(input.parentId)
    if (!parent) {
      throw new InventoryServiceError(404, 'Parent location not found.')
    }
    fullPath = `${parent.full_path} › ${name}`
  }

  const res = db
    .query(
      `INSERT INTO inventory_locations (name, location_type, parent_id, full_path, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(name, locationType, input.parentId ?? null, fullPath, (input.notes ?? '').trim(), formatMountainTimestamp())

  return db
    .query<InventoryLocation, [number]>('SELECT * FROM inventory_locations WHERE id = ?')
    .get(Number(res.lastInsertRowid))!
}

/** Input payload for fast stock adjustment (`add`, `use`, or `set`). */
export interface AdjustStockInput {
  mode: 'add' | 'use' | 'set'
  expression?: string
  qty?: number
  unit?: string | null
  note?: string
}

/**
 * Adjusts an inventory item's stock atomically using natural unit expressions (e.g. `2 bags`,
 * `500g`, `1.5 kg`) or explicit `{ qty, unit }`, writing an immutable ledger row.
 *
 * @param slug - Target item slug
 * @param input - Stock adjustment payload
 * @param actorUserId - Acting user ID
 * @param db - Optional SQLite database
 * @returns `{ item, transaction }`
 */
export function adjustInventoryStock(
  slug: string,
  input: AdjustStockInput,
  actorUserId: number | null = null,
  db: Database = getDatabase(),
): { item: InventoryItem; transaction: InventoryTransaction } {
  const detail = getInventoryItemBySlug(slug, db)
  if (!detail) {
    throw new InventoryServiceError(404, 'Inventory item not found.')
  }
  const { item, conversions } = detail

  let factor: number
  let rawUnit: string | null = null
  let effectiveMode = input.mode

  if (input.expression && input.expression.trim()) {
    const parsed = parseQuantityExpression(input.expression)
    if (!parsed) {
      throw new InventoryServiceError(400, `Could not parse quantity "${input.expression}".`)
    }
    factor = parsed.factor
    rawUnit = parsed.unit
    if (parsed.sign === '+' && input.mode === 'set') {
      effectiveMode = 'add'
    } else if (parsed.sign === '-' && input.mode === 'set') {
      effectiveMode = 'use'
    }
  } else if (typeof input.qty === 'number' && Number.isFinite(input.qty)) {
    factor = Math.abs(input.qty)
    rawUnit = input.unit ?? null
  } else {
    throw new InventoryServiceError(400, 'A numeric quantity or expression is required.')
  }

  // If unitless, default to the item's own base_unit
  const unitToConvert = rawUnit ?? item.base_unit
  const converted = convertToBaseUnit(factor, unitToConvert, item.base_unit, conversions)
  if (!converted) {
    throw new InventoryServiceError(
      400,
      `Cannot convert "${unitToConvert}" to "${item.base_unit}" for ${item.name}. Add a custom unit conversion first.`,
    )
  }

  let deltaBase = 0
  let txType: InventoryTxType = 'adjust'
  let display = ''

  if (effectiveMode === 'add') {
    deltaBase = converted.baseQty
    // Prepared (made-in-house) items enter stock via production, not vendor receiving
    txType = item.item_type === 'prepared' ? 'produce' : 'receive'
    display = `+${factor} ${rawUnit ?? item.base_unit}`.trim()
  } else if (effectiveMode === 'use') {
    deltaBase = -converted.baseQty
    txType = 'use'
    display = `-${factor} ${rawUnit ?? item.base_unit}`.trim()
  } else {
    deltaBase = Math.round((converted.baseQty - item.current_qty) * 1000) / 1000
    txType = 'count'
    display = `= ${factor} ${rawUnit ?? item.base_unit}`.trim()
  }

  const nextQty = Math.round((item.current_qty + deltaBase) * 1000) / 1000
  const now = formatMountainTimestamp()

  const txId = db.transaction(() => {
    // Auto-learning default receive packs applies strictly to purchased items
    const isPurchased = item.item_type === 'ingredient' || item.item_type === 'consumable'
    const shouldAutoLearn =
      isPurchased &&
      effectiveMode === 'add' &&
      factor > 0 &&
      item.default_receive_qty === null &&
      item.default_receive_unit === null

    if (shouldAutoLearn) {
      db.query(
        `UPDATE inventory_items
            SET current_qty = ?, default_receive_qty = ?, default_receive_unit = ?, updated_at = ?
          WHERE id = ?`,
      ).run(nextQty, factor, converted.normalizedUnit, now, item.id)
    } else {
      db.query('UPDATE inventory_items SET current_qty = ?, updated_at = ? WHERE id = ?').run(
        nextQty,
        now,
        item.id,
      )
    }
    const res = db
      .query(
        `INSERT INTO inventory_transactions
          (item_id, tx_type, delta_base_qty, resulting_qty, input_display, actor_user_id, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        item.id,
        txType,
        deltaBase,
        nextQty,
        display,
        actorUserId && actorUserId > 0 ? actorUserId : null,
        (input.note ?? '').trim(),
        now,
      )
    return Number(res.lastInsertRowid)
  })()

  const updated = getInventoryItemBySlug(item.slug, db)!.item
  const tx = db
    .query<InventoryTransaction, [number]>('SELECT * FROM inventory_transactions WHERE id = ?')
    .get(txId)!

  return { item: updated, transaction: tx }
}

/** Single row payload for `bulkAdjustInventoryStock()`. */
export interface BulkAdjustEntry {
  slug: string
  mode: 'add' | 'use' | 'set'
  qty?: number
  unit?: string | null
  expression?: string
  note?: string
}

/**
 * Atomically applies a batch of stock adjustments inside one SQLite transaction
 * (for Bulk Receive / Stock-Take / Use), returning all created transaction IDs for 1-click Undo.
 *
 * @param entries - Array of BulkAdjustEntry items
 * @param actorUserId - Acting user ID
 * @param db - Optional SQLite database
 * @returns `{ updatedItems, transactionIds, adjustedCount }`
 */
export function bulkAdjustInventoryStock(
  entries: BulkAdjustEntry[],
  actorUserId: number | null = null,
  db: Database = getDatabase(),
): { updatedItems: InventoryItem[]; transactionIds: number[]; adjustedCount: number } {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new InventoryServiceError(400, 'At least one inventory adjustment is required.')
  }

  return db.transaction(() => {
    const updatedItems: InventoryItem[] = []
    const transactionIds: number[] = []
    for (const entry of entries) {
      const { item, transaction } = adjustInventoryStock(
        entry.slug,
        {
          mode: entry.mode,
          qty: entry.qty,
          unit: entry.unit,
          expression: entry.expression,
          note: entry.note,
        },
        actorUserId,
        db,
      )
      updatedItems.push(item)
      transactionIds.push(transaction.id)
    }
    return {
      updatedItems,
      transactionIds,
      adjustedCount: transactionIds.length,
    }
  })()
}

/**
 * Undoes one or more stock transactions atomically by posting inverse `undo` ledger rows.
 *
 * @param txIds - Array of transaction IDs to reverse
 * @param actorUserId - Acting user ID
 * @param db - Optional SQLite database
 * @returns Count of reversed transactions
 */
export function undoInventoryTransactions(
  txIds: number[],
  actorUserId: number | null = null,
  db: Database = getDatabase(),
): number {
  const validIds = txIds.filter((id) => Number.isInteger(id) && id > 0)
  if (validIds.length === 0) {
    return 0
  }

  const now = formatMountainTimestamp()
  return db.transaction(() => {
    let count = 0
    for (const id of validIds) {
      const tx = db
        .query<InventoryTransaction, [number]>('SELECT * FROM inventory_transactions WHERE id = ?')
        .get(id)
      if (!tx || tx.tx_type === 'undo') {
        continue
      }
      const item = db
        .query<{ id: number; current_qty: number }, [number]>(
          'SELECT id, current_qty FROM inventory_items WHERE id = ?',
        )
        .get(tx.item_id)
      if (!item) {
        continue
      }
      const reverseDelta = -tx.delta_base_qty
      const nextQty = Math.round((item.current_qty + reverseDelta) * 1000) / 1000
      db.query('UPDATE inventory_items SET current_qty = ?, updated_at = ? WHERE id = ?').run(
        nextQty,
        now,
        item.id,
      )
      db.query(
        `INSERT INTO inventory_transactions
          (item_id, tx_type, delta_base_qty, resulting_qty, input_display, ref_type, ref_id, actor_user_id, note, created_at)
         VALUES (?, 'undo', ?, ?, ?, 'tx', ?, ?, ?, ?)`,
      ).run(
        item.id,
        reverseDelta,
        nextQty,
        `Undo #${tx.id}`,
        String(tx.id),
        actorUserId && actorUserId > 0 ? actorUserId : null,
        `Reversed: ${tx.input_display}`,
        now,
      )
      count++
    }
    return count
  })()
}

/**
 * Syncs `recipe_ingredient_links` for a single recipe. Non-`Published` or deleted recipes
 * clear their links cleanly so test drafts never clutter the inventory inbox.
 *
 * @param recipeId - Recipe identifier (`category/slug`)
 * @param db - Optional SQLite database
 * @param recipesDir - Optional override for recipes directory
 * @returns Number of extracted lines stored
 */
export function syncRecipeIngredients(
  recipeId: string,
  db: Database = getDatabase(),
  recipesDir?: string,
): number {
  const stored = getStoredRecipe(recipeId, recipesDir)
  if (!stored || (stored.recipe.status || '').toLowerCase() !== 'published') {
    db.query('DELETE FROM recipe_ingredient_links WHERE recipe_id = ?').run(recipeId)
    return 0
  }

  const aliasRows = db
    .query<{ item_id: number; alias_normalized: string }, []>(
      'SELECT item_id, alias_normalized FROM inventory_aliases',
    )
    .all()
  const aliasMap = new Map<string, number>()
  for (const r of aliasRows) {
    aliasMap.set(r.alias_normalized, r.item_id)
  }

  const knownCanonicalNames = Array.from(aliasMap.keys())
  const ignoredSet = new Set(
    db
      .query<{ normalized_text: string }, []>('SELECT normalized_text FROM inventory_ignored_lines')
      .all()
      .map((r) => r.normalized_text),
  )

  const candidates = extractRecipeIngredientLines(stored.recipe.rawIngredientsMarkdown)

  db.transaction(() => {
    db.query('DELETE FROM recipe_ingredient_links WHERE recipe_id = ?').run(recipeId)
    const insertStmt = db.query(
      `INSERT INTO recipe_ingredient_links
        (recipe_id, line_index, raw_line, parsed_name, amount_factor, amount_unit,
         item_id, status, classification, suggested_fix, alt_group, is_default, is_optional, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )

    for (const c of candidates) {
      let itemId: number | null = null
      let status = c.status
      let classification = c.classification
      let suggestedFix = c.suggestedFix

      if (status === 'unmatched') {
        if (ignoredSet.has(c.normalizedName) || ignoredSet.has(c.rawLine.toLowerCase())) {
          status = 'ignored'
        } else if (aliasMap.has(c.normalizedName)) {
          itemId = aliasMap.get(c.normalizedName)!
          status = 'matched'
        } else if (classification === 'ingredient') {
          const closeMatch = findCloseSpellingSuggestion(c.normalizedName, knownCanonicalNames)
          if (closeMatch) {
            classification = 'typo_suggestion'
            suggestedFix = closeMatch
          }
        }
      }

      insertStmt.run(
        recipeId,
        c.lineIndex,
        c.rawLine,
        c.parsedName,
        c.amountFactor,
        c.amountUnit,
        itemId,
        status,
        classification,
        suggestedFix,
        c.altGroup,
        c.isDefault ? 1 : 0,
        c.isOptional ? 1 : 0,
        c.note,
      )
    }
  })()

  return candidates.length
}

/**
 * Rescans all recipes in the collection and updates `recipe_ingredient_links` for every
 * `Published` recipe (removing stale links for Draft/Archived/deleted recipes).
 *
 * @param db - Optional SQLite database
 * @param recipesDir - Optional override for recipes directory
 * @returns `{ recipesScanned, totalLines }`
 */
export function syncAllPublishedRecipes(
  db: Database = getDatabase(),
  recipesDir?: string,
): { recipesScanned: number; totalLines: number } {
  const summaries = listRecipeSummaries(recipesDir)
  const publishedIds = new Set<string>()
  let totalLines = 0

  for (const s of summaries) {
    if (s.status.toLowerCase() === 'published') {
      publishedIds.add(s.id)
      totalLines += syncRecipeIngredients(s.id, db, recipesDir)
    }
  }

  // Clean up links for any recipe that is no longer published or was deleted
  const existingIds = db
    .query<{ recipe_id: string }, []>('SELECT DISTINCT recipe_id FROM recipe_ingredient_links')
    .all()
  for (const row of existingIds) {
    if (!publishedIds.has(row.recipe_id)) {
      db.query('DELETE FROM recipe_ingredient_links WHERE recipe_id = ?').run(row.recipe_id)
    }
  }

  return { recipesScanned: publishedIds.size, totalLines }
}

/**
 * Sub-millisecond (< 0.15 ms) indexed SQLite lookup returning matched ingredient highlights
 * for a single recipe page (`GET /recipes/:cat/:slug`).
 *
 * @param recipeId - Recipe identifier (`category/slug`)
 * @param db - Optional SQLite database
 * @returns Array of RecipeIngredientHighlight records
 */
export function getRecipeHighlights(
  recipeId: string,
  db: Database = getDatabase(),
): RecipeIngredientHighlight[] {
  const rows = db
    .query<
      {
        line_index: number
        raw_line: string
        parsed_name: string
        item_id: number
        slug: string
        name: string
        base_unit: BaseStockUnit
        current_qty: number
        location_path: string | null
      },
      [string]
    >(
      `SELECT l.line_index, l.raw_line, l.parsed_name, l.item_id,
              i.slug, i.name, i.base_unit, i.current_qty,
              loc.full_path AS location_path
         FROM recipe_ingredient_links l
         JOIN inventory_items i ON i.id = l.item_id AND i.is_active = 1
         LEFT JOIN inventory_locations loc ON loc.id = i.location_id
        WHERE l.recipe_id = ? AND l.status = 'matched'
        ORDER BY l.line_index ASC`,
    )
    .all(recipeId)

  const parMap = getParMapForBusinessDate(getCurrentBusinessDate(db), db)

  return rows.map((r) => ({
    lineIndex: r.line_index,
    rawLine: r.raw_line,
    parsedName: r.parsed_name,
    itemId: r.item_id,
    itemSlug: r.slug,
    itemName: r.name,
    baseUnit: r.base_unit,
    currentQty: r.current_qty,
    formattedQty: formatStockQuantity(r.current_qty, r.base_unit),
    status: computeStockStatus(r.current_qty, parMap.get(r.item_id) ?? null),
    locationPath: r.location_path,
  }))
}

/** Grouped entry in the Unmatched & Malformed Review Inbox. */
export interface UnmatchedInboxEntry {
  key: string
  parsedName: string
  normalizedName: string
  status: 'unmatched' | 'malformed'
  classification: RecipeIngredientLink['classification']
  suggestedFix: string | null
  suggestedBaseUnit: BaseStockUnit
  occurrences: Array<{
    linkId: number
    recipeId: string
    rawLine: string
    amountFactor: number | null
    amountUnit: string | null
  }>
}

/**
 * Returns all `unmatched` and `malformed` recipe ingredient lines grouped for the
 * 1-click Review Inbox on `/inventory`.
 *
 * @param db - Optional SQLite database
 * @returns Grouped UnmatchedInboxEntry array
 */
export function getUnmatchedInbox(db: Database = getDatabase()): UnmatchedInboxEntry[] {
  const rows = db
    .query<RecipeIngredientLink, []>(
      `SELECT * FROM recipe_ingredient_links
        WHERE status IN ('unmatched', 'malformed')
        ORDER BY CASE status WHEN 'malformed' THEN 0 ELSE 1 END,
                 CASE classification WHEN 'typo_suggestion' THEN 0 WHEN 'ingredient' THEN 1 ELSE 2 END,
                 lower(parsed_name) ASC`,
    )
    .all()

  const grouped = new Map<string, UnmatchedInboxEntry>()
  for (const r of rows) {
    const norm = normalizeIngredientName(r.parsed_name) || r.raw_line.toLowerCase()
    const key = `${r.status}:${r.classification}:${norm}`
    const existing = grouped.get(key)
    const occ = {
      linkId: r.id,
      recipeId: r.recipe_id,
      rawLine: r.raw_line,
      amountFactor: r.amount_factor,
      amountUnit: r.amount_unit,
    }
    if (existing) {
      existing.occurrences.push(occ)
    } else {
      const suggestedBaseUnit: BaseStockUnit =
        r.amount_unit && /^(mg|g|kg|oz|lb|lbs)$/i.test(r.amount_unit.trim())
          ? 'g'
          : r.amount_unit && /^(ml|cl|dl|l|tsp|tbsp|tbs|tbls|cup|cups|pt|qt|gal)$/i.test(r.amount_unit.trim())
            ? 'ml'
            : 'each'
      grouped.set(key, {
        key,
        parsedName: r.parsed_name,
        normalizedName: norm,
        status: r.status as 'unmatched' | 'malformed',
        classification: r.classification,
        suggestedFix: r.suggested_fix,
        suggestedBaseUnit,
        occurrences: [occ],
      })
    }
  }
  return Array.from(grouped.values())
}

/** Persisted "Ignore Always" entry stored in `inventory_ignored_lines`. */
export interface IgnoredLineEntry {
  normalized_text: string
  sample_raw_line: string
  created_at: string
}

/**
 * Lists all permanently ignored ingredient phrases/lines from `inventory_ignored_lines`.
 *
 * @param db - Optional SQLite database
 * @returns Array of IgnoredLineEntry rows
 */
export function listIgnoredLines(db: Database = getDatabase()): IgnoredLineEntry[] {
  return db
    .query<IgnoredLineEntry, []>(
      'SELECT normalized_text, sample_raw_line, created_at FROM inventory_ignored_lines ORDER BY normalized_text ASC',
    )
    .all()
}

/**
 * Removes an entry from `inventory_ignored_lines` and rescans published recipes so any
 * matching lines reappear in the Unmatched Inbox or match canonical items cleanly.
 *
 * @param normalizedText - Normalized phrase key to restore
 * @param db - Optional SQLite database
 * @param recipesDir - Optional override for recipes directory
 */
export function unignoreLine(
  normalizedText: string,
  db: Database = getDatabase(),
  recipesDir?: string,
): void {
  const norm = normalizedText.trim().toLowerCase()
  if (!norm) {
    throw new InventoryServiceError(400, 'Restore key cannot be empty.')
  }
  db.query('DELETE FROM inventory_ignored_lines WHERE normalized_text = ?').run(norm)
  syncAllPublishedRecipes(db, recipesDir)
}

/**
 * Marks a normalized ingredient phrase or prose line as permanently ignored across rescans.
 *
 * @param normalizedText - Normalized phrase or raw line text
 * @param sampleRawLine - Sample raw line for auditability
 * @param db - Optional SQLite database
 */
export function ignoreUnmatchedLine(
  normalizedText: string,
  sampleRawLine = '',
  db: Database = getDatabase(),
): void {
  const norm = normalizedText.trim().toLowerCase()
  if (!norm) {
    throw new InventoryServiceError(400, 'Ignore key cannot be empty.')
  }
  db.transaction(() => {
    db.query(
      'INSERT OR IGNORE INTO inventory_ignored_lines (normalized_text, sample_raw_line, created_at) VALUES (?, ?, ?)',
    ).run(norm, sampleRawLine.trim(), formatMountainTimestamp())

    const rows = db
      .query<{ id: number; parsed_name: string; raw_line: string }, []>(
        "SELECT id, parsed_name, raw_line FROM recipe_ingredient_links WHERE status IN ('unmatched', 'malformed')",
      )
      .all()
    const upd = db.query("UPDATE recipe_ingredient_links SET status = 'ignored' WHERE id = ?")
    for (const r of rows) {
      if (
        normalizeIngredientName(r.parsed_name) === norm ||
        r.raw_line.trim().toLowerCase() === norm
      ) {
        upd.run(r.id)
      }
    }
  })()
}

/**
 * Applies a 1-click spelling or formatting fix directly to a recipe's Markdown file (with normal
 * Git commit history) and immediately re-syncs `recipe_ingredient_links`.
 *
 * @param recipeId - Target recipe identifier (`category/slug`)
 * @param rawLine - Exact bullet content to locate in the recipe
 * @param replacementLine - Full replacement Markdown line (e.g. `### Topping` or `- *350g* blueberries`)
 * @param user - Acting user (for Git commit authorship)
 * @param db - Optional SQLite database
 * @param recipesDir - Optional override for recipes directory
 * @returns `{ updated: boolean }`
 */
export async function applyRecipeLineFix(
  recipeId: string,
  rawLine: string,
  replacementLine: string,
  user: AuthUser | null,
  db: Database = getDatabase(),
  recipesDir?: string,
): Promise<{ updated: boolean }> {
  const stored = getStoredRecipe(recipeId, recipesDir)
  if (!stored) {
    throw new InventoryServiceError(404, 'Recipe not found.')
  }

  const lines = stored.rawContent.split(/\r?\n/)
  let replaced = false
  const targetTrimmed = rawLine.trim()

  for (let i = 0; i < lines.length; i++) {
    const bulletMatch = lines[i].trim().match(/^[-*+]\s+(.+)$/)
    if (bulletMatch && bulletMatch[1].trim() === targetTrimmed) {
      lines[i] = replacementLine.trim()
      replaced = true
      break
    }
  }

  if (!replaced) {
    throw new InventoryServiceError(404, 'Original ingredient line was not found in recipe.')
  }

  await saveRecipe(stored.category, stored.slug, lines.join('\n'), {
    recipesDir,
    commitMessage: `Fix ingredient line in ${stored.id}`,
    authorName: user ? user.displayName || user.username : undefined,
    authorEmail: user ? user.email || `${user.username}@local` : undefined,
  })
  syncRecipeIngredients(stored.id, db, recipesDir)
  return { updated: true }
}

/** Preview line item returned for the 1-click "Made This" dialog. */
export interface ProductionPreviewLine {
  linkId: number
  itemId: number
  itemSlug: string
  itemName: string
  baseUnit: BaseStockUnit
  rawLine: string
  scaledAmountDisplay: string
  deductBaseQty: number | null
  deductFormatted: string | null
  currentQty: number
  currentFormatted: string
  projectedQty: number | null
  projectedFormatted: string | null
  altGroup: string | null
  isDefault: boolean
  isOptional: boolean
  unestimatedReason: string | null
}

/** Finished prepared-item output previewed alongside a recipe's "Made This" deductions. */
export interface ProducedItemPreview {
  itemId: number
  itemSlug: string
  itemName: string
  baseUnit: BaseStockUnit
  defaultCountUnit: string | null
  friendlyUnitName: string
  friendlyUnitFactor: number
  currentQty: number
  currentFormatted: string
  parInFriendlyUnit: number | null
  unitSizeDisplay: string
  locationId: number | null
  batchYieldBaseQty: number | null
  batchLabel: string
  suggestedAddBaseQty: number | null
  suggestedAddInFriendlyUnit: number | null
  suggestedAddFormatted: string | null
}

/**
 * Finds the active prepared inventory item produced by a recipe (`source_recipe_id = recipeId`),
 * enriched with its friendly count unit so both the Recipe Editor and "Made This" speak the same unit.
 *
 * @param recipeId - Recipe identifier (`category/slug`)
 * @param scale - Active recipe scale multiplier
 * @param db - Optional SQLite database
 * @returns ProducedItemPreview or null if no prepared item links to this recipe
 */
export function getProducedItemPreviewForRecipe(
  recipeId: string,
  scale = 1,
  db: Database = getDatabase(),
): ProducedItemPreview | null {
  const row = db
    .query<
      {
        id: number
        slug: string
        name: string
        base_unit: BaseStockUnit
        default_count_unit: string | null
        current_qty: number
        location_id: number | null
        batch_yield_base_qty: number | null
        batch_label: string
      },
      [string]
    >(
      `SELECT id, slug, name, base_unit, default_count_unit, current_qty,
              location_id, batch_yield_base_qty, batch_label
         FROM inventory_items
        WHERE source_recipe_id = ? AND is_active = 1
        ORDER BY id ASC
        LIMIT 1`,
    )
    .get(recipeId)

  if (!row) {
    return null
  }
  const convs = db
    .query<InventoryUnitConversion, [number]>(
      'SELECT * FROM inventory_unit_conversions WHERE item_id = ?',
    )
    .all(row.id)
  const friendly = resolveFriendlyCountUnit(row.base_unit, row.default_count_unit, convs)
  const friendlyUnitName = friendly ? friendly.unitName : row.base_unit
  const friendlyUnitFactor = friendly ? friendly.toBaseFactor : 1

  const matchingConv = friendly
    ? convs.find((c) => normalizeUnitName(c.unit_name.split(' (')[0]) === normalizeUnitName(friendly.unitName))
    : null
  const unitSizeDisplay =
    matchingConv && row.base_unit !== 'each'
      ? matchingConv.display_amount || formatStockQuantity(matchingConv.to_base_factor, row.base_unit)
      : ''

  const safeScale = Number.isFinite(scale) && scale > 0 && scale <= 100 ? scale : 1
  const suggestedAddBaseQty =
    row.batch_yield_base_qty && row.batch_yield_base_qty > 0
      ? Math.round(row.batch_yield_base_qty * safeScale * 1000) / 1000
      : null
  const suggestedAddInFriendlyUnit =
    suggestedAddBaseQty !== null
      ? Math.round((suggestedAddBaseQty / friendlyUnitFactor) * 100) / 100
      : null

  const defaultParBase = getParLevel(row.id, undefined, db)
  const parInFriendlyUnit =
    defaultParBase !== null
      ? Math.round((defaultParBase / friendlyUnitFactor) * 100) / 100
      : null

  return {
    itemId: row.id,
    itemSlug: row.slug,
    itemName: row.name,
    baseUnit: row.base_unit,
    defaultCountUnit: row.default_count_unit,
    friendlyUnitName,
    friendlyUnitFactor,
    currentQty: row.current_qty,
    currentFormatted: formatStockQuantity(row.current_qty, row.base_unit),
    parInFriendlyUnit,
    unitSizeDisplay,
    locationId: row.location_id,
    batchYieldBaseQty: row.batch_yield_base_qty,
    batchLabel: row.batch_label || '',
    suggestedAddBaseQty,
    suggestedAddInFriendlyUnit,
    suggestedAddFormatted:
      suggestedAddInFriendlyUnit !== null
        ? `${suggestedAddInFriendlyUnit} ${friendlyUnitName}`
        : null,
  }
}

/** Input payload for creating or updating a recipe's linked Prepared inventory item. */
export interface SyncPreparedItemInput {
  recipeId: string
  previousRecipeId?: string
  recipeTitle: string
  /** Recipe's `Servings / Yield` text (e.g. `"4 bottles"`, `"3 ninth pans"`, `"12 scones"`). */
  servingsText?: string
  /** Target par in the friendly count unit (e.g. `6` bottles). */
  parCount?: number | null
  /** Optional volume/weight per count unit (e.g. `"500 ml"`, `"1 qt"`, `"450 g"`). */
  unitSizeExpression?: string
  /** Optional initial `#tags` seeded from the recipe's tags + category when creating a new item. */
  initialTags?: string[]
  locationId?: number | null
}

function inferBaseUnitFromUnitName(unit: string | null): BaseStockUnit {
  if (!unit) {
    return 'each'
  }
  const norm = unit.trim().toLowerCase()
  if (/^(mg|g|gram|grams|kg|kilogram|kilograms|oz|ounce|ounces|lb|lbs|pound|pounds)$/.test(norm)) {
    return 'g'
  }
  if (/^(ml|cl|dl|l|liter|liters|litre|litres|tsp|tbsp|tbs|tbls|cup|cups|pt|pint|pints|qt|quart|quarts|gal|gallon|gallons|fl oz)$/.test(norm)) {
    return 'ml'
  }
  return 'each'
}

/**
 * Creates or updates the Prepared (`item_type = 'prepared'`) inventory item linked to a recipe
 * via `source_recipe_id`. Automatically derives the count unit, 1× batch yield, and batch label
 * directly from the recipe's `Servings / Yield` (e.g. `"4 bottles"` or `"3 ninth pans"`),
 * and optionally registers a custom volume/weight conversion (e.g. `"1 bottle = 500 ml"`).
 *
 * @param input - Recipe & prepared item metadata
 * @param actorUserId - Acting user ID
 * @param db - Optional SQLite database
 * @returns Created or updated InventoryItem
 */
export function syncPreparedItemForRecipe(
  input: SyncPreparedItemInput,
  actorUserId: number | null = null,
  db: Database = getDatabase(),
): InventoryItem {
  // 1. Derive count unit and 1x batch count from the recipe's Servings / Yield
  const parsedYields = parseYields(input.servingsText)
  const primaryYield = parsedYields[0] ?? null
  const yieldCount = primaryYield && primaryYield.factor > 0 ? primaryYield.factor : 1
  const rawYieldUnit = (primaryYield?.unit ?? '').trim()
  const countUnit = rawYieldUnit ? normalizeUnitName(rawYieldUnit) || rawYieldUnit.toLowerCase() : 'batch'

  // 2. Resolve optional size-per-unit (e.g. "500 ml" per bottle, "1 qt" per ninth pan)
  let baseUnit: BaseStockUnit = 'each'
  let unitFactor = 1
  let sizeDisplay = ''
  const trimmedSize = (input.unitSizeExpression ?? '').trim()
  if (trimmedSize) {
    const parsedSize = parseQuantityExpression(trimmedSize)
    if (!parsedSize || !parsedSize.unit) {
      throw new InventoryServiceError(
        400,
        `Could not parse size per ${countUnit} "${trimmedSize}" (try e.g. "500 ml", "1 qt", or "450 g").`,
      )
    }
    baseUnit = inferBaseUnitFromUnitName(parsedSize.unit)
    if (baseUnit === 'each') {
      throw new InventoryServiceError(
        400,
        `Size per ${countUnit} must use a weight or volume unit (e.g. ml, L, qt, g, oz, lb).`,
      )
    }
    const conv = convertToBaseUnit(parsedSize.factor, parsedSize.unit, baseUnit)
    if (!conv || conv.baseQty <= 0) {
      throw new InventoryServiceError(400, `Could not convert "${trimmedSize}" to ${baseUnit}.`)
    }
    unitFactor = conv.baseQty
    sizeDisplay = trimmedSize
  }

  const batchYieldBaseQty = Math.round(yieldCount * unitFactor * 1000) / 1000
  const yieldDisplay = rawYieldUnit ? `${yieldCount} ${rawYieldUnit}` : `${yieldCount} ${countUnit}`
  const batchLabel = sizeDisplay
    ? `1 batch = ${yieldDisplay} (${sizeDisplay} each)`
    : `1 batch = ${yieldDisplay}`

  const parBaseQty =
    input.parCount !== undefined &&
    input.parCount !== null &&
    Number.isFinite(input.parCount) &&
    input.parCount >= 0
      ? Math.round(input.parCount * unitFactor * 1000) / 1000
      : undefined

  // 3. Locate existing linked item (or matching slug)
  const lookupIds = [input.recipeId, input.previousRecipeId].filter((v): v is string => Boolean(v))
  let existingSlug: string | null = null
  for (const rid of lookupIds) {
    const found = db
      .query<{ slug: string }, [string]>(
        'SELECT slug FROM inventory_items WHERE source_recipe_id = ? LIMIT 1',
      )
      .get(rid)
    if (found) {
      existingSlug = found.slug
      break
    }
  }
  if (!existingSlug) {
    const candidateSlug = slugify(input.recipeTitle)
    if (candidateSlug) {
      const bySlug = db
        .query<{ slug: string }, [string]>('SELECT slug FROM inventory_items WHERE slug = ?')
        .get(candidateSlug)
      if (bySlug) {
        existingSlug = bySlug.slug
      }
    }
  }

  const savedItem = existingSlug
    ? updateInventoryItem(
        existingSlug,
        {
          itemType: 'prepared',
          baseUnit,
          defaultCountUnit: countUnit,
          sourceRecipeId: input.recipeId,
          ...(parBaseQty !== undefined ? { parQty: parBaseQty } : {}),
          batchYieldBaseQty,
          batchLabel,
          ...(input.locationId !== undefined ? { locationId: input.locationId } : {}),
        },
        db,
      )
    : (() => {
        const created = createInventoryItem(
          {
            name: input.recipeTitle,
            itemType: 'prepared',
            baseUnit,
            initialQty: 0,
            parQty: parBaseQty ?? null,
            sourceRecipeId: input.recipeId,
            batchYieldBaseQty,
            batchLabel,
            locationId: input.locationId ?? null,
          },
          actorUserId,
          db,
        )
        return updateInventoryItem(
          created.slug,
          {
            defaultCountUnit: countUnit,
            ...(input.initialTags && input.initialTags.length > 0 ? { tags: input.initialTags } : {}),
          },
          db,
        )
      })()

  // 4. Register custom unit conversion (`1 bottle = 500 ml`, or `1 ninth pan = 1 each`)
  if (countUnit !== baseUnit) {
    upsertUnitConversion(
      savedItem.id,
      countUnit,
      sizeDisplay || unitFactor,
      sizeDisplay ? `${countUnit}, ${sizeDisplay}` : `${countUnit}, 1`,
      db,
    )
  }

  return getInventoryItemBySlug(savedItem.slug, db)!.item
}

/**
 * Unlinks any Prepared inventory item pointing to `recipeId` by clearing `source_recipe_id`,
 * while preserving the inventory item, its stock level, and its transaction history.
 *
 * @param recipeId - Recipe identifier (`category/slug`)
 * @param db - Optional SQLite database
 * @returns Number of unlinked items
 */
export function unlinkPreparedItemFromRecipe(
  recipeId: string,
  db: Database = getDatabase(),
): number {
  const res = db
    .query('UPDATE inventory_items SET source_recipe_id = NULL, updated_at = ? WHERE source_recipe_id = ?')
    .run(formatMountainTimestamp(), recipeId)
  return res.changes
}

/**
 * Builds the scale-aware 1-click "Made This" deduction preview for a recipe, including any
 * linked prepared inventory item (`source_recipe_id`) that can be added to stock.
 *
 * @param recipeId - Target recipe identifier (`category/slug`)
 * @param scale - Active recipe multiplier (defaults to `1`)
 * @param db - Optional SQLite database
 * @returns Preview object with convertible deductions, unestimated notes, and optional `producedItem`
 */
export function previewRecipeProduction(
  recipeId: string,
  scale = 1,
  db: Database = getDatabase(),
): {
  recipeId: string
  scale: number
  lines: ProductionPreviewLine[]
  producedItem: ProducedItemPreview | null
} {
  const safeScale = Number.isFinite(scale) && scale > 0 && scale <= 100 ? scale : 1
  const rows = db
    .query<
      RecipeIngredientLink & {
        item_slug: string
        item_name: string
        base_unit: BaseStockUnit
        current_qty: number
      },
      [string]
    >(
      `SELECT l.*, i.slug AS item_slug, i.name AS item_name, i.base_unit, i.current_qty
         FROM recipe_ingredient_links l
         JOIN inventory_items i ON i.id = l.item_id AND i.is_active = 1
        WHERE l.recipe_id = ? AND l.status = 'matched'
        ORDER BY l.line_index ASC, l.id ASC`,
    )
    .all(recipeId)

  const convCache = new Map<number, InventoryUnitConversion[]>()
  const getConvs = (itemId: number): InventoryUnitConversion[] => {
    let list = convCache.get(itemId)
    if (!list) {
      list = db
        .query<InventoryUnitConversion, [number]>(
          'SELECT * FROM inventory_unit_conversions WHERE item_id = ?',
        )
        .all(itemId)
      convCache.set(itemId, list)
    }
    return list
  }

  const lines: ProductionPreviewLine[] = rows.map((r) => {
    if (r.amount_factor === null) {
      return {
        linkId: r.id,
        itemId: r.item_id!,
        itemSlug: r.item_slug,
        itemName: r.item_name,
        baseUnit: r.base_unit,
        rawLine: r.raw_line,
        scaledAmountDisplay: 'unmeasured',
        deductBaseQty: null,
        deductFormatted: null,
        currentQty: r.current_qty,
        currentFormatted: formatStockQuantity(r.current_qty, r.base_unit),
        projectedQty: null,
        projectedFormatted: null,
        altGroup: r.alt_group,
        isDefault: Boolean(r.is_default),
        isOptional: Boolean(r.is_optional),
        unestimatedReason: 'No fixed amount in recipe',
      }
    }

    const scaledQty = Math.round(r.amount_factor * safeScale * 1000) / 1000
    const scaledDisplay = `${scaledQty}${r.amount_unit ? ` ${r.amount_unit}` : ''}`.trim()
    const conv = convertToBaseUnit(scaledQty, r.amount_unit, r.base_unit, getConvs(r.item_id!))

    if (!conv) {
      return {
        linkId: r.id,
        itemId: r.item_id!,
        itemSlug: r.item_slug,
        itemName: r.item_name,
        baseUnit: r.base_unit,
        rawLine: r.raw_line,
        scaledAmountDisplay: scaledDisplay,
        deductBaseQty: null,
        deductFormatted: null,
        currentQty: r.current_qty,
        currentFormatted: formatStockQuantity(r.current_qty, r.base_unit),
        projectedQty: null,
        projectedFormatted: null,
        altGroup: r.alt_group,
        isDefault: Boolean(r.is_default),
        isOptional: Boolean(r.is_optional),
        unestimatedReason: `No conversion from "${r.amount_unit || 'unit'}" to ${r.base_unit}`,
      }
    }

    const projected = Math.round((r.current_qty - conv.baseQty) * 1000) / 1000
    return {
      linkId: r.id,
      itemId: r.item_id!,
      itemSlug: r.item_slug,
      itemName: r.item_name,
      baseUnit: r.base_unit,
      rawLine: r.raw_line,
      scaledAmountDisplay: scaledDisplay,
      deductBaseQty: conv.baseQty,
      deductFormatted: formatStockQuantity(conv.baseQty, r.base_unit),
      currentQty: r.current_qty,
      currentFormatted: formatStockQuantity(r.current_qty, r.base_unit),
      projectedQty: projected,
      projectedFormatted: formatStockQuantity(projected, r.base_unit),
      altGroup: r.alt_group,
      isDefault: Boolean(r.is_default),
      isOptional: Boolean(r.is_optional),
      unestimatedReason: null,
    }
  })

  const producedItem = getProducedItemPreviewForRecipe(recipeId, safeScale, db)
  return { recipeId, scale: safeScale, lines, producedItem }
}

/** Deduction selection submitted by the 1-click "Made This" dialog. */
export interface ProductionDeductionSelection {
  itemId: number
  deductBaseQty: number
  inputDisplay?: string
}

/** Optional finished-goods output to add to stock during `logRecipeProduction()`. */
export interface ProductionOutputInput {
  itemId: number
  addBaseQty: number
  inputDisplay?: string
}

/**
 * Logs in-house production (`tx_type = 'produce'`) on a prepared inventory item, increasing
 * `current_qty` and writing an immutable ledger row.
 *
 * @param itemId - Target prepared inventory item ID
 * @param addBaseQty - Positive quantity produced in `base_unit`
 * @param opts - Optional reference metadata, display label, actor, and note
 * @param db - Optional SQLite database
 * @returns `{ item, transaction }`
 */
export function logProduction(
  itemId: number,
  addBaseQty: number,
  opts: {
    inputDisplay?: string
    refType?: 'recipe' | 'work_item'
    refId?: string
    refScale?: number | null
    actorUserId?: number | null
    note?: string
  } = {},
  db: Database = getDatabase(),
): { item: InventoryItem; transaction: InventoryTransaction } {
  if (!Number.isFinite(addBaseQty) || addBaseQty <= 0) {
    throw new InventoryServiceError(400, 'Produced quantity must be a positive number.')
  }
  const row = db
    .query<{ id: number; slug: string; current_qty: number; base_unit: BaseStockUnit }, [number]>(
      'SELECT id, slug, current_qty, base_unit FROM inventory_items WHERE id = ?',
    )
    .get(itemId)
  if (!row) {
    throw new InventoryServiceError(404, 'Inventory item not found.')
  }

  const delta = Math.round(addBaseQty * 1000) / 1000
  const nextQty = Math.round((row.current_qty + delta) * 1000) / 1000
  const now = formatMountainTimestamp()
  const display = opts.inputDisplay?.trim() || `+${formatStockQuantity(delta, row.base_unit)}`

  const txId = db.transaction(() => {
    db.query('UPDATE inventory_items SET current_qty = ?, updated_at = ? WHERE id = ?').run(
      nextQty,
      now,
      row.id,
    )
    const res = db
      .query(
        `INSERT INTO inventory_transactions
          (item_id, tx_type, delta_base_qty, resulting_qty, input_display, ref_type, ref_id, ref_scale, actor_user_id, note, created_at)
         VALUES (?, 'produce', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        delta,
        nextQty,
        display,
        opts.refType ?? 'work_item',
        opts.refId ?? null,
        opts.refScale ?? null,
        opts.actorUserId && opts.actorUserId > 0 ? opts.actorUserId : null,
        (opts.note ?? 'Produced in house').trim(),
        now,
      )
    return Number(res.lastInsertRowid)
  })()

  const item = getInventoryItemBySlug(row.slug, db)!.item
  const transaction = db
    .query<InventoryTransaction, [number]>('SELECT * FROM inventory_transactions WHERE id = ?')
    .get(txId)!
  return { item, transaction }
}

/**
 * Logs a quick shelf / par-check count (`tx_type = 'spot_count'`), updating `current_qty`
 * to `countedBaseQty` and recording an immutable ledger entry.
 *
 * @param itemId - Target inventory item ID
 * @param countedBaseQty - Non-negative counted quantity in `base_unit`
 * @param opts - Optional display label, work item reference, actor, and note
 * @param db - Optional SQLite database
 * @returns `{ item, transaction }`
 */
export function logSpotCount(
  itemId: number,
  countedBaseQty: number,
  opts: {
    inputDisplay?: string
    workItemId?: number | null
    actorUserId?: number | null
    note?: string
  } = {},
  db: Database = getDatabase(),
): { item: InventoryItem; transaction: InventoryTransaction } {
  if (!Number.isFinite(countedBaseQty) || countedBaseQty < 0) {
    throw new InventoryServiceError(400, 'Counted quantity must be zero or greater.')
  }
  const row = db
    .query<{ id: number; slug: string; current_qty: number; base_unit: BaseStockUnit }, [number]>(
      'SELECT id, slug, current_qty, base_unit FROM inventory_items WHERE id = ?',
    )
    .get(itemId)
  if (!row) {
    throw new InventoryServiceError(404, 'Inventory item not found.')
  }

  const nextQty = Math.round(countedBaseQty * 1000) / 1000
  const delta = Math.round((nextQty - row.current_qty) * 1000) / 1000
  const now = formatMountainTimestamp()
  const display = opts.inputDisplay?.trim() || `= ${formatStockQuantity(nextQty, row.base_unit)}`

  const txId = db.transaction(() => {
    db.query('UPDATE inventory_items SET current_qty = ?, updated_at = ? WHERE id = ?').run(
      nextQty,
      now,
      row.id,
    )
    const res = db
      .query(
        `INSERT INTO inventory_transactions
          (item_id, tx_type, delta_base_qty, resulting_qty, input_display, ref_type, ref_id, actor_user_id, note, created_at)
         VALUES (?, 'spot_count', ?, ?, ?, 'par_check', ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        delta,
        nextQty,
        display,
        opts.workItemId ? String(opts.workItemId) : null,
        opts.actorUserId && opts.actorUserId > 0 ? opts.actorUserId : null,
        (opts.note ?? 'Par check count').trim(),
        now,
      )
    return Number(res.lastInsertRowid)
  })()

  const item = getInventoryItemBySlug(row.slug, db)!.item
  const transaction = db
    .query<InventoryTransaction, [number]>('SELECT * FROM inventory_transactions WHERE id = ?')
    .get(txId)!
  return { item, transaction }
}

/**
 * Atomically deducts all selected ingredients for a recipe production run (`recipe_run`)
 * and optionally adds the finished prepared item to stock (`produce`), returning all
 * transaction IDs for 1-click Undo.
 *
 * @param recipeId - Recipe identifier (`category/slug`)
 * @param scale - Recipe scale multiplier
 * @param selections - Selected `{ itemId, deductBaseQty }` deductions
 * @param actorUserId - Acting user ID
 * @param note - Optional batch note
 * @param db - Optional SQLite database
 * @param produceOutput - Optional finished prepared item to add to stock
 * @returns `{ transactionIds, deductedCount, producedTxId }`
 */
export function logRecipeProduction(
  recipeId: string,
  scale: number,
  selections: ProductionDeductionSelection[],
  actorUserId: number | null = null,
  note = '',
  db: Database = getDatabase(),
  produceOutput?: ProductionOutputInput | null,
): { transactionIds: number[]; deductedCount: number; producedTxId: number | null } {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1
  const valid = selections.filter(
    (s) => Number.isInteger(s.itemId) && Number.isFinite(s.deductBaseQty) && s.deductBaseQty > 0,
  )
  const hasOutput =
    Boolean(produceOutput) &&
    Number.isInteger(produceOutput!.itemId) &&
    Number.isFinite(produceOutput!.addBaseQty) &&
    produceOutput!.addBaseQty > 0

  if (valid.length === 0 && !hasOutput) {
    return { transactionIds: [], deductedCount: 0, producedTxId: null }
  }

  const now = formatMountainTimestamp()
  return db.transaction(() => {
    const ids: number[] = []
    let deductedCount = 0
    for (const sel of valid) {
      const row = db
        .query<{ id: number; current_qty: number; base_unit: BaseStockUnit }, [number]>(
          'SELECT id, current_qty, base_unit FROM inventory_items WHERE id = ?',
        )
        .get(sel.itemId)
      if (!row) {
        continue
      }
      const delta = -Math.round(sel.deductBaseQty * 1000) / 1000
      const nextQty = Math.round((row.current_qty + delta) * 1000) / 1000
      db.query('UPDATE inventory_items SET current_qty = ?, updated_at = ? WHERE id = ?').run(
        nextQty,
        now,
        row.id,
      )
      const display =
        sel.inputDisplay?.trim() || `-${formatStockQuantity(sel.deductBaseQty, row.base_unit)}`
      const res = db
        .query(
          `INSERT INTO inventory_transactions
            (item_id, tx_type, delta_base_qty, resulting_qty, input_display, ref_type, ref_id, ref_scale, actor_user_id, note, created_at)
           VALUES (?, 'recipe_run', ?, ?, ?, 'recipe', ?, ?, ?, ?, ?)`,
        )
        .run(
          row.id,
          delta,
          nextQty,
          display,
          recipeId,
          safeScale,
          actorUserId && actorUserId > 0 ? actorUserId : null,
          note.trim() || `Made ${recipeId} (${safeScale}x)`,
          now,
        )
      ids.push(Number(res.lastInsertRowid))
      deductedCount++
    }

    let producedTxId: number | null = null
    if (hasOutput && produceOutput) {
      const produced = logProduction(
        produceOutput.itemId,
        produceOutput.addBaseQty,
        {
          inputDisplay: produceOutput.inputDisplay,
          refType: 'recipe',
          refId: recipeId,
          refScale: safeScale,
          actorUserId,
          note: note.trim() || `Made ${recipeId} (${safeScale}x)`,
        },
        db,
      )
      producedTxId = produced.transaction.id
      ids.push(producedTxId)
    }

    return { transactionIds: ids, deductedCount, producedTxId }
  })()
}
