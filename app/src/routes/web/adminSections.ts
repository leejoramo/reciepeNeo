/**
 * @file Admin Section & Folder Manager UI routes (`/admin/sections`), protected by `content:manage`.
 * Allows creating new top-level content sections and updating `_folder.json` settings
 * (title, description, default view, path strategy, allowed types, nav order, and visibility).
 */

import fs from 'node:fs'
import path from 'node:path'
import { Elysia } from 'elysia'
import { recordAuditEvent } from '@/auth/auditService'
import {
  grantRole,
  listRbacOverview,
  type RoleGrantRecord,
  revokeRoleGrant,
} from '@/auth/rbacService'
import { buildAppUrl, getConfig } from '@/config'
import { userHasPermissionForScope } from '@/content/contentService'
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
import { listContentTypes } from '@/content/typeRegistry'
import type { FolderConfig, PathStrategy, RawFolderConfig } from '@/content/types'
import { listViews } from '@/content/viewRegistry'
import { type AuthUser, requirePermission } from '@/guards/auth'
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

/**
 * Elysia router mounted for `/admin/sections`.
 */
export const webAdminSectionRoutes = new Elysia({ prefix: '/admin/sections' })
  .get(
    '/',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      const sections = listSections()
      const contentTypes = listContentTypes()
      const folderViews = listViews('folder')
      const openSectionId =
        typeof ctx.query.open === 'string' ? ctx.query.open.trim().toLowerCase() : ''
      const canAdminUsers = userHasPermissionForScope(user, 'admin:users', '/admin/users')

      let users: ReturnType<typeof listRbacOverview>['users'] = []
      let groups: ReturnType<typeof listRbacOverview>['groups'] = []
      let roles: ReturnType<typeof listRbacOverview>['roles'] = []
      const grantsByScope: Record<string, RoleGrantRecord[]> = {}

      if (canAdminUsers) {
        const overview = listRbacOverview()
        users = overview.users.filter((u) => u.is_active)
        groups = overview.groups
        roles = overview.roles
        const sectionScopes = new Set(sections.map((s) => s.scopePath))
        for (const g of overview.grants) {
          if (sectionScopes.has(g.scope_path)) {
            if (!grantsByScope[g.scope_path]) {
              grantsByScope[g.scope_path] = []
            }
            grantsByScope[g.scope_path].push(g)
          }
        }
      }

      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('admin_sections.pug', {
        title: 'Content Sections',
        sections,
        contentTypes,
        folderViews,
        openSectionId,
        iconOptions: SECTION_ICON_OPTIONS,
        canAdminUsers,
        users,
        groups,
        roles,
        grantsByScope,
      })
    },
    { beforeHandle: requirePermission('content:manage') },
  )
  .post(
    '/create',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const title = typeof body.title === 'string' ? body.title.trim() : ''
      const rawSlug = typeof body.slug === 'string' && body.slug.trim() ? body.slug.trim() : title
      const slug = slugify(rawSlug)

      if (!title || !slug) {
        return redirectWithFlash(
          buildAppUrl('/admin/sections'),
          'Section title and valid slug are required.',
          'error',
        )
      }
      if (isReservedSectionSlug(slug)) {
        return redirectWithFlash(
          buildAppUrl('/admin/sections'),
          `The slug "${slug}" is reserved by an application route. Choose another name.`,
          'error',
        )
      }
      if (getSection(slug)) {
        return redirectWithFlash(
          buildAppUrl('/admin/sections'),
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

      return redirectWithFlash(
        buildAppUrl('/admin/sections'),
        `Created section "${title}" at /${slug}.`,
        'success',
      )
    },
    { beforeHandle: requirePermission('content:manage') },
  )
  .post(
    '/:sectionId/update',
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

      return redirectWithFlash(
        buildAppUrl(
          `/admin/sections?open=${encodeURIComponent(sectionId)}#sec-${encodeURIComponent(sectionId)}`,
        ),
        `Updated section "${title}".`,
        'success',
      )
    },
    { beforeHandle: requirePermission('content:manage') },
  )
  .post(
    '/reorder',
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
    { beforeHandle: requirePermission('content:manage') },
  )
  .post(
    '/:sectionId/grants',
    (ctx) => {
      const actor = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const sectionId = ctx.params.sectionId.trim().toLowerCase()
      const existing = getSection(sectionId)
      if (!existing) {
        ctx.set.status = 404
        return 'Section not found'
      }

      const body = (ctx.body ?? {}) as Record<string, unknown>
      const principalRaw = typeof body.principal === 'string' ? body.principal.trim() : ''
      const roleName = typeof body.roleName === 'string' ? body.roleName.trim() : ''
      const [principalType, principalIdStr] = principalRaw.split(':')
      const principalId = Number(principalIdStr)

      if (
        (principalType !== 'user' && principalType !== 'group') ||
        !Number.isInteger(principalId) ||
        principalId <= 0 ||
        !roleName
      ) {
        return redirectWithFlash(
          buildAppUrl(
            `/admin/sections?open=${encodeURIComponent(sectionId)}#sec-${encodeURIComponent(sectionId)}`,
          ),
          'Select a valid user or group and a role.',
          'error',
        )
      }

      grantRole(principalType, principalId, roleName, existing.scopePath)
      recordAuditEvent({
        actorUserId: actor && actor.id > 0 ? actor.id : null,
        actorUsername: actor?.username || 'system',
        eventType: 'rbac_grant_added',
        target: `${principalType}:${principalId}`,
        details: { roleName, scopePath: existing.scopePath },
      })

      return redirectWithFlash(
        buildAppUrl(
          `/admin/sections?open=${encodeURIComponent(sectionId)}#sec-${encodeURIComponent(sectionId)}`,
        ),
        `Granted ${roleName} on ${existing.scopePath}.`,
        'success',
      )
    },
    { beforeHandle: requirePermission('admin:users') },
  )
  .post(
    '/:sectionId/grants/:grantId/revoke',
    (ctx) => {
      const actor = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const sectionId = ctx.params.sectionId.trim().toLowerCase()
      const grantId = Number(ctx.params.grantId)
      if (!Number.isInteger(grantId) || grantId <= 0) {
        ctx.set.status = 400
        return 'Invalid grant ID'
      }

      revokeRoleGrant(grantId)
      recordAuditEvent({
        actorUserId: actor && actor.id > 0 ? actor.id : null,
        actorUsername: actor?.username || 'system',
        eventType: 'rbac_grant_revoked',
        target: `grant:${grantId}`,
        details: { sectionId },
      })

      return redirectWithFlash(
        buildAppUrl(
          `/admin/sections?open=${encodeURIComponent(sectionId)}#sec-${encodeURIComponent(sectionId)}`,
        ),
        'Revoked section permission grant.',
        'info',
      )
    },
    { beforeHandle: requirePermission('admin:users') },
  )
