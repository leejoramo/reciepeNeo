/**
 * @file Section & Folder Registry (`SectionRegistry`) discovering top-level sections and nested
 * folders under `config.contentDir` via unified Git-tracked `_folder.json` files with parent
 * inheritance, reserved-slug protection, and Plone-style `sortBy` + pinned `order` sorting.
 */

import fs from 'node:fs'
import path from 'node:path'
import { getConfig } from '@/config'
import { type GitAuthorInfo, gitCommitPaths, withRepoLock } from '@/content/gitOperations'
import { scopeFor } from '@/guards/auth'
import { resolveSafeContentPath } from '@/utils/pathSafety'
import type {
  FolderConfig,
  FolderSortBy,
  FolderViewId,
  PathStrategy,
  RawFolderConfig,
} from './types'

/** Canonical metadata filename for both root sections and optional nested sub-folders. */
export const FOLDER_CONFIG_FILENAME = '_folder.json'

/** Curated inline SVG icon options supported for top-level content sections. */
export const SECTION_ICON_OPTIONS: readonly { id: string; label: string }[] = [
  { id: 'folder', label: 'Folder' },
  { id: 'utensils', label: 'Utensils (Recipes)' },
  { id: 'book-open', label: 'Book (Blog / Journal)' },
  { id: 'shield', label: 'Shield (Policies)' },
  { id: 'clipboard', label: 'Clipboard (Operating)' },
  { id: 'wrench', label: 'Wrench (Maintenance)' },
  { id: 'file-text', label: 'Document (Guides)' },
  { id: 'graduation-cap', label: 'Graduation Cap (Training)' },
  { id: 'calendar', label: 'Calendar (Schedule)' },
  { id: 'star', label: 'Star (Featured)' },
] as const

const VALID_SECTION_ICONS = new Set(SECTION_ICON_OPTIONS.map((o) => o.id))

/**
 * Normalizes a requested section icon key against `SECTION_ICON_OPTIONS`, defaulting to `'folder'`.
 *
 * @param raw - Raw icon key
 * @returns Validated icon key
 */
export function normalizeSectionIcon(raw: unknown): string {
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase()
    if (VALID_SECTION_ICONS.has(clean)) {
      return clean
    }
  }
  return 'folder'
}

/** Top-level URL segments reserved by application routes (never allowed as section IDs). */
export const RESERVED_SECTION_SLUGS: ReadonlySet<string> = new Set([
  'api',
  'admin',
  'login',
  'logout',
  'profile',
  'notifications',
  'confirmations',
  'inventory',
  'stats',
  'validate-all',
  'export-all',
  'static',
  'images',
  'files',
  'avatars',
  'feeds',
  'health',
  'search',
])

const VALID_VIEWS = new Set<string>([
  'cards',
  'list',
  'tree',
  'journal',
  'journal_full',
  'default_item',
])
const VALID_STRATEGIES = new Set<string>(['category', 'date', 'nested'])
const VALID_SORT_BY = new Set<string>(['title', 'date_desc', 'date_asc', 'updated_desc'])

/**
 * Checks whether a candidate top-level section slug collides with a reserved app route.
 *
 * @param slug - Candidate section slug
 * @returns True if reserved
 */
export function isReservedSectionSlug(slug: string): boolean {
  return RESERVED_SECTION_SLUGS.has(slug.trim().toLowerCase())
}

/**
 * Formats a folder slug (`food-safety`) into a human-friendly fallback title (`Food Safety`).
 *
 * @param slug - Folder slug
 * @returns Title-cased label
 */
export function formatFolderSlugTitle(slug: string): string {
  return slug
    .trim()
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

/**
 * Checks whether `dirPath` is a page-bundle directory (`<dirName>.md` or `index.md`) and returns
 * its Markdown file path, or `null` if it is a container folder.
 *
 * @param dirPath - Absolute directory path
 * @returns Absolute path to the bundle `.md` file, or null
 */
export function getBundleMarkdownPath(dirPath: string): string | null {
  if (!fs.existsSync(dirPath)) {
    return null
  }
  const baseName = path.basename(dirPath)
  const namedPath = path.join(dirPath, `${baseName}.md`)
  if (fs.existsSync(namedPath) && fs.statSync(namedPath).isFile()) {
    return namedPath
  }
  const indexPath = path.join(dirPath, 'index.md')
  if (fs.existsSync(indexPath) && fs.statSync(indexPath).isFile()) {
    return indexPath
  }
  return null
}

function readRawFolderConfig(dirPath: string): RawFolderConfig | null {
  const configPath = path.join(dirPath, FOLDER_CONFIG_FILENAME)
  if (!fs.existsSync(configPath)) {
    return null
  }
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as unknown
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return null
    }
    return raw as RawFolderConfig
  } catch {
    return null
  }
}

function normalizeView(raw: unknown, fallback: FolderViewId): FolderViewId {
  if (typeof raw === 'string' && VALID_VIEWS.has(raw.trim().toLowerCase())) {
    return raw.trim().toLowerCase() as FolderViewId
  }
  return fallback
}

function normalizeStrategy(raw: unknown, fallback: PathStrategy): PathStrategy {
  if (typeof raw === 'string' && VALID_STRATEGIES.has(raw.trim().toLowerCase())) {
    return raw.trim().toLowerCase() as PathStrategy
  }
  return fallback
}

function normalizeSortBy(raw: unknown, fallback: FolderSortBy): FolderSortBy {
  if (typeof raw === 'string' && VALID_SORT_BY.has(raw.trim().toLowerCase())) {
    return raw.trim().toLowerCase() as FolderSortBy
  }
  return fallback
}

function normalizeStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return []
  }
  return Array.from(
    new Set(
      raw
        .filter((v): v is string => typeof v === 'string')
        .map((v) => v.trim().toLowerCase())
        .filter(Boolean),
    ),
  )
}

function defaultAllowedViewsForStrategy(strategy: PathStrategy): FolderViewId[] {
  if (strategy === 'date') {
    return ['journal', 'journal_full', 'list', 'cards']
  }
  if (strategy === 'category') {
    return ['cards', 'list', 'tree']
  }
  return ['tree', 'list', 'cards', 'default_item']
}

function buildRootFolderConfig(
  sectionId: string,
  dirPath: string,
  raw: RawFolderConfig,
): FolderConfig {
  const pathStrategy = normalizeStrategy(raw.pathStrategy, 'nested')
  const defaultView: FolderViewId =
    pathStrategy === 'date' ? 'journal' : pathStrategy === 'category' ? 'cards' : 'tree'
  const view = normalizeView(raw.view, defaultView)
  const rawAllowedViews = normalizeStringArray(raw.allowedViews)
  const allowedViews: FolderViewId[] =
    rawAllowedViews.length > 0
      ? (rawAllowedViews as FolderViewId[])
      : defaultAllowedViewsForStrategy(pathStrategy)
  if (!allowedViews.includes(view)) {
    allowedViews.unshift(view)
  }

  const rawAllowedTypes = normalizeStringArray(raw.allowedTypes)
  const allowedTypes = rawAllowedTypes.length > 0 ? rawAllowedTypes : ['page']
  const defaultType =
    typeof raw.defaultType === 'string' && allowedTypes.includes(raw.defaultType.trim().toLowerCase())
      ? raw.defaultType.trim().toLowerCase()
      : allowedTypes[0]
  const defaultSort: FolderSortBy = pathStrategy === 'date' ? 'date_desc' : 'title'

  return {
    id: sectionId,
    sectionId,
    relativePath: '',
    dirPath,
    scopePath: scopeFor(sectionId),
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : formatFolderSlugTitle(sectionId),
    description: typeof raw.description === 'string' ? raw.description.trim() : '',
    icon: typeof raw.icon === 'string' && raw.icon.trim() ? raw.icon.trim() : 'folder',
    view,
    allowedViews,
    pathStrategy,
    allowedTypes,
    defaultType,
    ...(typeof raw.defaultPage === 'string' && raw.defaultPage.trim()
      ? { defaultPage: raw.defaultPage.trim().toLowerCase() }
      : {}),
    sortBy: normalizeSortBy(raw.sortBy, defaultSort),
    order: normalizeStringArray(raw.order),
    navOrder: typeof raw.navOrder === 'number' && Number.isFinite(raw.navOrder) ? raw.navOrder : 100,
    showInNav: raw.showInNav !== false,
  }
}

/**
 * Discovers all top-level content sections under `contentDir` containing a valid `_folder.json`
 * (ignoring hidden folders and reserved URL slugs), sorted by `navOrder` then `title`.
 *
 * @param contentDir - Optional root content directory (defaults to `config.contentDir`)
 * @returns Ordered array of root FolderConfig definitions
 */
export function listSections(contentDir?: string): FolderConfig[] {
  const rootDir = path.resolve(contentDir ?? getConfig().contentDir)
  if (!fs.existsSync(rootDir)) {
    return []
  }

  const sections: FolderConfig[] = []
  const entries = fs.readdirSync(rootDir, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name.startsWith('_')) {
      continue
    }
    const sectionId = entry.name.toLowerCase()
    if (isReservedSectionSlug(sectionId)) {
      continue
    }
    const dirPath = resolveSafeContentPath(rootDir, entry.name)
    const raw = readRawFolderConfig(dirPath)
    if (!raw) {
      continue
    }
    sections.push(buildRootFolderConfig(sectionId, dirPath, raw))
  }

  return sections.sort((a, b) => a.navOrder - b.navOrder || a.title.localeCompare(b.title))
}

/**
 * Looks up a top-level content section by ID.
 *
 * @param sectionId - Top-level section slug (e.g. `'recipes'`, `'blog'`, `'policies'`)
 * @param contentDir - Optional root content directory
 * @returns Root FolderConfig or null if not found or reserved
 */
export function getSection(sectionId: string, contentDir?: string): FolderConfig | null {
  const clean = sectionId.trim().toLowerCase()
  if (!clean || isReservedSectionSlug(clean)) {
    return null
  }
  const rootDir = path.resolve(contentDir ?? getConfig().contentDir)
  const dirPath = resolveSafeContentPath(rootDir, clean)
  const raw = readRawFolderConfig(dirPath)
  if (!raw) {
    return null
  }
  return buildRootFolderConfig(clean, dirPath, raw)
}

/**
 * Resolves the effective `FolderConfig` for a nested sub-folder inside `section`,
 * inheriting `view`, `allowedViews`, `allowedTypes`, `defaultType`, `sortBy`, and `pathStrategy`
 * from parent folders whenever a nested `_folder.json` omits them.
 *
 * @param section - Root section FolderConfig
 * @param relativeSegments - Path segments inside `section` (empty array returns `section`)
 * @returns Effective FolderConfig for the nested folder
 */
export function resolveFolderConfig(
  section: FolderConfig,
  relativeSegments: string[],
): FolderConfig {
  let current = section
  const traversed: string[] = []

  for (const rawSeg of relativeSegments) {
    const seg = rawSeg.trim()
    if (!seg) {
      continue
    }
    traversed.push(seg)
    const dirPath = resolveSafeContentPath(section.dirPath, ...traversed)
    const raw = readRawFolderConfig(dirPath)
    const relPath = traversed.join('/')

    const allowedTypes =
      raw && Array.isArray(raw.allowedTypes) && raw.allowedTypes.length > 0
        ? normalizeStringArray(raw.allowedTypes)
        : current.allowedTypes
    const defaultType =
      raw && typeof raw.defaultType === 'string' && allowedTypes.includes(raw.defaultType.trim().toLowerCase())
        ? raw.defaultType.trim().toLowerCase()
        : allowedTypes.includes(current.defaultType)
          ? current.defaultType
          : allowedTypes[0]
    const view = raw?.view ? normalizeView(raw.view, current.view) : current.view
    const allowedViews =
      raw && Array.isArray(raw.allowedViews) && raw.allowedViews.length > 0
        ? (normalizeStringArray(raw.allowedViews) as FolderViewId[])
        : current.allowedViews

    current = {
      id: seg.toLowerCase(),
      sectionId: section.sectionId,
      relativePath: relPath,
      dirPath,
      scopePath: scopeFor(section.sectionId, ...traversed),
      title:
        raw && typeof raw.title === 'string' && raw.title.trim()
          ? raw.title.trim()
          : formatFolderSlugTitle(seg),
      description: raw && typeof raw.description === 'string' ? raw.description.trim() : '',
      icon: raw && typeof raw.icon === 'string' && raw.icon.trim() ? raw.icon.trim() : 'folder',
      view,
      allowedViews,
      pathStrategy: section.pathStrategy,
      allowedTypes,
      defaultType,
      ...(raw && typeof raw.defaultPage === 'string' && raw.defaultPage.trim()
        ? { defaultPage: raw.defaultPage.trim().toLowerCase() }
        : {}),
      sortBy: raw?.sortBy ? normalizeSortBy(raw.sortBy, current.sortBy) : current.sortBy,
      order: raw ? normalizeStringArray(raw.order) : [],
      navOrder: current.navOrder,
      showInNav: current.showInNav,
    }
  }

  return current
}

/**
 * Sorts folder children (items or sub-folders) by pinning slugs listed in `pinnedOrder` first
 * in that exact sequence, then sorting all remaining children according to `sortBy`.
 *
 * @param children - Array of child items with `slug`, `title`, and optional dates
 * @param sortBy - Fallback sort rule (`title`, `date_desc`, `date_asc`, `updated_desc`)
 * @param pinnedOrder - Optional array of pinned lowercase child slugs
 * @returns New sorted array
 */
export function sortFolderChildren<
  T extends { slug: string; title: string; publishedAt?: string; updatedAt?: string },
>(children: T[], sortBy: FolderSortBy, pinnedOrder: string[] = []): T[] {
  const rankMap = new Map<string, number>()
  pinnedOrder.forEach((slug, idx) => {
    rankMap.set(slug.trim().toLowerCase(), idx)
  })

  return [...children].sort((a, b) => {
    const rankA = rankMap.get(a.slug.toLowerCase())
    const rankB = rankMap.get(b.slug.toLowerCase())
    if (rankA !== undefined && rankB !== undefined) {
      return rankA - rankB
    }
    if (rankA !== undefined) {
      return -1
    }
    if (rankB !== undefined) {
      return 1
    }

    if (sortBy === 'date_desc') {
      const dateA = a.publishedAt || a.updatedAt || ''
      const dateB = b.publishedAt || b.updatedAt || ''
      return dateB.localeCompare(dateA) || a.title.localeCompare(b.title)
    }
    if (sortBy === 'date_asc') {
      const dateA = a.publishedAt || a.updatedAt || ''
      const dateB = b.publishedAt || b.updatedAt || ''
      return dateA.localeCompare(dateB) || a.title.localeCompare(b.title)
    }
    if (sortBy === 'updated_desc') {
      const dateA = a.updatedAt || ''
      const dateB = b.updatedAt || ''
      return dateB.localeCompare(dateA) || a.title.localeCompare(b.title)
    }
    return a.title.localeCompare(b.title)
  })
}

/**
 * Writes a `_folder.json` file atomically inside `withRepoLock()` and commits it to Git.
 *
 * @param folderDir - Absolute directory path where `_folder.json` should be written
 * @param config - RawFolderConfig payload to persist
 * @param commitMessage - Git commit message
 * @param author - Optional Git author info
 * @param contentDir - Optional content repo root
 */
export async function writeFolderConfig(
  folderDir: string,
  config: RawFolderConfig,
  commitMessage: string,
  author?: GitAuthorInfo,
  contentDir?: string,
): Promise<void> {
  const repoRoot = path.resolve(contentDir ?? getConfig().contentDir)
  const filePath = resolveSafeContentPath(folderDir, FOLDER_CONFIG_FILENAME)

  await withRepoLock(repoRoot, async () => {
    fs.mkdirSync(folderDir, { recursive: true })
    fs.writeFileSync(filePath, `${JSON.stringify(config, null, 2)}\n`, 'utf-8')
    const relPath = path.relative(repoRoot, filePath)
    await gitCommitPaths([relPath], commitMessage, {
      repoDir: repoRoot,
      authorName: author?.authorName,
      authorEmail: author?.authorEmail,
    })
  })
}

/**
 * Reorders top-level content sections by assigning sequential `navOrder` values
 * (`10, 20, 30, ...`) inside each section's `_folder.json` in a single atomic Git commit.
 *
 * @param orderedSectionIds - Section IDs in desired display order
 * @param author - Optional Git author info
 * @param contentDir - Optional content repo root
 * @returns List of updated section IDs in their persisted order
 */
export async function reorderSections(
  orderedSectionIds: string[],
  author?: GitAuthorInfo,
  contentDir?: string,
): Promise<string[]> {
  const repoRoot = path.resolve(contentDir ?? getConfig().contentDir)
  const existing = listSections(repoRoot)
  const byId = new Map(existing.map((s) => [s.sectionId, s]))

  const finalOrder: FolderConfig[] = []
  const seen = new Set<string>()
  for (const rawId of orderedSectionIds) {
    const id = String(rawId || '').trim().toLowerCase()
    const sec = byId.get(id)
    if (sec && !seen.has(id)) {
      seen.add(id)
      finalOrder.push(sec)
    }
  }
  for (const sec of existing) {
    if (!seen.has(sec.sectionId)) {
      seen.add(sec.sectionId)
      finalOrder.push(sec)
    }
  }

  const changedPaths: string[] = []
  await withRepoLock(repoRoot, async () => {
    finalOrder.forEach((sec, index) => {
      const nextNavOrder = (index + 1) * 10
      const cfgPath = path.join(sec.dirPath, FOLDER_CONFIG_FILENAME)
      const currentRaw = readRawFolderConfig(sec.dirPath) ?? {}
      if (currentRaw.navOrder === nextNavOrder && fs.existsSync(cfgPath)) {
        return
      }
      const nextRaw: RawFolderConfig = {
        ...currentRaw,
        navOrder: nextNavOrder,
      }
      fs.mkdirSync(sec.dirPath, { recursive: true })
      fs.writeFileSync(cfgPath, `${JSON.stringify(nextRaw, null, 2)}\n`, 'utf-8')
      changedPaths.push(path.relative(repoRoot, cfgPath))
    })

    if (changedPaths.length > 0) {
      await gitCommitPaths(changedPaths, 'Reorder content sections navigation', {
        repoDir: repoRoot,
        authorName: author?.authorName,
        authorEmail: author?.authorEmail,
      })
    }
  })

  return finalOrder.map((s) => s.sectionId)
}
