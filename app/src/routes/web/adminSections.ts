/**
 * @file Admin Section & Folder Manager UI routes (`/admin/sections`), protected by `content:manage`.
 * Allows creating new top-level content sections and updating `_folder.json` settings
 * (title, description, default view, path strategy, allowed types, nav order, and visibility).
 */

import fs from 'node:fs'
import path from 'node:path'
import { Elysia } from 'elysia'
import { buildAppUrl, getConfig } from '@/config'
import { resolveGitAuthor } from '@/content/gitOperations'
import {
  FOLDER_CONFIG_FILENAME,
  getSection,
  isReservedSectionSlug,
  listSections,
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
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      const sections = listSections()
      const contentTypes = listContentTypes()
      const folderViews = listViews('folder')

      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('admin_sections.pug', {
        title: 'Content Sections',
        sections,
        contentTypes,
        folderViews,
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
      const navOrder = Number.parseInt(String(body.navOrder ?? '60'), 10)
      const description = typeof body.description === 'string' ? body.description.trim() : ''
      const showInNav = body.showInNav !== '0' && body.showInNav !== 'false'

      const contentRoot = getConfig().contentDir
      const sectionDir = resolveSafeContentPath(contentRoot, slug)
      const cfg: RawFolderConfig = {
        title,
        description,
        view,
        pathStrategy,
        allowedTypes,
        defaultType: allowedTypes[0] || 'page',
        sortBy: pathStrategy === 'date' ? 'date_desc' : 'title',
        navOrder: Number.isFinite(navOrder) ? navOrder : 60,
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
      const navOrder = Number.parseInt(String(body.navOrder ?? existing.navOrder), 10)
      const showInNav = body.showInNav === '1' || body.showInNav === 'on' || body.showInNav === 'true'

      await writeFolderConfig(
        existing.dirPath,
        {
          ...currentRaw,
          title,
          description,
          view,
          allowedTypes,
          defaultType: allowedTypes.includes(existing.defaultType)
            ? existing.defaultType
            : allowedTypes[0] || 'page',
          navOrder: Number.isFinite(navOrder) ? navOrder : existing.navOrder,
          showInNav,
        },
        `Update section /${sectionId} configuration`,
        resolveGitAuthor(user),
      )

      return redirectWithFlash(
        buildAppUrl('/admin/sections'),
        `Updated section "${title}".`,
        'success',
      )
    },
    { beforeHandle: requirePermission('content:manage') },
  )
