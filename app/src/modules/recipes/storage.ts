/**
 * @file Filesystem RecipeMD storage, in-memory index cache, and Git auto-versioning.
 */

import fs from 'node:fs'
import path from 'node:path'
import { getConfig } from '@/config'
import { gitCommitPaths } from '@/content/gitOperations'
import { getContentImagesDir, listContentImages } from '@/content/imageService'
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

/**
 * Invalidates the in-memory recipe index cache (called after any create/edit/move/delete).
 */
export function invalidateRecipeCache(): void {
  indexCache = null
}

/**
 * Normalizes a recipe identifier such as `dessert/creme-brulee` or `dessert/creme-brulee.md`
 * into safe `{ category, slug, id }` components.
 *
 * @param recipeRef - Relative recipe path (e.g. `dessert/creme-brulee`)
 * @returns Normalized `{ category, slug, id }`
 */
export function parseRecipeId(recipeRef: string): { category: string; slug: string; id: string } {
  const cleaned = recipeRef.trim().replace(/^\/+|\/+$/g, '').replace(/\.md$/i, '')
  const parts = cleaned.split('/').filter(Boolean)

  if (parts.length === 1) {
    const slug = sanitizePathSegment(parts[0])
    return { category: '', slug, id: slug }
  }
  if (parts.length === 2) {
    const category = sanitizePathSegment(parts[0])
    const slug = sanitizePathSegment(parts[1])
    return { category, slug, id: `${category}/${slug}` }
  }
  throw new Error(`Invalid recipe path: "${recipeRef}"`)
}

/**
 * Resolves the absolute `.md` file path for a recipe inside `recipesDir`.
 *
 * @param recipeRef - Relative recipe identifier
 * @param recipesDir - Optional recipes root directory
 * @returns Verified absolute path to the `.md` file
 */
export function getRecipeFilePath(recipeRef: string, recipesDir?: string): string {
  const baseDir = recipesDir ?? getConfig().recipesDir
  const { category, slug } = parseRecipeId(recipeRef)
  return category
    ? resolveSafeContentPath(baseDir, category, `${slug}.md`)
    : resolveSafeContentPath(baseDir, `${slug}.md`)
}

/**
 * Checks whether a recipe `.md` file exists.
 *
 * @param recipeRef - Relative recipe identifier
 * @param recipesDir - Optional recipes root directory
 * @returns True if the file exists
 */
export function recipeExists(recipeRef: string, recipesDir?: string): boolean {
  try {
    return fs.existsSync(getRecipeFilePath(recipeRef, recipesDir))
  } catch {
    return false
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
 * Scans `recipesDir` and builds (or returns the cached) list of `RecipeSummary` objects.
 *
 * @param recipesDir - Optional recipes root directory
 * @param forceRefresh - Bypass cache and re-scan disk
 * @returns Sorted array of RecipeSummary records
 */
export function listRecipeSummaries(recipesDir?: string, forceRefresh: boolean = false): RecipeSummary[] {
  const baseDir = recipesDir ?? getConfig().recipesDir
  if (!forceRefresh && indexCache && cachedDir === baseDir) {
    return indexCache
  }

  if (!fs.existsSync(baseDir)) {
    return []
  }

  const summaries: RecipeSummary[] = []

  const scanFile = (category: string, filename: string, fullPath: string) => {
    if (!filename.endsWith('.md') || filename.startsWith('_') || filename.startsWith('.')) {
      return
    }
    try {
      const slug = filename.slice(0, -3)
      const id = category ? `${category}/${slug}` : slug
      const raw = fs.readFileSync(fullPath, 'utf-8')
      const parsed = parseRecipeMarkdown(raw)
      const stats = fs.statSync(fullPath)
      const images = category ? listContentImages(baseDir, category, slug) : []
      const ingredientCount = parsed.ingredients.reduce((sum, g) => sum + g.ingredients.length, 0)

      summaries.push({
        id,
        category: category || 'uncategorized',
        slug,
        title: parsed.title,
        description: parsed.description,
        tags: parsed.tags,
        servingsText: formatYieldsText(parsed.yields),
        ingredientCount,
        hasImages: images.length > 0,
        imageCount: images.length,
        updatedAt: stats.mtime.toISOString(),
      })
    } catch {
      // Skip unreadable files
    }
  }

  const rootEntries = fs.readdirSync(baseDir, { withFileTypes: true })
  for (const entry of rootEntries) {
    if (entry.name.startsWith('.')) {
      continue
    }
    const entryPath = path.join(baseDir, entry.name)
    if (entry.isFile() && entry.name.endsWith('.md')) {
      scanFile('', entry.name, entryPath)
    } else if (entry.isDirectory()) {
      const subEntries = fs.readdirSync(entryPath, { withFileTypes: true })
      for (const sub of subEntries) {
        if (sub.isFile() && sub.name.endsWith('.md')) {
          scanFile(entry.name, sub.name, path.join(entryPath, sub.name))
        }
      }
    }
  }

  summaries.sort((a, b) => a.title.localeCompare(b.title))
  indexCache = summaries
  cachedDir = baseDir
  return summaries
}

/**
 * Loads a single recipe from disk and parses its RecipeMD content.
 *
 * @param recipeRef - Relative recipe path (`category/slug`)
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
    category: category || 'uncategorized',
    slug,
    filePath,
    rawContent,
    recipe: parseRecipeMarkdown(rawContent),
    updatedAt: stats.mtime.toISOString(),
  }
}

/**
 * Writes a new or updated recipe to disk, invalidates the index cache, and commits to Git.
 *
 * @param category - Target category folder name
 * @param slug - Target recipe slug (or title to slugify)
 * @param rawContent - Canonical RecipeMD file content
 * @param options - Optional recipesDir and commit message
 * @returns Saved StoredRecipe
 */
export async function saveRecipe(
  category: string,
  slug: string,
  rawContent: string,
  options: { recipesDir?: string; commitMessage?: string; isNew?: boolean } = {},
): Promise<StoredRecipe> {
  const baseDir = options.recipesDir ?? getConfig().recipesDir
  const safeCategory = sanitizePathSegment(slugify(category))
  const safeSlug = sanitizePathSegment(slugify(slug))
  const id = `${safeCategory}/${safeSlug}`
  const filePath = resolveSafeContentPath(baseDir, safeCategory, `${safeSlug}.md`)

  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, rawContent, 'utf-8')
  invalidateRecipeCache()

  const relPath = path.relative(baseDir, filePath)
  const action = options.isNew ? 'Add' : 'Update'
  await gitCommitPaths([relPath], options.commitMessage || `${action} recipe: ${id}`, {
    repoDir: baseDir,
  })

  const loaded = getStoredRecipe(id, baseDir)
  if (!loaded) {
    throw new Error(`Failed to reload saved recipe: ${id}`)
  }
  return loaded
}

/**
 * Moves/renames a recipe `.md` file and its sibling image folder to a new category/slug,
 * writes updated content, invalidates the cache, and commits to Git.
 *
 * @param oldRef - Existing recipe id (`oldCategory/oldSlug`)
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
): Promise<StoredRecipe> {
  const baseDir = recipesDir ?? getConfig().recipesDir
  const oldParsed = parseRecipeId(oldRef)
  const safeNewCategory = sanitizePathSegment(slugify(newCategory))
  const safeNewSlug = sanitizePathSegment(slugify(newSlug))
  const newId = `${safeNewCategory}/${safeNewSlug}`

  if (oldParsed.id === newId) {
    return saveRecipe(safeNewCategory, safeNewSlug, rawContent, { recipesDir: baseDir })
  }

  const oldFilePath = getRecipeFilePath(oldParsed.id, baseDir)
  const newFilePath = resolveSafeContentPath(baseDir, safeNewCategory, `${safeNewSlug}.md`)

  if (fs.existsSync(newFilePath)) {
    throw new Error(`A recipe already exists at "${newId}"`)
  }

  fs.mkdirSync(path.dirname(newFilePath), { recursive: true })
  fs.writeFileSync(newFilePath, rawContent, 'utf-8')
  if (fs.existsSync(oldFilePath)) {
    fs.unlinkSync(oldFilePath)
  }

  // Move sibling .DATA and legacy image folders if present
  const pathsToStage = [path.relative(baseDir, oldFilePath), path.relative(baseDir, newFilePath)]
  if (oldParsed.category) {
    for (const suffix of ['.DATA', '']) {
      const oldFolder = resolveSafeContentPath(baseDir, oldParsed.category, `${oldParsed.slug}${suffix}`)
      const newFolder = resolveSafeContentPath(baseDir, safeNewCategory, `${safeNewSlug}${suffix}`)
      if (fs.existsSync(oldFolder)) {
        fs.mkdirSync(path.dirname(newFolder), { recursive: true })
        fs.renameSync(oldFolder, newFolder)
        pathsToStage.push(path.relative(baseDir, oldFolder), path.relative(baseDir, newFolder))
      }
    }
  }

  invalidateRecipeCache()
  await gitCommitPaths(pathsToStage, `Move recipe: ${oldParsed.id} -> ${newId}`, {
    repoDir: baseDir,
  })

  const loaded = getStoredRecipe(newId, baseDir)
  if (!loaded) {
    throw new Error(`Failed to reload moved recipe: ${newId}`)
  }
  return loaded
}

/**
 * Deletes a recipe `.md` file and its sibling image folder, invalidates the cache, and commits to Git.
 *
 * @param recipeRef - Recipe identifier (`category/slug`)
 * @param recipesDir - Optional recipes root directory
 * @returns True if deleted, false if not found
 */
export async function deleteRecipe(recipeRef: string, recipesDir?: string): Promise<boolean> {
  const baseDir = recipesDir ?? getConfig().recipesDir
  const parsed = parseRecipeId(recipeRef)
  const filePath = getRecipeFilePath(parsed.id, baseDir)
  if (!fs.existsSync(filePath)) {
    return false
  }

  const pathsToStage = [path.relative(baseDir, filePath)]
  fs.unlinkSync(filePath)

  if (parsed.category) {
    for (const suffix of ['.DATA', '']) {
      const folder = resolveSafeContentPath(baseDir, parsed.category, `${parsed.slug}${suffix}`)
      if (fs.existsSync(folder)) {
        fs.rmSync(folder, { recursive: true, force: true })
        pathsToStage.push(path.relative(baseDir, folder))
      }
    }
  }

  invalidateRecipeCache()
  await gitCommitPaths(pathsToStage, `Delete recipe: ${parsed.id}`, { repoDir: baseDir })
  return true
}
