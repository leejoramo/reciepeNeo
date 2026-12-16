/**
 * @file Server-rendered Pug web routes for the mobile-first Tasks & Checklists tool (`/tasks`).
 */

import { Elysia } from 'elysia'
import { buildUserAvatarUrl } from '@/auth/avatarService'
import { listRbacOverview } from '@/auth/rbacService'
import { type AuthUser, requirePermission, userHasPermissionForScope } from '@/guards/auth'
import { listAllInventoryTags, listLocations } from '@/modules/inventory/inventoryService'
import { listCategories } from '@/modules/recipes/storage'
import {
  getChecklistTemplateById,
  listChecklistTemplates,
  listWorkReasons,
} from './checklistService'
import { getLinkOptions, getTasksHistory, getTodayPayload } from './workItemService'

function buildAssignablePrincipals() {
  const overview = listRbacOverview()
  const users = overview.users
    .filter((u) => Boolean(u.is_active))
    .map((u) => ({
      id: u.id,
      username: u.username,
      displayName: u.display_name || u.username,
      avatarUrl: buildUserAvatarUrl(u.id, u.avatar_version),
    }))
  const groups = overview.groups.map((g) => ({
    id: g.id,
    name: g.name,
  }))
  return { users, groups }
}

/**
 * Elysia router serving `/tasks`, `/tasks/history`, `/tasks/templates`,
 * `/tasks/templates/new`, and `/tasks/templates/:id/edit`.
 */
export const tasksWebRoutes = new Elysia({ prefix: '/tasks' })
  .get(
    '/',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const renderPug = (ctx as unknown as { renderPug: (p: string, d?: Record<string, unknown>) => string }).renderPug
      const canWork = userHasPermissionForScope(user, 'tasks:work', '/tasks')
      const canAssign = userHasPermissionForScope(user, 'tasks:assign', '/tasks')
      const canManage = userHasPermissionForScope(user, 'tasks:manage', '/tasks')

      const today = getTodayPayload(user, canAssign)
      const principals = canAssign ? buildAssignablePrincipals() : { users: [], groups: [] }

      return renderPug('tasks/index.pug', {
        title: 'Tasks',
        activeTasksTab: 'today',
        today,
        canWork,
        canAssign,
        canManage,
        assignableUsers: principals.users,
        assignableGroups: principals.groups,
      })
    },
    { beforeHandle: requirePermission('tasks:read', '/tasks') },
  )
  .get(
    '/history',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const renderPug = (ctx as unknown as { renderPug: (p: string, d?: Record<string, unknown>) => string }).renderPug
      const canManage = userHasPermissionForScope(user, 'tasks:manage', '/tasks')
      const daysParam = Number.parseInt(String(ctx.query.days ?? '7'), 10)
      const days = Number.isFinite(daysParam) && daysParam >= 1 && daysParam <= 30 ? daysParam : 7
      const history = getTasksHistory(days)

      return renderPug('tasks/history.pug', {
        title: 'Task History',
        activeTasksTab: 'history',
        days,
        history,
        canManage,
      })
    },
    { beforeHandle: requirePermission('tasks:read', '/tasks') },
  )
  .get(
    '/templates',
    (ctx) => {
      const renderPug = (ctx as unknown as { renderPug: (p: string, d?: Record<string, unknown>) => string }).renderPug
      const templates = listChecklistTemplates()
      const reasons = listWorkReasons(true)

      return renderPug('tasks/templates.pug', {
        title: 'Checklist Templates',
        activeTasksTab: 'templates',
        templates,
        reasons,
        canManage: true,
      })
    },
    { beforeHandle: requirePermission('tasks:manage', '/tasks') },
  )
  .get(
    '/templates/new',
    (ctx) => {
      const renderPug = (ctx as unknown as { renderPug: (p: string, d?: Record<string, unknown>) => string }).renderPug
      return renderPug('tasks/template_editor.pug', {
        title: 'New Checklist Template',
        activeTasksTab: 'templates',
        template: null,
        locations: listLocations(),
        availableTags: listAllInventoryTags(),
        recipeCategories: listCategories(),
        linkOptions: getLinkOptions(),
        canManage: true,
      })
    },
    { beforeHandle: requirePermission('tasks:manage', '/tasks') },
  )
  .get(
    '/templates/:id/edit',
    (ctx) => {
      const renderPug = (ctx as unknown as { renderPug: (p: string, d?: Record<string, unknown>) => string }).renderPug
      const id = Number.parseInt(ctx.params.id, 10)
      const template = Number.isInteger(id) && id > 0 ? getChecklistTemplateById(id) : null
      if (!template) {
        ctx.set.status = 404
        return renderPug('error.pug', {
          title: 'Template Not Found',
          message: 'Checklist template not found.',
          statusCode: 404,
        })
      }
      return renderPug('tasks/template_editor.pug', {
        title: `Edit ${template.title}`,
        activeTasksTab: 'templates',
        template,
        locations: listLocations(),
        availableTags: listAllInventoryTags(),
        recipeCategories: listCategories(),
        linkOptions: getLinkOptions(),
        canManage: true,
      })
    },
    { beforeHandle: requirePermission('tasks:manage', '/tasks') },
  )
