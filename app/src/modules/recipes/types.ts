/**
 * @file Core TypeScript domain models for RecipeMD documents and index metadata.
 */

import type { ImageEntry } from '@/content/imageGallery'

export interface Amount {
  factor: number
  unit?: string | null
}

export interface Ingredient {
  name: string
  amount?: Amount | null
  link?: string | null
  rawLine?: string
}

export interface IngredientGroup {
  title?: string | null
  ingredients: Ingredient[]
}

export interface Recipe {
  title: string
  status: string
  author: string
  description: string
  tags: string[]
  yields: Amount[]
  defaultScales: number[]
  ingredients: IngredientGroup[]
  instructions: string
  rawIngredientsMarkdown: string
  images: ImageEntry[]
}

export interface RecipeSummary {
  id: string
  category: string
  slug: string
  title: string
  status: string
  description: string
  tags: string[]
  servingsText: string
  ingredientCount: number
  hasImages: boolean
  imageCount: number
  coverFocalPoint?: string
  updatedAt: string
}

export interface RecipeValidationIssue {
  level: 'error' | 'warning'
  message: string
}

export interface RecipeValidationResult {
  valid: boolean
  id?: string
  title?: string
  errors: string[]
  warnings: string[]
}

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
