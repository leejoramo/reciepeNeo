/**
 * @file Shared TypeScript types for the mobile-first Tasks & Checklists module (`/tasks`).
 */

import type { BaseStockUnit, InventoryItemType } from '@/modules/inventory/types'

/** Checklist template category (extensible to maintenance & training). */
export type ChecklistCategory = 'shift' | 'inventory' | 'prep' | 'maintenance' | 'training'

/** Shift ordering window for daily checklists. */
export type ShiftWindow = 'opening' | 'mid_shift' | 'closing' | 'anytime'

/** Recurring schedule mode for a checklist template. */
export type ChecklistScheduleType = 'daily' | 'weekly' | 'on_demand'

/** How a checklist template populates its steps when a run spawns. */
export type ChecklistSourceMode = 'manual' | 'inventory_par'

/** Deep-link target type attached to a template item or work item. */
export type WorkLinkType = 'recipe' | 'document' | 'inventory_location' | 'inventory_item'

/** Unified work item kind (steps/par checks inside a run, or standalone tasks/prep). */
export type WorkItemKind = 'step' | 'par_check' | 'task' | 'prep'

/** Unified work item lifecycle state. */
export type WorkItemState = 'open' | 'done' | 'skipped' | 'good' | 'prep_added' | 'dismissed'

/** Priority level on a work item. */
export type WorkPriority = 'normal' | 'urgent'

/** Reason chip applicability scope. */
export type WorkReasonScope = 'skip' | 'override' | 'drop' | 'any'

/** Typed service error carrying an explicit HTTP status code (e.g. 400, 403, 404, 409). */
export class TasksServiceError extends Error {
  readonly statusCode: number
  readonly details?: Record<string, unknown>

  /**
   * Creates a typed Tasks service error.
   *
   * @param statusCode - HTTP status code
   * @param message - Human-readable error message
   * @param details - Optional structured details (e.g. fresh item payload on 409 conflict)
   */
  constructor(statusCode: number, message: string, details?: Record<string, unknown>) {
    super(message)
    this.name = 'TasksServiceError'
    this.statusCode = statusCode
    this.details = details
  }
}

/** Compact user summary hydrated for `+userPill` rendering on tasks and checklist steps. */
export interface TaskUserSummary {
  id: number
  username: string
  displayName: string
  avatarUrl: string | null
}

/** Editable reason code row from `work_reasons`. */
export interface WorkReason {
  code: string
  label: string
  applies_to: WorkReasonScope
  sort_order: number
  is_active: number
}

/** Parsed metadata stored in `link_meta_json`. */
export interface WorkLinkMeta {
  scale?: number
  batches?: number
  inventoryItemId?: number
  shortfallDisplay?: string
  batchLabel?: string
  recipeTitle?: string
  locationName?: string
  label?: string
}

/** Step definition belonging to a manual `checklist_templates` row. */
export interface ChecklistTemplateItem {
  id: number
  template_id: number
  title: string
  notes: string
  sort_order: number
  link_type: WorkLinkType | null
  link_target: string | null
  link_meta: WorkLinkMeta
}

/** Recurring or on-demand checklist template. */
export interface ChecklistTemplate {
  id: number
  title: string
  slug: string
  description: string
  category: ChecklistCategory
  shift_window: ShiftWindow
  schedule_type: ChecklistScheduleType
  schedule_days: number[]
  staff_can_start: boolean
  source_mode: ChecklistSourceMode
  source_location_id: number | null
  source_location_path?: string | null
  source_item_types: InventoryItemType[]
  source_tags: string[]
  source_recipe_categories: string[]
  sort_order: number
  is_active: boolean
  created_by_user_id: number | null
  created_at: string
  updated_at: string
  items?: ChecklistTemplateItem[]
  itemCount?: number
  missingParCount?: number
  missingYieldCount?: number
  missingCountUnitCount?: number
}

/** Friendly count-unit metadata resolved for a `par_check` or `prep` item. */
export interface FriendlyCountUnit {
  unitName: string
  toBaseFactor: number
}

/** Enriched inventory & par context hydrated onto `par_check` and `prep` work items. */
export interface ParCheckContext {
  inventoryItemId: number
  itemSlug: string
  itemName: string
  itemType: InventoryItemType
  baseUnit: BaseStockUnit
  currentQty: number
  formattedQty: string
  parQty: number | null
  formattedPar: string | null
  isBelowPar: boolean
  friendlyUnit: FriendlyCountUnit | null
  currentInFriendlyUnit: number | null
  parInFriendlyUnit: number | null
  sourceRecipeId: string | null
  recipeDefaultScales: number[]
  locationPath: string | null
  checkedEarlierToday: {
    doneAtDisplay: string
    actorName: string
    outcomeLabel: string
  } | null
  batchYieldBaseQty: number | null
  batchLabel: string
  suggestedBatches: number
  shortfallDisplay: string | null
  defaultProducedInFriendlyUnit: number | null
}

/** Unified work item (checklist step, par check, standalone task, or prep item). */
export interface WorkItem {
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
  reason_label: string | null
  reason_note: string
  inventory_item_id: number | null
  spot_count_base_qty: number | null
  batches: number | null
  produced_base_qty: number | null
  link_type: WorkLinkType | null
  link_target: string | null
  link_meta: WorkLinkMeta
  spawned_item_id: number | null
  assignee_user_id: number | null
  assignee_group_id: number | null
  assignee_group_name: string | null
  claimed_by_user_id: number | null
  version: number
  created_by_user_id: number | null
  done_by_user_id: number | null
  done_at: string | null
  done_at_display: string
  created_at: string
  updated_at: string
  isOverdue: boolean
  isCarryoverPrep: boolean
  isAdhocStep: boolean
  assigneeUser: TaskUserSummary | null
  claimedByUser: TaskUserSummary | null
  doneByUser: TaskUserSummary | null
  parContext: ParCheckContext | null
}

/** Instantiated checklist run for a specific business date. */
export interface ChecklistRun {
  id: number
  template_id: number | null
  business_date: string
  run_seq: number
  title: string
  category: ChecklistCategory
  shift_window: ShiftWindow
  status: 'open' | 'completed'
  started_by_user_id: number | null
  completed_at: string | null
  created_at: string
  items: WorkItem[]
  totalCount: number
  doneCount: number
  skippedCount: number
  openCount: number
}

/** Shift handoff summary built from the previous business day's Closing runs. */
export interface ShiftHandoffSummary {
  previousBusinessDate: string
  previousDateLabel: string
  totalSteps: number
  doneSteps: number
  skippedItems: Array<{
    title: string
    runTitle: string
    reasonLabel: string | null
    reasonNote: string
  }>
  missedItems: Array<{
    title: string
    runTitle: string
  }>
}

/** Startable on-demand checklist option shown in the Today "Start a checklist" menu. */
export interface StartableChecklistOption {
  id: number
  title: string
  category: ChecklistCategory
  shift_window: ShiftWindow
  staff_can_start: boolean
}

/** Complete payload for the `/tasks` Today screen and `/api/tasks/today`. */
export interface TodayTasksPayload {
  businessDate: string
  businessDateLabel: string
  pollSeconds: number
  runs: ChecklistRun[]
  tasks: WorkItem[]
  carryoverPrep: WorkItem[]
  handoff: ShiftHandoffSummary | null
  reasons: WorkReason[]
  startableTemplates: StartableChecklistOption[]
  badgeCount: number
}

/** Aggregated skip/override insight shown on `/tasks/history`. */
export interface OverrideInsight {
  title: string
  reasonCode: string
  reasonLabel: string
  count: number
}

/** Single business day summary on `/tasks/history`. */
export interface HistoryDaySummary {
  businessDate: string
  dateLabel: string
  runs: ChecklistRun[]
  completedTasks: WorkItem[]
  droppedTasks: WorkItem[]
}

/** Linkable target options returned by `/api/tasks/link-options`. */
export interface TaskLinkOptions {
  recipes: Array<{ id: string; title: string; href: string }>
  documents: Array<{ id: string; title: string; section: string; href: string }>
  locations: Array<{ id: number; fullPath: string }>
  inventoryItems: Array<{ id: number; slug: string; name: string; itemType: InventoryItemType }>
}
