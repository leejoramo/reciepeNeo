/**
 * @file Zod v4 schemas for validating Recipe API payloads and Web form submissions.
 */

import { z } from 'zod'

/**
 * Schema for creating or updating a recipe via structured form or JSON fields.
 */
export const recipeFormSchema = z.object({
  title: z.string().trim().min(1, 'Recipe title is required').max(200),
  category: z.string().trim().min(1, 'Category is required').max(80),
  newCategory: z.string().trim().max(80).optional().default(''),
  description: z.string().optional().default(''),
  tags: z.string().optional().default(''),
  servings: z.string().optional().default(''),
  prepTime: z.string().optional().default(''),
  defaultScales: z.string().optional().default(''),
  ingredients: z.string().trim().min(1, 'At least one ingredient is required'),
  instructions: z.string().trim().min(1, 'Instructions are required'),
})

/** Inferred TypeScript type for validated recipe form payloads. */
export type RecipeFormInput = z.infer<typeof recipeFormSchema>

/**
 * Schema for REST API create/update requests accepting either raw RecipeMD `content`
 * or structured recipe fields.
 */
export const recipeApiPayloadSchema = z.object({
  name: z.string().trim().optional(),
  category: z.string().trim().optional(),
  content: z.string().optional(),
  title: z.string().trim().optional(),
  description: z.string().optional(),
  tags: z.union([z.array(z.string()), z.string()]).optional(),
  servings: z.string().optional(),
  prepTime: z.string().optional(),
  ingredients: z.string().optional(),
  instructions: z.string().optional(),
})

/**
 * Schema for `/api/parse` and `/api/validate` endpoints.
 */
export const markdownContentSchema = z.object({
  content: z.string().min(1, 'Markdown content is required'),
})

/**
 * Schema for `/api/check-recipe-path`.
 */
export const checkRecipePathSchema = z.object({
  category: z.string().trim().min(1),
  title: z.string().trim().min(1),
  excludePath: z.string().trim().optional(),
})
