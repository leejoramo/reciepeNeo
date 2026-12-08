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
import { getContentBundleDir } from '@/content/imageService'
import { resolveSafeContentPath } from '@/utils/pathSafety'
import { parseCommentsMarkdown, serializeCommentsMarkdown } from './parser'
import type { CommentEntry, CommentMutationResult, CommentStoreAdapter } from './types'

const COMMENTS_FILENAME = 'comments.md'
const HEADER_COUNT_RE = /^#{2,3}\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\s+·\s+@/gm

/**
 * Resolves the root directory for a Markdown page-bundle content type.
 *
 * @param contentType - Content type ID (e.g. `'recipes'`)
 * @returns Absolute root directory path
 */
export function resolveContentBaseDir(contentType: string): string {
  const config = getConfig()
  if (contentType === 'recipes') {
    return config.recipesDir
  }
  throw new Error(`Unsupported Markdown comment content type: "${contentType}"`)
}

/**
 * Resolves the safe absolute path to `<baseDir>/<category>/<slug>/comments.md`.
 *
 * @param baseDir - Root content directory
 * @param category - Category slug
 * @param slug - Item slug
 * @returns Verified absolute path to `comments.md`
 */
export function getCommentsFilePath(baseDir: string, category: string, slug: string): string {
  const bundleDir = getContentBundleDir(baseDir, category, slug)
  return resolveSafeContentPath(bundleDir, COMMENTS_FILENAME)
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

function splitContentId(contentId: string): { category: string; slug: string } {
  const parts = contentId.trim().replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)
  if (parts.length !== 2) {
    throw new Error(`Invalid contentId (expected "<category>/<slug>"): "${contentId}"`)
  }
  return { category: parts[0], slug: parts[1] }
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
    const { category, slug } = splitContentId(contentId)
    return readCommentsFromFile(getCommentsFilePath(baseDir, category, slug))
  },

  async saveAll(
    contentType: string,
    contentId: string,
    comments: CommentEntry[],
    commitMessage: string,
    author?: { authorName?: string; authorEmail?: string },
  ): Promise<void> {
    const baseDir = resolveContentBaseDir(contentType)
    const { category, slug } = splitContentId(contentId)

    await withRepoLock(baseDir, async () => {
      const filePath = getCommentsFilePath(baseDir, category, slug)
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
    const { category, slug } = splitContentId(contentId)

    return withRepoLock(baseDir, async () => {
      const filePath = getCommentsFilePath(baseDir, category, slug)
      const existing = readCommentsFromFile(filePath)
      const { comments, commitMessage, result } = mutator(existing)
      await writeAndCommitComments(baseDir, filePath, comments, commitMessage, author)
      return result
    })
  },
}
