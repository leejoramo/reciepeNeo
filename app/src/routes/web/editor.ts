/**
 * @file Web UI recipe creation, editing, moving/renaming, image upload, and deletion routes.
 */

import { Elysia, redirect } from 'elysia'
import { buildAppUrl, getConfig } from '@/config'
import { gitCommitPaths } from '@/content/gitOperations'
import { processAndSaveImage } from '@/content/imageService'
import { requirePermission } from '@/guards/auth'
import { recipeFormSchema } from '@/modules/recipes/schemas'
import {
  deleteRecipe,
  getStoredRecipe,
  listCategories,
  listRecipeSummaries,
  moveAndSaveRecipe,
  recipeExists,
  saveRecipe,
} from '@/modules/recipes/storage'
import { formatYieldsText, serializeRecipeFromForm } from '@/modules/recipes/writer'
import { slugify } from '@/utils/pathSafety'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

/**
 * Extracts all unique existing tags across the collection for editor autocomplete.
 *
 * @returns Sorted array of lowercase tag strings
 */
function getAllExistingTags(): string[] {
  const tags = new Set<string>()
  for (const r of listRecipeSummaries()) {
    for (const t of r.tags) {
      tags.add(t.toLowerCase())
    }
  }
  return Array.from(tags).sort()
}

/**
 * Processes optional uploaded image File(s) from a multipart form body.
 *
 * @param rawImages - Single File, array of Files, or undefined
 * @param category - Target category
 * @param slug - Target recipe slug
 * @returns Saved image filenames
 */
async function saveUploadedImages(
  rawImages: unknown,
  category: string,
  slug: string,
): Promise<string[]> {
  if (!rawImages) {
    return []
  }
  const config = getConfig()
  const files = Array.isArray(rawImages) ? rawImages : [rawImages]
  const saved: string[] = []

  for (const item of files) {
    if (!(item instanceof File) || item.size === 0 || !item.name) {
      continue
    }
    const buf = new Uint8Array(await item.arrayBuffer())
    const filename = await processAndSaveImage(config.recipesDir, category, slug, item.name, buf)
    saved.push(filename)
  }

  if (saved.length > 0) {
    await gitCommitPaths(
      [`${category}/${slug}.DATA`],
      `Add ${saved.length} image(s) for recipe: ${category}/${slug}`,
    )
  }

  return saved
}

/**
 * Elysia router for creating, editing, and deleting recipes via HTML forms.
 */
export const webEditorRoutes = new Elysia()
  .get(
    '/recipes/new',
    (ctx) => {
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('recipe_editor.pug', {
        title: 'New Recipe',
        mode: 'create',
        categories: listCategories(),
        existingTags: getAllExistingTags(),
        formValues: {
          title: '',
          category: '',
          newCategory: '',
          description: '',
          tags: '',
          servings: '',
          defaultScales: '',
          ingredients: '- *1 cup* ',
          instructions: '1. ',
        },
        errors: [],
      })
    },
    { beforeHandle: requirePermission('recipes:write') },
  )
  .post(
    '/recipes/new',
    async (ctx) => {
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const chosenCategory =
        typeof body.newCategory === 'string' && body.newCategory.trim()
          ? body.newCategory.trim()
          : String(body.category ?? '').trim()

      const parsed = recipeFormSchema.safeParse({
        title: String(body.title ?? ''),
        category: chosenCategory,
        newCategory: String(body.newCategory ?? ''),
        description: String(body.description ?? ''),
        tags: String(body.tags ?? ''),
        servings: String(body.servings ?? ''),
        defaultScales: String(body.defaultScales ?? ''),
        ingredients: String(body.ingredients ?? ''),
        instructions: String(body.instructions ?? ''),
      })

      if (!parsed.success) {
        const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
        ctx.set.status = 400
        ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
        return renderPug('recipe_editor.pug', {
          title: 'New Recipe',
          mode: 'create',
          categories: listCategories(),
          existingTags: getAllExistingTags(),
          formValues: body,
          errors: parsed.error.issues.map((i) => i.message),
        })
      }

      const categorySlug = slugify(parsed.data.category)
      const recipeSlug = slugify(parsed.data.title)
      if (recipeExists(`${categorySlug}/${recipeSlug}`)) {
        const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
        ctx.set.status = 409
        ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
        return renderPug('recipe_editor.pug', {
          title: 'New Recipe',
          mode: 'create',
          categories: listCategories(),
          existingTags: getAllExistingTags(),
          formValues: parsed.data,
          errors: [`A recipe already exists at "${categorySlug}/${recipeSlug}".`],
        })
      }

      const rawMd = serializeRecipeFromForm(parsed.data)
      const saved = await saveRecipe(categorySlug, recipeSlug, rawMd, { isNew: true })
      await saveUploadedImages(body.images, saved.category, saved.slug)

      return redirect(buildAppUrl(`/recipes/${saved.id}`))
    },
    { beforeHandle: requirePermission('recipes:write') },
  )
  .get(
    '/recipes/:category/:slug/edit',
    (ctx) => {
      const category = decodeURIComponent(ctx.params.category)
      const slug = decodeURIComponent(ctx.params.slug)
      const stored = getStoredRecipe(`${category}/${slug}`)
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug

      if (!stored) {
        ctx.set.status = 404
        ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
        return renderPug('error.pug', {
          title: 'Recipe Not Found',
          statusCode: 404,
          message: `Recipe "${category}/${slug}" does not exist.`,
        })
      }

      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('recipe_editor.pug', {
        title: `Edit: ${stored.recipe.title}`,
        mode: 'edit',
        stored,
        categories: listCategories(),
        existingTags: getAllExistingTags(),
        formValues: {
          title: stored.recipe.title,
          category: stored.category,
          newCategory: '',
          description: stored.recipe.description,
          tags: stored.recipe.tags.join(', '),
          servings: formatYieldsText(stored.recipe.yields),
          defaultScales: stored.recipe.defaultScales.join(', '),
          ingredients: stored.recipe.rawIngredientsMarkdown,
          instructions: stored.recipe.instructions,
        },
        errors: [],
      })
    },
    { beforeHandle: requirePermission('recipes:write') },
  )
  .post(
    '/recipes/:category/:slug/edit',
    async (ctx) => {
      const category = decodeURIComponent(ctx.params.category)
      const slug = decodeURIComponent(ctx.params.slug)
      const oldId = `${category}/${slug}`
      const stored = getStoredRecipe(oldId)
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug

      if (!stored) {
        ctx.set.status = 404
        ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
        return renderPug('error.pug', {
          title: 'Recipe Not Found',
          statusCode: 404,
          message: `Recipe "${oldId}" does not exist.`,
        })
      }

      const body = (ctx.body ?? {}) as Record<string, unknown>
      const chosenCategory =
        typeof body.newCategory === 'string' && body.newCategory.trim()
          ? body.newCategory.trim()
          : String(body.category ?? stored.category).trim()

      const parsed = recipeFormSchema.safeParse({
        title: String(body.title ?? ''),
        category: chosenCategory,
        newCategory: String(body.newCategory ?? ''),
        description: String(body.description ?? ''),
        tags: String(body.tags ?? ''),
        servings: String(body.servings ?? ''),
        defaultScales: String(body.defaultScales ?? ''),
        ingredients: String(body.ingredients ?? ''),
        instructions: String(body.instructions ?? ''),
      })

      if (!parsed.success) {
        ctx.set.status = 400
        ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
        return renderPug('recipe_editor.pug', {
          title: `Edit: ${stored.recipe.title}`,
          mode: 'edit',
          stored,
          categories: listCategories(),
          existingTags: getAllExistingTags(),
          formValues: body,
          errors: parsed.error.issues.map((i) => i.message),
        })
      }

      const newCategorySlug = slugify(parsed.data.category)
      const newRecipeSlug = slugify(parsed.data.title)
      const rawMd = serializeRecipeFromForm(parsed.data)

      try {
        const updated = await moveAndSaveRecipe(oldId, newCategorySlug, newRecipeSlug, rawMd)
        await saveUploadedImages(body.images, updated.category, updated.slug)
        return redirect(buildAppUrl(`/recipes/${updated.id}`))
      } catch (err) {
        ctx.set.status = 409
        ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
        return renderPug('recipe_editor.pug', {
          title: `Edit: ${stored.recipe.title}`,
          mode: 'edit',
          stored,
          categories: listCategories(),
          existingTags: getAllExistingTags(),
          formValues: parsed.data,
          errors: [err instanceof Error ? err.message : 'Failed to save recipe'],
        })
      }
    },
    { beforeHandle: requirePermission('recipes:write') },
  )
  .post(
    '/recipes/:category/:slug/delete',
    async ({ params }) => {
      const category = decodeURIComponent(params.category)
      const slug = decodeURIComponent(params.slug)
      await deleteRecipe(`${category}/${slug}`)
      return redirect(buildAppUrl('/recipes'))
    },
    { beforeHandle: requirePermission('recipes:delete') },
  )
