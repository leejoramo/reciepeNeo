/**
 * @file Schema-driven Web UI recipe creation, editing, workflow transitions, and deletion routes.
 * Powered by `src/modules/recipes/schema.json`, `workflow.md`, `htmlBuilder`, and `schema-builder`.
 */

import { Elysia } from 'elysia'
import { buildAppUrl, getConfig } from '@/config'
import { gitCommitPaths, resolveGitAuthor } from '@/content/gitOperations'
import { applyImageGalleryFormUpdate, reconcileContentImages } from '@/content/imageGallery'
import { listContentImages } from '@/content/imageService'
import { type AuthUser, getEffectiveRolesForItem, requirePermission } from '@/guards/auth'
import {
  deleteRecipe,
  getStoredRecipe,
  listCategories,
  listRecipeSummaries,
  moveAndSaveRecipe,
  recipeExists,
  saveRecipe,
  type StoredRecipe,
} from '@/modules/recipes/storage'
import { formatYieldsText, serializeRecipeFromForm } from '@/modules/recipes/writer'
import { getSchemaWidgetScripts, renderSchemaFields } from '@/schemaEngine/htmlBuilder'
import { getContentType } from '@/schemaEngine/registry'
import {
  getAllowedActions,
  normalizeWorkflowState,
  resolveWorkflowAction,
} from '@/schemaEngine/workflowEngine'
import { validateSubmission } from '@/shared/schema-builder'
import { redirectWithFlash } from '@/utils/flash'
import { slugify } from '@/utils/pathSafety'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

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
 * Renders the schema-driven recipe editor view (`src/modules/recipes/editor.pug`).
 */
function renderRecipeEditorView(
  renderPug: RenderFn,
  options: {
    mode: 'create' | 'edit'
    stored?: StoredRecipe
    currentState: string
    userRoles: string[]
    values: Record<string, unknown>
    newCategoryValue?: string
    fieldErrors?: Record<string, string>
    errors?: string[]
  },
): string {
  const contentType = getContentType('recipes')
  const existingTags = getAllExistingTags()
  const categories = listCategories()
  const context = {
    currentState: options.currentState,
    userRoles: options.userRoles,
    data: options.values,
  }

  const reconciledImages =
    options.mode === 'edit' && options.stored
      ? reconcileContentImages(
          options.stored.recipe.images,
          listContentImages(getConfig().recipesDir, options.stored.category, options.stored.slug),
          (filename) =>
            buildAppUrl(
              `/recipes/${options.stored!.id}/images/${encodeURIComponent(filename)}`,
            ),
        ).images
      : []

  const fields = renderSchemaFields(contentType.definition, {
    context,
    values: options.values,
    fieldErrors: options.fieldErrors,
    dynamicOptions: {
      category: categories,
      tags: existingTags,
    },
    extraLocals: {
      title: { statusSlotId: 'path-check-status' },
      category: { newCategoryValue: options.newCategoryValue || '' },
      images: { existingImages: reconciledImages },
    },
  })

  const allowedActions = getAllowedActions(
    contentType.workflow,
    options.currentState,
    options.userRoles,
  )

  return renderPug(contentType.editorTemplatePath, {
    title:
      options.mode === 'edit' && options.stored
        ? `Edit: ${options.stored.recipe.title}`
        : 'New Recipe',
    mode: options.mode,
    stored: options.stored,
    existingTags,
    fields,
    pageScripts: getSchemaWidgetScripts(contentType.definition, context),
    workflow: {
      name: contentType.workflow.name,
      currentState: options.currentState,
      allowedActions,
    },
    clientSchemaPayload: {
      definition: contentType.definition,
      currentState: options.currentState,
      userRoles: options.userRoles,
    },
    errors: options.errors || [],
  })
}

// Effective roles computed via getEffectiveRolesForItem(user, author, isNew)

/**
 * Elysia router for schema-driven recipe creation, editing, workflow transitions, and deletion.
 */
export const webEditorRoutes = new Elysia()
  .get(
    '/recipes/new',
    (ctx) => {
      const contentType = getContentType('recipes')
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'

      return renderRecipeEditorView(renderPug, {
        mode: 'create',
        currentState: contentType.workflow.initialState,
        userRoles: getEffectiveRolesForItem(user, null, true),
        values: {
          title: '',
          category: '',
          servings: '',
          defaultScales: '',
          tags: '',
          description: '',
          ingredients: '',
          instructions: '',
        },
      })
    },
    { beforeHandle: requirePermission('recipes:write') },
  )
  .post(
    '/recipes/new',
    async (ctx) => {
      const contentType = getContentType('recipes')
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const userRoles = getEffectiveRolesForItem(user, null, true)
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      const body = (ctx.body ?? {}) as Record<string, unknown>

      const currentState = contentType.workflow.initialState
      const actionId = typeof body._action === 'string' ? body._action : undefined
      const transition = resolveWorkflowAction(contentType.workflow, currentState, actionId, userRoles)
      if (!transition) {
        ctx.set.status = 403
        return 'Forbidden: unauthorized workflow action'
      }

      const newCategory = String(body.newCategory ?? '').trim()
      const chosenCategory = newCategory || String(body.category ?? '').trim()

      const values: Record<string, unknown> = {
        title: String(body.title ?? ''),
        category: chosenCategory,
        servings: String(body.servings ?? ''),
        defaultScales: String(body.defaultScales ?? ''),
        tags: String(body.tags ?? ''),
        description: String(body.description ?? ''),
        ingredients: String(body.ingredients ?? ''),
        instructions: String(body.instructions ?? ''),
      }

      const validation = validateSubmission(contentType.definition, values, {
        currentState: transition.nextState,
        userRoles,
        data: values,
      })

      if (!validation.success) {
        ctx.set.status = 400
        ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
        return renderRecipeEditorView(renderPug, {
          mode: 'create',
          currentState,
          userRoles,
          values,
          newCategoryValue: newCategory,
          fieldErrors: validation.fieldErrors,
          errors: validation.errors,
        })
      }

      const categorySlug = slugify(String(values.category))
      const recipeSlug = slugify(String(values.title))
      if (recipeExists(`${categorySlug}/${recipeSlug}`)) {
        ctx.set.status = 409
        ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
        return renderRecipeEditorView(renderPug, {
          mode: 'create',
          currentState,
          userRoles,
          values,
          newCategoryValue: newCategory,
          fieldErrors: { title: `A recipe already exists at "${categorySlug}/${recipeSlug}".` },
          errors: [`A recipe already exists at "${categorySlug}/${recipeSlug}".`],
        })
      }

      const config = getConfig()
      const finalImages = await applyImageGalleryFormUpdate({
        baseDir: config.recipesDir,
        category: categorySlug,
        slug: recipeSlug,
        existingParsed: [],
        rawManifest: body.images_manifest,
        rawFiles: body.images,
      })

      const rawMd = serializeRecipeFromForm({
        title: String(values.title),
        status: transition.nextState,
        author: user?.username || '',
        description: String(values.description),
        tags: String(values.tags),
        servings: String(values.servings),
        defaultScales: String(values.defaultScales),
        ingredients: String(values.ingredients),
        instructions: String(values.instructions),
        images: finalImages,
      })

      const gitAuthor = resolveGitAuthor(user)
      const saved = await saveRecipe(categorySlug, recipeSlug, rawMd, {
        isNew: true,
        ...gitAuthor,
      })
      if (finalImages.length > 0) {
        await gitCommitPaths(
          [`${saved.category}/${saved.slug}`],
          `Sync ${finalImages.length} image(s) for recipe: ${saved.id}`,
          gitAuthor,
        )
      }

      return redirectWithFlash(
        buildAppUrl(`/recipes/${saved.id}`),
        `Created "${saved.recipe.title}" (${transition.nextState}).`,
        'success',
      )
    },
    { beforeHandle: requirePermission('recipes:write') },
  )
  .get(
    '/recipes/:category/:slug/edit',
    (ctx) => {
      const contentType = getContentType('recipes')
      const user = (ctx as unknown as { user?: AuthUser | null }).user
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

      const currentState = normalizeWorkflowState(contentType.workflow, stored.recipe.status)
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'

      return renderRecipeEditorView(renderPug, {
        mode: 'edit',
        stored,
        currentState,
        userRoles: getEffectiveRolesForItem(user, stored.recipe.author, false),
        values: {
          title: stored.recipe.title,
          category: stored.category,
          servings: formatYieldsText(stored.recipe.yields),
          defaultScales: stored.recipe.defaultScales.join(', '),
          tags: stored.recipe.tags.join(', '),
          description: stored.recipe.description,
          ingredients: stored.recipe.rawIngredientsMarkdown,
          instructions: stored.recipe.instructions,
        },
      })
    },
    { beforeHandle: requirePermission('recipes:write') },
  )
  .post(
    '/recipes/:category/:slug/edit',
    async (ctx) => {
      const contentType = getContentType('recipes')
      const user = (ctx as unknown as { user?: AuthUser | null }).user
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

      const userRoles = getEffectiveRolesForItem(user, stored.recipe.author, false)

      const currentState = normalizeWorkflowState(contentType.workflow, stored.recipe.status)
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const actionId = typeof body._action === 'string' ? body._action : undefined
      const transition = resolveWorkflowAction(contentType.workflow, currentState, actionId, userRoles)
      if (!transition) {
        ctx.set.status = 403
        return 'Forbidden: unauthorized workflow action'
      }

      // If transitioning out of Archived (where fields were readonly), preserve stored values
      const isReadonlyState = currentState.toLowerCase() === 'archived'
      const newCategory = isReadonlyState ? '' : String(body.newCategory ?? '').trim()
      const chosenCategory = isReadonlyState
        ? stored.category
        : newCategory || String(body.category ?? stored.category).trim()

      const values: Record<string, unknown> = isReadonlyState
        ? {
            title: stored.recipe.title,
            category: stored.category,
            servings: formatYieldsText(stored.recipe.yields),
            defaultScales: stored.recipe.defaultScales.join(', '),
            tags: stored.recipe.tags.join(', '),
            description: stored.recipe.description,
            ingredients: stored.recipe.rawIngredientsMarkdown,
            instructions: stored.recipe.instructions,
          }
        : {
            title: String(body.title ?? ''),
            category: chosenCategory,
            servings: String(body.servings ?? ''),
            defaultScales: String(body.defaultScales ?? ''),
            tags: String(body.tags ?? ''),
            description: String(body.description ?? ''),
            ingredients: String(body.ingredients ?? ''),
            instructions: String(body.instructions ?? ''),
          }

      const validation = validateSubmission(contentType.definition, values, {
        currentState: transition.nextState,
        userRoles,
        data: values,
      })

      if (!validation.success) {
        ctx.set.status = 400
        ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
        return renderRecipeEditorView(renderPug, {
          mode: 'edit',
          stored,
          currentState,
          userRoles,
          values,
          newCategoryValue: newCategory,
          fieldErrors: validation.fieldErrors,
          errors: validation.errors,
        })
      }

      const config = getConfig()
      const newCategorySlug = slugify(String(values.category))
      const newRecipeSlug = slugify(String(values.title))

      try {
        // First move/save bundle if category or title changed so disk images reside at target path
        const initialMd = serializeRecipeFromForm({
          title: String(values.title),
          status: transition.nextState,
          author: stored.recipe.author || user?.username || '',
          description: String(values.description),
          tags: String(values.tags),
          servings: String(values.servings),
          defaultScales: String(values.defaultScales),
          ingredients: String(values.ingredients),
          instructions: String(values.instructions),
          images: stored.recipe.images,
        })
        const gitAuthor = resolveGitAuthor(user)
        let updated = await moveAndSaveRecipe(
          oldId,
          newCategorySlug,
          newRecipeSlug,
          initialMd,
          undefined,
          gitAuthor,
        )

        if (!isReadonlyState) {
          const finalImages = await applyImageGalleryFormUpdate({
            baseDir: config.recipesDir,
            category: updated.category,
            slug: updated.slug,
            existingParsed: stored.recipe.images,
            rawManifest: body.images_manifest,
            rawFiles: body.images,
          })
          const syncedMd = serializeRecipeFromForm({
            title: String(values.title),
            status: transition.nextState,
            author: stored.recipe.author || user?.username || '',
            description: String(values.description),
            tags: String(values.tags),
            servings: String(values.servings),
            defaultScales: String(values.defaultScales),
            ingredients: String(values.ingredients),
            instructions: String(values.instructions),
            images: finalImages,
          })
          if (syncedMd !== initialMd) {
            updated = await saveRecipe(updated.category, updated.slug, syncedMd, {
              isNew: false,
              ...gitAuthor,
            })
          }
          await gitCommitPaths(
            [`${updated.category}/${updated.slug}`],
            `Update recipe and photos: ${updated.id}`,
            gitAuthor,
          )
        }
        return redirectWithFlash(
          buildAppUrl(`/recipes/${updated.id}`),
          `Saved "${updated.recipe.title}" (${transition.nextState}).`,
          'success',
        )
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to save recipe'
        ctx.set.status = 409
        ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
        return renderRecipeEditorView(renderPug, {
          mode: 'edit',
          stored,
          currentState,
          userRoles,
          values,
          newCategoryValue: newCategory,
          fieldErrors: { title: msg },
          errors: [msg],
        })
      }
    },
    { beforeHandle: requirePermission('recipes:write') },
  )
  .post(
    '/recipes/:category/:slug/delete',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const category = decodeURIComponent(ctx.params.category)
      const slug = decodeURIComponent(ctx.params.slug)
      await deleteRecipe(`${category}/${slug}`, undefined, resolveGitAuthor(user))
      return redirectWithFlash(
        buildAppUrl('/recipes'),
        `Deleted recipe "${category}/${slug}".`,
        'info',
      )
    },
    { beforeHandle: requirePermission('recipes:delete') },
  )
