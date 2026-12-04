/**
 * @file Collection statistics and RecipeMD compliance audit helpers.
 */

import fs from 'node:fs'
import { validateRecipeMarkdown } from './parser'
import { getRecipeFilePath, listRecipeSummaries } from './storage'
import type { RecipeCollectionStats, RecipeValidationResult } from './types'

/**
 * Computes collection-wide recipe statistics (categories, tags, images, average ingredients).
 *
 * @param recipesDir - Optional recipes root directory
 * @returns RecipeCollectionStats snapshot
 */
export function computeCollectionStats(recipesDir?: string): RecipeCollectionStats {
  const summaries = listRecipeSummaries(recipesDir, true)
  const categoryCounts = new Map<string, number>()
  const tagCounts = new Map<string, number>()

  let totalImages = 0
  let recipesWithImages = 0
  let totalIngredients = 0

  for (const item of summaries) {
    categoryCounts.set(item.category, (categoryCounts.get(item.category) ?? 0) + 1)
    for (const tag of item.tags) {
      const normalized = tag.toLowerCase()
      tagCounts.set(normalized, (tagCounts.get(normalized) ?? 0) + 1)
    }
    totalImages += item.imageCount
    if (item.hasImages) {
      recipesWithImages++
    }
    totalIngredients += item.ingredientCount
  }

  const categories = Array.from(categoryCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))

  const topTags = Array.from(tagCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))

  return {
    totalRecipes: summaries.length,
    totalCategories: categories.length,
    totalTags: topTags.length,
    totalImages,
    recipesWithImages,
    averageIngredients:
      summaries.length > 0 ? Number((totalIngredients / summaries.length).toFixed(1)) : 0,
    categories,
    topTags,
  }
}

/**
 * Validates every RecipeMD file in `recipesDir` and returns detailed compliance results.
 *
 * @param recipesDir - Optional recipes root directory
 * @returns Array of per-recipe validation results
 */
export function validateAllRecipes(recipesDir?: string): RecipeValidationResult[] {
  const summaries = listRecipeSummaries(recipesDir, true)
  const results: RecipeValidationResult[] = []

  for (const item of summaries) {
    try {
      const filePath = getRecipeFilePath(item.id, recipesDir)
      const raw = fs.readFileSync(filePath, 'utf-8')
      const res = validateRecipeMarkdown(raw)
      results.push({
        ...res,
        id: item.id,
        title: res.title || item.title,
      })
    } catch (err) {
      results.push({
        valid: false,
        id: item.id,
        title: item.title,
        errors: [err instanceof Error ? err.message : String(err)],
        warnings: [],
      })
    }
  }

  return results
}
