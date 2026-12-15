/**
 * @file Generic Plone-Lite Web UI & Image Router (`webContentRoutes`) serving all schema-driven
 * content sections discovered under `config.contentDir` (`blog`, `policies`, `operating`,
 * `maintenance`, and future custom sections).
 *
 * Supports arbitrary-depth folders, `defaultPage`, reusable Folder & Item Views (`ViewRegistry`
 * + `?view=` preview + `Display ▾` persistence), Plone `Contents` reordering, `+ New Folder`
 * (`content:manage`), schema-driven editing & moves, workflow transitions, and Comments/Confirmations.
 */

import fs from 'node:fs'
import path from 'node:path'
import { Elysia } from 'elysia'
import { buildUserAvatarUrl } from '@/auth/avatarService'
import { buildAppUrl, getConfig } from '@/config'
import { getDatabase } from '@/database/sqlite'
import {
  applyBundleMediaFormUpdate,
  buildBundleMediaEditorItems,
  deleteBundleAttachment,
  getAttachmentMimeType,
  listBundleAttachments,
  saveBundleAttachment,
} from '@/content/attachmentService'
import {
  buildBundleContentId,
  buildSectionTree,
  deleteBundleItem,
  getBundleItem,
  listSectionItems,
  resolveSectionPath,
  saveBundleItem,
} from '@/content/bundleStorage'
import {
  applyReadonlyFieldProtection,
  canReadContentItem,
  getEffectiveRolesForContent,
  isRevisionCurrent,
  scopeFor,
  userHasPermissionForScope,
} from '@/content/contentService'
import { resolveGitAuthor } from '@/content/gitOperations'
import { renderMarkdownHtml } from '@/content/markdown'
import {
  FOLDER_CONFIG_FILENAME,
  getSection,
  resolveFolderConfig,
  sortFolderChildren,
  writeFolderConfig,
} from '@/content/sectionRegistry'
import { getContentType } from '@/content/typeRegistry'
import type { ContentTreeNode, FolderConfig, RawFolderConfig, StoredContentItem } from '@/content/types'
import { listViews, resolveEffectiveView } from '@/content/viewRegistry'
import { type AuthUser, requirePermission } from '@/guards/auth'
import { listRenderedComments } from '@/modules/comments/commentsService'
import {
  applyEditorConfirmation,
  listEditorConfirmationTargets,
} from '@/modules/comments/editorConfirmation'
import { getAuthorInitials, groupCommentThreads } from '@/modules/comments/parser'
import { recordUserContentView } from '@/modules/notifications/contentViewsService'
import { createEmptySchemaValues, extractSchemaFormValues } from '@/schemaEngine/formValues'
import { getSchemaWidgetScripts, renderSchemaFields } from '@/schemaEngine/htmlBuilder'
import {
  getAllowedActions,
  normalizeWorkflowState,
  resolveWorkflowAction,
} from '@/schemaEngine/workflowEngine'
import { validateSubmission } from '@/shared/schema-builder'
import { redirectWithFlash } from '@/utils/flash'
import { resolveSafeContentPath, slugify } from '@/utils/pathSafety'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
}

function parseWildcardSegments(rawWildcard: string | undefined): string[] {
  if (!rawWildcard) {
    return []
  }
  return rawWildcard
    .split('/')
    .map((s) => {
      try {
        return decodeURIComponent(s).trim()
      } catch {
        return s.trim()
      }
    })
    .filter(Boolean)
}

interface AuthorPillProfile {
  displayName: string
  avatarUrl: string | null
  initials: string
}

function loadAuthorProfileMap(): Map<string, AuthorPillProfile> {
  const map = new Map<string, AuthorPillProfile>()
  try {
    const rows = getDatabase()
      .query<{ id: number; username: string; display_name: string; avatar_version: number }, []>(
        'SELECT id, lower(username) AS username, display_name, avatar_version FROM users',
      )
      .all()
    for (const row of rows) {
      const displayName = (row.display_name || row.username).trim()
      map.set(row.username, {
        displayName,
        avatarUrl: buildUserAvatarUrl(row.id, row.avatar_version),
        initials: getAuthorInitials(displayName, row.username),
      })
    }
  } catch {
    // Fallback to raw username if DB is unavailable
  }
  return map
}

function resolveAuthorProfile(
  rawAuthor: string | undefined | null,
  authorMap: Map<string, AuthorPillProfile>,
): AuthorPillProfile | null {
  const trimmed = (rawAuthor || '').trim()
  if (!trimmed) {
    return null
  }
  const found = authorMap.get(trimmed.toLowerCase())
  if (found) {
    return found
  }
  return {
    displayName: trimmed,
    avatarUrl: null,
    initials: getAuthorInitials(trimmed, trimmed),
  }
}

function formatEntryDateMmDdYyyy(publishedAt?: string | null, updatedAt?: string | null): string {
  const raw = (publishedAt || '').trim()
  const isoDateOnly = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (isoDateOnly) {
    return `${isoDateOnly[2]}-${isoDateOnly[3]}-${isoDateOnly[1]}`
  }
  const candidate = raw || (updatedAt || '').trim()
  if (!candidate) {
    return ''
  }
  const d = new Date(candidate)
  if (Number.isNaN(d.getTime())) {
    return raw
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Denver',
    month: '2-digit',
    day: '2-digit',
    year: 'numeric',
  }).formatToParts(d)
  const mm = parts.find((p) => p.type === 'month')?.value || ''
  const dd = parts.find((p) => p.type === 'day')?.value || ''
  const yyyy = parts.find((p) => p.type === 'year')?.value || ''
  return mm && dd && yyyy ? `${mm}-${dd}-${yyyy}` : raw
}

function buildBreadcrumbs(
  section: FolderConfig,
  folderSegments: string[],
  itemTitle?: string,
): Array<{ label: string; href?: string }> {
  const crumbs: Array<{ label: string; href?: string }> = [
    { label: 'Home', href: '/' },
    { label: section.title, href: `/${section.sectionId}` },
  ]
  const acc: string[] = []
  for (const seg of folderSegments) {
    acc.push(seg)
    const sub = resolveFolderConfig(section, acc)
    crumbs.push({ label: sub.title, href: `/${section.sectionId}/${acc.join('/')}` })
  }
  if (itemTitle) {
    crumbs.push({ label: itemTitle })
  }
  return crumbs
}

function collectFolderOptions(
  section: FolderConfig,
  user: AuthUser | null | undefined,
): Array<{ value: string; label: string }> {
  const opts: Array<{ value: string; label: string }> = [
    { value: '', label: `${section.title} (Root)` },
  ]
  const walk = (nodes: ContentTreeNode[], prefix: string): void => {
    for (const node of nodes) {
      if (node.kind === 'folder') {
        const label = prefix ? `${prefix} › ${node.title}` : node.title
        opts.push({ value: node.relativePath, label })
        walk(node.children, label)
      }
    }
  }
  walk(buildSectionTree(section.sectionId, user), '')
  return opts
}

function findOutlineNodes(nodes: ContentTreeNode[], folderRelPath: string): ContentTreeNode[] {
  if (!folderRelPath) {
    return nodes
  }
  for (const node of nodes) {
    if (node.kind === 'folder') {
      if (node.relativePath === folderRelPath) {
        return node.children
      }
      if (folderRelPath.startsWith(`${node.relativePath}/`)) {
        return findOutlineNodes(node.children, folderRelPath)
      }
    }
  }
  return []
}

function buildAddTypesList(
  section: FolderConfig,
  folder: FolderConfig,
): Array<{ id: string; label: string; href: string }> {
  const folderQuery = folder.relativePath
    ? `&folder=${encodeURIComponent(folder.relativePath)}`
    : ''
  const out: Array<{ id: string; label: string; href: string }> = []
  for (const typeId of folder.allowedTypes) {
    const mod = getContentType(typeId)
    if (mod) {
      out.push({
        id: mod.id,
        label: mod.label,
        href: `/${section.sectionId}/new?type=${encodeURIComponent(mod.id)}${folderQuery}`,
      })
    }
  }
  return out
}

function buildCommentsOptsForItem(
  user: AuthUser | null | undefined,
  item: StoredContentItem,
): Record<string, unknown> {
  const isArchived = item.status.trim().toLowerCase() === 'archived'
  const parent = {
    contentType: item.sectionId,
    contentId: item.contentId,
    title: item.title,
    scopePath: item.scopePath,
    status: item.status,
    author: item.author,
    isArchived,
    viewUrl: buildAppUrl(item.pathUrl),
  }
  const rendered = listRenderedComments(user, parent)
  const { visibleThreads, olderResolvedThreads } = groupCommentThreads(rendered)
  const viewerInitials = user
    ? getAuthorInitials(user.displayName || user.username, user.username)
    : 'ME'

  return {
    contentType: item.sectionId,
    contentId: item.contentId,
    contentStatus: item.status,
    totalCount: rendered.length,
    visibleThreads,
    olderResolvedThreads,
    viewerInitials,
    canPost: !isArchived && Boolean(user),
    isArchived,
  }
}

function formatMonthLabel(year: string, month: string): string {
  const idx = Number.parseInt(month, 10) - 1
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${names[idx] || month} ${year}`
}

function renderFolderPage(
  renderPug: RenderFn,
  user: AuthUser | null | undefined,
  section: FolderConfig,
  folder: FolderConfig,
  defaultItem: StoredContentItem | undefined,
  query: Record<string, string | undefined>,
): string {
  const folderUrl = folder.relativePath
    ? `/${section.sectionId}/${folder.relativePath}`
    : `/${section.sectionId}`
  const isContentsMode = query.contents === '1'
  const canCreate = userHasPermissionForScope(user, 'content:create', folder.scopePath)
  const canEdit = userHasPermissionForScope(user, 'content:edit', folder.scopePath)
  const canManage = userHasPermissionForScope(user, 'content:manage', folder.scopePath)
  const isAdminUsers = userHasPermissionForScope(user, 'admin:users', '/')

  const folderViews = listViews('folder', folder.allowedViews)
  const effectiveView = resolveEffectiveView('folder', {
    persistedView: folder.view,
    queryView: query.view,
    allowedViews: folder.allowedViews,
    fallbackView: section.view,
  })

  const treeNodes = buildSectionTree(section.sectionId, user)
  const outlineNodes = findOutlineNodes(treeNodes, folder.relativePath)
  const showSidebar = section.pathStrategy === 'nested' || effectiveView.id === 'tree'

  const editorial = {
    activeTab: isContentsMode ? 'contents' : 'view',
    viewHref: folderUrl,
    contentsHref: `${folderUrl}?contents=1`,
    canCreate,
    canEdit,
    canManage,
    addTypes: buildAddTypesList(section, folder),
    newFolderHref:
      section.pathStrategy === 'nested' ? `${folderUrl}?contents=1&newFolder=1` : undefined,
    displayViews: folderViews,
    currentViewId: effectiveView.id,
    currentViewLabel: effectiveView.label,
    displayAction: `/${section.sectionId}/display`,
    targetKind: 'folder',
    targetPath: folder.relativePath,
    permissionsHref: isAdminUsers
      ? `/admin/users?scope=${encodeURIComponent(folder.scopePath)}`
      : undefined,
  }

  const breadcrumbs = buildBreadcrumbs(
    section,
    folder.relativePath ? folder.relativePath.split('/') : [],
  )

  // 1. Plone-style Contents management view
  if (isContentsMode && (canManage || canEdit)) {
    return renderPug('content_folder_contents.pug', {
      title: `${folder.title} — Contents`,
      section,
      folder,
      breadcrumbs,
      editorial,
      showSidebar,
      treeNodes,
      currentPath: folderUrl,
      children: outlineNodes,
      canManage,
      openNewFolder: query.newFolder === '1',
    })
  }

  // 2. Journal Views (`journal` & `journal_full`)
  if (effectiveView.id === 'journal' || effectiveView.id === 'journal_full') {
    const allItems = listSectionItems(section.sectionId).filter((i) =>
      canReadContentItem(user, i.scopePath, i.status, i.author),
    )

    const monthCounts = new Map<string, { year: string; month: string; label: string; count: number }>()
    for (const it of allItems) {
      const segs = it.contentId.split('/')
      if (segs.length >= 3 && /^\d{4}$/.test(segs[0]) && /^\d{2}$/.test(segs[1])) {
        const key = `${segs[0]}/${segs[1]}`
        const cur = monthCounts.get(key)
        if (cur) {
          cur.count++
        } else {
          monthCounts.set(key, {
            year: segs[0],
            month: segs[1],
            label: formatMonthLabel(segs[0], segs[1]),
            count: 1,
          })
        }
      }
    }
    const archiveMonths = Array.from(monthCounts.values()).sort((a, b) =>
      `${b.year}/${b.month}`.localeCompare(`${a.year}/${a.month}`),
    )

    const activeArchive = folder.relativePath || ''
    const filtered = activeArchive
      ? allItems.filter((i) => i.contentId.startsWith(`${activeArchive}/`))
      : allItems

    const isFullJournal = effectiveView.id === 'journal_full'
    const authorMap = loadAuthorProfileMap()
    const entries = filtered.map((it) => {
      const authorProfile = resolveAuthorProfile(it.author, authorMap)
      const baseEntry = {
        ...it,
        authorProfile,
        authorDisplayName: authorProfile?.displayName || '',
        publishedDateDisplay: formatEntryDateMmDdYyyy(it.publishedAt, it.updatedAt),
      }
      if (!isFullJournal) {
        return baseEntry
      }
      const full = getBundleItem(section.sectionId, it.contentId)
      const rawBody = typeof full?.values.body === 'string' ? full.values.body : ''
      const galleryImages = full
        ? full.images.map((filename) => ({
            filename,
            title: filename.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' '),
            url: buildAppUrl(
              `/images/${full.sectionId}/${full.contentId}/${encodeURIComponent(filename)}`,
            ),
          }))
        : []
      const attachments = full
        ? listBundleAttachments(full.bundleDir).map((att) => ({
            ...att,
            url: buildAppUrl(
              `/files/${full.sectionId}/${full.contentId}/${encodeURIComponent(att.filename)}`,
            ),
          }))
        : []
      return {
        ...baseEntry,
        bodyHtml: renderMarkdownHtml(rawBody),
        galleryImages,
        attachments,
      }
    })

    return renderPug('content_browse_journal.pug', {
      title: folder.title,
      section,
      folder,
      breadcrumbs,
      editorial,
      entries,
      isFullJournal,
      archiveMonths,
      activeArchive,
    })
  }

  // 3. Default Item (`default_item` or tree view when defaultPage is configured and readable)
  const readableDefault =
    defaultItem &&
    canReadContentItem(user, defaultItem.scopePath, defaultItem.status, defaultItem.author)
      ? defaultItem
      : undefined
  if (effectiveView.id === 'default_item' && readableDefault) {
    const rawBody = typeof readableDefault.values.body === 'string' ? readableDefault.values.body : ''
    return renderPug('content_browse_tree.pug', {
      title: readableDefault.title,
      section,
      folder,
      breadcrumbs,
      editorial: {
        ...editorial,
        editHref: `${readableDefault.pathUrl}/edit`,
        canEdit: userHasPermissionForScope(user, 'content:edit', readableDefault.scopePath),
      },
      treeNodes,
      outlineNodes,
      currentPath: folderUrl,
      defaultItem: readableDefault,
      defaultItemHtml: renderMarkdownHtml(rawBody),
      defaultItemComments: buildCommentsOptsForItem(user, readableDefault),
    })
  }

  // 4. Tree View
  if (effectiveView.id === 'tree') {
    return renderPug('content_browse_tree.pug', {
      title: folder.title,
      section,
      folder,
      breadcrumbs,
      editorial,
      treeNodes,
      outlineNodes,
      currentPath: folderUrl,
      defaultItem: undefined,
      defaultItemHtml: '',
    })
  }

  // 5. Cards or List View
  const subFolders = outlineNodes.filter((n) => n.kind === 'folder')
  const directItems = listSectionItems(section.sectionId).filter((i) => {
    if (!canReadContentItem(user, i.scopePath, i.status, i.author)) {
      return false
    }
    return folder.relativePath ? i.folderPath === folder.relativePath : i.folderPath === ''
  })
  const sortedItems = sortFolderChildren(directItems, folder.sortBy, folder.order)

  const template = effectiveView.id === 'cards' ? 'content_browse_cards.pug' : 'content_browse_list.pug'
  return renderPug(template, {
    title: folder.title,
    section,
    folder,
    breadcrumbs,
    editorial,
    showSidebar,
    treeNodes,
    currentPath: folderUrl,
    subFolders,
    items: sortedItems,
  })
}

function renderItemDetailPage(
  renderPug: RenderFn,
  user: AuthUser | null | undefined,
  section: FolderConfig,
  folder: FolderConfig,
  item: StoredContentItem,
  query: Record<string, string | undefined>,
): string {
  const typeMod = getContentType(item.contentType)
  const allowedViews = typeMod?.allowedViews ?? ['document', 'slideshow']
  const effectiveView = resolveEffectiveView('item', {
    persistedView: item.view,
    queryView: query.view,
    allowedViews,
    fallbackView: typeMod?.defaultView ?? 'document',
  })

  const roles = getEffectiveRolesForContent(user, item.scopePath, item.author, false)
  const workflow = typeMod?.getWorkflow()
  const normalizedStatus = workflow ? normalizeWorkflowState(workflow, item.status) : item.status
  const transitions = workflow
    ? getAllowedActions(workflow, normalizedStatus, roles).filter((a) => a.nextState !== normalizedStatus)
    : []

  const canCreate = userHasPermissionForScope(user, 'content:create', folder.scopePath)
  const canEdit =
    item.status.trim().toLowerCase() !== 'archived' &&
    userHasPermissionForScope(user, 'content:edit', item.scopePath)
  const canDelete = userHasPermissionForScope(user, 'content:delete', item.scopePath)
  const isAdminUsers = userHasPermissionForScope(user, 'admin:users', '/')

  const editorial = {
    activeTab: 'view',
    viewHref: item.pathUrl,
    editHref: `${item.pathUrl}/edit`,
    canCreate,
    canEdit,
    canDelete,
    addTypes: buildAddTypesList(section, folder),
    displayViews: listViews('item', allowedViews),
    currentViewId: effectiveView.id,
    currentViewLabel: effectiveView.label,
    displayAction: `/${section.sectionId}/display`,
    targetKind: 'item',
    targetPath: item.contentId,
    statusLabel: normalizedStatus,
    transitions,
    transitionAction: `${item.pathUrl}/transition`,
    deleteAction: `${item.pathUrl}/delete`,
    permissionsHref: isAdminUsers
      ? `/admin/users?scope=${encodeURIComponent(item.scopePath)}`
      : undefined,
  }

  const folderSegments = item.folderPath ? item.folderPath.split('/').filter(Boolean) : []
  const breadcrumbs = buildBreadcrumbs(section, folderSegments, item.title)
  const showSidebar = section.pathStrategy === 'nested'
  const treeNodes = showSidebar ? buildSectionTree(section.sectionId, user) : []

  const rawBody = typeof item.values.body === 'string' ? item.values.body : ''
  const rawSafety = typeof item.values.safetyNotes === 'string' ? item.values.safetyNotes : ''

  const galleryImages = item.images.map((filename) => ({
    filename,
    title: filename.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' '),
    url: buildAppUrl(`/images/${item.sectionId}/${item.contentId}/${encodeURIComponent(filename)}`),
  }))

  const attachments = listBundleAttachments(item.bundleDir).map((att) => ({
    ...att,
    url: buildAppUrl(`/files/${item.sectionId}/${item.contentId}/${encodeURIComponent(att.filename)}`),
  }))

  const authorMap = loadAuthorProfileMap()
  const authorProfile = resolveAuthorProfile(item.author, authorMap)
  const authorDisplayName = authorProfile?.displayName || ''
  const publishedDateDisplay = formatEntryDateMmDdYyyy(item.publishedAt, item.updatedAt)
  recordUserContentView(user?.id, item.sectionId, item.contentId)

  return renderPug(effectiveView.template, {
    title: item.title,
    section,
    folder,
    item,
    authorProfile,
    authorDisplayName,
    publishedDateDisplay,
    breadcrumbs,
    editorial,
    showSidebar,
    treeNodes,
    currentPath: item.pathUrl,
    bodyHtml: renderMarkdownHtml(rawBody),
    safetyHtml: rawSafety ? renderMarkdownHtml(rawSafety) : '',
    galleryImages,
    attachments,
    canEditAttachments: canEdit,
    commentsOpts: buildCommentsOptsForItem(user, item),
  })
}

/**
 * Generic Plone-Lite Web UI & Image router mounted last in `server.ts`.
 */
export const webContentRoutes = new Elysia()
  .get(
    '/files/:section/*',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const sectionId = ctx.params.section.trim().toLowerCase()
      const section = getSection(sectionId)
      if (!section) {
        ctx.set.status = 404
        return 'Not Found'
      }
      const segments = parseWildcardSegments((ctx.params as Record<string, string>)['*'])
      if (segments.length < 2) {
        ctx.set.status = 404
        return 'Not Found'
      }
      const filename = segments[segments.length - 1]
      const contentId = segments.slice(0, -1).join('/')
      const item = getBundleItem(sectionId, contentId)
      if (!item || !canReadContentItem(user, item.scopePath, item.status, item.author)) {
        ctx.set.status = 404
        return 'Not Found'
      }
      const mime = getAttachmentMimeType(filename)
      if (!mime) {
        ctx.set.status = 404
        return 'Not Found'
      }
      const filePath = resolveSafeContentPath(item.bundleDir, filename)
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        ctx.set.status = 404
        return 'Not Found'
      }
      const disposition = filename.toLowerCase().endsWith('.pdf') ? 'inline' : 'attachment'
      ctx.set.headers['Content-Type'] = mime
      ctx.set.headers['Content-Disposition'] = `${disposition}; filename="${filename.replace(/"/g, '')}"`
      ctx.set.headers['X-Content-Type-Options'] = 'nosniff'
      ctx.set.headers['Cache-Control'] = 'private, max-age=3600'
      return Bun.file(filePath)
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .get(
    '/images/:section/*',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const sectionId = ctx.params.section.trim().toLowerCase()
      const section = getSection(sectionId)
      if (!section) {
        ctx.set.status = 404
        return 'Not Found'
      }
      const segments = parseWildcardSegments((ctx.params as Record<string, string>)['*'])
      if (segments.length < 2) {
        ctx.set.status = 404
        return 'Not Found'
      }
      const filename = segments[segments.length - 1]
      const contentId = segments.slice(0, -1).join('/')
      const item = getBundleItem(sectionId, contentId)
      if (!item || !canReadContentItem(user, item.scopePath, item.status, item.author)) {
        ctx.set.status = 404
        return 'Not Found'
      }

      const ext = path.extname(filename).toLowerCase()
      const mime = MIME_BY_EXT[ext]
      if (!mime) {
        ctx.set.status = 404
        return 'Not Found'
      }
      const filePath = resolveSafeContentPath(item.bundleDir, filename)
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        ctx.set.status = 404
        return 'Not Found'
      }
      ctx.set.headers['Content-Type'] = mime
      ctx.set.headers['Cache-Control'] = 'private, max-age=3600'
      return Bun.file(filePath)
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .get(
    '/:section/new',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      const section = getSection(ctx.params.section)
      if (!section) {
        ctx.set.status = 404
        return 'Not Found'
      }
      const folderPath = typeof ctx.query.folder === 'string' ? ctx.query.folder.trim() : ''
      const folderSegs = folderPath ? folderPath.split('/').filter(Boolean) : []
      const folder = resolveFolderConfig(section, folderSegs)

      if (!userHasPermissionForScope(user, 'content:create', folder.scopePath)) {
        ctx.set.status = 403
        return 'Forbidden'
      }

      const requestedType =
        typeof ctx.query.type === 'string' ? ctx.query.type.trim().toLowerCase() : folder.defaultType
      const typeId = folder.allowedTypes.includes(requestedType) ? requestedType : folder.defaultType
      const typeModule = getContentType(typeId)
      if (!typeModule) {
        ctx.set.status = 400
        return 'Unsupported content type'
      }

      const schema = typeModule.getSchema()
      const workflow = typeModule.getWorkflow()
      const initialValues = createEmptySchemaValues(schema)
      if (typeModule.id === 'blog-entry' && !initialValues.publishedAt) {
        initialValues.publishedAt = new Date().toISOString().slice(0, 10)
      }

      const roles = getEffectiveRolesForContent(user, folder.scopePath, user?.username || null, true)
      const renderedFieldsMap = renderSchemaFields(schema, {
        values: initialValues,
        context: {
          currentState: workflow.initialState,
          userRoles: roles,
        },
      })

      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('content_editor.pug', {
        title: `New ${typeModule.label}`,
        isNew: true,
        section,
        folder,
        typeModule,
        breadcrumbs: buildBreadcrumbs(section, folderSegs, `New ${typeModule.label}`),
        formAction: `/${section.sectionId}/new`,
        cancelHref: folderPath ? `/${section.sectionId}/${folderPath}` : `/${section.sectionId}`,
        selectedFolderPath: folderPath,
        folderOptions: section.pathStrategy === 'nested' ? collectFolderOptions(section, user) : [],
        renderedFieldsList: Object.values(renderedFieldsMap),
        confirmationTargets: listEditorConfirmationTargets(section.scopePath),
        workflowActions: getAllowedActions(workflow, workflow.initialState, roles),
        pageScripts: getSchemaWidgetScripts(schema, {
          currentState: workflow.initialState,
          userRoles: roles,
        }),
        clientSchemaPayload: {
          definition: schema,
          currentState: workflow.initialState,
          userRoles: roles,
        },
      })
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/:section/new',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      const section = getSection(ctx.params.section)
      if (!section || !user) {
        ctx.set.status = section ? 401 : 404
        return 'Not Found'
      }

      const body = (ctx.body ?? {}) as Record<string, unknown>
      const folderPath = typeof body.folderPath === 'string' ? body.folderPath.trim() : ''
      const folderSegs = folderPath ? folderPath.split('/').filter(Boolean) : []
      const folder = resolveFolderConfig(section, folderSegs)

      if (!userHasPermissionForScope(user, 'content:create', folder.scopePath)) {
        ctx.set.status = 403
        return 'Forbidden'
      }

      const requestedType =
        typeof body.contentType === 'string' ? body.contentType.trim().toLowerCase() : folder.defaultType
      const typeId = folder.allowedTypes.includes(requestedType) ? requestedType : folder.defaultType
      const typeModule = getContentType(typeId)
      if (!typeModule) {
        ctx.set.status = 400
        return 'Unsupported content type'
      }

      const schema = typeModule.getSchema()
      const workflow = typeModule.getWorkflow()
      const roles = getEffectiveRolesForContent(user, folder.scopePath, user.username, true)
      const values = extractSchemaFormValues(schema, body)

      const requestedAction = typeof body.workflowAction === 'string' ? body.workflowAction.trim() : ''
      const resolvedAction = requestedAction
        ? resolveWorkflowAction(workflow, workflow.initialState, requestedAction, roles)
        : null
      const nextState = resolvedAction?.nextState ?? workflow.initialState

      const validation = validateSubmission(schema, values, {
        currentState: nextState,
        userRoles: roles,
      })

      if (!validation.success) {
        const renderedFieldsMap = renderSchemaFields(schema, {
          values,
          context: { currentState: workflow.initialState, userRoles: roles },
          fieldErrors: validation.fieldErrors,
        })
        ctx.set.status = 400
        ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
        return renderPug('content_editor.pug', {
          title: `New ${typeModule.label}`,
          isNew: true,
          section,
          folder,
          typeModule,
          breadcrumbs: buildBreadcrumbs(section, folderSegs, `New ${typeModule.label}`),
          formAction: `/${section.sectionId}/new`,
          cancelHref: folderPath ? `/${section.sectionId}/${folderPath}` : `/${section.sectionId}`,
          selectedFolderPath: folderPath,
          folderOptions: section.pathStrategy === 'nested' ? collectFolderOptions(section, user) : [],
          renderedFieldsList: Object.values(renderedFieldsMap),
          workflowActions: getAllowedActions(workflow, workflow.initialState, roles),
          pageScripts: getSchemaWidgetScripts(schema, {
            currentState: workflow.initialState,
            userRoles: roles,
          }),
          clientSchemaPayload: {
            definition: schema,
            currentState: workflow.initialState,
            userRoles: roles,
          },
          formError: 'Please fix the highlighted validation errors.',
        })
      }

      const slug = slugify(String(values.title || 'untitled'))
      const publishedAt = typeof values.publishedAt === 'string' ? values.publishedAt : undefined
      const contentId = buildBundleContentId(section.pathStrategy, slug, {
        publishedAt,
        folderPath,
      })

      const saved = await saveBundleItem(section.sectionId, {
        contentId,
        contentType: typeModule.id,
        values: {
          ...values,
          status: nextState,
          author: user.username,
        },
        commitMessage: `Create ${typeModule.id} ${section.sectionId}/${contentId}`,
        author: resolveGitAuthor(user),
      })

      await applyBundleMediaFormUpdate(saved.bundleDir, body, 'attachments', resolveGitAuthor(user))
      recordUserContentView(user.id, section.sectionId, saved.contentId)

      const confirmRes = await applyEditorConfirmation({
        user,
        parent: {
          contentType: section.sectionId,
          contentId: saved.contentId,
          title: saved.title,
          scopePath: saved.scopePath,
          status: saved.status,
          author: saved.author || user.username,
          viewUrl: saved.pathUrl,
          isArchived: saved.status.toLowerCase() === 'archived',
        },
        body,
        isNew: true,
      })
      const createMsg = confirmRes.notice
        ? `Created "${saved.title}". ${confirmRes.notice}`
        : `Created "${saved.title}".`

      return redirectWithFlash(buildAppUrl(saved.pathUrl), createMsg, 'success')
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/:section/new-folder',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const section = getSection(ctx.params.section)
      if (!section || !user) {
        ctx.set.status = section ? 401 : 404
        return 'Not Found'
      }
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const parentPath = typeof body.parentPath === 'string' ? body.parentPath.trim() : ''
      const parentSegs = parentPath ? parentPath.split('/').filter(Boolean) : []
      const parentFolder = resolveFolderConfig(section, parentSegs)

      if (!userHasPermissionForScope(user, 'content:manage', parentFolder.scopePath)) {
        ctx.set.status = 403
        return 'Forbidden: requires content:manage'
      }

      const title = typeof body.title === 'string' ? body.title.trim() : ''
      const slug = slugify(title)
      if (!title || !slug) {
        return redirectWithFlash(
          buildAppUrl(
            parentPath
              ? `/${section.sectionId}/${parentPath}?contents=1&newFolder=1`
              : `/${section.sectionId}?contents=1&newFolder=1`,
          ),
          'Folder name is required.',
          'error',
        )
      }

      const newFolderDir = resolveSafeContentPath(parentFolder.dirPath, slug)
      const view = typeof body.view === 'string' && body.view.trim() ? body.view.trim() : undefined
      const cfg: RawFolderConfig = {
        title,
        ...(view ? { view: view as FolderConfig['view'] } : {}),
      }
      await writeFolderConfig(
        newFolderDir,
        cfg,
        `Create folder ${section.sectionId}/${parentPath ? `${parentPath}/` : ''}${slug}`,
        resolveGitAuthor(user),
      )

      const nextUrl = parentPath
        ? `/${section.sectionId}/${parentPath}/${slug}`
        : `/${section.sectionId}/${slug}`
      return redirectWithFlash(buildAppUrl(nextUrl), `Created folder "${title}".`, 'success')
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/:section/display',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const section = getSection(ctx.params.section)
      if (!section || !user) {
        ctx.set.status = section ? 401 : 404
        return 'Not Found'
      }
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const targetKind = body.targetKind === 'item' ? 'item' : 'folder'
      const targetPath = typeof body.targetPath === 'string' ? body.targetPath.trim() : ''
      const nextView = typeof body.view === 'string' ? body.view.trim().toLowerCase() : ''

      if (targetKind === 'folder') {
        const segs = targetPath ? targetPath.split('/').filter(Boolean) : []
        const folder = resolveFolderConfig(section, segs)
        if (
          !userHasPermissionForScope(user, 'content:manage', folder.scopePath) &&
          !userHasPermissionForScope(user, 'content:edit', folder.scopePath)
        ) {
          ctx.set.status = 403
          return 'Forbidden'
        }
        const cfgPath = path.join(folder.dirPath, FOLDER_CONFIG_FILENAME)
        let existingRaw: RawFolderConfig = {}
        if (fs.existsSync(cfgPath)) {
          try {
            existingRaw = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as RawFolderConfig
          } catch {
            existingRaw = {}
          }
        }
        const defaultPage =
          typeof body.defaultPage === 'string' && body.defaultPage.trim()
            ? body.defaultPage.trim().toLowerCase()
            : existingRaw.defaultPage
        await writeFolderConfig(
          folder.dirPath,
          {
            ...existingRaw,
            ...(nextView ? { view: nextView as FolderConfig['view'] } : {}),
            ...(defaultPage ? { defaultPage } : {}),
          },
          `Update display view on ${section.sectionId}/${targetPath || '(root)'}`,
          resolveGitAuthor(user),
        )
        const dest = targetPath ? `/${section.sectionId}/${targetPath}` : `/${section.sectionId}`
        return redirectWithFlash(buildAppUrl(dest), 'Updated folder display view.', 'success')
      }

      const item = getBundleItem(section.sectionId, targetPath)
      if (!item) {
        ctx.set.status = 404
        return 'Not Found'
      }
      if (!userHasPermissionForScope(user, 'content:edit', item.scopePath)) {
        ctx.set.status = 403
        return 'Forbidden'
      }
      await saveBundleItem(section.sectionId, {
        contentId: item.contentId,
        contentType: item.contentType,
        values: {
          ...item.values,
          status: item.status,
          author: item.author,
        },
        extraFrontmatter: {
          ...item.extraFrontmatter,
          view: nextView,
        },
        commitMessage: `Set display view "${nextView}" on ${section.sectionId}/${item.contentId}`,
        author: resolveGitAuthor(user),
      })
      return redirectWithFlash(buildAppUrl(item.pathUrl), 'Updated display view.', 'success')
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/:section/reorder',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const section = getSection(ctx.params.section)
      if (!section || !user) {
        ctx.set.status = section ? 401 : 404
        return 'Not Found'
      }
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const folderPath = typeof body.folderPath === 'string' ? body.folderPath.trim() : ''
      const slug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : ''
      const direction = body.direction === 'down' ? 'down' : 'up'
      const segs = folderPath ? folderPath.split('/').filter(Boolean) : []
      const folder = resolveFolderConfig(section, segs)

      if (
        !userHasPermissionForScope(user, 'content:manage', folder.scopePath) &&
        !userHasPermissionForScope(user, 'content:edit', folder.scopePath)
      ) {
        ctx.set.status = 403
        return 'Forbidden'
      }

      const treeNodes = buildSectionTree(section.sectionId, user)
      const currentChildren = findOutlineNodes(treeNodes, folder.relativePath).map((n) => n.slug)
      const idx = currentChildren.indexOf(slug)
      if (idx !== -1) {
        const swapIdx = direction === 'up' ? idx - 1 : idx + 1
        if (swapIdx >= 0 && swapIdx < currentChildren.length) {
          const nextOrder = [...currentChildren]
          const tmp = nextOrder[idx]
          nextOrder[idx] = nextOrder[swapIdx]
          nextOrder[swapIdx] = tmp

          const cfgPath = path.join(folder.dirPath, FOLDER_CONFIG_FILENAME)
          let existingRaw: RawFolderConfig = {}
          if (fs.existsSync(cfgPath)) {
            try {
              existingRaw = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as RawFolderConfig
            } catch {
              existingRaw = {}
            }
          }
          await writeFolderConfig(
            folder.dirPath,
            { ...existingRaw, order: nextOrder },
            `Reorder children in ${section.sectionId}/${folderPath || '(root)'}`,
            resolveGitAuthor(user),
          )
        }
      }

      const dest = folderPath
        ? `/${section.sectionId}/${folderPath}?contents=1`
        : `/${section.sectionId}?contents=1`
      return redirectWithFlash(buildAppUrl(dest), 'Updated folder order.', 'success')
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .get(
    '/:section',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      const section = getSection(ctx.params.section)
      if (!section) {
        ctx.set.status = 404
        return 'Not Found'
      }
      if (!userHasPermissionForScope(user, 'content:read', section.scopePath)) {
        ctx.set.status = 403
        return 'Forbidden'
      }
      const target = resolveSectionPath(section.sectionId, [])
      if (target.kind !== 'folder') {
        ctx.set.status = 404
        return 'Not Found'
      }
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderFolderPage(
        renderPug,
        user,
        section,
        target.folder,
        target.defaultItem,
        ctx.query as Record<string, string | undefined>,
      )
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .get(
    '/:section/*',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      const section = getSection(ctx.params.section)
      if (!section) {
        ctx.set.status = 404
        return 'Not Found'
      }

      const segments = parseWildcardSegments((ctx.params as Record<string, string>)['*'])
      if (segments.length === 0) {
        ctx.set.status = 404
        return 'Not Found'
      }

      // Edit form (`/:section/<...contentId>/edit`)
      if (segments.length >= 2 && segments[segments.length - 1] === 'edit') {
        const contentId = segments.slice(0, -1).join('/')
        const item = getBundleItem(section.sectionId, contentId)
        if (!item || !canReadContentItem(user, item.scopePath, item.status, item.author)) {
          ctx.set.status = 404
          return 'Not Found'
        }
        if (!userHasPermissionForScope(user, 'content:edit', item.scopePath)) {
          ctx.set.status = 403
          return 'Forbidden'
        }
        const typeModule = getContentType(item.contentType)
        if (!typeModule) {
          ctx.set.status = 400
          return 'Unsupported content type'
        }
        const schema = typeModule.getSchema()
        const workflow = typeModule.getWorkflow()
        const currentState = normalizeWorkflowState(workflow, item.status)
        const roles = getEffectiveRolesForContent(user, item.scopePath, item.author, false)
        const existingMediaItems = buildBundleMediaEditorItems(
          item.bundleDir,
          item.images,
          (filename) =>
            buildAppUrl(`/files/${item.sectionId}/${item.contentId}/${encodeURIComponent(filename)}`),
        )
        const renderedFieldsMap = renderSchemaFields(schema, {
          values: item.values,
          context: {
            currentState,
            userRoles: roles,
          },
          extraLocals: {
            attachments: { existingImages: existingMediaItems },
          },
        })
        const folderSegs = item.folderPath ? item.folderPath.split('/').filter(Boolean) : []
        const folder = resolveFolderConfig(section, folderSegs)

        ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
        return renderPug('content_editor.pug', {
          title: `Edit ${item.title}`,
          isNew: false,
          section,
          folder,
          item,
          typeModule,
          baseRevision: item.revision,
          breadcrumbs: buildBreadcrumbs(section, folderSegs, item.title),
          editorial: {
            activeTab: 'edit',
            viewHref: item.pathUrl,
            editHref: `${item.pathUrl}/edit`,
            canEdit: true,
            statusLabel: currentState,
          },
          formAction: `${item.pathUrl}/edit`,
          cancelHref: item.pathUrl,
          selectedFolderPath: item.folderPath,
          folderOptions: section.pathStrategy === 'nested' ? collectFolderOptions(section, user) : [],
          renderedFieldsList: Object.values(renderedFieldsMap),
          confirmationTargets: listEditorConfirmationTargets(section.scopePath),
          workflowActions: getAllowedActions(workflow, currentState, roles),
          pageScripts: getSchemaWidgetScripts(schema, {
            currentState,
            userRoles: roles,
          }),
          clientSchemaPayload: {
            definition: schema,
            currentState,
            userRoles: roles,
          },
        })
      }

      const target = resolveSectionPath(section.sectionId, segments)
      if (target.kind === 'not_found') {
        ctx.set.status = 404
        return 'Not Found'
      }

      if (target.kind === 'folder') {
        if (!userHasPermissionForScope(user, 'content:read', target.folder.scopePath)) {
          ctx.set.status = 403
          return 'Forbidden'
        }
        ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
        return renderFolderPage(
          renderPug,
          user,
          section,
          target.folder,
          target.defaultItem,
          ctx.query as Record<string, string | undefined>,
        )
      }

      if (
        !canReadContentItem(
          user,
          target.item.scopePath,
          target.item.status,
          target.item.author,
        )
      ) {
        ctx.set.status = 404
        return 'Not Found'
      }

      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderItemDetailPage(
        renderPug,
        user,
        section,
        target.folder,
        target.item,
        ctx.query as Record<string, string | undefined>,
      )
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/:section/*',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user ?? null
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      const section = getSection(ctx.params.section)
      if (!section || !user) {
        ctx.set.status = section ? 401 : 404
        return 'Not Found'
      }

      const segments = parseWildcardSegments((ctx.params as Record<string, string>)['*'])
      if (segments.length < 2) {
        ctx.set.status = 404
        return 'Not Found'
      }

      const actionSuffix = segments[segments.length - 1]
      const contentId = segments.slice(0, -1).join('/')
      const item = getBundleItem(section.sectionId, contentId)
      if (!item || !canReadContentItem(user, item.scopePath, item.status, item.author)) {
        ctx.set.status = 404
        return 'Not Found'
      }

      const body = (ctx.body ?? {}) as Record<string, unknown>

      // 0. Upload or delete co-located file attachments
      if (actionSuffix === 'attachments') {
        if (!userHasPermissionForScope(user, 'content:edit', item.scopePath)) {
          ctx.set.status = 403
          return 'Forbidden'
        }
        const removeName = typeof body.removeFilename === 'string' ? body.removeFilename.trim() : ''
        if (removeName) {
          await deleteBundleAttachment(item.bundleDir, removeName, resolveGitAuthor(user))
          return redirectWithFlash(buildAppUrl(item.pathUrl), `Removed "${removeName}".`, 'info')
        }
        const uploaded = body.attachment
        if (uploaded instanceof File) {
          try {
            const bytes = new Uint8Array(await uploaded.arrayBuffer())
            const savedName = await saveBundleAttachment(
              item.bundleDir,
              uploaded.name,
              bytes,
              `Attach ${uploaded.name} to ${section.sectionId}/${item.contentId}`,
              resolveGitAuthor(user),
            )
            return redirectWithFlash(buildAppUrl(item.pathUrl), `Attached "${savedName}".`, 'success')
          } catch (err) {
            return redirectWithFlash(
              buildAppUrl(item.pathUrl),
              err instanceof Error ? err.message : 'Failed to upload attachment.',
              'error',
            )
          }
        }
        return redirectWithFlash(buildAppUrl(item.pathUrl), 'Please select a file to attach.', 'warning')
      }

      // 1. Delete item
      if (actionSuffix === 'delete') {
        if (!userHasPermissionForScope(user, 'content:delete', item.scopePath)) {
          ctx.set.status = 403
          return 'Forbidden'
        }
        await deleteBundleItem(section.sectionId, item.contentId, resolveGitAuthor(user))
        const dest = item.folderPath
          ? `/${section.sectionId}/${item.folderPath}`
          : `/${section.sectionId}`
        return redirectWithFlash(buildAppUrl(dest), `Deleted "${item.title}".`, 'info')
      }

      // 2. Workflow transition
      if (actionSuffix === 'transition') {
        const typeModule = getContentType(item.contentType)
        if (!typeModule) {
          ctx.set.status = 400
          return 'Unsupported content type'
        }
        const workflow = typeModule.getWorkflow()
        const currentState = normalizeWorkflowState(workflow, item.status)
        const roles = getEffectiveRolesForContent(user, item.scopePath, item.author, false)
        const actionName = typeof body.action === 'string' ? body.action.trim() : ''
        const resolved = resolveWorkflowAction(workflow, currentState, actionName, roles)
        if (!resolved) {
          ctx.set.status = 403
          return 'Forbidden workflow transition'
        }
        const saved = await saveBundleItem(section.sectionId, {
          contentId: item.contentId,
          contentType: item.contentType,
          values: {
            ...item.values,
            status: resolved.nextState,
            author: item.author,
          },
          extraFrontmatter: item.extraFrontmatter,
          commitMessage: `${actionName} ${section.sectionId}/${item.contentId}`,
          author: resolveGitAuthor(user),
        })
        return redirectWithFlash(
          buildAppUrl(saved.pathUrl),
          `Status updated to ${resolved.nextState}.`,
          'success',
        )
      }

      // 3. Edit submission
      if (actionSuffix === 'edit') {
        if (!userHasPermissionForScope(user, 'content:edit', item.scopePath)) {
          ctx.set.status = 403
          return 'Forbidden'
        }
        const baseRevision = typeof body.baseRevision === 'string' ? body.baseRevision : undefined
        if (!isRevisionCurrent(baseRevision, item.rawMarkdown)) {
          return redirectWithFlash(
            buildAppUrl(`${item.pathUrl}/edit`),
            'This item was modified by someone else. Please review the latest version before saving.',
            'warning',
          )
        }

        const typeModule = getContentType(item.contentType)
        if (!typeModule) {
          ctx.set.status = 400
          return 'Unsupported content type'
        }
        const schema = typeModule.getSchema()
        const workflow = typeModule.getWorkflow()
        const currentState = normalizeWorkflowState(workflow, item.status)
        const roles = getEffectiveRolesForContent(user, item.scopePath, item.author, false)
        const incomingValues = extractSchemaFormValues(schema, body)
        const protectedValues = applyReadonlyFieldProtection(
          schema,
          { currentState, userRoles: roles },
          incomingValues,
          item.values,
        )

        const requestedAction = typeof body.workflowAction === 'string' ? body.workflowAction.trim() : ''
        const resolvedAction = requestedAction
          ? resolveWorkflowAction(workflow, currentState, requestedAction, roles)
          : null
        const nextState = resolvedAction?.nextState ?? currentState

        const validation = validateSubmission(schema, protectedValues, {
          currentState: nextState,
          userRoles: roles,
        })
        if (!validation.success) {
          const folderSegs = item.folderPath ? item.folderPath.split('/').filter(Boolean) : []
          const folder = resolveFolderConfig(section, folderSegs)
          const existingMediaItems = buildBundleMediaEditorItems(
            item.bundleDir,
            item.images,
            (filename) =>
              buildAppUrl(`/files/${item.sectionId}/${item.contentId}/${encodeURIComponent(filename)}`),
          )
          const renderedFieldsMap = renderSchemaFields(schema, {
            values: protectedValues,
            context: { currentState, userRoles: roles },
            fieldErrors: validation.fieldErrors,
            extraLocals: {
              attachments: { existingImages: existingMediaItems },
            },
          })
          ctx.set.status = 400
          ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
          return renderPug('content_editor.pug', {
            title: `Edit ${item.title}`,
            isNew: false,
            section,
            folder,
            item,
            typeModule,
            baseRevision: item.revision,
            breadcrumbs: buildBreadcrumbs(section, folderSegs, item.title),
            formAction: `${item.pathUrl}/edit`,
            cancelHref: item.pathUrl,
            selectedFolderPath: item.folderPath,
            folderOptions: section.pathStrategy === 'nested' ? collectFolderOptions(section, user) : [],
            renderedFieldsList: Object.values(renderedFieldsMap),
            workflowActions: getAllowedActions(workflow, currentState, roles),
            pageScripts: getSchemaWidgetScripts(schema, {
              currentState,
              userRoles: roles,
            }),
            clientSchemaPayload: {
              definition: schema,
              currentState,
              userRoles: roles,
            },
            formError: 'Please fix the highlighted validation errors.',
          })
        }

        // Compute target contentId (handles folder moves on nested trees & date moves on Draft blogs)
        let targetContentId = item.contentId
        if (section.pathStrategy === 'nested' && typeof body.folderPath === 'string') {
          const destFolderPath = body.folderPath.trim()
          if (destFolderPath !== item.folderPath) {
            const destScope = scopeFor(
              section.sectionId,
              ...(destFolderPath ? destFolderPath.split('/').filter(Boolean) : []),
            )
            if (!userHasPermissionForScope(user, 'content:create', destScope)) {
              ctx.set.status = 403
              return 'Forbidden: missing content:create on destination folder'
            }
            targetContentId = buildBundleContentId('nested', item.slug, {
              folderPath: destFolderPath,
            })
          }
        } else if (
          section.pathStrategy === 'date' &&
          currentState.toLowerCase() === 'draft' &&
          typeof protectedValues.publishedAt === 'string' &&
          protectedValues.publishedAt.trim()
        ) {
          targetContentId = buildBundleContentId('date', item.slug, {
            publishedAt: protectedValues.publishedAt,
          })
        }

        const saved = await saveBundleItem(section.sectionId, {
          contentId: targetContentId,
          oldContentId: item.contentId,
          contentType: item.contentType,
          values: {
            ...protectedValues,
            status: nextState,
            author: item.author || user.username,
          },
          extraFrontmatter: item.extraFrontmatter,
          commitMessage: `Update ${section.sectionId}/${targetContentId}`,
          author: resolveGitAuthor(user),
        })

        await applyBundleMediaFormUpdate(saved.bundleDir, body, 'attachments', resolveGitAuthor(user))
      recordUserContentView(user.id, section.sectionId, saved.contentId)

        const confirmRes = await applyEditorConfirmation({
          user,
          parent: {
            contentType: section.sectionId,
            contentId: saved.contentId,
            title: saved.title,
            scopePath: saved.scopePath,
            status: saved.status,
            author: saved.author || user.username,
            viewUrl: saved.pathUrl,
            isArchived: saved.status.toLowerCase() === 'archived',
          },
          body,
          isNew: false,
        })
        const saveMsg = confirmRes.notice
          ? `Saved "${saved.title}". ${confirmRes.notice}`
          : `Saved "${saved.title}".`

        return redirectWithFlash(buildAppUrl(saved.pathUrl), saveMsg, 'success')
      }

      ctx.set.status = 404
      return 'Not Found'
    },
    { beforeHandle: requirePermission('content:read') },
  )
