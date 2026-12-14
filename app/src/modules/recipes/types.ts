/**
 * @file Core TypeScript domain models for RecipeMD documents and index metadata.
 */

import type { ImageEntry } from '@/content/imageGallery'

/** Parsed numeric quantity and optional unit (e.g. `600g`, `6 portions`). */
export interface Amount {
  factor: number
  unit?: string | null
}

/** Single parsed recipe ingredient line. */
export interface Ingredient {
  name: string
  amount?: Amount | null
  link?: string | null
  rawLine?: string
}

/** Named or default group of ingredients under `## Ingredients`. */
export interface IngredientGroup {
  title?: string | null
  ingredients: Ingredient[]
}

/** Complete parsed RecipeMD document model. */
export interface Recipe {
  guid?: string
  title: string
  status: string
  author: string
  created?: string
  description: string
  source?: string
  tags: string[]
  yields: Amount[]
  prepTime: string
  defaultScales: number[]
  ingredients: IngredientGroup[]
  instructions: string
  rawIngredientsMarkdown: string
  images: ImageEntry[]
}

/** Lightweight index summary of a stored recipe for list/search cards. */
export interface RecipeSummary {
  id: string
  category: string
  slug: string
  title: string
  status: string
  author: string
  description: string
  tags: string[]
  servingsText: string
  ingredientCount: number
  hasImages: boolean
  imageCount: number
  commentCount: number
  coverFocalPoint?: string
  updatedAt: string
}

/** Individual validation error or warning issue for a recipe document. */
export interface RecipeValidationIssue {
  level: 'error' | 'warning'
  message: string
}

/** Aggregated RecipeMD compliance audit result for one recipe. */
export interface RecipeValidationResult {
  valid: boolean
  id?: string
  title?: string
  errors: string[]
  warnings: string[]
}

/** Collection-wide recipe, category, tag, and photo statistics. */
export interface RecipeCollectionStats {
  totalRecipes: number
  totalCategories: number
  totalTags: number
  totalImages: number
  recipesWithImages: number
  averageIngredients: number
  categories: Array<{ name: string; count: number }>
  topTags: Array<{ name: string; count: number }>
}
