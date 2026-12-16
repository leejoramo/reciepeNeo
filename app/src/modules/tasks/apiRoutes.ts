/**
 * @file REST API routes for the mobile-first Tasks & Checklists tool (`/api/tasks/*`).
 *
 * All routes enforce canonical `/tasks` scoped RBAC (`tasks:read | tasks:work | tasks:assign | tasks:manage`)
 * and global CSRF protection. State transitions use idempotent set-state endpoints with `version` checks.
 */

import { Elysia } from 'elysia'
import { type AuthUser, requirePermission, userHasPermissionForScope } from '@/guards/auth'
import type { InventoryItemType } from '@/modules/inventory/types'
import {
  createChecklistTemplate,
  deleteChecklistTemplate,
  deleteWorkReason,
  getChecklistTemplateById,
  listChecklistTemplates,
  listWorkReasons,
  parseBulkStepsText,
  previewDynamicParItems,
  reorderChecklistTemplates,
  startOnDemandChecklist,
  updateChecklistTemplate,
  upsertWorkReason,
} from './checklistService'
import {
  type ChecklistCategory,
  type ChecklistScheduleType,
  type ChecklistSourceMode,
  type ShiftWindow,
  TasksServiceError,
  type WorkItemKind,
  type WorkItemState,
  type WorkLinkMeta,
  type WorkLinkType,
  type WorkPriority,
  type WorkReasonScope,
} from './types'
import {
  createWorkItem,
  deleteWorkItem,
  getLinkOptions,
  getTasksBadgeCount,
  getTasksHistory,
  getTodayPayload,
  getWorkItemById,
  resolveCarryoverPrep,
  setWorkItemClaim,
  setWorkItemState,
  updateWorkItem,
} from './workItemService'

function sendTasksError(
  set: { status?: number | string },
  err: unknown,
  fallback: string,
): Record<string, unknown> {
  if (err instanceof TasksServiceError) {
    set.status = err.statusCode
    return { error: err.message, ...(err.details ?? {}) }
  }
  set.status = 500
  return { error: fallback }
}

function parsePositiveInt(raw: string): number | null {
  const n = Number.parseInt(raw, 10)
  return Number.isInteger(n) && n > 0 ? n : null
}

function parseTemplateItemsBody(
  raw: unknown,
): Array<{
  title: string
  notes?: string
  linkType?: WorkLinkType | null
  linkTarget?: string | null
  linkMeta?: WorkLinkMeta
}> | undefined {
  if (!Array.isArray(raw)) {
    return undefined
  }
  return raw
    .map((entry) => {
      const obj = (entry ?? {}) as Record<string, unknown>
      return {
        title: String(obj.title ?? '').trim(),
        notes: typeof obj.notes === 'string' ? obj.notes : '',
        linkType:
          typeof obj.linkType === 'string' && obj.linkType
            ? (obj.linkType as WorkLinkType)
            : null,
        linkTarget:
          typeof obj.linkTarget === 'string' && obj.linkTarget ? obj.linkTarget : null,
        linkMeta:
          obj.linkMeta && typeof obj.linkMeta === 'object'
            ? (obj.linkMeta as WorkLinkMeta)
            : {},
      }
    })
    .filter((it) => it.title.length > 0)
}

/**
 * Elysia router exposing `/api/tasks/*` JSON endpoints.
 */
export const tasksApiRoutes = new Elysia({ prefix: '/api/tasks' })
  .get(
    '/badge',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      return { count: getTasksBadgeCount(user) }
    },
    { beforeHandle: requirePermission('tasks:read', '/tasks') },
  )
  .get(
    '/today',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const canAssign = userHasPermissionForScope(user, 'tasks:assign', '/tasks')
      return getTodayPayload(user, canAssign)
    },
    { beforeHandle: requirePermission('tasks:read', '/tasks') },
  )
  .get(
    '/history',
    ({ query }) => {
      const days = query.days ? Number.parseInt(String(query.days), 10) : 7
      return getTasksHistory(Number.isFinite(days) ? days : 7)
    },
    { beforeHandle: requirePermission('tasks:read', '/tasks') },
  )
  .get(
    '/link-options',
    () => getLinkOptions(),
    { beforeHandle: requirePermission('tasks:read', '/tasks') },
  )
  .get(
    '/items/:id',
    ({ params, set }) => {
      const id = parsePositiveInt(params.id)
      if (!id) {
        set.status = 400
        return { error: 'Invalid work item ID' }
      }
      const item = getWorkItemById(id)
      if (!item) {
        set.status = 404
        return { error: 'Work item not found' }
      }
      return { item }
    },
    { beforeHandle: requirePermission('tasks:read', '/tasks') },
  )
  .post(
    '/items',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const canAssign = userHasPermissionForScope(user, 'tasks:assign', '/tasks')
      const body = (ctx.body ?? {}) as Record<string, unknown>
      try {
        const item = createWorkItem(
          {
            title: String(body.title ?? ''),
            notes: typeof body.notes === 'string' ? body.notes : '',
            kind: typeof body.kind === 'string' ? (body.kind as WorkItemKind) : 'task',
            runId:
              body.runId !== undefined && body.runId !== null && body.runId !== ''
                ? Number(body.runId)
                : null,
            dueDate: typeof body.dueDate === 'string' ? body.dueDate : null,
            priority: body.priority === 'urgent' ? 'urgent' : 'normal',
            inventoryItemId:
              body.inventoryItemId !== undefined &&
              body.inventoryItemId !== null &&
              body.inventoryItemId !== ''
                ? Number(body.inventoryItemId)
                : null,
            batches:
              body.batches !== undefined && body.batches !== null && body.batches !== ''
                ? Number(body.batches)
                : null,
            linkType:
              typeof body.linkType === 'string' && body.linkType
                ? (body.linkType as WorkLinkType)
                : null,
            linkTarget:
              typeof body.linkTarget === 'string' && body.linkTarget ? body.linkTarget : null,
            linkMeta:
              body.linkMeta && typeof body.linkMeta === 'object'
                ? (body.linkMeta as WorkLinkMeta)
                : {},
            assigneeUserId:
              body.assigneeUserId !== undefined &&
              body.assigneeUserId !== null &&
              body.assigneeUserId !== ''
                ? Number(body.assigneeUserId)
                : null,
            assigneeGroupId:
              body.assigneeGroupId !== undefined &&
              body.assigneeGroupId !== null &&
              body.assigneeGroupId !== ''
                ? Number(body.assigneeGroupId)
                : null,
          },
          user?.id ?? null,
          canAssign,
        )
        ctx.set.status = 201
        return { item }
      } catch (err) {
        return sendTasksError(ctx.set, err, 'Failed to create work item')
      }
    },
    { beforeHandle: requirePermission('tasks:work', '/tasks') },
  )
  .patch(
    '/items/:id',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const canAssign = userHasPermissionForScope(user, 'tasks:assign', '/tasks')
      const id = parsePositiveInt(ctx.params.id)
      if (!id) {
        ctx.set.status = 400
        return { error: 'Invalid work item ID' }
      }
      const body = (ctx.body ?? {}) as Record<string, unknown>
      try {
        const item = updateWorkItem(
          id,
          {
            title: typeof body.title === 'string' ? body.title : undefined,
            notes: typeof body.notes === 'string' ? body.notes : undefined,
            dueDate:
              body.dueDate === undefined
                ? undefined
                : body.dueDate === null || body.dueDate === ''
                  ? null
                  : String(body.dueDate),
            priority:
              body.priority === 'urgent' || body.priority === 'normal'
                ? (body.priority as WorkPriority)
                : undefined,
            batches:
              body.batches === undefined
                ? undefined
                : body.batches === null || body.batches === ''
                  ? null
                  : Number(body.batches),
            assigneeUserId:
              body.assigneeUserId === undefined
                ? undefined
                : body.assigneeUserId === null || body.assigneeUserId === ''
                  ? null
                  : Number(body.assigneeUserId),
            assigneeGroupId:
              body.assigneeGroupId === undefined
                ? undefined
                : body.assigneeGroupId === null || body.assigneeGroupId === ''
                  ? null
                  : Number(body.assigneeGroupId),
          },
          user?.id ?? null,
          canAssign,
        )
        return { item }
      } catch (err) {
        return sendTasksError(ctx.set, err, 'Failed to update work item')
      }
    },
    { beforeHandle: requirePermission('tasks:work', '/tasks') },
  )
  .put(
    '/items/:id/state',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const id = parsePositiveInt(ctx.params.id)
      if (!id) {
        ctx.set.status = 400
        return { error: 'Invalid work item ID' }
      }
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const validStates = new Set<WorkItemState>([
        'open',
        'done',
        'skipped',
        'good',
        'prep_added',
        'dismissed',
      ])
      if (typeof body.state !== 'string' || !validStates.has(body.state as WorkItemState)) {
        ctx.set.status = 400
        return { error: 'Invalid state value' }
      }
      try {
        return setWorkItemState(
          id,
          {
            state: body.state as WorkItemState,
            version: typeof body.version === 'number' ? body.version : undefined,
            reasonCode:
              body.reasonCode === undefined
                ? undefined
                : body.reasonCode === null || body.reasonCode === ''
                  ? null
                  : String(body.reasonCode),
            reasonNote: typeof body.reasonNote === 'string' ? body.reasonNote : undefined,
            spotCount:
              body.spotCount === undefined || body.spotCount === null || body.spotCount === ''
                ? undefined
                : Number(body.spotCount),
            spotCountInFriendlyUnit:
              typeof body.spotCountInFriendlyUnit === 'boolean'
                ? body.spotCountInFriendlyUnit
                : true,
            batches:
              body.batches === undefined || body.batches === null || body.batches === ''
                ? undefined
                : Number(body.batches),
            mergeAddBatches:
              body.mergeAddBatches === undefined ||
              body.mergeAddBatches === null ||
              body.mergeAddBatches === ''
                ? undefined
                : Number(body.mergeAddBatches),
            producedQty:
              body.producedQty === undefined || body.producedQty === null || body.producedQty === ''
                ? undefined
                : Number(body.producedQty),
            producedInFriendlyUnit:
              typeof body.producedInFriendlyUnit === 'boolean'
                ? body.producedInFriendlyUnit
                : true,
          },
          user?.id ?? null,
        )
      } catch (err) {
        return sendTasksError(ctx.set, err, 'Failed to update work item state')
      }
    },
    { beforeHandle: requirePermission('tasks:work', '/tasks') },
  )
  .put(
    '/items/:id/claim',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const canAssign = userHasPermissionForScope(user, 'tasks:assign', '/tasks')
      const id = parsePositiveInt(ctx.params.id)
      if (!id) {
        ctx.set.status = 400
        return { error: 'Invalid work item ID' }
      }
      const body = (ctx.body ?? {}) as Record<string, unknown>
      try {
        const item = setWorkItemClaim(id, Boolean(body.claimed), user?.id ?? null, canAssign)
        return { item }
      } catch (err) {
        return sendTasksError(ctx.set, err, 'Failed to update claim')
      }
    },
    { beforeHandle: requirePermission('tasks:work', '/tasks') },
  )
  .post(
    '/items/:id/carryover',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const id = parsePositiveInt(ctx.params.id)
      if (!id) {
        ctx.set.status = 400
        return { error: 'Invalid work item ID' }
      }
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const decision = body.decision === 'keep' || body.decision === 'drop' ? body.decision : null
      if (!decision) {
        ctx.set.status = 400
        return { error: 'Decision must be "keep" or "drop"' }
      }
      try {
        const item = resolveCarryoverPrep(id, decision, user?.id ?? null)
        return { item }
      } catch (err) {
        return sendTasksError(ctx.set, err, 'Failed to resolve carryover item')
      }
    },
    { beforeHandle: requirePermission('tasks:work', '/tasks') },
  )
  .delete(
    '/items/:id',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const canManage = userHasPermissionForScope(user, 'tasks:manage', '/tasks')
      const id = parsePositiveInt(ctx.params.id)
      if (!id) {
        ctx.set.status = 400
        return { error: 'Invalid work item ID' }
      }
      try {
        deleteWorkItem(id, user?.id ?? null, canManage)
        return { deleted: true, id }
      } catch (err) {
        return sendTasksError(ctx.set, err, 'Failed to delete work item')
      }
    },
    { beforeHandle: requirePermission('tasks:work', '/tasks') },
  )
  // ---------------------------------------------------------------------------
  // Templates & On-Demand Start
  // ---------------------------------------------------------------------------
  .get(
    '/templates',
    () => ({ templates: listChecklistTemplates(), reasons: listWorkReasons(true) }),
    { beforeHandle: requirePermission('tasks:manage', '/tasks') },
  )
  .post(
    '/templates/preview-dynamic',
    ({ body }) => {
      const payload = (body ?? {}) as Record<string, unknown>
      const types = Array.isArray(payload.sourceItemTypes)
        ? (payload.sourceItemTypes.map((t) => String(t)) as InventoryItemType[])
        : []
      const tags = Array.isArray(payload.sourceTags)
        ? payload.sourceTags.map((t) => String(t))
        : typeof payload.sourceTags === 'string'
          ? payload.sourceTags.split(',')
          : []
      const cats = Array.isArray(payload.sourceRecipeCategories)
        ? payload.sourceRecipeCategories.map((c) => String(c))
        : []
      const locId =
        payload.sourceLocationId !== undefined &&
        payload.sourceLocationId !== null &&
        payload.sourceLocationId !== ''
          ? Number(payload.sourceLocationId)
          : null
      const preview = previewDynamicParItems(types, locId, undefined, undefined, {
        tags,
        recipeCategories: cats,
      })
      return {
        itemCount: preview.items.length,
        missingParCount: preview.missingParCount,
        missingYieldCount: preview.missingYieldCount,
        missingCountUnitCount: preview.missingCountUnitCount,
        sampleNames: preview.items.slice(0, 8).map((i) => i.name),
      }
    },
    { beforeHandle: requirePermission('tasks:manage', '/tasks') },
  )
  .post(
    '/templates',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const body = (ctx.body ?? {}) as Record<string, unknown>
      try {
        let items = parseTemplateItemsBody(body.items)
        if ((!items || items.length === 0) && typeof body.bulkText === 'string' && body.bulkText.trim()) {
          items = parseBulkStepsText(body.bulkText).map((title) => ({ title }))
        }
        const template = createChecklistTemplate(
          {
            title: String(body.title ?? ''),
            description: typeof body.description === 'string' ? body.description : '',
            category:
              typeof body.category === 'string' ? (body.category as ChecklistCategory) : 'shift',
            shiftWindow:
              typeof body.shiftWindow === 'string'
                ? (body.shiftWindow as ShiftWindow)
                : 'anytime',
            scheduleType:
              typeof body.scheduleType === 'string'
                ? (body.scheduleType as ChecklistScheduleType)
                : 'daily',
            scheduleDays: Array.isArray(body.scheduleDays)
              ? body.scheduleDays.map((d) => Number(d))
              : [],
            staffCanStart: Boolean(body.staffCanStart),
            sourceMode:
              typeof body.sourceMode === 'string'
                ? (body.sourceMode as ChecklistSourceMode)
                : 'manual',
            sourceLocationId:
              body.sourceLocationId !== undefined &&
              body.sourceLocationId !== null &&
              body.sourceLocationId !== ''
                ? Number(body.sourceLocationId)
                : null,
            sourceItemTypes: Array.isArray(body.sourceItemTypes)
              ? (body.sourceItemTypes.map((t) => String(t)) as InventoryItemType[])
              : undefined,
            sourceTags: Array.isArray(body.sourceTags)
              ? body.sourceTags.map((t) => String(t))
              : typeof body.sourceTags === 'string'
                ? body.sourceTags.split(',')
                : undefined,
            sourceRecipeCategories: Array.isArray(body.sourceRecipeCategories)
              ? body.sourceRecipeCategories.map((c) => String(c))
              : undefined,
            isActive: body.isActive === undefined ? true : Boolean(body.isActive),
            items,
          },
          user?.id ?? null,
        )
        ctx.set.status = 201
        return { template }
      } catch (err) {
        return sendTasksError(ctx.set, err, 'Failed to create checklist template')
      }
    },
    { beforeHandle: requirePermission('tasks:manage', '/tasks') },
  )
  .patch(
    '/templates/:id',
    ({ params, body, set }) => {
      const id = parsePositiveInt(params.id)
      if (!id) {
        set.status = 400
        return { error: 'Invalid template ID' }
      }
      const payload = (body ?? {}) as Record<string, unknown>
      try {
        const template = updateChecklistTemplate(id, {
          title: typeof payload.title === 'string' ? payload.title : undefined,
          description: typeof payload.description === 'string' ? payload.description : undefined,
          category:
            typeof payload.category === 'string'
              ? (payload.category as ChecklistCategory)
              : undefined,
          shiftWindow:
            typeof payload.shiftWindow === 'string'
              ? (payload.shiftWindow as ShiftWindow)
              : undefined,
          scheduleType:
            typeof payload.scheduleType === 'string'
              ? (payload.scheduleType as ChecklistScheduleType)
              : undefined,
          scheduleDays: Array.isArray(payload.scheduleDays)
            ? payload.scheduleDays.map((d) => Number(d))
            : undefined,
          staffCanStart:
            payload.staffCanStart === undefined ? undefined : Boolean(payload.staffCanStart),
          sourceMode:
            typeof payload.sourceMode === 'string'
              ? (payload.sourceMode as ChecklistSourceMode)
              : undefined,
          sourceLocationId:
            payload.sourceLocationId === undefined
              ? undefined
              : payload.sourceLocationId === null || payload.sourceLocationId === ''
                ? null
                : Number(payload.sourceLocationId),
          sourceItemTypes: Array.isArray(payload.sourceItemTypes)
            ? (payload.sourceItemTypes.map((t) => String(t)) as InventoryItemType[])
            : undefined,
          sourceTags: Array.isArray(payload.sourceTags)
            ? payload.sourceTags.map((t) => String(t))
            : typeof payload.sourceTags === 'string'
              ? payload.sourceTags.split(',')
              : undefined,
          sourceRecipeCategories: Array.isArray(payload.sourceRecipeCategories)
            ? payload.sourceRecipeCategories.map((c) => String(c))
            : undefined,
          isActive: payload.isActive === undefined ? undefined : Boolean(payload.isActive),
          items: parseTemplateItemsBody(payload.items),
        })
        return { template }
      } catch (err) {
        return sendTasksError(set, err, 'Failed to update checklist template')
      }
    },
    { beforeHandle: requirePermission('tasks:manage', '/tasks') },
  )
  .delete(
    '/templates/:id',
    ({ params, set }) => {
      const id = parsePositiveInt(params.id)
      if (!id) {
        set.status = 400
        return { error: 'Invalid template ID' }
      }
      try {
        deleteChecklistTemplate(id)
        return { deleted: true, id }
      } catch (err) {
        return sendTasksError(set, err, 'Failed to delete template')
      }
    },
    { beforeHandle: requirePermission('tasks:manage', '/tasks') },
  )
  .post(
    '/templates/reorder',
    ({ body, set }) => {
      const payload = (body ?? {}) as Record<string, unknown>
      const ids = Array.isArray(payload.orderedIds)
        ? payload.orderedIds.map((id) => Number(id))
        : []
      if (ids.length === 0) {
        set.status = 400
        return { error: 'orderedIds array is required' }
      }
      reorderChecklistTemplates(ids)
      return { ok: true }
    },
    { beforeHandle: requirePermission('tasks:manage', '/tasks') },
  )
  .post(
    '/templates/:id/start',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const canAssign = userHasPermissionForScope(user, 'tasks:assign', '/tasks')
      const id = parsePositiveInt(ctx.params.id)
      if (!id) {
        ctx.set.status = 400
        return { error: 'Invalid template ID' }
      }
      try {
        const runId = startOnDemandChecklist(id, user?.id ?? null, canAssign)
        ctx.set.status = 201
        return { runId }
      } catch (err) {
        return sendTasksError(ctx.set, err, 'Failed to start checklist')
      }
    },
    { beforeHandle: requirePermission('tasks:work', '/tasks') },
  )
  .get(
    '/templates/:id',
    ({ params, set }) => {
      const id = parsePositiveInt(params.id)
      if (!id) {
        set.status = 400
        return { error: 'Invalid template ID' }
      }
      const template = getChecklistTemplateById(id)
      if (!template) {
        set.status = 404
        return { error: 'Checklist template not found' }
      }
      return { template }
    },
    { beforeHandle: requirePermission('tasks:manage', '/tasks') },
  )
  // ---------------------------------------------------------------------------
  // Editable Reason Chips
  // ---------------------------------------------------------------------------
  .post(
    '/reasons',
    ({ body, set }) => {
      const payload = (body ?? {}) as Record<string, unknown>
      try {
        const reason = upsertWorkReason({
          code: typeof payload.code === 'string' ? payload.code : undefined,
          label: String(payload.label ?? ''),
          appliesTo:
            typeof payload.appliesTo === 'string'
              ? (payload.appliesTo as WorkReasonScope)
              : 'any',
          sortOrder:
            payload.sortOrder !== undefined && payload.sortOrder !== ''
              ? Number(payload.sortOrder)
              : undefined,
          isActive: payload.isActive === undefined ? true : Boolean(payload.isActive),
        })
        return { reason }
      } catch (err) {
        return sendTasksError(set, err, 'Failed to save reason')
      }
    },
    { beforeHandle: requirePermission('tasks:manage', '/tasks') },
  )
  .delete(
    '/reasons/:code',
    ({ params }) => {
      deleteWorkReason(decodeURIComponent(params.code))
      return { deleted: true }
    },
    { beforeHandle: requirePermission('tasks:manage', '/tasks') },
  )
