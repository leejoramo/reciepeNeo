/**
 * @file Filesystem RecipeMD storage, in-memory index cache, and Git auto-versioning.
 *
 * Enforces the single canonical Named Page-Bundle structure:
 *   `<recipesDir>/<category>/<slug>/<slug>.md`
 *   `<recipesDir>/<category>/<slug>/<image-files>`
 */

import fs from 'node:fs'
import path from 'node:path'
import { getConfig } from '@/config'
import { gitCommitPaths, withRepoLock } from '@/content/gitOperations'
import { reconcileContentImages } from '@/content/imageGallery'
import { getContentBundleDir, listContentImages } from '@/content/imageService'
import { countBundleComments } from '@/modules/comments/markdownStore'
import { resolveSafeContentPath, sanitizePathSegment, slugify } from '@/utils/pathSafety'
import { parseRecipeMarkdown } from './parser'
import type { Recipe, RecipeSummary } from './types'
import { formatYieldsText } from './writer'

/**
 * Full loaded recipe record combining parsed RecipeMD data and filesystem metadata.
 */
export interface StoredRecipe {
  id: string
  category: string
  slug: string
  filePath: string
  rawContent: string
  recipe: Recipe
  updatedAt: string
}

let indexCache: RecipeSummary[] | null = null
let cachedDir: string | null = null
let cachedDirStamp: string | null = null

/**
 * Computes a fast filesystem/Git-HEAD stamp for `baseDir` so external edits (`git pull`,
 * manual file edits) automatically invalidate the in-memory recipe index cache.
 */
function computeDirectoryStamp(baseDir: string): string {
  try {
    const dirStat = fs.statSync(baseDir)
    const headPath = path.join(baseDir, '.git', 'HEAD')
    if (fs.existsSync(headPath)) {
      const headRaw = fs.readFileSync(headPath, 'utf-8').trim()
      if (headRaw.startsWith('ref:')) {
        const refFile = path.join(baseDir, '.git', headRaw.slice(4).trim())
        if (fs.existsSync(refFile)) {
          const refHash = fs.readFileSync(refFile, 'utf-8').trim()
          return `${dirStat.mtimeMs}:${refHash}`
        }
      }
      return `${dirStat.mtimeMs}:${headRaw}`
    }
    return String(dirStat.mtimeMs)
  } catch {
    return ''
  }
}

/**
 * Invalidates the in-memory recipe index cache (called after any create/edit/move/delete).
 */
export function invalidateRecipeCache(): void {
  indexCache = null
  cachedDirStamp = null
}

/**
 * Updates a single recipe's `commentCount` in the in-memory index cache in O(1) without
 * forcing a full filesystem rescan.
 *
 * @param recipeId - Canonical recipe ID (`<category>/<slug>`)
 * @param commentCount - Updated comment count
 */
export function updateRecipeCommentCount(recipeId: string, commentCount: number): void {
  if (!indexCache) {
    return
  }
  const entry = indexCache.find((r) => r.id === recipeId)
  if (entry) {
    entry.commentCount = Math.max(0, commentCount)
    if (cachedDir) {
      cachedDirStamp = computeDirectoryStamp(cachedDir)
    }
  }
}

/**
 * Normalizes a recipe identifier (`<category>/<slug>`) into safe `{ category, slug, id }`.
 *
 * @param recipeRef - Relative recipe path (e.g. `dessert/creme-brulee`)
 * @returns Normalized `{ category, slug, id }`
 */
export function parseRecipeId(recipeRef: string): { category: string; slug: string; id: string } {
  const cleaned = recipeRef.trim().replace(/^\/+|\/+$/g, '').replace(/\.md$/i, '')
  const parts = cleaned.split('/').filter(Boolean)

  if (parts.length !== 2) {
    throw new Error(`Invalid recipe path (expected "<category>/<slug>"): "${recipeRef}"`)
  }

  const category = sanitizePathSegment(parts[0])
  const slug = sanitizePathSegment(parts[1])
  return { category, slug, id: `${category}/${slug}` }
}

/**
 * Resolves the absolute `<slug>.md` file path inside the recipe's Named Page-Bundle folder:
 * `<recipesDir>/<category>/<slug>/<slug>.md`.
 *
 * @param recipeRef - Relative recipe identifier (`<category>/<slug>`)
 * @param recipesDir - Optional recipes root directory
 * @returns Verified absolute path to `<slug>.md`
 */
export function getRecipeFilePath(recipeRef: string, recipesDir?: string): string {
  const baseDir = recipesDir ?? getConfig().recipesDir
  const { category, slug } = parseRecipeId(recipeRef)
  return resolveSafeContentPath(baseDir, category, slug, `${slug}.md`)
}

/**
 * Checks whether a recipe bundle `<category>/<slug>/<slug>.md` exists.
 *
 * @param recipeRef - Relative recipe identifier (`<category>/<slug>`)
 * @param recipesDir - Optional recipes root directory
 * @returns True if the recipe exists
 */
export function recipeExists(recipeRef: string, recipesDir?: string): boolean {
  try {
    return fs.existsSync(getRecipeFilePath(recipeRef, recipesDir))
  } catch {
    return false
  }
}

/**
 * Metadata parsed from a category's optional `_category.md` file.
 */
export interface CategoryMetadata {
  slug: string
  title: string
  description: string
}

/**
 * Reads optional `_category.md` inside `<recipesDir>/<category>/` for a human-friendly title and intro.
 *
 * @param category - Category folder slug
 * @param recipesDir - Optional recipes root directory
 * @returns CategoryMetadata with fallback title derived from slug
 */
export function getCategoryMetadata(category: string, recipesDir?: string): CategoryMetadata {
  const baseDir = recipesDir ?? getConfig().recipesDir
  const fallbackTitle = category
    .split('-')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
    .join(' ')

  try {
    const catFile = resolveSafeContentPath(baseDir, sanitizePathSegment(category), '_category.md')
    if (!fs.existsSync(catFile)) {
      return { slug: category, title: fallbackTitle, description: '' }
    }
    const raw = fs.readFileSync(catFile, 'utf-8')
    let title = fallbackTitle
    const descLines: string[] = []
    for (const line of raw.split(/\r?\n/)) {
      const h1 = line.match(/^#\s+(.+)$/)
      if (h1 && title === fallbackTitle) {
        title = h1[1].trim()
        continue
      }
      if (line.trim()) {
        descLines.push(line.trim())
      }
    }
    return {
      slug: category,
      title,
      description: descLines.join(' '),
    }
  } catch {
    return { slug: category, title: fallbackTitle, description: '' }
  }
}

/**
 * Lists all category directory names in `recipesDir` (excluding hidden directories like `.git`).
 *
 * @param recipesDir - Optional recipes root directory
 * @returns Sorted array of category names
 */
export function listCategories(recipesDir?: string): string[] {
  const baseDir = recipesDir ?? getConfig().recipesDir
  if (!fs.existsSync(baseDir)) {
    return []
  }

  return fs
    .readdirSync(baseDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))
}

/**
 * Scans `<recipesDir>/<category>/<slug>/<slug>.md` and returns (or caches) `RecipeSummary[]`.
 *
 * @param recipesDir - Optional recipes root directory
 * @param forceRefresh - Bypass cache and re-scan disk
 * @returns Sorted array of RecipeSummary records
 */
export function listRecipeSummaries(recipesDir?: string, forceRefresh: boolean = false): RecipeSummary[] {
  const baseDir = recipesDir ?? getConfig().recipesDir
  const currentStamp = computeDirectoryStamp(baseDir)
  if (!forceRefresh && indexCache && cachedDir === baseDir && cachedDirStamp === currentStamp) {
    return indexCache
  }

  if (!fs.existsSync(baseDir)) {
    return []
  }

  const summaries: RecipeSummary[] = []
  const categories = listCategories(baseDir)

  for (const category of categories) {
    const categoryDir = resolveSafeContentPath(baseDir, category)
    const bundleEntries = fs.readdirSync(categoryDir, { withFileTypes: true })

    for (const bundle of bundleEntries) {
      if (!bundle.isDirectory() || bundle.name.startsWith('.') || bundle.name.startsWith('_')) {
        continue
      }

      const slug = bundle.name
      const mdPath = resolveSafeContentPath(categoryDir, slug, `${slug}.md`)
      if (!fs.existsSync(mdPath)) {
        continue
      }

      try {
        const id = `${category}/${slug}`
        const raw = fs.readFileSync(mdPath, 'utf-8')
        const parsed = parseRecipeMarkdown(raw)
        const stats = fs.statSync(mdPath)
        const images = listContentImages(baseDir, category, slug)
        const reconciledCover =
          images.length > 0
            ? reconcileContentImages(parsed.images, images, (f) => f).images[0]
            : undefined
        const ingredientCount = parsed.ingredients.reduce((sum, g) => sum + g.ingredients.length, 0)

        summaries.push({
          id,
          category,
          slug,
          title: parsed.title,
          status: parsed.status,
          author: parsed.author,
          description: parsed.description,
          tags: parsed.tags,
          servingsText: formatYieldsText(parsed.yields),
          ingredientCount,
          hasImages: images.length > 0,
          imageCount: images.length,
          commentCount: countBundleComments(baseDir, category, slug),
          ...(reconciledCover?.focalPoint ? { coverFocalPoint: reconciledCover.focalPoint } : {}),
          updatedAt: stats.mtime.toISOString(),
        })
      } catch {
        // Skip unreadable recipe files
      }
    }
  }

  summaries.sort((a, b) => a.title.localeCompare(b.title))
  indexCache = summaries
  cachedDir = baseDir
  cachedDirStamp = currentStamp
  return summaries
}

/**
 * Loads a single recipe from `<recipesDir>/<category>/<slug>/<slug>.md`.
 *
 * @param recipeRef - Relative recipe path (`<category>/<slug>`)
 * @param recipesDir - Optional recipes root directory
 * @returns StoredRecipe or null if not found
 */
export function getStoredRecipe(recipeRef: string, recipesDir?: string): StoredRecipe | null {
  const baseDir = recipesDir ?? getConfig().recipesDir
  const { category, slug, id } = parseRecipeId(recipeRef)
  const filePath = getRecipeFilePath(id, baseDir)
  if (!fs.existsSync(filePath)) {
    return null
  }
  const rawContent = fs.readFileSync(filePath, 'utf-8')
  const stats = fs.statSync(filePath)
  return {
    id,
    category,
    slug,
    filePath,
    rawContent,
    recipe: parseRecipeMarkdown(rawContent),
    updatedAt: stats.mtime.toISOString(),
  }
}

/**
 * Writes a new or updated recipe into `<category>/<slug>/<slug>.md`,
 * invalidates the index cache, and commits to Git.
 *
 * @param category - Target category folder name
 * @param slug - Target recipe slug (or title to slugify)
 * @param rawContent - Canonical RecipeMD file content
 * @param options - Optional recipesDir, commitMessage, and isNew flag
 * @returns Saved StoredRecipe
 */
export async function saveRecipe(
  category: string,
  slug: string,
  rawContent: string,
  options: {
    recipesDir?: string
    commitMessage?: string
    isNew?: boolean
    authorName?: string
    authorEmail?: string
  } = {},
): Promise<StoredRecipe> {
  const baseDir = options.recipesDir ?? getConfig().recipesDir
  return withRepoLock(baseDir, async () => {
    const safeCategory = sanitizePathSegment(slugify(category))
    const safeSlug = sanitizePathSegment(slugify(slug))
    const id = `${safeCategory}/${safeSlug}`
    const bundleDir = getContentBundleDir(baseDir, safeCategory, safeSlug)
    const filePath = resolveSafeContentPath(bundleDir, `${safeSlug}.md`)

    fs.mkdirSync(bundleDir, { recursive: true })
    fs.writeFileSync(filePath, rawContent, 'utf-8')
    invalidateRecipeCache()

    const relBundle = path.relative(baseDir, bundleDir)
    const action = options.isNew ? 'Add' : 'Update'
    await gitCommitPaths([relBundle], options.commitMessage || `${action} recipe: ${id}`, {
      repoDir: baseDir,
      authorName: options.authorName,
      authorEmail: options.authorEmail,
    })

    const loaded = getStoredRecipe(id, baseDir)
    if (!loaded) {
      throw new Error(`Failed to reload saved recipe: ${id}`)
    }
    return loaded
  })
}

/**
 * Atomically moves/renames a recipe's entire Named Page-Bundle folder (`<category>/<slug>/`)
 * along with all co-located images, renames `<slug>.md` if needed, writes updated content,
 * invalidates the cache, and commits to Git.
 *
 * @param oldRef - Existing recipe id (`<oldCategory>/<oldSlug>`)
 * @param newCategory - New category name
 * @param newSlug - New slug
 * @param rawContent - Updated RecipeMD content
 * @param recipesDir - Optional recipes root directory
 * @returns Moved StoredRecipe
 */
export async function moveAndSaveRecipe(
  oldRef: string,
  newCategory: string,
  newSlug: string,
  rawContent: string,
  recipesDir?: string,
  author?: { authorName?: string; authorEmail?: string },
): Promise<StoredRecipe> {
  const baseDir = recipesDir ?? getConfig().recipesDir
  const oldParsed = parseRecipeId(oldRef)
  const safeNewCategory = sanitizePathSegment(slugify(newCategory))
  const safeNewSlug = sanitizePathSegment(slugify(newSlug))
  const newId = `${safeNewCategory}/${safeNewSlug}`

  if (oldParsed.id === newId) {
    return saveRecipe(safeNewCategory, safeNewSlug, rawContent, {
      recipesDir: baseDir,
      authorName: author?.authorName,
      authorEmail: author?.authorEmail,
    })
  }

  return withRepoLock(baseDir, async () => {
    const oldBundleDir = getContentBundleDir(baseDir, oldParsed.category, oldParsed.slug)
    const newBundleDir = getContentBundleDir(baseDir, safeNewCategory, safeNewSlug)

    if (fs.existsSync(newBundleDir)) {
      throw new Error(`A recipe already exists at "${newId}"`)
    }

    fs.mkdirSync(path.dirname(newBundleDir), { recursive: true })
    if (fs.existsSync(oldBundleDir)) {
      fs.renameSync(oldBundleDir, newBundleDir)
      // Remove old <oldSlug>.md inside moved bundle if slug changed
      const staleMd = resolveSafeContentPath(newBundleDir, `${oldParsed.slug}.md`)
      if (oldParsed.slug !== safeNewSlug && fs.existsSync(staleMd)) {
        fs.unlinkSync(staleMd)
      }
    } else {
      fs.mkdirSync(newBundleDir, { recursive: true })
    }

    const newMdPath = resolveSafeContentPath(newBundleDir, `${safeNewSlug}.md`)
    fs.writeFileSync(newMdPath, rawContent, 'utf-8')

    invalidateRecipeCache()
    await gitCommitPaths(
      [path.relative(baseDir, oldBundleDir), path.relative(baseDir, newBundleDir)],
      `Move recipe: ${oldParsed.id} -> ${newId}`,
      {
        repoDir: baseDir,
        authorName: author?.authorName,
        authorEmail: author?.authorEmail,
      },
    )

    const loaded = getStoredRecipe(newId, baseDir)
    if (!loaded) {
      throw new Error(`Failed to reload moved recipe: ${newId}`)
    }
    return loaded
  })
}

/**
 * Atomically deletes a recipe's entire Named Page-Bundle folder (Markdown + all co-located images),
 * invalidates the cache, and commits to Git.
 *
 * @param recipeRef - Recipe identifier (`<category>/<slug>`)
 * @param recipesDir - Optional recipes root directory
 * @returns True if deleted, false if not found
 */
export async function deleteRecipe(
  recipeRef: string,
  recipesDir?: string,
  author?: { authorName?: string; authorEmail?: string },
): Promise<boolean> {
  const baseDir = recipesDir ?? getConfig().recipesDir
  return withRepoLock(baseDir, async () => {
    const parsed = parseRecipeId(recipeRef)
    const bundleDir = getContentBundleDir(baseDir, parsed.category, parsed.slug)
    if (!fs.existsSync(bundleDir)) {
      return false
    }

    const relBundle = path.relative(baseDir, bundleDir)
    fs.rmSync(bundleDir, { recursive: true, force: true })

    invalidateRecipeCache()
    await gitCommitPaths([relBundle], `Delete recipe: ${parsed.id}`, {
      repoDir: baseDir,
      authorName: author?.authorName,
      authorEmail: author?.authorEmail,
    })
    return true
  })
}
