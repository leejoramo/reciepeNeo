/**
 * @file Navigation & Permissions Manager UI routes (`/admin/navigation`), protected by
 * `content:manage` on `'/'`.
 *
 * Unifies management of:
 * 1. Content Sections (`_folder.json` settings, drag-and-drop nav ordering, and inline Direct Permissions).
 * 2. System & Tools Areas (`systemAreas.ts` registry, SQLite `system_settings` `showInNav` toggles,
 *    and inline Direct Permissions filtered by the signed-in admin's own permissions & role rank).
 */

import fs from 'node:fs'
import path from 'node:path'
import { Elysia } from 'elysia'
import { recordAuditEvent } from '@/auth/auditService'
import {
  canActorManageGroup,
  canActorManageRole,
  getRoleGrantById,
  getRoleRank,
  grantRole,
  listRbacOverview,
  type RoleGrantRecord,
  revokeRoleGrant,
  wouldRemoveLastSuperUser,
} from '@/auth/rbacService'
import { buildAppUrl, getConfig } from '@/config'
import { resolveGitAuthor } from '@/content/gitOperations'
import {
  FOLDER_CONFIG_FILENAME,
  getSection,
  isReservedSectionSlug,
  listSections,
  normalizeSectionIcon,
  reorderSections,
  SECTION_ICON_OPTIONS,
  writeFolderConfig,
} from '@/content/sectionRegistry'
import {
  getSystemAreaById,
  getSystemAreaByScope,
  listSystemAreas,
  setSystemAreaNavVisibility,
} from '@/content/systemAreas'
import { listContentTypes } from '@/content/typeRegistry'
import type { FolderConfig, PathStrategy, RawFolderConfig } from '@/content/types'
import { listViews } from '@/content/viewRegistry'
import {
  type AuthUser,
  requirePermission,
  userHasPermissionForScope,
} from '@/guards/auth'
import {
  getUpdatesLookbackDays,
  setUpdatesLookbackDays,
} from '@/modules/notifications/contentViewsService'
import { getSystemSetting, setSystemSetting } from '@/database/systemSettings'
import { redirectWithFlash } from '@/utils/flash'
import { resolveSafeContentPath, slugify } from '@/utils/pathSafety'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

function parseAllowedTypes(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((v) => String(v).trim().toLowerCase()).filter(Boolean)
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw
      .split(',')
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean)
  }
  return ['page']
}

function redirectToCard(cardId: string, message: string, type: 'success' | 'info' | 'warning' | 'error') {
  return redirectWithFlash(
    buildAppUrl(`/admin/navigation?open=${encodeURIComponent(cardId)}#${encodeURIComponent(cardId)}`),
    message,
    type,
  )
}

/**
 * Elysia router mounted for `/admin/navigation`.
 */
export const webAdminNavigationRoutes = new Elysia({ prefix: '/admin/navigation' })
  .get(
    '/',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      const sections = listSections()
      // Only expose System & Tools cards that the signed-in admin has permission to manage
      const systemAreas = listSystemAreas().filter((area) =>
        userHasPermissionForScope(user, area.permission, area.scopePath),
      )
      const contentTypes = listContentTypes()
      const folderViews = listViews('folder')
      const openCardId =
        typeof ctx.query.open === 'string' ? ctx.query.open.trim().toLowerCase() : ''
      const canAdminUsers = userHasPermissionForScope(user, 'admin:users', '/admin/users')

      let users: ReturnType<typeof listRbacOverview>['users'] = []
      let groups: ReturnType<typeof listRbacOverview>['groups'] = []
      let ladderRoles: ReturnType<typeof listRbacOverview>['roles'] = []
      const grantsByScope: Record<string, Array<RoleGrantRecord & { canRevoke: boolean }>> = {}

      if (canAdminUsers) {
        const overview = listRbacOverview()
        users = overview.users.filter((u) => u.is_active)
        groups = overview.groups.filter((g) => canActorManageGroup(user, g.id))
        // Ladder dropdown on Content Sections & Inventory: Reader -> Publisher (strictly < CMS Manager rank)
        ladderRoles = overview.roles.filter(
          (r) => getRoleRank(r.name) >= 10 && getRoleRank(r.name) <= 40 && canActorManageRole(user, r.name, '/'),
        )
        const trackedScopes = new Set<string>([
          ...sections.map((s) => s.scopePath),
          ...systemAreas.map((a) => a.scopePath),
        ])
        for (const g of overview.grants) {
          if (trackedScopes.has(g.scope_path)) {
            if (!grantsByScope[g.scope_path]) {
              grantsByScope[g.scope_path] = []
            }
            grantsByScope[g.scope_path].push({
              ...g,
              canRevoke: canActorManageRole(user, g.role_name, g.scope_path),
            })
          }
        }
      }

      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('admin_navigation.pug', {
        title: 'Navigation & Permissions',
        sections,
        systemAreas,
        contentTypes,
        folderViews,
        openCardId,
        iconOptions: SECTION_ICON_OPTIONS,
        canAdminUsers,
        users,
        groups,
        ladderRoles,
        grantsByScope,
        updatesLookbackDays: getUpdatesLookbackDays(),
        tasksRolloverHour: Number.parseInt(getSystemSetting('tasks_day_rollover_hour', '4'), 10) || 4,
        tasksPollSeconds: Number.parseInt(getSystemSetting('tasks_poll_seconds', '30'), 10) || 30,
      })
    },
    { beforeHandle: requirePermission('content:manage', '/') },
  )
  .post(
    '/sections/create',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const title = typeof body.title === 'string' ? body.title.trim() : ''
      const rawSlug = typeof body.slug === 'string' && body.slug.trim() ? body.slug.trim() : title
      const slug = slugify(rawSlug)

      if (!title || !slug) {
        return redirectWithFlash(
          buildAppUrl('/admin/navigation'),
          'Section title and valid slug are required.',
          'error',
        )
      }
      if (isReservedSectionSlug(slug)) {
        return redirectWithFlash(
          buildAppUrl('/admin/navigation'),
          `The slug "${slug}" is reserved by an application route. Choose another name.`,
          'error',
        )
      }
      if (getSection(slug)) {
        return redirectWithFlash(
          buildAppUrl('/admin/navigation'),
          `Section "/${slug}" already exists.`,
          'warning',
        )
      }

      const pathStrategy = (
        typeof body.pathStrategy === 'string' ? body.pathStrategy.trim().toLowerCase() : 'nested'
      ) as PathStrategy
      const view = (
        typeof body.view === 'string' && body.view.trim() ? body.view.trim().toLowerCase() : 'tree'
      ) as FolderConfig['view']
      const allowedTypes = parseAllowedTypes(body.allowedTypes)
      const existingCount = listSections().length
      const navOrder = Number.parseInt(String(body.navOrder ?? (existingCount + 1) * 10), 10)
      const description = typeof body.description === 'string' ? body.description.trim() : ''
      const icon = normalizeSectionIcon(body.icon)
      const showInNav = body.showInNav !== '0' && body.showInNav !== 'false'

      const contentRoot = getConfig().contentDir
      const sectionDir = resolveSafeContentPath(contentRoot, slug)
      const cfg: RawFolderConfig = {
        title,
        description,
        icon,
        view,
        pathStrategy,
        allowedTypes,
        defaultType: allowedTypes[0] || 'page',
        sortBy: pathStrategy === 'date' ? 'date_desc' : 'title',
        navOrder: Number.isFinite(navOrder) ? navOrder : (existingCount + 1) * 10,
        showInNav,
      }

      await writeFolderConfig(
        sectionDir,
        cfg,
        `Create content section /${slug}`,
        resolveGitAuthor(user),
      )

      return redirectToCard(`sec-${slug}`, `Created section "${title}" at /${slug}.`, 'success')
    },
    { beforeHandle: requirePermission('content:manage', '/') },
  )
  .post(
    '/sections/reorder',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const order = Array.isArray(body.order)
        ? body.order.map((v) => String(v).trim().toLowerCase()).filter(Boolean)
        : []
      if (order.length === 0) {
        ctx.set.status = 400
        return { error: 'order array is required' }
      }
      const persisted = await reorderSections(order, resolveGitAuthor(user))
      return { ok: true, order: persisted }
    },
    { beforeHandle: requirePermission('content:manage', '/') },
  )
  .post(
    '/sections/:sectionId/update',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const sectionId = ctx.params.sectionId.trim().toLowerCase()
      const existing = getSection(sectionId)
      if (!existing) {
        ctx.set.status = 404
        return 'Section not found'
      }

      const body = (ctx.body ?? {}) as Record<string, unknown>
      const cfgPath = path.join(existing.dirPath, FOLDER_CONFIG_FILENAME)
      let currentRaw: RawFolderConfig = {}
      if (fs.existsSync(cfgPath)) {
        try {
          currentRaw = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as RawFolderConfig
        } catch {
          currentRaw = {}
        }
      }

      const title =
        typeof body.title === 'string' && body.title.trim() ? body.title.trim() : existing.title
      const description =
        typeof body.description === 'string' ? body.description.trim() : existing.description
      const view = (
        typeof body.view === 'string' && body.view.trim()
          ? body.view.trim().toLowerCase()
          : existing.view
      ) as FolderConfig['view']
      const allowedTypes = body.allowedTypes ? parseAllowedTypes(body.allowedTypes) : existing.allowedTypes
      const icon = body.icon !== undefined ? normalizeSectionIcon(body.icon) : existing.icon
      const showInNav = body.showInNav === '1' || body.showInNav === 'on' || body.showInNav === 'true'

      await writeFolderConfig(
        existing.dirPath,
        {
          ...currentRaw,
          title,
          description,
          icon,
          view,
          allowedTypes,
          defaultType: allowedTypes.includes(existing.defaultType)
            ? existing.defaultType
            : allowedTypes[0] || 'page',
          navOrder: existing.navOrder,
          showInNav,
        },
        `Update section /${sectionId} configuration`,
        resolveGitAuthor(user),
      )

      return redirectToCard(`sec-${sectionId}`, `Updated section "${title}".`, 'success')
    },
    { beforeHandle: requirePermission('content:manage', '/') },
  )
  .post(
    '/areas/:areaId/update',
    (ctx) => {
      const actor = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const areaId = ctx.params.areaId.trim().toLowerCase()
      const area = getSystemAreaById(areaId)
      if (!area) {
        ctx.set.status = 404
        return 'System area not found'
      }
      // Enforce that a CMS Manager cannot alter visibility of Root-only areas (Health, Logs, Export ZIP)
      if (!userHasPermissionForScope(actor, area.permission, area.scopePath)) {
        ctx.set.status = 403
        return `Forbidden: missing permission to manage "${area.title}"`
      }

      const body = (ctx.body ?? {}) as Record<string, unknown>
      const showInNav = body.showInNav === '1' || body.showInNav === 'on' || body.showInNav === 'true'
      setSystemAreaNavVisibility(area.id, showInNav)

      recordAuditEvent({
        actorUserId: actor && actor.id > 0 ? actor.id : null,
        actorUsername: actor?.username || 'system',
        eventType: 'nav_area_updated',
        target: area.id,
        details: { showInNav },
      })

      return redirectToCard(
        `area-${area.id}`,
        `${area.title} ${showInNav ? 'will appear in navigation' : 'hidden from navigation'}.`,
        'success',
      )
    },
    { beforeHandle: requirePermission('content:manage', '/') },
  )
  .post(
    '/settings/updates-lookback',
    (ctx) => {
      const actor = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const rawDays = Number.parseInt(String(body.updatesLookbackDays ?? ''), 10)
      if (!Number.isFinite(rawDays) || rawDays < 1 || rawDays > 365) {
        return redirectWithFlash(
          buildAppUrl('/admin/navigation#updates-lookback-settings'),
          'Lookback window must be between 1 and 365 days.',
          'error',
        )
      }
      const saved = setUpdatesLookbackDays(rawDays)
      recordAuditEvent({
        actorUserId: actor && actor.id > 0 ? actor.id : null,
        actorUsername: actor?.username || 'system',
        eventType: 'updates_lookback_updated',
        target: 'updates_lookback_days',
        details: { days: saved },
      })
      return redirectWithFlash(
        buildAppUrl('/admin/navigation#updates-lookback-settings'),
        `Updated homepage lookback window to ${saved} days.`,
        'success',
      )
    },
    { beforeHandle: requirePermission('content:manage', '/') },
  )
  .post(
    '/grants',
    (ctx) => {
      const actor = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const scopePath = typeof body.scopePath === 'string' ? body.scopePath.trim() : ''
      const cardId = typeof body.cardId === 'string' && body.cardId.trim() ? body.cardId.trim() : ''
      const principalRaw = typeof body.principal === 'string' ? body.principal.trim() : ''
      const requestedRole = typeof body.roleName === 'string' ? body.roleName.trim() : ''
      const [principalType, principalIdStr] = principalRaw.split(':')
      const principalId = Number(principalIdStr)

      // Validate target scope is either a registered Content Section or a delegatable System Area
      const sectionSlug = scopePath.replace(/^\/+/, '').toLowerCase()
      const targetSection = !sectionSlug.includes('/') ? getSection(sectionSlug) : undefined
      const targetArea = getSystemAreaByScope(scopePath)

      if (!targetSection && !targetArea) {
        ctx.set.status = 400
        return 'Invalid target scope'
      }

      let effectiveRole = requestedRole
      let effectiveScope = scopePath
      let targetCardId = cardId

      if (targetArea) {
        effectiveScope = targetArea.scopePath
        targetCardId = targetCardId || `area-${targetArea.id}`
        // Actor must have permission for the target area itself
        if (!userHasPermissionForScope(actor, targetArea.permission, targetArea.scopePath)) {
          ctx.set.status = 403
          return `Forbidden: cannot manage permissions for "${targetArea.title}"`
        }
        if (targetArea.grantMode === 'role-gated') {
          ctx.set.status = 403
          return 'Forbidden: role-gated admin areas are managed via /admin/users'
        }
        if (targetArea.grantMode === 'access') {
          // Binary tool areas always grant Reader (Access)
          effectiveRole = 'Reader'
        }
      } else if (targetSection) {
        effectiveScope = targetSection.scopePath
        targetCardId = targetCardId || `sec-${targetSection.sectionId}`
      }

      if (
        (principalType !== 'user' && principalType !== 'group') ||
        !Number.isInteger(principalId) ||
        principalId <= 0 ||
        !effectiveRole
      ) {
        return redirectToCard(targetCardId, 'Select a valid user or group and role.', 'error')
      }

      // Enforce non-escalation: cannot grant roles >= actor's rank or > Publisher on section/area cards
      if (
        getRoleRank(effectiveRole) > 40 ||
        !canActorManageRole(actor, effectiveRole, effectiveScope)
      ) {
        ctx.set.status = 403
        return `Forbidden: cannot grant role "${effectiveRole}" on "${effectiveScope}"`
      }
      if (principalType === 'group' && !canActorManageGroup(actor, principalId)) {
        ctx.set.status = 403
        return 'Forbidden: cannot modify grants on a privileged group'
      }

      grantRole(principalType, principalId, effectiveRole, effectiveScope)
      recordAuditEvent({
        actorUserId: actor && actor.id > 0 ? actor.id : null,
        actorUsername: actor?.username || 'system',
        eventType: 'rbac_grant_added',
        target: `${principalType}:${principalId}`,
        details: { roleName: effectiveRole, scopePath: effectiveScope },
      })

      return redirectToCard(
        targetCardId,
        `Granted ${effectiveRole} on ${effectiveScope}.`,
        'success',
      )
    },
    { beforeHandle: requirePermission('admin:users', '/admin/users') },
  )
  .post(
    '/grants/:grantId/revoke',
    (ctx) => {
      const actor = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const grantId = Number(ctx.params.grantId)
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const cardId = typeof body.cardId === 'string' ? body.cardId.trim() : ''

      if (!Number.isInteger(grantId) || grantId <= 0) {
        ctx.set.status = 400
        return 'Invalid grant ID'
      }

      const existingGrant = getRoleGrantById(grantId)
      if (existingGrant) {
        const targetArea = getSystemAreaByScope(existingGrant.scope_path)
        if (targetArea && !userHasPermissionForScope(actor, targetArea.permission, targetArea.scopePath)) {
          ctx.set.status = 403
          return `Forbidden: cannot manage permissions for "${targetArea.title}"`
        }
        if (!canActorManageRole(actor, existingGrant.role_name, existingGrant.scope_path)) {
          ctx.set.status = 403
          return `Forbidden: cannot revoke role "${existingGrant.role_name}"`
        }
        if (wouldRemoveLastSuperUser({ type: 'revoke_grant', grantId })) {
          return redirectToCard(
            cardId,
            'Cannot revoke the last active Root Super User grant.',
            'error',
          )
        }
      }

      revokeRoleGrant(grantId)
      recordAuditEvent({
        actorUserId: actor && actor.id > 0 ? actor.id : null,
        actorUsername: actor?.username || 'system',
        eventType: 'rbac_grant_revoked',
        target: `grant:${grantId}`,
        details: { cardId },
      })

      return redirectToCard(cardId, 'Revoked permission grant.', 'info')
    },
    { beforeHandle: requirePermission('admin:users', '/admin/users') },
  )
  .post(
    '/settings/tasks',
    (ctx) => {
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const rollover = Number.parseInt(String(body.tasksRolloverHour ?? '4'), 10)
      const poll = Number.parseInt(String(body.tasksPollSeconds ?? '30'), 10)
      if (!Number.isInteger(rollover) || rollover < 0 || rollover > 23) {
        return redirectWithFlash(
          buildAppUrl('/admin/navigation#tasks-settings'),
          'Business day rollover hour must be between 0 and 23.',
          'error',
        )
      }
      if (!Number.isInteger(poll) || poll < 10 || poll > 300) {
        return redirectWithFlash(
          buildAppUrl('/admin/navigation#tasks-settings'),
          'Refresh poll interval must be between 10 and 300 seconds.',
          'error',
        )
      }
      setSystemSetting('tasks_day_rollover_hour', String(rollover))
      setSystemSetting('tasks_poll_seconds', String(poll))
      return redirectWithFlash(
        buildAppUrl('/admin/navigation#tasks-settings'),
        `Saved Tasks settings (${rollover}:00 MT rollover, ${poll}s refresh).`,
        'success',
      )
    },
    { beforeHandle: requirePermission('content:manage', '/') },
  )
