/**
 * @file REST API endpoints for RecipeMD CRUD, parsing, validation, and path collision checking.
 */

import { Elysia } from 'elysia'
import { getConfig } from '@/config'
import { requirePermission } from '@/guards/auth'
import { computeCollectionStats } from '@/modules/recipes/analytics'
import { parseRecipeMarkdown, validateRecipeMarkdown } from '@/modules/recipes/parser'
import { renderScaledMarkdown } from '@/modules/recipes/scalingRenderer'
import {
  checkRecipePathSchema,
  markdownContentSchema,
  recipeApiPayloadSchema,
} from '@/modules/recipes/schemas'
import {
  deleteRecipe,
  getStoredRecipe,
  listRecipeSummaries,
  recipeExists,
  saveRecipe,
} from '@/modules/recipes/storage'
import { serializeRecipeFromForm } from '@/modules/recipes/writer'
import { slugify } from '@/utils/pathSafety'

/**
 * Elysia router mounted under `/api` for RecipeMD REST operations.
 */
export const recipesApi = new Elysia({ prefix: '/api' })
  .get(
    '/info',
    () => {
      const stats = computeCollectionStats()
      return {
        name: 'recipeNeo API',
        version: '1.0.0',
        stats: {
          totalRecipes: stats.totalRecipes,
          totalCategories: stats.totalCategories,
          totalTags: stats.totalTags,
        },
        endpoints: [
          'GET /api/info',
          'GET /api/recipes',
          'POST /api/recipes',
          'GET /api/recipes/:category/:slug',
          'PUT /api/recipes/:category/:slug',
          'DELETE /api/recipes/:category/:slug',
          'POST /api/parse',
          'POST /api/validate',
          'POST /api/check-recipe-path',
          'GET /api/search/index',
        ],
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .get(
    '/recipes',
    ({ query }) => {
      const config = getConfig()
      let items = listRecipeSummaries()

      const category = typeof query.category === 'string' ? query.category.trim().toLowerCase() : ''
      const tag = typeof query.tag === 'string' ? query.tag.trim().toLowerCase() : ''
      const q = typeof query.q === 'string' ? query.q.trim().toLowerCase() : ''
      const page = Math.max(1, Number(query.page) || 1)
      const perPage = Math.max(1, Math.min(100, Number(query.limit) || config.recipesPerPage))

      if (category) {
        items = items.filter((r) => r.category.toLowerCase() === category)
      }
      if (tag) {
        items = items.filter((r) => r.tags.some((t) => t.toLowerCase() === tag))
      }
      if (q) {
        items = items.filter(
          (r) =>
            r.title.toLowerCase().includes(q) ||
            r.description.toLowerCase().includes(q) ||
            r.category.toLowerCase().includes(q) ||
            r.tags.some((t) => t.toLowerCase().includes(q)),
        )
      }

      const total = items.length
      const start = (page - 1) * perPage
      const paged = items.slice(start, start + perPage)

      return {
        recipes: paged,
        pagination: {
          page,
          perPage,
          total,
          totalPages: Math.max(1, Math.ceil(total / perPage)),
        },
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/recipes',
    async ({ body, set }) => {
      const parsed = recipeApiPayloadSchema.safeParse(body)
      if (!parsed.success) {
        set.status = 400
        return { error: 'Invalid recipe payload', details: parsed.error.flatten() }
      }

      const data = parsed.data
      let rawContent = data.content?.trim() || ''
      if (!rawContent) {
        if (!data.title || !data.ingredients || !data.instructions) {
          set.status = 400
          return {
            error: 'Provide either raw RecipeMD `content` or structured `title`, `ingredients`, and `instructions`.',
          }
        }
        const tagsStr = Array.isArray(data.tags) ? data.tags.join(', ') : data.tags || ''
        rawContent = serializeRecipeFromForm({
          title: data.title,
          description: data.description || '',
          tags: tagsStr,
          servings: data.servings || '',
          ingredients: data.ingredients,
          instructions: data.instructions,
        })
      }

      const parsedRecipe = parseRecipeMarkdown(rawContent)
      const category = slugify(data.category || 'uncategorized')
      const slug = slugify(data.name || parsedRecipe.title)
      const targetId = `${category}/${slug}`

      if (recipeExists(targetId)) {
        set.status = 409
        return { error: `Recipe "${targetId}" already exists` }
      }

      const saved = await saveRecipe(category, slug, rawContent, { isNew: true })
      set.status = 201
      return {
        id: saved.id,
        category: saved.category,
        slug: saved.slug,
        recipe: saved.recipe,
      }
    },
    { beforeHandle: requirePermission('content:create') },
  )
  .get(
    '/recipes/*',
    ({ params, query, set }) => {
      const recipeRef = decodeURIComponent(params['*'] || '')
      try {
        const stored = getStoredRecipe(recipeRef)
        if (!stored) {
          set.status = 404
          return { error: `Recipe "${recipeRef}" not found` }
        }
        const scale = Number(query.scale) > 0 ? Number(query.scale) : 1
        return {
          id: stored.id,
          category: stored.category,
          slug: stored.slug,
          scale,
          updatedAt: stored.updatedAt,
          recipe: stored.recipe,
          rendered: {
            descriptionHtml: renderScaledMarkdown(stored.recipe.description, scale),
            ingredientsHtml: renderScaledMarkdown(stored.recipe.rawIngredientsMarkdown, scale),
            instructionsHtml: renderScaledMarkdown(stored.recipe.instructions, scale),
          },
        }
      } catch (err) {
        set.status = 400
        return { error: err instanceof Error ? err.message : 'Invalid recipe path' }
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .put(
    '/recipes/*',
    async ({ params, body, set }) => {
      const recipeRef = decodeURIComponent(params['*'] || '')
      const parsed = recipeApiPayloadSchema.safeParse(body)
      if (!parsed.success) {
        set.status = 400
        return { error: 'Invalid recipe payload', details: parsed.error.flatten() }
      }

      try {
        const existing = getStoredRecipe(recipeRef)
        if (!existing) {
          set.status = 404
          return { error: `Recipe "${recipeRef}" not found` }
        }

        const data = parsed.data
        let rawContent = data.content?.trim() || ''
        if (!rawContent) {
          const tagsStr = Array.isArray(data.tags) ? data.tags.join(', ') : data.tags || ''
          rawContent = serializeRecipeFromForm({
            title: data.title || existing.recipe.title,
            description: data.description ?? existing.recipe.description,
            tags: tagsStr || existing.recipe.tags.join(', '),
            servings: data.servings ?? '',
            ingredients: data.ingredients || existing.recipe.rawIngredientsMarkdown,
            instructions: data.instructions || existing.recipe.instructions,
          })
        }

        const updated = await saveRecipe(existing.category, existing.slug, rawContent, {
          isNew: false,
        })
        return {
          id: updated.id,
          category: updated.category,
          slug: updated.slug,
          recipe: updated.recipe,
        }
      } catch (err) {
        set.status = 400
        return { error: err instanceof Error ? err.message : 'Failed to update recipe' }
      }
    },
    { beforeHandle: requirePermission('content:create') },
  )
  .delete(
    '/recipes/*',
    async ({ params, set }) => {
      const recipeRef = decodeURIComponent(params['*'] || '')
      try {
        const deleted = await deleteRecipe(recipeRef)
        if (!deleted) {
          set.status = 404
          return { error: `Recipe "${recipeRef}" not found` }
        }
        return { deleted: true, id: recipeRef }
      } catch (err) {
        set.status = 400
        return { error: err instanceof Error ? err.message : 'Failed to delete recipe' }
      }
    },
    { beforeHandle: requirePermission('content:delete') },
  )
  .post(
    '/parse',
    ({ body, query, set }) => {
      const parsed = markdownContentSchema.safeParse(body)
      if (!parsed.success) {
        set.status = 400
        return { error: 'Missing `content` string' }
      }
      const scale = Number(query.scale) > 0 ? Number(query.scale) : 1
      const recipe = parseRecipeMarkdown(parsed.data.content)
      return {
        recipe,
        rendered: {
          descriptionHtml: renderScaledMarkdown(recipe.description, scale),
          ingredientsHtml: renderScaledMarkdown(recipe.rawIngredientsMarkdown, scale),
          instructionsHtml: renderScaledMarkdown(recipe.instructions, scale),
        },
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/validate',
    ({ body, set }) => {
      const parsed = markdownContentSchema.safeParse(body)
      if (!parsed.success) {
        set.status = 400
        return { error: 'Missing `content` string' }
      }
      return validateRecipeMarkdown(parsed.data.content)
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .post(
    '/check-recipe-path',
    ({ body, set }) => {
      const parsed = checkRecipePathSchema.safeParse(body)
      if (!parsed.success) {
        set.status = 400
        return { error: 'Both `category` and `title` are required' }
      }
      const categorySlug = slugify(parsed.data.category)
      const recipeSlug = slugify(parsed.data.title)
      const targetId = `${categorySlug}/${recipeSlug}`
      const isSelf =
        Boolean(parsed.data.excludePath) &&
        parsed.data.excludePath?.replace(/\.md$/i, '') === targetId

      return {
        path: targetId,
        exists: !isSelf && recipeExists(targetId),
      }
    },
    { beforeHandle: requirePermission('content:create') },
  )
