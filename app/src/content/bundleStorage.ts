/**
 * @file Generic, lossless Page-Bundle Storage Engine (`BundleStorage`) for all content types
 * under the unified `/content` Git repository.
 * Supports `category` (`<cat>/<slug>`), `date` (`<YYYY>/<MM>/<slug>`), and arbitrary-depth
 * `nested` (`<a/b/...>/<slug>`) bundle path strategies.
 */

import fs from 'node:fs'
import path from 'node:path'
import { getConfig } from '@/config'
import { type GitAuthorInfo, gitCommitPaths, withRepoLock } from '@/content/gitOperations'
import {
  parseMarkdownDocument,
  readMarkdownDocument,
  writeMarkdownDocument,
} from '@/content/markdownStore'
import {
  getBundleMarkdownPath,
  getSection,
  resolveFolderConfig,
  sortFolderChildren,
} from '@/content/sectionRegistry'
import { getContentType } from '@/content/typeRegistry'
import type {
  ContentItemSummary,
  ContentTreeNode,
  FolderConfig,
  ItemViewId,
  PathStrategy,
  ResolvedPathTarget,
  StoredContentItem,
} from '@/content/types'
import { type AuthUser, canReadContentItem, scopeFor } from '@/guards/auth'
import { countBundleComments } from '@/modules/comments/markdownStore'
import { resolveSafeContentPath } from '@/utils/pathSafety'

/**
 * Computes the relative bundle path inside a section (`contentId`) according to `strategy`.
 *
 * @param strategy - Section path strategy (`category`, `date`, or `nested`)
 * @param slug - Normalized item slug
 * @param opts - Strategy-specific placement hints (`category`, `publishedAt`, `folderPath`)
 * @returns Relative `contentId` (e.g. `'breakfast/pancakes'`, `'2026/12/holiday-prep'`, `'food-safety/allergens'`)
 */
export function buildBundleContentId(
  strategy: PathStrategy,
  slug: string,
  opts: { category?: string; publishedAt?: string; folderPath?: string } = {},
): string {
  const cleanSlug = slug.trim().toLowerCase()
  if (!cleanSlug) {
    throw new Error('Bundle slug cannot be empty.')
  }

  if (strategy === 'date') {
    const rawDate = (opts.publishedAt || '').trim()
    const match = rawDate.match(/^(\d{4})-(\d{2})/)
    const now = new Date()
    const year = match ? match[1] : String(now.getFullYear())
    const month = match ? match[2] : String(now.getMonth() + 1).padStart(2, '0')
    return `${year}/${month}/${cleanSlug}`
  }

  if (strategy === 'category') {
    const cat = (opts.category || 'general').trim().toLowerCase()
    return `${cat}/${cleanSlug}`
  }

  const cleanFolder = (opts.folderPath || '')
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .join('/')
  return cleanFolder ? `${cleanFolder}/${cleanSlug}` : cleanSlug
}

function splitContentSegments(contentId: string): string[] {
  return contentId
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
}

function extractDescriptionFromParsed(
  frontmatter: Record<string, unknown>,
  sections: Array<{ key: string; body: string }>,
  preamble: string,
): string {
  if (typeof frontmatter.description === 'string' && frontmatter.description.trim()) {
    return frontmatter.description.trim()
  }
  if (typeof frontmatter.summary === 'string' && frontmatter.summary.trim()) {
    return frontmatter.summary.trim()
  }
  const descSec = sections.find((s) => s.key === 'description' || s.key === 'summary')
  if (descSec && descSec.body.trim()) {
    return descSec.body.trim()
  }
  return preamble.trim()
}

function normalizeTags(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((t) => String(t).trim()).filter(Boolean)
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
  }
  return []
}

function loadBundleAtPath(
  section: FolderConfig,
  contentId: string,
  bundleDir: string,
  mdPath: string,
): StoredContentItem | null {
  try {
    const rawMarkdown = fs.readFileSync(mdPath, 'utf-8')
    const stats = fs.statSync(mdPath)
    const parsed = parseMarkdownDocument(rawMarkdown)
    const segments = splitContentSegments(contentId)
    const slug = segments[segments.length - 1]
    const folderPath = segments.slice(0, -1).join('/')

    const rawType =
      typeof parsed.frontmatter.type === 'string' && parsed.frontmatter.type.trim()
        ? parsed.frontmatter.type.trim().toLowerCase()
        : typeof parsed.frontmatter.content_type === 'string' && parsed.frontmatter.content_type.trim()
          ? parsed.frontmatter.content_type.trim().toLowerCase()
          : section.defaultType
    const typeMod = getContentType(rawType)
    const schema = typeMod?.getSchema()

    const doc = schema
      ? readMarkdownDocument(schema, rawMarkdown)
      : {
          values: { ...parsed.frontmatter, title: parsed.title },
          extraFrontmatter: {},
          extraSections: parsed.sections,
          revision: parsed.revision,
        }

    const guid =
      typeof parsed.frontmatter.guid === 'string' && parsed.frontmatter.guid.trim()
        ? parsed.frontmatter.guid.trim()
        : undefined
    const created =
      typeof parsed.frontmatter.created === 'string' && parsed.frontmatter.created.trim()
        ? parsed.frontmatter.created.trim()
        : undefined
    const source =
      typeof parsed.frontmatter.source === 'string' && parsed.frontmatter.source.trim()
        ? parsed.frontmatter.source.trim()
        : undefined
    const description = extractDescriptionFromParsed(
      parsed.frontmatter,
      parsed.sections,
      parsed.preamble,
    )
    if (!doc.values.description && description) {
      doc.values.description = description
    }

    const status =
      typeof parsed.frontmatter.status === 'string' && parsed.frontmatter.status.trim()
        ? parsed.frontmatter.status.trim()
        : 'Draft'
    const author =
      typeof parsed.frontmatter.author === 'string' ? parsed.frontmatter.author.trim() : ''
    const publishedAt =
      typeof parsed.frontmatter.published_at === 'string' && parsed.frontmatter.published_at.trim()
        ? parsed.frontmatter.published_at.trim()
        : undefined
    const view =
      typeof parsed.frontmatter.view === 'string' && parsed.frontmatter.view.trim()
        ? (parsed.frontmatter.view.trim().toLowerCase() as ItemViewId)
        : undefined

    const allowedExts = getConfig().allowedImageExtensions
    const images = fs
      .readdirSync(bundleDir, { withFileTypes: true })
      .filter((e) => {
        if (!e.isFile()) {
          return false
        }
        const ext = path.extname(e.name).slice(1).toLowerCase()
        return allowedExts.has(ext)
      })
      .map((e) => e.name)
      .sort()

    const commentCount = countBundleComments(section.dirPath, folderPath, slug)
    const pathUrl = `/${section.sectionId}/${contentId}`

    return {
      sectionId: section.sectionId,
      contentId,
      folderPath,
      slug,
      ...(guid ? { guid } : {}),
      contentType: rawType,
      title: parsed.title || slug,
      description,
      summary: description,
      status,
      author,
      tags: normalizeTags(parsed.frontmatter.tags),
      ...(created ? { created } : {}),
      ...(publishedAt ? { publishedAt } : {}),
      ...(source ? { source } : {}),
      updatedAt: stats.mtime.toISOString(),
      ...(view ? { view } : {}),
      ...(images[0] ? { coverImage: images[0] } : {}),
      commentCount,
      pathUrl,
      scopePath: scopeFor(section.sectionId, ...segments),
      filePath: mdPath,
      bundleDir,
      rawMarkdown,
      revision: doc.revision,
      values: doc.values,
      extraFrontmatter: doc.extraFrontmatter,
      extraSections: doc.extraSections,
      images,
    }
  } catch {
    return null
  }
}

/**
 * Loads a single page-bundle item by `(sectionId, contentId)`.
 *
 * @param sectionId - Top-level section slug
 * @param contentId - Relative bundle path inside the section (arbitrary depth)
 * @param contentDir - Optional content root directory
 * @returns StoredContentItem or null if not found
 */
export function getBundleItem(
  sectionId: string,
  contentId: string,
  contentDir?: string,
): StoredContentItem | null {
  const section = getSection(sectionId, contentDir)
  if (!section) {
    return null
  }
  const segments = splitContentSegments(contentId)
  if (segments.length === 0) {
    return null
  }
  const bundleDir = resolveSafeContentPath(section.dirPath, ...segments)
  const mdPath = getBundleMarkdownPath(bundleDir)
  if (!mdPath) {
    return null
  }
  return loadBundleAtPath(section, segments.join('/'), bundleDir, mdPath)
}

/**
 * Recursively lists all page-bundle item summaries inside a top-level section.
 *
 * @param sectionId - Top-level section slug
 * @param contentDir - Optional content root directory
 * @returns Array of ContentItemSummary sorted by the section's `sortBy` + `order`
 */
export function listSectionItems(sectionId: string, contentDir?: string): ContentItemSummary[] {
  const section = getSection(sectionId, contentDir)
  if (!section || !fs.existsSync(section.dirPath)) {
    return []
  }

  const items: ContentItemSummary[] = []
  const walk = (dirPath: string, relSegments: string[]): void => {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name.startsWith('_')) {
        continue
      }
      const childSegments = [...relSegments, entry.name]
      const childDir = resolveSafeContentPath(section.dirPath, ...childSegments)
      const mdPath = getBundleMarkdownPath(childDir)
      if (mdPath) {
        const loaded = loadBundleAtPath(section, childSegments.join('/'), childDir, mdPath)
        if (loaded) {
          const {
            filePath: _fp,
            bundleDir: _bd,
            rawMarkdown: _rm,
            revision: _rev,
            values: _val,
            extraFrontmatter: _ef,
            extraSections: _es,
            images: _img,
            ...summary
          } = loaded
          items.push(summary)
        }
      } else {
        walk(childDir, childSegments)
      }
    }
  }

  walk(section.dirPath, [])
  return sortFolderChildren(items, section.sortBy, section.order)
}

/**
 * Resolves a URL path inside a top-level section to either a Folder (with optional `defaultItem`)
 * or a Page-Bundle item.
 *
 * @param sectionId - Top-level section slug
 * @param relativeSegments - Path segments following `/:section/`
 * @param contentDir - Optional content root directory
 * @returns ResolvedPathTarget
 */
export function resolveSectionPath(
  sectionId: string,
  relativeSegments: string[],
  contentDir?: string,
): ResolvedPathTarget {
  const section = getSection(sectionId, contentDir)
  if (!section) {
    return { kind: 'not_found' }
  }
  const cleanSegs = relativeSegments.map((s) => s.trim()).filter(Boolean)
  if (cleanSegs.length === 0) {
    const defaultItem = section.defaultPage
      ? getBundleItem(sectionId, section.defaultPage, contentDir) ?? undefined
      : undefined
    return { kind: 'folder', folder: section, ...(defaultItem ? { defaultItem } : {}) }
  }

  const targetDir = resolveSafeContentPath(section.dirPath, ...cleanSegs)
  if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
    return { kind: 'not_found' }
  }

  const mdPath = getBundleMarkdownPath(targetDir)
  if (mdPath) {
    const item = loadBundleAtPath(section, cleanSegs.join('/'), targetDir, mdPath)
    if (!item) {
      return { kind: 'not_found' }
    }
    const parentFolder = resolveFolderConfig(section, cleanSegs.slice(0, -1))
    return { kind: 'item', folder: parentFolder, item }
  }

  const folder = resolveFolderConfig(section, cleanSegs)
  const defaultContentId = folder.defaultPage
    ? [...cleanSegs, folder.defaultPage].join('/')
    : undefined
  const defaultItem = defaultContentId
    ? getBundleItem(sectionId, defaultContentId, contentDir) ?? undefined
    : undefined

  return { kind: 'folder', folder, ...(defaultItem ? { defaultItem } : {}) }
}

/**
 * Builds a permission-filtered, `_folder.json`-sorted recursive navigation tree for a section.
 *
 * @param sectionId - Top-level section slug
 * @param user - Viewing AuthUser (filters unreadable/Draft items)
 * @param contentDir - Optional content root directory
 * @returns Recursive ContentTreeNode array
 */
export function buildSectionTree(
  sectionId: string,
  user: AuthUser | null | undefined,
  contentDir?: string,
): ContentTreeNode[] {
  const section = getSection(sectionId, contentDir)
  if (!section || !fs.existsSync(section.dirPath)) {
    return []
  }

  const buildNodes = (folder: FolderConfig, relSegments: string[]): ContentTreeNode[] => {
    const entries = fs.readdirSync(folder.dirPath, { withFileTypes: true })
    const rawNodes: Array<
      ContentTreeNode & { publishedAt?: string; updatedAt?: string }
    > = []

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name.startsWith('_')) {
        continue
      }
      const childSegments = [...relSegments, entry.name]
      const childDir = resolveSafeContentPath(section.dirPath, ...childSegments)
      const mdPath = getBundleMarkdownPath(childDir)

      if (mdPath) {
        const item = loadBundleAtPath(section, childSegments.join('/'), childDir, mdPath)
        if (!item || !canReadContentItem(user, item.scopePath, item.status, item.author)) {
          continue
        }
        rawNodes.push({
          kind: 'item',
          slug: item.slug,
          title: item.title,
          pathUrl: item.pathUrl,
          relativePath: item.contentId,
          status: item.status,
          contentType: item.contentType,
          isDefaultPage: folder.defaultPage === item.slug.toLowerCase(),
          publishedAt: item.publishedAt,
          updatedAt: item.updatedAt,
          children: [],
        })
      } else {
        const subFolder = resolveFolderConfig(section, childSegments)
        const children = buildNodes(subFolder, childSegments)
        rawNodes.push({
          kind: 'folder',
          slug: subFolder.id,
          title: subFolder.title,
          pathUrl: `/${section.sectionId}/${subFolder.relativePath}`,
          relativePath: subFolder.relativePath,
          children,
        })
      }
    }

    return sortFolderChildren(rawNodes, folder.sortBy, folder.order).map(
      ({ publishedAt: _p, updatedAt: _u, ...node }) => node,
    )
  }

  return buildNodes(section, [])
}

/** Input payload for saving a generic page-bundle item via `saveBundleItem()`. */
export interface SaveBundleItemInput {
  contentId: string
  oldContentId?: string
  contentType: string
  values: Record<string, unknown>
  extraFrontmatter?: Record<string, unknown>
  extraSections?: Array<{ heading: string; key: string; body: string }>
  commitMessage: string
  author?: { authorName?: string; authorEmail?: string }
}

/**
 * Atomically writes a schema-driven page-bundle Markdown file (handling folder moves cleanly)
 * inside `withRepoLock()` and commits to the unified `/content` Git repository.
 *
 * @param sectionId - Top-level section slug
 * @param input - SaveBundleItemInput payload
 * @param contentDir - Optional content root directory
 * @returns Newly saved StoredContentItem
 */
export async function saveBundleItem(
  sectionId: string,
  input: SaveBundleItemInput,
  contentDir?: string,
): Promise<StoredContentItem> {
  const repoRoot = path.resolve(contentDir ?? getConfig().contentDir)
  const section = getSection(sectionId, repoRoot)
  if (!section) {
    throw new Error(`Unknown content section: "${sectionId}"`)
  }
  const typeMod = getContentType(input.contentType)
  if (!typeMod) {
    throw new Error(`Unknown content type: "${input.contentType}"`)
  }

  const newSegments = splitContentSegments(input.contentId)
  if (newSegments.length === 0) {
    throw new Error('Target contentId cannot be empty.')
  }
  const newSlug = newSegments[newSegments.length - 1]
  const newBundleDir = resolveSafeContentPath(section.dirPath, ...newSegments)
  const newMdPath = resolveSafeContentPath(newBundleDir, `${newSlug}.md`)

  // Look up existing markdown from either the target path or the old path (when moving/renaming)
  let originalRaw: string | undefined
  if (fs.existsSync(newMdPath)) {
    originalRaw = fs.readFileSync(newMdPath, 'utf-8')
  } else if (input.oldContentId && input.oldContentId !== input.contentId) {
    const oldSegs = splitContentSegments(input.oldContentId)
    if (oldSegs.length > 0) {
      const oldSlug = oldSegs[oldSegs.length - 1]
      const oldMdPath = resolveSafeContentPath(section.dirPath, ...oldSegs, `${oldSlug}.md`)
      if (fs.existsSync(oldMdPath)) {
        originalRaw = fs.readFileSync(oldMdPath, 'utf-8')
      }
    }
  }
  const existingParsed = originalRaw ? parseMarkdownDocument(originalRaw) : null
  const existingGuid =
    typeof existingParsed?.frontmatter.guid === 'string' && existingParsed.frontmatter.guid.trim()
      ? existingParsed.frontmatter.guid.trim()
      : Bun.randomUUIDv7()
  const existingCreated =
    typeof existingParsed?.frontmatter.created === 'string' && existingParsed.frontmatter.created.trim()
      ? existingParsed.frontmatter.created.trim()
      : new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' })

  const cleanedExtra: Record<string, unknown> = { ...(input.extraFrontmatter ?? {}) }
  delete cleanedExtra.summary
  delete cleanedExtra.content_type

  const markdown = writeMarkdownDocument(typeMod.getSchema(), input.values, {
    originalRaw,
    status: typeof input.values.status === 'string' ? input.values.status : undefined,
    author: typeof input.values.author === 'string' ? input.values.author : undefined,
    extraFrontmatter: {
      ...cleanedExtra,
      guid: existingGuid,
      type: typeMod.id,
      created: existingCreated,
    },
  })

  await withRepoLock(repoRoot, async () => {
    const pathsToStage: string[] = []
    const oldClean = input.oldContentId ? splitContentSegments(input.oldContentId).join('/') : ''
    const newClean = newSegments.join('/')

    if (oldClean && oldClean !== newClean) {
      const oldBundleDir = resolveSafeContentPath(section.dirPath, ...splitContentSegments(oldClean))
      if (fs.existsSync(oldBundleDir)) {
        fs.mkdirSync(path.dirname(newBundleDir), { recursive: true })
        fs.renameSync(oldBundleDir, newBundleDir)
        const oldSlug = splitContentSegments(oldClean).pop()!
        const renamedOldMd = path.join(newBundleDir, `${oldSlug}.md`)
        if (oldSlug !== newSlug && fs.existsSync(renamedOldMd)) {
          fs.unlinkSync(renamedOldMd)
        }
        pathsToStage.push(path.relative(repoRoot, oldBundleDir))
      }
    }

    fs.mkdirSync(newBundleDir, { recursive: true })
    fs.writeFileSync(newMdPath, markdown, 'utf-8')
    pathsToStage.push(path.relative(repoRoot, newBundleDir))

    await gitCommitPaths(pathsToStage, input.commitMessage, {
      repoDir: repoRoot,
      authorName: input.author?.authorName,
      authorEmail: input.author?.authorEmail,
    })
  })

  const saved = loadBundleAtPath(section, newSegments.join('/'), newBundleDir, newMdPath)
  if (!saved) {
    throw new Error(`Failed to reload saved bundle: ${sectionId}/${input.contentId}`)
  }
  return saved
}

/**
 * Atomically deletes a page-bundle directory inside `withRepoLock()` and commits the deletion.
 *
 * @param sectionId - Top-level section slug
 * @param contentId - Relative bundle path inside the section
 * @param author - Optional Git author override
 * @param contentDir - Optional content root directory
 * @returns True if deleted, false if not found
 */
export async function deleteBundleItem(
  sectionId: string,
  contentId: string,
  author?: GitAuthorInfo,
  contentDir?: string,
): Promise<boolean> {
  const repoRoot = path.resolve(contentDir ?? getConfig().contentDir)
  const section = getSection(sectionId, repoRoot)
  if (!section) {
    return false
  }
  const segments = splitContentSegments(contentId)
  if (segments.length === 0) {
    return false
  }
  const bundleDir = resolveSafeContentPath(section.dirPath, ...segments)
  if (!fs.existsSync(bundleDir)) {
    return false
  }

  await withRepoLock(repoRoot, async () => {
    fs.rmSync(bundleDir, { recursive: true, force: true })
    const relPath = path.relative(repoRoot, bundleDir)
    await gitCommitPaths([relPath], `Delete ${sectionId}/${segments.join('/')}`, {
      repoDir: repoRoot,
      authorName: author?.authorName,
      authorEmail: author?.authorEmail,
    })
  })
  return true
}
