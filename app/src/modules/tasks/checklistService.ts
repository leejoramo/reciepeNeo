/**
 * @file Checklist template CRUD, Mountain-Time business-day lazy rollover, dynamic Inventory
 * Par Check snapshotting, on-demand runs, shift handoff summaries, and editable reason codes.
 */

import type { Database } from 'bun:sqlite'
import { getDatabase } from '@/database/sqlite'
import { getParLevel, normalizeInventoryTags } from '@/modules/inventory/inventoryService'
import type { BaseStockUnit, InventoryItemType, InventoryUnitConversion } from '@/modules/inventory/types'
import { addBusinessDays, formatBusinessDateLabel, getBusinessWeekday, getCurrentBusinessDate } from '@/utils/businessDay'
import { slugify } from '@/utils/pathSafety'
import { formatMountainTimestamp } from '@/utils/timeZone'
import { resolveFriendlyCountUnit } from './parMath'
import {
  type ChecklistCategory,
  type ChecklistScheduleType,
  type ChecklistSourceMode,
  type ChecklistTemplate,
  type ChecklistTemplateItem,
  type OverrideInsight,
  type ShiftHandoffSummary,
  type ShiftWindow,
  type StartableChecklistOption,
  TasksServiceError,
  type WorkLinkMeta,
  type WorkLinkType,
  type WorkReason,
  type WorkReasonScope,
} from './types'

interface RawTemplateRow {
  id: number
  title: string
  slug: string
  description: string
  category: ChecklistCategory
  shift_window: ShiftWindow
  schedule_type: ChecklistScheduleType
  schedule_days_json: string
  staff_can_start: number
  source_mode: ChecklistSourceMode
  source_location_id: number | null
  source_location_path?: string | null
  source_item_types_json: string
  source_tags_json: string
  source_recipe_categories_json: string
  sort_order: number
  is_active: number
  created_by_user_id: number | null
  created_at: string
  updated_at: string
}

interface RawTemplateItemRow {
  id: number
  template_id: number
  title: string
  notes: string
  sort_order: number
  link_type: WorkLinkType | null
  link_target: string | null
  link_meta_json: string
}

function parseJsonArray<T>(raw: string | null | undefined, fallback: T[] = []): T[] {
  if (!raw) {
    return fallback
  }
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as T[]) : fallback
  } catch {
    return fallback
  }
}

function parseLinkMeta(raw: string | null | undefined): WorkLinkMeta {
  if (!raw) {
    return {}
  }
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as WorkLinkMeta) : {}
  } catch {
    return {}
  }
}

/**
 * Parses a multiline bulk-paste block into clean checklist step titles, stripping
 * leading markdown bullets, checkboxes, or numbered list prefixes.
 *
 * @param rawText - Multiline string pasted by a manager
 * @returns Non-empty trimmed step titles
 */
export function parseBulkStepsText(rawText: string): string[] {
  return rawText
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '').trim())
    .filter((line) => line.length > 0)
}

/**
 * Collects a storage location ID together with all of its descendant locations (shelves/bins).
 *
 * @param rootLocationId - Root `inventory_locations.id`
 * @param db - SQLite database
 * @returns Array of location IDs including `rootLocationId`
 */
export function getDescendantLocationIds(
  rootLocationId: number,
  db: Database = getDatabase(),
): number[] {
  const all = db
    .query<{ id: number; parent_id: number | null }, []>(
      'SELECT id, parent_id FROM inventory_locations',
    )
    .all()
  const childrenByParent = new Map<number, number[]>()
  for (const loc of all) {
    if (loc.parent_id !== null) {
      const list = childrenByParent.get(loc.parent_id) ?? []
      list.push(loc.id)
      childrenByParent.set(loc.parent_id, list)
    }
  }
  const visited = new Set<number>([rootLocationId])
  const queue = [rootLocationId]
  while (queue.length > 0) {
    const cur = queue.shift()!
    for (const childId of childrenByParent.get(cur) ?? []) {
      if (!visited.has(childId)) {
        visited.add(childId)
        queue.push(childId)
      }
    }
  }
  return Array.from(visited)
}

/** Dynamic Par Check preview entry returned for template setup and rollover snapshotting. */
export interface DynamicParCandidate {
  id: number
  slug: string
  name: string
  item_type: InventoryItemType
  base_unit: BaseStockUnit
  location_path: string | null
  source_recipe_id: string | null
  batch_yield_base_qty: number | null
  par_qty: number | null
}

/** Optional extra filters for `previewDynamicParItems()`. */
export interface DynamicParFilterExtras {
  tags?: readonly string[]
  recipeCategories?: readonly string[]
}

/**
 * Resolves all active inventory items matching a dynamic Par Check template's item-type,
 * storage-location (including child shelves/bins), `#tags`, and recipe-category filters.
 * Ordered room-by-room (`location_path`, then item name) so staff walk smoothly without zigzagging.
 *
 * @param itemTypes - Allowed item types (empty allows all non-tool types when tags/categories/location are set, else `['prepared']`)
 * @param locationId - Optional root storage location ID
 * @param businessDate - Business date `YYYY-MM-DD` for par lookup
 * @param db - Optional SQLite database
 * @param extras - Optional `#tags` and `recipeCategories` filters
 * @returns Matching items plus counts of items missing par, batch yield, or count unit
 */
export function previewDynamicParItems(
  itemTypes: readonly InventoryItemType[],
  locationId: number | null,
  businessDate?: string,
  db: Database = getDatabase(),
  extras: DynamicParFilterExtras = {},
): {
  items: DynamicParCandidate[]
  missingParCount: number
  missingYieldCount: number
  missingCountUnitCount: number
} {
  const normTags = normalizeInventoryTags(extras.tags ?? [])
  const normCats = Array.from(
    new Set((extras.recipeCategories ?? []).map((c) => slugify(String(c))).filter(Boolean)),
  )
  const hasOtherFilter =
    normTags.length > 0 ||
    normCats.length > 0 ||
    (locationId !== null && Number.isInteger(locationId) && locationId > 0)

  const types: InventoryItemType[] =
    itemTypes.length > 0
      ? [...itemTypes]
      : hasOtherFilter
        ? ['prepared', 'ingredient', 'consumable']
        : ['prepared']

  const where: string[] = ['i.is_active = 1']
  const params: (string | number)[] = []

  where.push(`i.item_type IN (${types.map(() => '?').join(', ')})`)
  params.push(...types)

  if (locationId !== null && Number.isInteger(locationId) && locationId > 0) {
    const locIds = getDescendantLocationIds(locationId, db)
    where.push(`i.location_id IN (${locIds.map(() => '?').join(', ')})`)
    params.push(...locIds)
  }

  if (normTags.length > 0) {
    where.push(
      `EXISTS (SELECT 1 FROM inventory_item_tags t WHERE t.item_id = i.id AND t.tag IN (${normTags.map(() => '?').join(', ')}))`,
    )
    params.push(...normTags)
  }

  if (normCats.length > 0) {
    const catClauses = normCats.map(() => 'i.source_recipe_id LIKE ?')
    where.push(`(${catClauses.join(' OR ')})`)
    for (const cat of normCats) {
      params.push(`${cat}/%`)
    }
  }

  const rows = db
    .query<
      {
        id: number
        slug: string
        name: string
        item_type: InventoryItemType
        base_unit: BaseStockUnit
        default_count_unit: string | null
        location_path: string | null
        source_recipe_id: string | null
        batch_yield_base_qty: number | null
      },
      (string | number)[]
    >(
      `SELECT i.id, i.slug, i.name, i.item_type, i.base_unit, i.default_count_unit,
              loc.full_path AS location_path, i.source_recipe_id, i.batch_yield_base_qty
         FROM inventory_items i
         LEFT JOIN inventory_locations loc ON loc.id = i.location_id
        WHERE ${where.join(' AND ')}
        ORDER BY CASE WHEN loc.id IS NULL THEN 1 ELSE 0 END ASC,
                 COALESCE(loc.sort_order, 999999) ASC,
                 lower(COALESCE(loc.full_path, '')) ASC,
                 lower(i.name) ASC`,
    )
    .all(...params)

  const convByItem = new Map<number, InventoryUnitConversion[]>()
  if (rows.length > 0) {
    const ids = rows.map((r) => r.id)
    const convs = db
      .query<InventoryUnitConversion, number[]>(
        `SELECT * FROM inventory_unit_conversions WHERE item_id IN (${ids.map(() => '?').join(', ')})`,
      )
      .all(...ids)
    for (const c of convs) {
      const list = convByItem.get(c.item_id) ?? []
      list.push(c)
      convByItem.set(c.item_id, list)
    }
  }

  const date = businessDate ?? getCurrentBusinessDate(db)
  let missingParCount = 0
  let missingYieldCount = 0
  let missingCountUnitCount = 0
  const items: DynamicParCandidate[] = rows.map((r) => {
    const parQty = getParLevel(r.id, date, db)
    if (parQty === null) {
      missingParCount++
    }
    if (r.item_type === 'prepared' && (r.batch_yield_base_qty === null || r.batch_yield_base_qty <= 0)) {
      missingYieldCount++
    }
    if (!resolveFriendlyCountUnit(r.base_unit, r.default_count_unit, convByItem.get(r.id) ?? [])) {
      missingCountUnitCount++
    }
    return {
      id: r.id,
      slug: r.slug,
      name: r.name,
      item_type: r.item_type,
      base_unit: r.base_unit,
      location_path: r.location_path,
      source_recipe_id: r.source_recipe_id,
      batch_yield_base_qty: r.batch_yield_base_qty,
      par_qty: parQty,
    }
  })

  return { items, missingParCount, missingYieldCount, missingCountUnitCount }
}

/**
 * Lists editable reason codes from `work_reasons`.
 *
 * @param includeInactive - When true, returns disabled reasons too (for admin UI)
 * @param db - Optional SQLite database
 * @returns Ordered array of WorkReason rows
 */
export function listWorkReasons(
  includeInactive = false,
  db: Database = getDatabase(),
): WorkReason[] {
  const where = includeInactive ? '' : 'WHERE is_active = 1'
  return db
    .query<WorkReason, []>(
      `SELECT code, label, applies_to, sort_order, is_active
         FROM work_reasons ${where}
        ORDER BY sort_order ASC, label ASC`,
    )
    .all()
}

/**
 * Creates or updates a reason chip in `work_reasons`.
 *
 * @param input - Reason code fields
 * @param db - Optional SQLite database
 * @returns Saved WorkReason row
 */
export function upsertWorkReason(
  input: {
    code?: string
    label: string
    appliesTo?: WorkReasonScope
    sortOrder?: number
    isActive?: boolean
  },
  db: Database = getDatabase(),
): WorkReason {
  const label = input.label.trim()
  if (!label) {
    throw new TasksServiceError(400, 'Reason label is required.')
  }
  const code = (input.code ? slugify(input.code) : slugify(label)).replace(/-/g, '_')
  if (!code) {
    throw new TasksServiceError(400, 'Reason code must contain letters or numbers.')
  }
  const appliesTo: WorkReasonScope = input.appliesTo ?? 'any'
  const sortOrder = Number.isFinite(input.sortOrder) ? Number(input.sortOrder) : 50
  const isActive = input.isActive === false ? 0 : 1

  db.query(
    `INSERT INTO work_reasons (code, label, applies_to, sort_order, is_active)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(code) DO UPDATE SET
       label = excluded.label,
       applies_to = excluded.applies_to,
       sort_order = excluded.sort_order,
       is_active = excluded.is_active`,
  ).run(code, label, appliesTo, sortOrder, isActive)

  return db
    .query<WorkReason, [string]>('SELECT * FROM work_reasons WHERE code = ?')
    .get(code)!
}

/**
 * Deletes a reason code from `work_reasons` (any past work items referencing it have
 * `reason_code` set to NULL via FK `ON DELETE SET NULL`).
 *
 * @param code - Reason code primary key
 * @param db - Optional SQLite database
 */
export function deleteWorkReason(code: string, db: Database = getDatabase()): void {
  db.query('DELETE FROM work_reasons WHERE code = ?').run(code.trim())
}

function hydrateTemplate(
  row: RawTemplateRow,
  items?: ChecklistTemplateItem[],
  dynamicStats?: {
    itemCount: number
    missingParCount: number
    missingYieldCount: number
    missingCountUnitCount?: number
  },
): ChecklistTemplate {
  return {
    id: row.id,
    title: row.title,
    slug: row.slug,
    description: row.description,
    category: row.category,
    shift_window: row.shift_window,
    schedule_type: row.schedule_type,
    schedule_days: parseJsonArray<number>(row.schedule_days_json),
    staff_can_start: Boolean(row.staff_can_start),
    source_mode: row.source_mode,
    source_location_id: row.source_location_id,
    source_location_path: row.source_location_path ?? null,
    source_item_types: parseJsonArray<InventoryItemType>(row.source_item_types_json),
    source_tags: parseJsonArray<string>(row.source_tags_json),
    source_recipe_categories: parseJsonArray<string>(row.source_recipe_categories_json),
    sort_order: row.sort_order,
    is_active: Boolean(row.is_active),
    created_by_user_id: row.created_by_user_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...(items ? { items } : {}),
    ...(dynamicStats
      ? dynamicStats
      : items
        ? { itemCount: items.length, missingParCount: 0, missingYieldCount: 0 }
        : {}),
  }
}

function loadTemplateItems(templateId: number, db: Database): ChecklistTemplateItem[] {
  return db
    .query<RawTemplateItemRow, [number]>(
      'SELECT * FROM checklist_template_items WHERE template_id = ? ORDER BY sort_order ASC, id ASC',
    )
    .all(templateId)
    .map((r) => ({
      id: r.id,
      template_id: r.template_id,
      title: r.title,
      notes: r.notes,
      sort_order: r.sort_order,
      link_type: r.link_type,
      link_target: r.link_target,
      link_meta: parseLinkMeta(r.link_meta_json),
    }))
}

/**
 * Lists all checklist templates ordered by `sort_order`, enriched with item counts and
 * (for dynamic par templates) missing-par / missing-yield previews.
 *
 * @param db - Optional SQLite database
 * @returns Ordered array of ChecklistTemplate objects
 */
export function listChecklistTemplates(db: Database = getDatabase()): ChecklistTemplate[] {
  const rows = db
    .query<RawTemplateRow, []>(
      `SELECT t.*, l.full_path AS source_location_path
         FROM checklist_templates t
         LEFT JOIN inventory_locations l ON l.id = t.source_location_id
        ORDER BY t.sort_order ASC, t.id ASC`,
    )
    .all()

  const date = getCurrentBusinessDate(db)
  return rows.map((row) => {
    if (row.source_mode === 'inventory_par') {
      const types = parseJsonArray<InventoryItemType>(row.source_item_types_json)
      const preview = previewDynamicParItems(types, row.source_location_id, date, db, {
        tags: parseJsonArray<string>(row.source_tags_json),
        recipeCategories: parseJsonArray<string>(row.source_recipe_categories_json),
      })
      return hydrateTemplate(row, undefined, {
        itemCount: preview.items.length,
        missingParCount: preview.missingParCount,
        missingYieldCount: preview.missingYieldCount,
        missingCountUnitCount: preview.missingCountUnitCount,
      })
    }
    const items = loadTemplateItems(row.id, db)
    return hydrateTemplate(row, items)
  })
}

/**
 * Loads a single checklist template by ID with its manual steps or dynamic preview counts.
 *
 * @param templateId - Template ID
 * @param db - Optional SQLite database
 * @returns ChecklistTemplate or null if not found
 */
export function getChecklistTemplateById(
  templateId: number,
  db: Database = getDatabase(),
): ChecklistTemplate | null {
  const row = db
    .query<RawTemplateRow, [number]>(
      `SELECT t.*, l.full_path AS source_location_path
         FROM checklist_templates t
         LEFT JOIN inventory_locations l ON l.id = t.source_location_id
        WHERE t.id = ?`,
    )
    .get(templateId)
  if (!row) {
    return null
  }
  const items = loadTemplateItems(row.id, db)
  if (row.source_mode === 'inventory_par') {
    const preview = previewDynamicParItems(
      parseJsonArray<InventoryItemType>(row.source_item_types_json),
      row.source_location_id,
      undefined,
      db,
      {
        tags: parseJsonArray<string>(row.source_tags_json),
        recipeCategories: parseJsonArray<string>(row.source_recipe_categories_json),
      },
    )
    return hydrateTemplate(row, items, {
      itemCount: preview.items.length,
      missingParCount: preview.missingParCount,
      missingYieldCount: preview.missingYieldCount,
      missingCountUnitCount: preview.missingCountUnitCount,
    })
  }
  return hydrateTemplate(row, items)
}

/** Step input payload when creating or updating a manual checklist template. */
export interface TemplateItemInput {
  title: string
  notes?: string
  linkType?: WorkLinkType | null
  linkTarget?: string | null
  linkMeta?: WorkLinkMeta
}

/** Input payload for creating or updating a checklist template. */
export interface SaveChecklistTemplateInput {
  title: string
  description?: string
  category?: ChecklistCategory
  shiftWindow?: ShiftWindow
  scheduleType?: ChecklistScheduleType
  scheduleDays?: number[]
  staffCanStart?: boolean
  sourceMode?: ChecklistSourceMode
  sourceLocationId?: number | null
  sourceItemTypes?: InventoryItemType[]
  sourceTags?: string[]
  sourceRecipeCategories?: string[]
  isActive?: boolean
  items?: TemplateItemInput[]
}

function uniqueTemplateSlug(title: string, excludeId: number | null, db: Database): string {
  const base = slugify(title) || 'checklist'
  let candidate = base
  let n = 2
  while (true) {
    const existing = db
      .query<{ id: number }, [string]>('SELECT id FROM checklist_templates WHERE slug = ?')
      .get(candidate)
    if (!existing || existing.id === excludeId) {
      return candidate
    }
    candidate = `${base}-${n}`
    n++
  }
}

function normalizeWeekdays(days?: number[]): number[] {
  if (!Array.isArray(days)) {
    return []
  }
  return Array.from(
    new Set(days.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)),
  ).sort((a, b) => a - b)
}

/**
 * Creates a new checklist template (manual or dynamic `inventory_par`).
 *
 * @param input - Template fields and optional steps
 * @param actorUserId - Acting user ID
 * @param db - Optional SQLite database
 * @returns Newly created ChecklistTemplate
 */
export function createChecklistTemplate(
  input: SaveChecklistTemplateInput,
  actorUserId: number | null = null,
  db: Database = getDatabase(),
): ChecklistTemplate {
  const title = input.title.trim()
  if (!title) {
    throw new TasksServiceError(400, 'Checklist title is required.')
  }
  const slug = uniqueTemplateSlug(title, null, db)
  const category: ChecklistCategory = input.category ?? 'shift'
  const shiftWindow: ShiftWindow = input.shiftWindow ?? 'anytime'
  const scheduleType: ChecklistScheduleType = input.scheduleType ?? 'daily'
  const scheduleDays = normalizeWeekdays(input.scheduleDays)
  const staffCanStart = input.staffCanStart ? 1 : 0
  const sourceMode: ChecklistSourceMode = input.sourceMode ?? 'manual'
  const sourceLocationId = input.sourceLocationId ?? null
  const sourceItemTypes: InventoryItemType[] =
    Array.isArray(input.sourceItemTypes) && input.sourceItemTypes.length > 0
      ? input.sourceItemTypes
      : []
  const sourceTags = normalizeInventoryTags(input.sourceTags ?? [])
  const sourceRecipeCategories = Array.from(
    new Set((input.sourceRecipeCategories ?? []).map((c) => slugify(String(c))).filter(Boolean)),
  )
  const isActive = input.isActive === false ? 0 : 1
  const now = formatMountainTimestamp()

  const maxOrderRow = db
    .query<{ max_order: number | null }, []>('SELECT MAX(sort_order) AS max_order FROM checklist_templates')
    .get()
  const nextOrder = (maxOrderRow?.max_order ?? 0) + 10

  const templateId = db.transaction(() => {
    const res = db
      .query(
        `INSERT INTO checklist_templates
          (title, slug, description, category, shift_window, schedule_type, schedule_days_json,
           staff_can_start, source_mode, source_location_id, source_item_types_json,
           source_tags_json, source_recipe_categories_json,
           sort_order, is_active, created_by_user_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        title,
        slug,
        (input.description ?? '').trim(),
        category,
        shiftWindow,
        scheduleType,
        JSON.stringify(scheduleDays),
        staffCanStart,
        sourceMode,
        sourceLocationId,
        JSON.stringify(sourceItemTypes),
        JSON.stringify(sourceTags),
        JSON.stringify(sourceRecipeCategories),
        nextOrder,
        isActive,
        actorUserId && actorUserId > 0 ? actorUserId : null,
        now,
        now,
      )
    const id = Number(res.lastInsertRowid)
    if (Array.isArray(input.items)) {
      replaceTemplateItemsTx(id, input.items, db)
    }
    return id
  })()

  return getChecklistTemplateById(templateId, db)!
}

function replaceTemplateItemsTx(
  templateId: number,
  items: TemplateItemInput[],
  db: Database,
): void {
  db.query('DELETE FROM checklist_template_items WHERE template_id = ?').run(templateId)
  const stmt = db.query(
    `INSERT INTO checklist_template_items
      (template_id, title, notes, sort_order, link_type, link_target, link_meta_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
  let order = 10
  for (const item of items) {
    const title = item.title.trim()
    if (!title) {
      continue
    }
    stmt.run(
      templateId,
      title,
      (item.notes ?? '').trim(),
      order,
      item.linkType ?? null,
      item.linkTarget?.trim() || null,
      JSON.stringify(item.linkMeta ?? {}),
    )
    order += 10
  }
}

/**
 * Updates an existing checklist template and optionally replaces its manual step list.
 * Existing historical `checklist_runs` are untouched because they snapshot their own items.
 *
 * @param templateId - Target template ID
 * @param input - Updated fields
 * @param db - Optional SQLite database
 * @returns Updated ChecklistTemplate
 */
export function updateChecklistTemplate(
  templateId: number,
  input: Partial<SaveChecklistTemplateInput>,
  db: Database = getDatabase(),
): ChecklistTemplate {
  const existing = getChecklistTemplateById(templateId, db)
  if (!existing) {
    throw new TasksServiceError(404, 'Checklist template not found.')
  }

  const nextTitle = input.title !== undefined ? input.title.trim() : existing.title
  if (!nextTitle) {
    throw new TasksServiceError(400, 'Checklist title cannot be empty.')
  }
  const nextSlug =
    input.title !== undefined && nextTitle !== existing.title
      ? uniqueTemplateSlug(nextTitle, templateId, db)
      : existing.slug
  const nextDesc = input.description !== undefined ? input.description.trim() : existing.description
  const nextCat = input.category ?? existing.category
  const nextWindow = input.shiftWindow ?? existing.shift_window
  const nextSched = input.scheduleType ?? existing.schedule_type
  const nextDays =
    input.scheduleDays !== undefined ? normalizeWeekdays(input.scheduleDays) : existing.schedule_days
  const nextStaffStart =
    input.staffCanStart !== undefined ? (input.staffCanStart ? 1 : 0) : existing.staff_can_start ? 1 : 0
  const nextSource = input.sourceMode ?? existing.source_mode
  const nextLoc =
    input.sourceLocationId !== undefined ? input.sourceLocationId : existing.source_location_id
  const nextTypes =
    input.sourceItemTypes !== undefined ? input.sourceItemTypes : existing.source_item_types
  const nextTags =
    input.sourceTags !== undefined
      ? normalizeInventoryTags(input.sourceTags)
      : existing.source_tags
  const nextCats =
    input.sourceRecipeCategories !== undefined
      ? Array.from(
          new Set(input.sourceRecipeCategories.map((c) => slugify(String(c))).filter(Boolean)),
        )
      : existing.source_recipe_categories
  const nextActive =
    input.isActive !== undefined ? (input.isActive ? 1 : 0) : existing.is_active ? 1 : 0
  const now = formatMountainTimestamp()

  db.transaction(() => {
    db.query(
      `UPDATE checklist_templates
          SET title = ?, slug = ?, description = ?, category = ?, shift_window = ?,
              schedule_type = ?, schedule_days_json = ?, staff_can_start = ?,
              source_mode = ?, source_location_id = ?, source_item_types_json = ?,
              source_tags_json = ?, source_recipe_categories_json = ?,
              is_active = ?, updated_at = ?
        WHERE id = ?`,
    ).run(
      nextTitle,
      nextSlug,
      nextDesc,
      nextCat,
      nextWindow,
      nextSched,
      JSON.stringify(nextDays),
      nextStaffStart,
      nextSource,
      nextLoc,
      JSON.stringify(nextTypes),
      JSON.stringify(nextTags),
      JSON.stringify(nextCats),
      nextActive,
      now,
      templateId,
    )
    if (Array.isArray(input.items)) {
      replaceTemplateItemsTx(templateId, input.items, db)
    }
  })()

  return getChecklistTemplateById(templateId, db)!
}

/**
 * Deletes a checklist template. Past runs retain their snapshotted titles and steps.
 *
 * @param templateId - Target template ID
 * @param db - Optional SQLite database
 */
export function deleteChecklistTemplate(templateId: number, db: Database = getDatabase()): void {
  const res = db.query('DELETE FROM checklist_templates WHERE id = ?').run(templateId)
  if (res.changes === 0) {
    throw new TasksServiceError(404, 'Checklist template not found.')
  }
}

/**
 * Persists a new drag-and-drop display order for checklist templates.
 *
 * @param orderedIds - Template IDs in desired display order
 * @param db - Optional SQLite database
 */
export function reorderChecklistTemplates(
  orderedIds: number[],
  db: Database = getDatabase(),
): void {
  db.transaction(() => {
    const stmt = db.query('UPDATE checklist_templates SET sort_order = ? WHERE id = ?')
    orderedIds.forEach((id, idx) => {
      if (Number.isInteger(id) && id > 0) {
        stmt.run((idx + 1) * 10, id)
      }
    })
  })()
}

function spawnRunForTemplateTx(
  template: RawTemplateRow,
  businessDate: string,
  runSeq: number,
  startedByUserId: number | null,
  db: Database,
): number {
  const now = formatMountainTimestamp()
  const runRes = db
    .query(
      `INSERT INTO checklist_runs
        (template_id, business_date, run_seq, title_snapshot, category_snapshot,
         shift_window_snapshot, status, started_by_user_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
    )
    .run(
      template.id,
      businessDate,
      runSeq,
      template.title,
      template.category,
      template.shift_window,
      startedByUserId && startedByUserId > 0 ? startedByUserId : null,
      now,
    )
  const runId = Number(runRes.lastInsertRowid)

  const insertWork = db.query(
    `INSERT INTO work_items
      (run_id, template_item_id, kind, title, notes, sort_order, business_date, state,
       inventory_item_id, link_type, link_target, link_meta_json, created_by_user_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?)`,
  )

  if (template.source_mode === 'inventory_par') {
    const types = parseJsonArray<InventoryItemType>(template.source_item_types_json)
    const { items } = previewDynamicParItems(types, template.source_location_id, businessDate, db, {
      tags: parseJsonArray<string>(template.source_tags_json),
      recipeCategories: parseJsonArray<string>(template.source_recipe_categories_json),
    })
    let order = 10
    for (const item of items) {
      insertWork.run(
        runId,
        null,
        'par_check',
        item.name,
        '',
        order,
        businessDate,
        item.id,
        'inventory_item',
        String(item.id),
        JSON.stringify({ inventoryItemId: item.id }),
        startedByUserId && startedByUserId > 0 ? startedByUserId : null,
        now,
        now,
      )
      order += 10
    }
  } else {
    const steps = loadTemplateItems(template.id, db)
    let order = 10
    for (const step of steps) {
      const isPar = step.link_type === 'inventory_item' && Boolean(step.link_target)
      const invId = isPar ? Number.parseInt(step.link_target!, 10) || null : null
      insertWork.run(
        runId,
        step.id,
        isPar ? 'par_check' : 'step',
        step.title,
        step.notes,
        order,
        businessDate,
        invId,
        step.link_type,
        step.link_target,
        JSON.stringify(step.link_meta),
        startedByUserId && startedByUserId > 0 ? startedByUserId : null,
        now,
        now,
      )
      order += 10
    }
  }

  return runId
}

/**
 * Lazily and idempotently instantiates scheduled (`daily` and matching `weekly`) checklist
 * runs for the given kitchen business date (`YYYY-MM-DD`). Safe to call on every page load.
 *
 * @param businessDate - Kitchen business date `YYYY-MM-DD`
 * @param db - Optional SQLite database
 * @returns Number of newly created runs
 */
export function ensureRunsForBusinessDate(
  businessDate: string,
  db: Database = getDatabase(),
): number {
  const weekday = getBusinessWeekday(businessDate)
  const templates = db
    .query<RawTemplateRow, []>(
      `SELECT * FROM checklist_templates
        WHERE is_active = 1 AND schedule_type IN ('daily', 'weekly')
        ORDER BY sort_order ASC, id ASC`,
    )
    .all()

  const existingIds = new Set(
    db
      .query<{ template_id: number | null }, [string]>(
        'SELECT template_id FROM checklist_runs WHERE business_date = ? AND run_seq = 1',
      )
      .all(businessDate)
      .map((r) => r.template_id)
      .filter((id): id is number => id !== null),
  )

  let created = 0
  db.transaction(() => {
    for (const tpl of templates) {
      if (existingIds.has(tpl.id)) {
        continue
      }
      if (tpl.schedule_type === 'weekly') {
        const days = parseJsonArray<number>(tpl.schedule_days_json)
        if (!days.includes(weekday)) {
          continue
        }
      }
      spawnRunForTemplateTx(tpl, businessDate, 1, null, db)
      created++
    }
  })()

  return created
}

/**
 * Starts a new on-demand (or extra) run of a checklist template for the current business date.
 * Enforces `staff_can_start` when the caller does not hold `tasks:assign`.
 *
 * @param templateId - Target checklist template ID
 * @param actorUserId - Acting user ID
 * @param canAssign - True if the caller holds `tasks:assign` (Editor+)
 * @param db - Optional SQLite database
 * @returns Newly created `checklist_runs.id`
 */
export function startOnDemandChecklist(
  templateId: number,
  actorUserId: number | null,
  canAssign: boolean,
  db: Database = getDatabase(),
): number {
  const tpl = db
    .query<RawTemplateRow, [number]>('SELECT * FROM checklist_templates WHERE id = ?')
    .get(templateId)
  if (!tpl) {
    throw new TasksServiceError(404, 'Checklist template not found.')
  }
  if (!canAssign && !tpl.staff_can_start) {
    throw new TasksServiceError(403, 'Only leads or managers can start this checklist.')
  }

  const businessDate = getCurrentBusinessDate(db)
  return db.transaction(() => {
    const seqRow = db
      .query<{ max_seq: number | null }, [number, string]>(
        'SELECT MAX(run_seq) AS max_seq FROM checklist_runs WHERE template_id = ? AND business_date = ?',
      )
      .get(tpl.id, businessDate)
    const nextSeq = (seqRow?.max_seq ?? 0) + 1
    return spawnRunForTemplateTx(tpl, businessDate, nextSeq, actorUserId, db)
  })()
}

/**
 * Lists on-demand checklist templates available for the current user to start from Today.
 *
 * @param canAssign - True if caller holds `tasks:assign` (Editor+)
 * @param db - Optional SQLite database
 * @returns Ordered array of StartableChecklistOption
 */
export function listStartableTemplates(
  canAssign: boolean,
  db: Database = getDatabase(),
): StartableChecklistOption[] {
  const where = canAssign
    ? "WHERE is_active = 1 AND schedule_type = 'on_demand'"
    : "WHERE is_active = 1 AND schedule_type = 'on_demand' AND staff_can_start = 1"
  return db
    .query<
      {
        id: number
        title: string
        category: ChecklistCategory
        shift_window: ShiftWindow
        staff_can_start: number
      },
      []
    >(`SELECT id, title, category, shift_window, staff_can_start FROM checklist_templates ${where} ORDER BY sort_order ASC, title ASC`)
    .all()
    .map((r) => ({
      id: r.id,
      title: r.title,
      category: r.category,
      shift_window: r.shift_window,
      staff_can_start: Boolean(r.staff_can_start),
    }))
}

/**
 * Recalculates a `checklist_runs` row's `status` (`open` vs `completed`) and `completed_at`
 * after any of its `work_items` changes state.
 *
 * @param runId - Target `checklist_runs.id`
 * @param db - SQLite database
 */
export function syncRunCompletionStatus(runId: number, db: Database = getDatabase()): void {
  const stats = db
    .query<{ total: number; open_cnt: number }, [number]>(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN state = 'open' THEN 1 ELSE 0 END) AS open_cnt
         FROM work_items
        WHERE run_id = ?`,
    )
    .get(runId)

  if (!stats || stats.total === 0) {
    return
  }
  const isComplete = stats.open_cnt === 0
  if (isComplete) {
    db.query(
      `UPDATE checklist_runs
          SET status = 'completed',
              completed_at = COALESCE(completed_at, ?)
        WHERE id = ?`,
    ).run(formatMountainTimestamp(), runId)
  } else {
    db.query("UPDATE checklist_runs SET status = 'open', completed_at = NULL WHERE id = ?").run(
      runId,
    )
  }
}

/**
 * Builds the shift handoff summary for Opening staff from the previous business day's
 * Closing checklist runs (highlighting skipped steps with reasons and missed steps).
 *
 * @param businessDate - Current business date `YYYY-MM-DD`
 * @param db - Optional SQLite database
 * @returns ShiftHandoffSummary or `null` when nothing was skipped or missed
 */
export function getShiftHandoffSummary(
  businessDate: string,
  db: Database = getDatabase(),
): ShiftHandoffSummary | null {
  const prevDate = addBusinessDays(businessDate, -1)
  const rows = db
    .query<
      {
        run_title: string
        title: string
        state: string
        reason_label: string | null
        reason_note: string
      },
      [string]
    >(
      `SELECT r.title_snapshot AS run_title, w.title, w.state, wr.label AS reason_label, w.reason_note
         FROM checklist_runs r
         JOIN work_items w ON w.run_id = r.id
         LEFT JOIN work_reasons wr ON wr.code = w.reason_code
        WHERE r.business_date = ? AND r.shift_window_snapshot = 'closing'
        ORDER BY r.id ASC, w.sort_order ASC, w.id ASC`,
    )
    .all(prevDate)

  if (rows.length === 0) {
    return null
  }

  const skippedItems: ShiftHandoffSummary['skippedItems'] = []
  const missedItems: ShiftHandoffSummary['missedItems'] = []
  let doneSteps = 0

  for (const r of rows) {
    if (r.state === 'skipped') {
      skippedItems.push({
        title: r.title,
        runTitle: r.run_title,
        reasonLabel: r.reason_label,
        reasonNote: r.reason_note,
      })
    } else if (r.state === 'open') {
      missedItems.push({ title: r.title, runTitle: r.run_title })
    } else {
      doneSteps++
    }
  }

  if (skippedItems.length === 0 && missedItems.length === 0) {
    return null
  }

  return {
    previousBusinessDate: prevDate,
    previousDateLabel: formatBusinessDateLabel(prevDate),
    totalSteps: rows.length,
    doneSteps,
    skippedItems,
    missedItems,
  }
}

/**
 * Aggregates the most frequent skip and par-override reasons over the last `days` business days
 * so managers can spot recurring bottlenecks (e.g. broken equipment or supplier shortages).
 *
 * @param days - Number of business days to look back (defaults to `7`)
 * @param db - Optional SQLite database
 * @returns Top OverrideInsight entries ordered by count descending
 */
export function getOverrideInsights(
  days = 7,
  db: Database = getDatabase(),
): OverrideInsight[] {
  const today = getCurrentBusinessDate(db)
  const cutoff = addBusinessDays(today, -(Math.max(1, days) - 1))
  return db
    .query<OverrideInsight, [string]>(
      `SELECT w.title, w.reason_code AS reasonCode,
              COALESCE(wr.label, w.reason_code) AS reasonLabel,
              COUNT(*) AS count
         FROM work_items w
         LEFT JOIN work_reasons wr ON wr.code = w.reason_code
        WHERE w.business_date >= ?
          AND w.reason_code IS NOT NULL
          AND w.state IN ('skipped', 'good', 'dismissed')
        GROUP BY w.title, w.reason_code
        ORDER BY count DESC, lower(w.title) ASC
        LIMIT 12`,
    )
    .all(cutoff)
}
