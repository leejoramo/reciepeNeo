/**
 * @file Filesystem + Git storage for co-located `comments.md` inside Markdown page-bundles
 * (`<baseDir>/<category>/<slug>/comments.md`).
 * All reads-plus-writes are serialized atomically via `withRepoLock()` and auto-committed
 * with `resolveGitAuthor(user)` to prevent TOCTOU lost updates.
 */

import fs from 'node:fs'
import path from 'node:path'
import { getConfig } from '@/config'
import { gitCommitPaths, withRepoLock } from '@/content/gitOperations'
import { getSection } from '@/content/sectionRegistry'
import { resolveSafeContentPath } from '@/utils/pathSafety'
import { parseCommentsMarkdown, serializeCommentsMarkdown } from './parser'
import type { CommentEntry, CommentMutationResult, CommentStoreAdapter } from './types'

const COMMENTS_FILENAME = 'comments.md'
const HEADER_COUNT_RE = /^#{2,3}\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\s+·\s+@/gm

/**
 * Resolves the root directory for a Markdown page-bundle content section.
 * Supports `'recipes'` (honoring `config.recipesDir` overrides) and any discovered
 * section under `config.contentDir` via `SectionRegistry`.
 *
 * @param contentType - Section ID (e.g. `'recipes'`, `'blog'`, `'policies'`)
 * @returns Absolute root directory path
 */
export function resolveContentBaseDir(contentType: string): string {
  const clean = contentType.trim().toLowerCase()
  const config = getConfig()
  if (clean === 'recipes') {
    return config.recipesDir
  }
  const section = getSection(clean, config.contentDir)
  if (section) {
    return section.dirPath
  }
  throw new Error(`Unsupported Markdown comment content type: "${contentType}"`)
}

/**
 * Resolves the safe absolute path to `<baseDir>/<...folderSegments>/<slug>/comments.md`.
 * Supports both 2-segment `(category, slug)` and arbitrary-depth `(folderPath, slug)` paths.
 *
 * @param baseDir - Root section directory
 * @param folderOrCategory - Category slug or slash-separated folder path (may be empty `''`)
 * @param slug - Item bundle slug
 * @returns Verified absolute path to `comments.md`
 */
export function getCommentsFilePath(
  baseDir: string,
  folderOrCategory: string,
  slug: string,
): string {
  const folderSegs = folderOrCategory
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
  const cleanSlug = slug.trim()
  if (!cleanSlug) {
    throw new Error('Comment bundle slug cannot be empty.')
  }
  return resolveSafeContentPath(baseDir, ...folderSegs, cleanSlug, COMMENTS_FILENAME)
}

/**
 * Fast O(1)-per-bundle comment counter used when building index summaries (avoids full Markdown parsing).
 *
 * @param baseDir - Root content directory
 * @param category - Category slug
 * @param slug - Item slug
 * @returns Number of comments (including 1-level replies) in `comments.md` (0 if absent)
 */
export function countBundleComments(baseDir: string, category: string, slug: string): number {
  try {
    const filePath = getCommentsFilePath(baseDir, category, slug)
    if (!fs.existsSync(filePath)) {
      return 0
    }
    const raw = fs.readFileSync(filePath, 'utf-8')
    const matches = raw.match(HEADER_COUNT_RE)
    return matches ? matches.length : 0
  } catch {
    return 0
  }
}

function splitContentId(contentId: string): { folderPath: string; slug: string } {
  const parts = contentId.trim().replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)
  if (parts.length === 0) {
    throw new Error(`Invalid contentId (cannot be empty): "${contentId}"`)
  }
  return {
    folderPath: parts.slice(0, -1).join('/'),
    slug: parts[parts.length - 1],
  }
}

function readCommentsFromFile(filePath: string): CommentEntry[] {
  if (!fs.existsSync(filePath)) {
    return []
  }
  return parseCommentsMarkdown(fs.readFileSync(filePath, 'utf-8'))
}

async function writeAndCommitComments(
  baseDir: string,
  filePath: string,
  comments: CommentEntry[],
  commitMessage: string,
  author?: { authorName?: string; authorEmail?: string },
): Promise<void> {
  const bundleDir = path.dirname(filePath)
  const serialized = serializeCommentsMarkdown(comments)

  if (!serialized) {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath)
    }
  } else {
    fs.mkdirSync(bundleDir, { recursive: true })
    fs.writeFileSync(filePath, serialized, 'utf-8')
  }

  const relPath = path.relative(baseDir, filePath)
  await gitCommitPaths([relPath], commitMessage, {
    repoDir: baseDir,
    authorName: author?.authorName,
    authorEmail: author?.authorEmail,
  })
}

/**
 * Markdown page-bundle implementation of `CommentStoreAdapter`.
 */
export const markdownCommentStore: CommentStoreAdapter = {
  list(contentType: string, contentId: string): CommentEntry[] {
    const baseDir = resolveContentBaseDir(contentType)
    const { folderPath, slug } = splitContentId(contentId)
    return readCommentsFromFile(getCommentsFilePath(baseDir, folderPath, slug))
  },

  async saveAll(
    contentType: string,
    contentId: string,
    comments: CommentEntry[],
    commitMessage: string,
    author?: { authorName?: string; authorEmail?: string },
  ): Promise<void> {
    const baseDir = resolveContentBaseDir(contentType)
    const { folderPath, slug } = splitContentId(contentId)

    await withRepoLock(baseDir, async () => {
      const filePath = getCommentsFilePath(baseDir, folderPath, slug)
      await writeAndCommitComments(baseDir, filePath, comments, commitMessage, author)
    })
  },

  async mutate<T>(
    contentType: string,
    contentId: string,
    mutator: (existing: CommentEntry[]) => CommentMutationResult<T>,
    author?: { authorName?: string; authorEmail?: string },
  ): Promise<T> {
    const baseDir = resolveContentBaseDir(contentType)
    const { folderPath, slug } = splitContentId(contentId)

    return withRepoLock(baseDir, async () => {
      const filePath = getCommentsFilePath(baseDir, folderPath, slug)
      const existing = readCommentsFromFile(filePath)
      const { comments, commitMessage, result } = mutator(existing)
      await writeAndCommitComments(baseDir, filePath, comments, commitMessage, author)
      return result
    })
  },
}
