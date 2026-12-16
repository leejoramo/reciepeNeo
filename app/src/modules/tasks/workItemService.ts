/**
 * @file Unified `work_items` state engine for Tasks, Prep Queue, Checklist Steps, and Par Checks.
 *
 * Handles idempotent set-state mutations with optimistic version checks (`409` on cross-user
 * conflicts), Assist-First Par Checks (spot counts + duplicate-safe Prep spawning), production
 * stock logging on prep completion, carryover Keep/Drop, claiming/assigning, and Today/History queries.
 */

import type { Database } from 'bun:sqlite'
import { buildUserAvatarUrl } from '@/auth/avatarService'
import { listSectionItems } from '@/content/bundleStorage'
import { listSections } from '@/content/sectionRegistry'
import { getDatabase } from '@/database/sqlite'
import { getSystemSetting } from '@/database/systemSettings'
import type { AuthUser } from '@/guards/auth'
import {
  getParLevel,
  listLocations,
  logProduction,
  logSpotCount,
} from '@/modules/inventory/inventoryService'
import type { BaseStockUnit, InventoryItemType, InventoryUnitConversion } from '@/modules/inventory/types'
import { formatStockQuantity } from '@/modules/inventory/units'
import { getStoredRecipe, listRecipeSummaries } from '@/modules/recipes/storage'
import {
  addBusinessDays,
  formatBusinessDateLabel,
  getCurrentBusinessDate,
} from '@/utils/businessDay'
import { formatMountainTimestamp, formatRelativeMountainTime } from '@/utils/timeZone'
import {
  ensureRunsForBusinessDate,
  getOverrideInsights,
  getShiftHandoffSummary,
  listStartableTemplates,
  listWorkReasons,
  syncRunCompletionStatus,
} from './checklistService'
import {
  computePrepSuggestion,
  formatInFriendlyUnit,
  resolveFriendlyCountUnit,
} from './parMath'
import {
  type ChecklistCategory,
  type ChecklistRun,
  type HistoryDaySummary,
  type OverrideInsight,
  type ParCheckContext,
  type ShiftWindow,
  type TaskLinkOptions,
  TasksServiceError,
  type TaskUserSummary,
  type TodayTasksPayload,
  type WorkItem,
  type WorkItemKind,
  type WorkItemState,
  type WorkLinkMeta,
  type WorkLinkType,
  type WorkPriority,
} from './types'

interface RawWorkItemRow {
  id: number
  run_id: number | null
  template_item_id: number | null
  kind: WorkItemKind
  title: string
  notes: string
  sort_order: number
  business_date: string
  due_date: string | null
  priority: WorkPriority
  state: WorkItemState
  reason_code: string | null
  reason_note: string
  inventory_item_id: number | null
  spot_count_base_qty: number | null
  batches: number | null
  produced_base_qty: number | null
  link_type: WorkLinkType | null
  link_target: string | null
  link_meta_json: string
  spawned_item_id: number | null
  assignee_user_id: number | null
  assignee_group_id: number | null
  claimed_by_user_id: number | null
  version: number
  created_by_user_id: number | null
  done_by_user_id: number | null
  done_at: string | null
  created_at: string
  updated_at: string
}

interface RawRunRow {
  id: number
  template_id: number | null
  business_date: string
  run_seq: number
  title_snapshot: string
  category_snapshot: ChecklistCategory
  shift_window_snapshot: ShiftWindow
  status: 'open' | 'completed'
  started_by_user_id: number | null
  completed_at: string | null
  created_at: string
}

const SHIFT_ORDER: Record<ShiftWindow, number> = {
  opening: 0,
  mid_shift: 1,
  closing: 2,
  anytime: 3,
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

function hydrateWorkItems(
  rows: RawWorkItemRow[],
  todayBusinessDate: string,
  db: Database,
): WorkItem[] {
  if (rows.length === 0) {
    return []
  }

  // Batch-load referenced users
  const userIds = new Set<number>()
  const groupIds = new Set<number>()
  const invIds = new Set<number>()
  for (const r of rows) {
    if (r.assignee_user_id) {
      userIds.add(r.assignee_user_id)
    }
    if (r.claimed_by_user_id) {
      userIds.add(r.claimed_by_user_id)
    }
    if (r.done_by_user_id) {
      userIds.add(r.done_by_user_id)
    }
    if (r.assignee_group_id) {
      groupIds.add(r.assignee_group_id)
    }
    if (r.inventory_item_id) {
      invIds.add(r.inventory_item_id)
    }
  }

  const userMap = new Map<number, TaskUserSummary>()
  if (userIds.size > 0) {
    const ids = Array.from(userIds)
    const uRows = db
      .query<
        { id: number; username: string; display_name: string; avatar_version: number | null },
        number[]
      >(
        `SELECT id, username, display_name, avatar_version
           FROM users
          WHERE id IN (${ids.map(() => '?').join(', ')})`,
      )
      .all(...ids)
    for (const u of uRows) {
      userMap.set(u.id, {
        id: u.id,
        username: u.username,
        displayName: u.display_name || u.username,
        avatarUrl: buildUserAvatarUrl(u.id, u.avatar_version ?? undefined),
      })
    }
  }

  const groupMap = new Map<number, string>()
  if (groupIds.size > 0) {
    const ids = Array.from(groupIds)
    const gRows = db
      .query<{ id: number; name: string }, number[]>(
        `SELECT id, name FROM groups WHERE id IN (${ids.map(() => '?').join(', ')})`,
      )
      .all(...ids)
    for (const g of gRows) {
      groupMap.set(g.id, g.name)
    }
  }

  const reasonMap = new Map<string, string>()
  const reasonRows = db
    .query<{ code: string; label: string }, []>('SELECT code, label FROM work_reasons')
    .all()
  for (const rr of reasonRows) {
    reasonMap.set(rr.code, rr.label)
  }

  // Batch-load inventory items & conversions for par_check / prep items
  const invMap = new Map<
    number,
    {
      id: number
      slug: string
      name: string
      item_type: InventoryItemType
      base_unit: BaseStockUnit
      default_count_unit: string | null
      current_qty: number
      location_path: string | null
      source_recipe_id: string | null
      batch_yield_base_qty: number | null
      batch_label: string
    }
  >()
  const convMap = new Map<number, InventoryUnitConversion[]>()
  const earlierChecksByInv = new Map<
    number,
    { id: number; doneAt: string; actorName: string; state: WorkItemState }
  >()
  if (invIds.size > 0) {
    const ids = Array.from(invIds)
    const iRows = db
      .query<
        {
          id: number
          slug: string
          name: string
          item_type: InventoryItemType
          base_unit: BaseStockUnit
          default_count_unit: string | null
          current_qty: number
          location_path: string | null
          source_recipe_id: string | null
          batch_yield_base_qty: number | null
          batch_label: string
        },
        number[]
      >(
        `SELECT i.id, i.slug, i.name, i.item_type, i.base_unit, i.default_count_unit, i.current_qty,
                loc.full_path AS location_path, i.source_recipe_id, i.batch_yield_base_qty, i.batch_label
           FROM inventory_items i
           LEFT JOIN inventory_locations loc ON loc.id = i.location_id
          WHERE i.id IN (${ids.map(() => '?').join(', ')})`,
      )
      .all(...ids)
    for (const i of iRows) {
      invMap.set(i.id, i)
    }
    const cRows = db
      .query<InventoryUnitConversion, number[]>(
        `SELECT * FROM inventory_unit_conversions WHERE item_id IN (${ids.map(() => '?').join(', ')})`,
      )
      .all(...ids)
    for (const c of cRows) {
      const list = convMap.get(c.item_id) ?? []
      list.push(c)
      convMap.set(c.item_id, list)
    }

    // Cross-checklist overlap awareness: find the latest completed par_check for each item today
    const prevChecks = db
      .query<
        {
          id: number
          inventory_item_id: number
          state: WorkItemState
          done_at: string | null
          username: string | null
          display_name: string | null
        },
        (string | number)[]
      >(
        `SELECT w.id, w.inventory_item_id, w.state, w.done_at, u.username, u.display_name
           FROM work_items w
           LEFT JOIN users u ON u.id = w.done_by_user_id
          WHERE w.kind = 'par_check'
            AND w.business_date = ?
            AND w.state IN ('good', 'prep_added', 'done')
            AND w.inventory_item_id IN (${ids.map(() => '?').join(', ')})
          ORDER BY w.done_at DESC, w.id DESC`,
      )
      .all(todayBusinessDate, ...ids)
    for (const pc of prevChecks) {
      if (!earlierChecksByInv.has(pc.inventory_item_id)) {
        earlierChecksByInv.set(pc.inventory_item_id, {
          id: pc.id,
          doneAt: pc.done_at || '',
          actorName: pc.username ? `@${pc.username}` : pc.display_name || 'staff',
          state: pc.state,
        })
      }
    }
  }

  const recipeScalesCache = new Map<string, number[]>()
  const getRecipeScales = (recipeId: string | null): number[] => {
    if (!recipeId) {
      return []
    }
    let cached = recipeScalesCache.get(recipeId)
    if (!cached) {
      const stored = getStoredRecipe(recipeId)
      cached = stored?.recipe.defaultScales ?? []
      recipeScalesCache.set(recipeId, cached)
    }
    return cached
  }

  return rows.map((r) => {
    const linkMeta = parseLinkMeta(r.link_meta_json)
    let parContext: ParCheckContext | null = null
    if (r.inventory_item_id && invMap.has(r.inventory_item_id)) {
      const inv = invMap.get(r.inventory_item_id)!
      const convs = convMap.get(inv.id) ?? []
      const friendlyUnit = resolveFriendlyCountUnit(inv.base_unit, inv.default_count_unit, convs)
      const parQty = getParLevel(inv.id, r.business_date || todayBusinessDate, db)
      const currentInFriendly =
        friendlyUnit && friendlyUnit.toBaseFactor > 0
          ? Math.round((inv.current_qty / friendlyUnit.toBaseFactor) * 100) / 100
          : null
      const parInFriendly =
        parQty !== null && friendlyUnit && friendlyUnit.toBaseFactor > 0
          ? Math.round((parQty / friendlyUnit.toBaseFactor) * 100) / 100
          : null
      const suggestion = computePrepSuggestion(
        inv.current_qty,
        parQty,
        inv.batch_yield_base_qty,
        inv.base_unit,
        friendlyUnit,
      )
      const recipeDefaultScales = getRecipeScales(inv.source_recipe_id)
      const primaryDefaultScale =
        recipeDefaultScales.length > 0 && recipeDefaultScales[0]! > 0
          ? recipeDefaultScales[0]!
          : 1
      const batches = r.batches && r.batches > 0 ? r.batches : primaryDefaultScale
      const defaultProducedBase =
        inv.batch_yield_base_qty && inv.batch_yield_base_qty > 0
          ? Math.round(inv.batch_yield_base_qty * batches * 1000) / 1000
          : null
      const defaultProducedInFriendlyUnit =
        defaultProducedBase !== null && friendlyUnit && friendlyUnit.toBaseFactor > 0
          ? Math.round((defaultProducedBase / friendlyUnit.toBaseFactor) * 100) / 100
          : defaultProducedBase

      const earlier = r.state === 'open' ? earlierChecksByInv.get(inv.id) : undefined
      const checkedEarlierToday =
        earlier && earlier.id !== r.id
          ? {
              doneAtDisplay: earlier.doneAt ? formatRelativeMountainTime(earlier.doneAt) : 'earlier',
              actorName: earlier.actorName,
              outcomeLabel:
                earlier.state === 'prep_added'
                  ? inv.item_type === 'prepared'
                    ? 'In Prep'
                    : 'In Restock'
                  : 'Good',
            }
          : null

      parContext = {
        inventoryItemId: inv.id,
        itemSlug: inv.slug,
        itemName: inv.name,
        itemType: inv.item_type,
        baseUnit: inv.base_unit,
        currentQty: inv.current_qty,
        formattedQty: formatInFriendlyUnit(inv.current_qty, inv.base_unit, friendlyUnit),
        parQty,
        formattedPar:
          parQty !== null ? formatInFriendlyUnit(parQty, inv.base_unit, friendlyUnit) : null,
        isBelowPar: parQty !== null && inv.current_qty < parQty,
        friendlyUnit,
        currentInFriendlyUnit: currentInFriendly,
        parInFriendlyUnit: parInFriendly,
        sourceRecipeId: inv.source_recipe_id,
        recipeDefaultScales,
        locationPath: inv.location_path,
        checkedEarlierToday,
        batchYieldBaseQty: inv.batch_yield_base_qty,
        batchLabel: inv.batch_label || '',
        suggestedBatches: primaryDefaultScale,
        shortfallDisplay: suggestion.shortfallDisplay,
        defaultProducedInFriendlyUnit,
      }
    }

    const isCarryoverPrep =
      r.run_id === null &&
      r.kind === 'prep' &&
      r.state === 'open' &&
      r.business_date < todayBusinessDate

    const isOverdue =
      r.run_id === null &&
      r.kind !== 'prep' &&
      r.state === 'open' &&
      Boolean(r.due_date) &&
      r.due_date! < todayBusinessDate

    return {
      id: r.id,
      run_id: r.run_id,
      template_item_id: r.template_item_id,
      kind: r.kind,
      title: r.title,
      notes: r.notes,
      sort_order: r.sort_order,
      business_date: r.business_date,
      due_date: r.due_date,
      priority: r.priority,
      state: r.state,
      reason_code: r.reason_code,
      reason_label: r.reason_code ? (reasonMap.get(r.reason_code) ?? r.reason_code) : null,
      reason_note: r.reason_note,
      inventory_item_id: r.inventory_item_id,
      spot_count_base_qty: r.spot_count_base_qty,
      batches: r.batches,
      produced_base_qty: r.produced_base_qty,
      link_type: r.link_type,
      link_target: r.link_target,
      link_meta: linkMeta,
      spawned_item_id: r.spawned_item_id,
      assignee_user_id: r.assignee_user_id,
      assignee_group_id: r.assignee_group_id,
      assignee_group_name: r.assignee_group_id ? (groupMap.get(r.assignee_group_id) ?? null) : null,
      claimed_by_user_id: r.claimed_by_user_id,
      version: r.version,
      created_by_user_id: r.created_by_user_id,
      done_by_user_id: r.done_by_user_id,
      done_at: r.done_at,
      done_at_display: r.done_at ? formatRelativeMountainTime(r.done_at) : '',
      created_at: r.created_at,
      updated_at: r.updated_at,
      isOverdue,
      isCarryoverPrep,
      isAdhocStep: r.run_id !== null && r.template_item_id === null && r.kind === 'step',
      assigneeUser: r.assignee_user_id ? (userMap.get(r.assignee_user_id) ?? null) : null,
      claimedByUser: r.claimed_by_user_id ? (userMap.get(r.claimed_by_user_id) ?? null) : null,
      doneByUser: r.done_by_user_id ? (userMap.get(r.done_by_user_id) ?? null) : null,
      parContext,
    }
  })
}

/**
 * Loads a single hydrated WorkItem by ID.
 *
 * @param id - `work_items.id`
 * @param db - Optional SQLite database
 * @returns Hydrated WorkItem or null if not found
 */
export function getWorkItemById(id: number, db: Database = getDatabase()): WorkItem | null {
  const row = db.query<RawWorkItemRow, [number]>('SELECT * FROM work_items WHERE id = ?').get(id)
  if (!row) {
    return null
  }
  return hydrateWorkItems([row], getCurrentBusinessDate(db), db)[0] ?? null
}

/** Input payload for creating a standalone task, prep item, or today-only checklist step. */
export interface CreateWorkItemInput {
  title: string
  notes?: string
  kind?: WorkItemKind
  runId?: number | null
  dueDate?: string | null
  priority?: WorkPriority
  inventoryItemId?: number | null
  batches?: number | null
  linkType?: WorkLinkType | null
  linkTarget?: string | null
  linkMeta?: WorkLinkMeta
  assigneeUserId?: number | null
  assigneeGroupId?: number | null
}

/**
 * Creates a standalone task/prep item or a today-only checklist step (`runId` set).
 * Assigning to a user or group requires `canAssign` (`tasks:assign`).
 *
 * @param input - Work item creation fields
 * @param actorUserId - Acting user ID
 * @param canAssign - True if caller holds `tasks:assign` (Editor+)
 * @param db - Optional SQLite database
 * @returns Newly created hydrated WorkItem
 */
export function createWorkItem(
  input: CreateWorkItemInput,
  actorUserId: number | null,
  canAssign: boolean,
  db: Database = getDatabase(),
): WorkItem {
  const title = input.title.trim()
  if (!title) {
    throw new TasksServiceError(400, 'Title is required.')
  }
  const hasAssignee = Boolean(input.assigneeUserId) || Boolean(input.assigneeGroupId)
  if (hasAssignee && !canAssign) {
    throw new TasksServiceError(403, 'Assigning tasks to others requires Editor or higher permission.')
  }

  const today = getCurrentBusinessDate(db)
  let businessDate = today
  let sortOrder = 0
  let kind: WorkItemKind = input.kind ?? 'task'

  if (input.runId) {
    const run = db
      .query<{ id: number; business_date: string }, [number]>(
        'SELECT id, business_date FROM checklist_runs WHERE id = ?',
      )
      .get(input.runId)
    if (!run) {
      throw new TasksServiceError(404, 'Checklist run not found.')
    }
    businessDate = run.business_date
    const maxRow = db
      .query<{ max_order: number | null }, [number]>(
        'SELECT MAX(sort_order) AS max_order FROM work_items WHERE run_id = ?',
      )
      .get(run.id)
    sortOrder = (maxRow?.max_order ?? 0) + 10
    kind = input.kind === 'par_check' ? 'par_check' : 'step'
  }

  const now = formatMountainTimestamp()
  const createdId = db.transaction(() => {
    const res = db
      .query(
        `INSERT INTO work_items
          (run_id, template_item_id, kind, title, notes, sort_order, business_date, due_date,
           priority, state, inventory_item_id, batches, link_type, link_target, link_meta_json,
           assignee_user_id, assignee_group_id, created_by_user_id, created_at, updated_at)
         VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.runId ?? null,
        kind,
        title,
        (input.notes ?? '').trim(),
        sortOrder,
        businessDate,
        input.dueDate?.trim() || null,
        input.priority === 'urgent' ? 'urgent' : 'normal',
        input.inventoryItemId ?? null,
        input.batches && input.batches > 0 ? input.batches : null,
        input.linkType ?? null,
        input.linkTarget?.trim() || null,
        JSON.stringify(input.linkMeta ?? {}),
        input.assigneeUserId ?? null,
        input.assigneeGroupId ?? null,
        actorUserId && actorUserId > 0 ? actorUserId : null,
        now,
        now,
      )
    const id = Number(res.lastInsertRowid)
    if (input.runId) {
      syncRunCompletionStatus(input.runId, db)
    }
    return id
  })()

  return getWorkItemById(createdId, db)!
}

/** Input payload for updating metadata/assignment on an existing work item. */
export interface UpdateWorkItemInput {
  title?: string
  notes?: string
  dueDate?: string | null
  priority?: WorkPriority
  batches?: number | null
  assigneeUserId?: number | null
  assigneeGroupId?: number | null
}

/**
 * Updates metadata or assignment on a work item. Assigning/reassigning requires `canAssign`.
 *
 * @param id - Target `work_items.id`
 * @param input - Fields to update
 * @param actorUserId - Acting user ID
 * @param canAssign - True if caller holds `tasks:assign`
 * @param db - Optional SQLite database
 * @returns Updated WorkItem
 */
export function updateWorkItem(
  id: number,
  input: UpdateWorkItemInput,
  actorUserId: number | null,
  canAssign: boolean,
  db: Database = getDatabase(),
): WorkItem {
  const existing = db.query<RawWorkItemRow, [number]>('SELECT * FROM work_items WHERE id = ?').get(id)
  if (!existing) {
    throw new TasksServiceError(404, 'Work item not found.')
  }
  const changingAssignee =
    input.assigneeUserId !== undefined || input.assigneeGroupId !== undefined
  const isCreator = Boolean(actorUserId) && existing.created_by_user_id === actorUserId
  if ((changingAssignee || !isCreator) && !canAssign) {
    throw new TasksServiceError(403, 'You do not have permission to edit or assign this task.')
  }

  const nextTitle = input.title !== undefined ? input.title.trim() : existing.title
  if (!nextTitle) {
    throw new TasksServiceError(400, 'Title cannot be empty.')
  }
  const nextNotes = input.notes !== undefined ? input.notes.trim() : existing.notes
  const nextDue = input.dueDate !== undefined ? input.dueDate?.trim() || null : existing.due_date
  const nextPriority = input.priority ?? existing.priority
  const nextBatches =
    input.batches !== undefined
      ? input.batches && input.batches > 0
        ? input.batches
        : null
      : existing.batches
  const nextAssigneeUser =
    input.assigneeUserId !== undefined ? input.assigneeUserId : existing.assignee_user_id
  const nextAssigneeGroup =
    input.assigneeGroupId !== undefined ? input.assigneeGroupId : existing.assignee_group_id

  db.query(
    `UPDATE work_items
        SET title = ?, notes = ?, due_date = ?, priority = ?, batches = ?,
            assignee_user_id = ?, assignee_group_id = ?, version = version + 1, updated_at = ?
      WHERE id = ?`,
  ).run(
    nextTitle,
    nextNotes,
    nextDue,
    nextPriority,
    nextBatches,
    nextAssigneeUser,
    nextAssigneeGroup,
    formatMountainTimestamp(),
    id,
  )

  return getWorkItemById(id, db)!
}

/** Input payload for `setWorkItemState()`. */
export interface SetWorkItemStateInput {
  state: WorkItemState
  version?: number
  reasonCode?: string | null
  reasonNote?: string
  /** Optional shelf count in friendly unit (when `spotCountInFriendlyUnit` is true) or base unit. */
  spotCount?: number | null
  spotCountInFriendlyUnit?: boolean
  /** Planned batch count when `state === 'prep_added'`. */
  batches?: number | null
  /** When an open prep item already exists for the inventory item, add this many batches to it. */
  mergeAddBatches?: number | null
  /** Optional produced quantity to log on prep completion (in friendly unit if `producedInFriendlyUnit`). */
  producedQty?: number | null
  producedInFriendlyUnit?: boolean
}

/** Result returned by `setWorkItemState()`. */
export interface SetWorkItemStateResult {
  item: WorkItem
  spawnedItem: WorkItem | null
  duplicatePrep: WorkItem | null
  mergedPrep: WorkItem | null
  producedTxId: number | null
}

/**
 * Unified set-state transition for any work item (step, par_check, task, or prep).
 * Enforces idempotency on repeat requests, `409` on cross-user version conflicts, and runs
 * transactional side effects (spot counts, duplicate-safe Prep spawning, production stock logging,
 * and Undo cleanup).
 *
 * @param id - Target `work_items.id`
 * @param input - Desired state, version, and optional par/prep/production metadata
 * @param actorUserId - Acting user ID
 * @param db - Optional SQLite database
 * @returns SetWorkItemStateResult with updated item and any spawned/merged prep item
 */
export function setWorkItemState(
  id: number,
  input: SetWorkItemStateInput,
  actorUserId: number | null,
  db: Database = getDatabase(),
): SetWorkItemStateResult {
  const existing = db.query<RawWorkItemRow, [number]>('SELECT * FROM work_items WHERE id = ?').get(id)
  if (!existing) {
    throw new TasksServiceError(404, 'Work item not found.')
  }

  const today = getCurrentBusinessDate(db)

  // Version check: allow idempotent repeat of the exact same state, but return 409 if another
  // user changed the item since the caller last loaded it.
  if (input.version !== undefined && input.version !== existing.version) {
    const fresh = getWorkItemById(id, db)!
    const sameStateNoSideEffects =
      existing.state === input.state &&
      input.spotCount === undefined &&
      input.producedQty === undefined &&
      !input.mergeAddBatches
    if (sameStateNoSideEffects) {
      return {
        item: fresh,
        spawnedItem: null,
        duplicatePrep: null,
        mergedPrep: null,
        producedTxId: null,
      }
    }
    const who = fresh.doneByUser ? `@${fresh.doneByUser.username}` : 'another team member'
    throw new TasksServiceError(409, `Already updated by ${who}.`, { item: fresh })
  }

  // Idempotent no-op if already in the desired state with no extra payload
  if (
    existing.state === input.state &&
    input.spotCount === undefined &&
    input.producedQty === undefined &&
    input.reasonCode === undefined &&
    !input.mergeAddBatches
  ) {
    return {
      item: getWorkItemById(id, db)!,
      spawnedItem: null,
      duplicatePrep: null,
      mergedPrep: null,
      producedTxId: null,
    }
  }

  const hydratedBefore = hydrateWorkItems([existing], today, db)[0]!
  const now = formatMountainTimestamp()
  const actorId = actorUserId && actorUserId > 0 ? actorUserId : null

  return db.transaction(() => {
    let spotCountBase: number | null = existing.spot_count_base_qty
    let spawnedItemId: number | null = existing.spawned_item_id
    let spawnedItem: WorkItem | null = null
    let duplicatePrep: WorkItem | null = null
    let mergedPrep: WorkItem | null = null
    let producedBaseQty: number | null = existing.produced_base_qty
    let producedTxId: number | null = null

    // 1. Optional spot count on Par Check items
    if (
      existing.inventory_item_id &&
      input.spotCount !== undefined &&
      input.spotCount !== null &&
      Number.isFinite(input.spotCount) &&
      input.spotCount >= 0
    ) {
      const friendly = hydratedBefore.parContext?.friendlyUnit ?? null
      const factor =
        input.spotCountInFriendlyUnit !== false && friendly ? friendly.toBaseFactor : 1
      spotCountBase = Math.round(input.spotCount * factor * 1000) / 1000
      const display =
        input.spotCountInFriendlyUnit !== false && friendly
          ? `= ${input.spotCount} ${friendly.unitName}`
          : undefined
      logSpotCount(
        existing.inventory_item_id,
        spotCountBase,
        {
          inputDisplay: display,
          workItemId: existing.id,
          actorUserId: actorId,
          note: 'Par check count',
        },
        db,
      )
    }

    // 2. Spawning or merging a Prep (prepared) or Restock (purchased) item when marking `prep_added`
    if (input.state === 'prep_added' && existing.inventory_item_id) {
      const pc = hydratedBefore.parContext
      const isPrepared = pc?.itemType === 'prepared'
      const targetKind: WorkItemKind = isPrepared ? 'prep' : 'task'
      const openExisting = db
        .query<RawWorkItemRow, [WorkItemKind, number]>(
          `SELECT * FROM work_items
            WHERE run_id IS NULL AND kind = ? AND state = 'open' AND inventory_item_id = ?
            ORDER BY id DESC LIMIT 1`,
        )
        .get(targetKind, existing.inventory_item_id)

      const requestedBatches = isPrepared
        ? input.batches && input.batches > 0
          ? input.batches
          : (pc?.suggestedBatches ?? 1)
        : null

      if (openExisting) {
        if (isPrepared && input.mergeAddBatches && input.mergeAddBatches > 0) {
          const nextBatches =
            Math.round(((openExisting.batches ?? 1) + input.mergeAddBatches) * 100) / 100
          db.query(
            'UPDATE work_items SET batches = ?, version = version + 1, updated_at = ? WHERE id = ?',
          ).run(nextBatches, now, openExisting.id)
          spawnedItemId = openExisting.id
          mergedPrep = getWorkItemById(openExisting.id, db)
        } else {
          // Return duplicate info without creating a second task; still mark this par check done
          spawnedItemId = openExisting.id
          duplicatePrep = getWorkItemById(openExisting.id, db)
        }
      } else {
        const hasRecipe = isPrepared && Boolean(pc?.sourceRecipeId)
        const linkType: WorkLinkType = hasRecipe ? 'recipe' : 'inventory_item'
        const linkTarget = hasRecipe
          ? `/recipes/${pc!.sourceRecipeId}`
          : pc?.itemSlug
            ? `/inventory/${pc.itemSlug}`
            : String(existing.inventory_item_id)
        const prepMeta: WorkLinkMeta = {
          inventoryItemId: existing.inventory_item_id,
          ...(requestedBatches ? { batches: requestedBatches, scale: requestedBatches } : {}),
          ...(pc?.shortfallDisplay ? { shortfallDisplay: pc.shortfallDisplay } : {}),
          ...(pc?.batchLabel ? { batchLabel: pc.batchLabel } : {}),
          label: isPrepared ? pc?.itemName || existing.title : `View ${pc?.itemName || existing.title}`,
        }
        const taskTitle = isPrepared
          ? `Make ${pc?.itemName ?? existing.title}`
          : `Restock ${pc?.itemName ?? existing.title}`
        const prepRes = db
          .query(
            `INSERT INTO work_items
              (run_id, template_item_id, kind, title, notes, sort_order, business_date,
               priority, state, inventory_item_id, batches, link_type, link_target, link_meta_json,
               created_by_user_id, created_at, updated_at)
             VALUES (NULL, NULL, ?, ?, '', 0, ?, 'normal', 'open', ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            targetKind,
            taskTitle,
            today,
            existing.inventory_item_id,
            requestedBatches,
            linkType,
            linkTarget,
            JSON.stringify(prepMeta),
            actorId,
            now,
            now,
          )
        spawnedItemId = Number(prepRes.lastInsertRowid)
        spawnedItem = getWorkItemById(spawnedItemId, db)
      }
    }

    // 3. Undo reversal when reopening a `prep_added` par check: remove the spawned prep if still untouched
    if (input.state === 'open' && existing.state === 'prep_added' && existing.spawned_item_id) {
      const spawned = db
        .query<{ id: number; state: string; version: number }, [number]>(
          'SELECT id, state, version FROM work_items WHERE id = ?',
        )
        .get(existing.spawned_item_id)
      if (spawned && spawned.state === 'open' && spawned.version === 1) {
        db.query('DELETE FROM work_items WHERE id = ?').run(spawned.id)
      }
      spawnedItemId = null
    }

    // 4. Optional production stock logging when completing a `prep` work item
    if (
      input.state === 'done' &&
      existing.inventory_item_id &&
      input.producedQty !== undefined &&
      input.producedQty !== null &&
      Number.isFinite(input.producedQty) &&
      input.producedQty > 0
    ) {
      const friendly = hydratedBefore.parContext?.friendlyUnit ?? null
      const factor =
        input.producedInFriendlyUnit !== false && friendly ? friendly.toBaseFactor : 1
      const addBase = Math.round(input.producedQty * factor * 1000) / 1000
      const display =
        input.producedInFriendlyUnit !== false && friendly
          ? `+${input.producedQty} ${friendly.unitName}`
          : undefined
      const prod = logProduction(
        existing.inventory_item_id,
        addBase,
        {
          inputDisplay: display,
          refType: 'work_item',
          refId: String(existing.id),
          actorUserId: actorId,
          note: `Produced (${existing.title})`,
        },
        db,
      )
      producedBaseQty = addBase
      producedTxId = prod.transaction.id
    }

    // 5. Validate reason code if provided
    let nextReasonCode: string | null = null
    let nextReasonNote = ''
    if (input.state !== 'open') {
      if (input.reasonCode && input.reasonCode.trim()) {
        const existsReason = db
          .query<{ code: string }, [string]>('SELECT code FROM work_reasons WHERE code = ?')
          .get(input.reasonCode.trim())
        nextReasonCode = existsReason ? existsReason.code : null
      }
      nextReasonNote = (input.reasonNote ?? '').trim()
    }

    const doneBy = input.state === 'open' ? null : actorId
    const doneAt = input.state === 'open' ? null : now

    db.query(
      `UPDATE work_items
          SET state = ?, reason_code = ?, reason_note = ?, spot_count_base_qty = ?,
              spawned_item_id = ?, produced_base_qty = ?, done_by_user_id = ?, done_at = ?,
              version = version + 1, updated_at = ?
        WHERE id = ?`,
    ).run(
      input.state,
      nextReasonCode,
      nextReasonNote,
      spotCountBase,
      spawnedItemId,
      producedBaseQty,
      doneBy,
      doneAt,
      now,
      existing.id,
    )

    if (existing.run_id !== null) {
      syncRunCompletionStatus(existing.run_id, db)
    }

    return {
      item: getWorkItemById(existing.id, db)!,
      spawnedItem,
      duplicatePrep,
      mergedPrep,
      producedTxId,
    }
  })()
}

/**
 * Claims or releases a work item (works for both standalone tasks and checklist steps).
 *
 * @param id - Target `work_items.id`
 * @param claimed - True to claim for `actorUserId`, false to release
 * @param actorUserId - Acting user ID
 * @param canAssign - True if caller holds `tasks:assign` (may release someone else's claim)
 * @param db - Optional SQLite database
 * @returns Updated WorkItem
 */
export function setWorkItemClaim(
  id: number,
  claimed: boolean,
  actorUserId: number | null,
  canAssign: boolean,
  db: Database = getDatabase(),
): WorkItem {
  const existing = db.query<RawWorkItemRow, [number]>('SELECT * FROM work_items WHERE id = ?').get(id)
  if (!existing) {
    throw new TasksServiceError(404, 'Work item not found.')
  }
  const actorId = actorUserId && actorUserId > 0 ? actorUserId : null
  if (claimed) {
    db.query(
      'UPDATE work_items SET claimed_by_user_id = ?, version = version + 1, updated_at = ? WHERE id = ?',
    ).run(actorId, formatMountainTimestamp(), id)
  } else {
    if (existing.claimed_by_user_id && existing.claimed_by_user_id !== actorId && !canAssign) {
      throw new TasksServiceError(403, 'Only the person who claimed this task or a lead can release it.')
    }
    db.query(
      'UPDATE work_items SET claimed_by_user_id = NULL, version = version + 1, updated_at = ? WHERE id = ?',
    ).run(formatMountainTimestamp(), id)
  }
  return getWorkItemById(id, db)!
}

/**
 * Resolves a carried-over prep item from a previous business day:
 * - `'keep'` moves its `business_date` to today so it joins today's Prep Queue.
 * - `'drop'` marks it `'dismissed'` with `reason_code = 'not_needed'`.
 *
 * @param id - Target `work_items.id`
 * @param decision - `'keep'` or `'drop'`
 * @param actorUserId - Acting user ID
 * @param db - Optional SQLite database
 * @returns Updated WorkItem
 */
export function resolveCarryoverPrep(
  id: number,
  decision: 'keep' | 'drop',
  actorUserId: number | null,
  db: Database = getDatabase(),
): WorkItem {
  const existing = db.query<RawWorkItemRow, [number]>('SELECT * FROM work_items WHERE id = ?').get(id)
  if (!existing) {
    throw new TasksServiceError(404, 'Prep item not found.')
  }
  const today = getCurrentBusinessDate(db)
  const now = formatMountainTimestamp()
  if (decision === 'keep') {
    db.query(
      'UPDATE work_items SET business_date = ?, version = version + 1, updated_at = ? WHERE id = ?',
    ).run(today, now, id)
    return getWorkItemById(id, db)!
  }
  return setWorkItemState(
    id,
    { state: 'dismissed', reasonCode: 'not_needed', reasonNote: 'Dropped from previous day' },
    actorUserId,
    db,
  ).item
}

/**
 * Deletes a work item. Allowed for `tasks:manage` (Publisher+) or the item's creator.
 *
 * @param id - Target `work_items.id`
 * @param actorUserId - Acting user ID
 * @param canManage - True if caller holds `tasks:manage`
 * @param db - Optional SQLite database
 */
export function deleteWorkItem(
  id: number,
  actorUserId: number | null,
  canManage: boolean,
  db: Database = getDatabase(),
): void {
  const existing = db
    .query<{ id: number; run_id: number | null; created_by_user_id: number | null }, [number]>(
      'SELECT id, run_id, created_by_user_id FROM work_items WHERE id = ?',
    )
    .get(id)
  if (!existing) {
    throw new TasksServiceError(404, 'Work item not found.')
  }
  const isCreator = Boolean(actorUserId) && existing.created_by_user_id === actorUserId
  if (!canManage && !isCreator) {
    throw new TasksServiceError(403, 'Only a manager or the creator can delete this item.')
  }
  db.transaction(() => {
    db.query('DELETE FROM work_items WHERE id = ?').run(id)
    if (existing.run_id !== null) {
      syncRunCompletionStatus(existing.run_id, db)
    }
  })()
}

function getUserGroupIds(user: AuthUser | null | undefined, db: Database): number[] {
  if (!user || user.id <= 0) {
    return []
  }
  return db
    .query<{ group_id: number }, [number]>('SELECT group_id FROM user_groups WHERE user_id = ?')
    .all(user.id)
    .map((r) => r.group_id)
}

/**
 * Counts open work items assigned directly to `user`, claimed by `user`, or assigned to
 * one of `user`'s groups (and unclaimed). Never counts unassigned checklists so the badge
 * can reach zero.
 *
 * @param user - Authenticated user
 * @param db - Optional SQLite database
 * @returns Badge count integer
 */
export function getTasksBadgeCount(
  user: AuthUser | null | undefined,
  db: Database = getDatabase(),
): number {
  if (!user || user.id <= 0) {
    return 0
  }
  const groupIds = getUserGroupIds(user, db)
  if (groupIds.length === 0) {
    const row = db
      .query<{ cnt: number }, [number, number]>(
        `SELECT COUNT(*) AS cnt
           FROM work_items
          WHERE state = 'open'
            AND (assignee_user_id = ? OR claimed_by_user_id = ?)`,
      )
      .get(user.id, user.id)
    return row?.cnt ?? 0
  }
  const placeholders = groupIds.map(() => '?').join(', ')
  const row = db
    .query<{ cnt: number }, number[]>(
      `SELECT COUNT(*) AS cnt
         FROM work_items
        WHERE state = 'open'
          AND (
            assignee_user_id = ?
            OR claimed_by_user_id = ?
            OR (assignee_group_id IN (${placeholders}) AND claimed_by_user_id IS NULL)
          )`,
    )
    .get(user.id, user.id, ...groupIds)
  return row?.cnt ?? 0
}

function hydrateRuns(
  runRows: RawRunRow[],
  todayBusinessDate: string,
  db: Database,
): ChecklistRun[] {
  if (runRows.length === 0) {
    return []
  }
  const runIds = runRows.map((r) => r.id)
  const itemRows = db
    .query<RawWorkItemRow, number[]>(
      `SELECT * FROM work_items
        WHERE run_id IN (${runIds.map(() => '?').join(', ')})
        ORDER BY sort_order ASC, id ASC`,
    )
    .all(...runIds)
  const hydratedItems = hydrateWorkItems(itemRows, todayBusinessDate, db)
  const itemsByRun = new Map<number, WorkItem[]>()
  for (const item of hydratedItems) {
    if (item.run_id !== null) {
      const list = itemsByRun.get(item.run_id) ?? []
      list.push(item)
      itemsByRun.set(item.run_id, list)
    }
  }

  return runRows
    .map((r) => {
      const items = itemsByRun.get(r.id) ?? []
      let doneCount = 0
      let skippedCount = 0
      let openCount = 0
      for (const it of items) {
        if (it.state === 'open') {
          openCount++
        } else if (it.state === 'skipped') {
          skippedCount++
        } else {
          doneCount++
        }
      }
      return {
        id: r.id,
        template_id: r.template_id,
        business_date: r.business_date,
        run_seq: r.run_seq,
        title: r.title_snapshot,
        category: r.category_snapshot,
        shift_window: r.shift_window_snapshot,
        status: r.status,
        started_by_user_id: r.started_by_user_id,
        completed_at: r.completed_at,
        created_at: r.created_at,
        items,
        totalCount: items.length,
        doneCount,
        skippedCount,
        openCount,
      }
    })
    .sort((a, b) => {
      const sa = SHIFT_ORDER[a.shift_window] ?? 9
      const sb = SHIFT_ORDER[b.shift_window] ?? 9
      if (sa !== sb) {
        return sa - sb
      }
      return a.id - b.id
    })
}

/**
 * Loads the complete payload for `/tasks` (Today screen) and `GET /api/tasks/today`,
 * lazily spawning today's scheduled checklists first.
 *
 * @param user - Authenticated user
 * @param canAssign - True if user holds `tasks:assign`
 * @param db - Optional SQLite database
 * @returns TodayTasksPayload
 */
export function getTodayPayload(
  user: AuthUser | null | undefined,
  canAssign: boolean,
  db: Database = getDatabase(),
): TodayTasksPayload {
  const businessDate = getCurrentBusinessDate(db)
  ensureRunsForBusinessDate(businessDate, db)

  const runRows = db
    .query<RawRunRow, [string]>(
      'SELECT * FROM checklist_runs WHERE business_date = ? ORDER BY id ASC',
    )
    .all(businessDate)
  const runs = hydrateRuns(runRows, businessDate, db)

  // Standalone tasks: all open items + items completed today
  const standaloneRows = db
    .query<RawWorkItemRow, [string]>(
      `SELECT * FROM work_items
        WHERE run_id IS NULL
          AND (state = 'open' OR (state = 'done' AND business_date = ?))
        ORDER BY CASE state WHEN 'open' THEN 0 ELSE 1 END,
                 CASE priority WHEN 'urgent' THEN 0 ELSE 1 END,
                 CASE WHEN due_date IS NOT NULL THEN 0 ELSE 1 END,
                 due_date ASC,
                 id DESC`,
    )
    .all(businessDate)

  const allStandalone = hydrateWorkItems(standaloneRows, businessDate, db)
  const carryoverPrep = allStandalone.filter((t) => t.isCarryoverPrep)
  const tasks = allStandalone.filter((t) => !t.isCarryoverPrep)

  const pollRaw = Number.parseInt(getSystemSetting('tasks_poll_seconds', '30', db), 10)
  const pollSeconds = Number.isInteger(pollRaw) && pollRaw >= 10 && pollRaw <= 300 ? pollRaw : 30

  return {
    businessDate,
    businessDateLabel: formatBusinessDateLabel(businessDate),
    pollSeconds,
    runs,
    tasks,
    carryoverPrep,
    handoff: getShiftHandoffSummary(businessDate, db),
    reasons: listWorkReasons(false, db),
    startableTemplates: listStartableTemplates(canAssign, db),
    badgeCount: getTasksBadgeCount(user, db),
  }
}

/**
 * Loads multi-day completion history and skip/override insights for `/tasks/history`.
 *
 * @param days - Number of business days to include (defaults to `7`)
 * @param db - Optional SQLite database
 * @returns `{ days: HistoryDaySummary[], insights: OverrideInsight[] }`
 */
export function getTasksHistory(
  days = 7,
  db: Database = getDatabase(),
): { days: HistoryDaySummary[]; insights: OverrideInsight[] } {
  const today = getCurrentBusinessDate(db)
  const safeDays = Math.min(30, Math.max(1, days))
  const dayList: HistoryDaySummary[] = []

  for (let offset = 0; offset < safeDays; offset++) {
    const date = addBusinessDays(today, -offset)
    const runRows = db
      .query<RawRunRow, [string]>(
        'SELECT * FROM checklist_runs WHERE business_date = ? ORDER BY id ASC',
      )
      .all(date)
    const runs = hydrateRuns(runRows, today, db)

    const taskRows = db
      .query<RawWorkItemRow, [string]>(
        `SELECT * FROM work_items
          WHERE run_id IS NULL AND business_date = ? AND state IN ('done', 'dismissed')
          ORDER BY done_at DESC, id DESC`,
      )
      .all(date)
    const hydratedTasks = hydrateWorkItems(taskRows, today, db)

    dayList.push({
      businessDate: date,
      dateLabel: formatBusinessDateLabel(date),
      runs,
      completedTasks: hydratedTasks.filter((t) => t.state === 'done'),
      droppedTasks: hydratedTasks.filter((t) => t.state === 'dismissed'),
    })
  }

  return {
    days: dayList,
    insights: getOverrideInsights(safeDays, db),
  }
}

/**
 * Lists linkable Recipes, Documents/Procedures, Storage Locations, and Inventory Items
 * for the Task & Template Link Picker.
 *
 * @param db - Optional SQLite database
 * @returns TaskLinkOptions payload
 */
export function getLinkOptions(db: Database = getDatabase()): TaskLinkOptions {
  const recipes = listRecipeSummaries()
    .filter((r) => (r.status || '').toLowerCase() === 'published')
    .map((r) => ({
      id: r.id,
      title: r.title,
      href: `/recipes/${r.id}`,
    }))

  const documents: TaskLinkOptions['documents'] = []
  for (const section of listSections()) {
    if (section.sectionId === 'recipes') {
      continue
    }
    for (const doc of listSectionItems(section.sectionId)) {
      if ((doc.status || '').toLowerCase() !== 'published') {
        continue
      }
      documents.push({
        id: `${section.sectionId}:${doc.contentId}`,
        title: doc.title,
        section: section.title,
        href: doc.pathUrl,
      })
    }
  }

  const locations = listLocations(db).map((l) => ({
    id: l.id,
    fullPath: l.full_path,
  }))

  const inventoryItems = db
    .query<{ id: number; slug: string; name: string; item_type: InventoryItemType }, []>(
      'SELECT id, slug, name, item_type FROM inventory_items WHERE is_active = 1 ORDER BY lower(name) ASC',
    )
    .all()
    .map((i) => ({
      id: i.id,
      slug: i.slug,
      name: i.name,
      itemType: i.item_type,
    }))

  return { recipes, documents, locations, inventoryItems }
}
