/**
 * @file Schema-driven Web UI recipe creation, editing, workflow transitions, and deletion routes.
 * Powered by `src/modules/recipes/schema.json`, `workflow.md`, `htmlBuilder`, and `schema-builder`.
 */

import { Elysia } from 'elysia'
import { recordAuditEvent } from '@/auth/auditService'
import { buildAppUrl, getConfig } from '@/config'
import {
  applyReadonlyFieldProtection,
  canMoveContentToCategory,
  getEffectiveRolesForContent,
  isRevisionCurrent,
  scopeFor,
  userHasPermissionForScope,
} from '@/content/contentService'
import { gitCommitPaths, resolveGitAuthor } from '@/content/gitOperations'
import { applyImageGalleryFormUpdate, reconcileContentImages } from '@/content/imageGallery'
import { listContentImages } from '@/content/imageService'
import { computeDocumentRevision } from '@/content/markdownStore'
import { type AuthUser, requirePermission } from '@/guards/auth'
import {
  applyEditorConfirmation,
  listEditorConfirmationTargets,
} from '@/modules/comments/editorConfirmation'
import {
  getProducedItemPreviewForRecipe,
  listLocations,
  syncPreparedItemForRecipe,
  syncRecipeIngredients,
  unlinkPreparedItemFromRecipe,
} from '@/modules/inventory/inventoryService'
import { recordUserContentView } from '@/modules/notifications/contentViewsService'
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
import { evaluateFieldAccess } from '@/schemaEngine/fieldAccess'
import { createEmptySchemaValues, extractSchemaFormValues } from '@/schemaEngine/formValues'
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
    canDelete?: boolean
    canWriteInventory?: boolean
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

  const linkedPrepared =
    options.mode === 'edit' && options.stored
      ? getProducedItemPreviewForRecipe(options.stored.id, 1)
      : null
  const inventoryLocations = options.canWriteInventory ? listLocations() : []

  return renderPug(contentType.editorTemplatePath, {
    title:
      options.mode === 'edit' && options.stored
        ? `Edit: ${options.stored.recipe.title}`
        : 'New Recipe',
    mode: options.mode,
    stored: options.stored,
    canDelete: Boolean(options.canDelete),
    canWriteInventory: Boolean(options.canWriteInventory),
    linkedPrepared,
    inventoryLocations,
    confirmationTargets: listEditorConfirmationTargets('/recipes'),
    baseRevision: options.stored ? computeDocumentRevision(options.stored.rawContent) : '',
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

/**
 * Converts a `StoredRecipe` into the flat field-value record expected by the recipes schema.
 *
 * @param stored - Stored recipe loaded from disk/index
 * @returns Record matching `src/modules/recipes/schema.json` field keys
 */
function recipeToFormValues(stored: StoredRecipe): Record<string, unknown> {
  return {
    title: stored.recipe.title,
    category: stored.category,
    servings: formatYieldsText(stored.recipe.yields),
    prepTime: stored.recipe.prepTime,
    defaultScales: stored.recipe.defaultScales.join(', '),
    tags: stored.recipe.tags.join(', '),
    description: stored.recipe.description,
    source: stored.recipe.source || '',
    ingredients: stored.recipe.rawIngredientsMarkdown,
    instructions: stored.recipe.instructions,
  }
}

// Effective roles computed via getEffectiveRolesForItem(user, author, isNew)

function formatTagsForWriter(raw: unknown): string {
  if (Array.isArray(raw)) {
    return raw.map((t) => String(t).trim()).filter(Boolean).join(', ')
  }
  return String(raw ?? '')
}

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
        userRoles: getEffectiveRolesForContent(user, scopeFor('recipes'), null, true),
        values: createEmptySchemaValues(contentType.definition),
        canWriteInventory: userHasPermissionForScope(user, 'inventory:write', '/inventory'),
      })
    },
    { beforeHandle: requirePermission('content:create') },
  )
  .post(
    '/recipes/new',
    async (ctx) => {
      const contentType = getContentType('recipes')
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      const body = (ctx.body ?? {}) as Record<string, unknown>

      const newCategory = String(body.newCategory ?? '').trim()
      const chosenCategory = newCategory || String(body.category ?? '').trim()
      const targetScope = scopeFor('recipes', chosenCategory ? slugify(chosenCategory) : undefined)
      if (!userHasPermissionForScope(user, 'content:create', targetScope)) {
        ctx.set.status = 403
        return 'Forbidden: missing content:create permission for target category'
      }

      const userRoles = getEffectiveRolesForContent(user, targetScope, null, true)
      const currentState = contentType.workflow.initialState
      const actionId = typeof body._action === 'string' ? body._action : undefined
      const transition = resolveWorkflowAction(contentType.workflow, currentState, actionId, userRoles)
      if (!transition) {
        ctx.set.status = 403
        return 'Forbidden: unauthorized workflow action'
      }

      const values = extractSchemaFormValues(contentType.definition, body, {
        category: chosenCategory,
      })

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
        source: String(values.source || ''),
        tags: formatTagsForWriter(values.tags),
        servings: String(values.servings),
        prepTime: String(values.prepTime ?? ''),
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
      syncRecipeIngredients(saved.id)
      let preparedNotice = ''
      if (
        body.trackPreparedItem &&
        userHasPermissionForScope(user, 'inventory:write', '/inventory')
      ) {
        try {
          const parRaw = String(body.preparedParCount ?? '').trim()
          const locRaw = String(body.preparedLocationId ?? '').trim()
          const prepared = syncPreparedItemForRecipe(
            {
              recipeId: saved.id,
              recipeTitle: saved.recipe.title,
              servingsText: String(values.servings ?? ''),
              parCount: parRaw ? Number(parRaw) : null,
              unitSizeExpression: String(body.preparedUnitSize ?? '').trim() || undefined,
              initialTags: [...saved.recipe.tags, saved.category],
              locationId: locRaw ? Number(locRaw) : null,
            },
            user?.id ?? null,
          )
          preparedNotice = ` Linked Prepared Inventory item "${prepared.name}".`
        } catch (err) {
          preparedNotice = ` (Note: could not link Prepared Inventory item: ${err instanceof Error ? err.message : 'invalid input'})`
        }
      }
      recordUserContentView(user?.id, 'recipes', saved.id)

      const confirmRes = await applyEditorConfirmation({
        user,
        parent: {
          contentType: 'recipes',
          contentId: saved.id,
          title: saved.recipe.title,
          scopePath: scopeFor('recipes', saved.category, saved.slug),
          status: transition.nextState,
          author: saved.recipe.author || user?.username || '',
          viewUrl: `/recipes/${saved.id}`,
          isArchived: transition.nextState.toLowerCase() === 'archived',
        },
        body,
        isNew: true,
      })
      const createFlash = `${confirmRes.notice ? `Created "${saved.recipe.title}" (${transition.nextState}). ${confirmRes.notice}` : `Created "${saved.recipe.title}" (${transition.nextState}).`}${preparedNotice}`

      return redirectWithFlash(buildAppUrl(`/recipes/${saved.id}`), createFlash, 'success')
    },
    { beforeHandle: requirePermission('content:create') },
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

      const itemScope = scopeFor('recipes', stored.category, stored.slug)
      const currentState = normalizeWorkflowState(contentType.workflow, stored.recipe.status)
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'

      return renderRecipeEditorView(renderPug, {
        mode: 'edit',
        stored,
        currentState,
        userRoles: getEffectiveRolesForContent(user, itemScope, stored.recipe.author, false),
        values: recipeToFormValues(stored),
        canDelete: userHasPermissionForScope(user, 'content:delete', itemScope),
        canWriteInventory: userHasPermissionForScope(user, 'inventory:write', '/inventory'),
      })
    },
    { beforeHandle: requirePermission('content:create') },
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

      const itemScope = scopeFor('recipes', stored.category, stored.slug)
      const userRoles = getEffectiveRolesForContent(user, itemScope, stored.recipe.author, false)
      const currentState = normalizeWorkflowState(contentType.workflow, stored.recipe.status)
      const body = (ctx.body ?? {}) as Record<string, unknown>
      const actionId = typeof body._action === 'string' ? body._action : undefined
      const transition = resolveWorkflowAction(contentType.workflow, currentState, actionId, userRoles)
      if (!transition) {
        ctx.set.status = 403
        return 'Forbidden: unauthorized workflow action'
      }

      const storedValues = recipeToFormValues(stored)
      const newCategory = String(body.newCategory ?? '').trim()
      const chosenCategory = newCategory || String(body.category ?? stored.category).trim()
      const rawValues = extractSchemaFormValues(contentType.definition, body, {
        category: chosenCategory,
      })

      // Enforce per-field readonlyIf protection server-side (replaces hard-coded Archived check)
      const currentContext = { currentState, userRoles, data: storedValues }
      const values = applyReadonlyFieldProtection(
        contentType.definition,
        currentContext,
        rawValues,
        storedValues,
      )

      // Optimistic concurrency check: reject stale saves if the file changed since form load
      const submittedRevision = typeof body.baseRevision === 'string' ? body.baseRevision : undefined
      if (!isRevisionCurrent(submittedRevision, stored.rawContent)) {
        ctx.set.status = 409
        ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
        return renderRecipeEditorView(renderPug, {
          mode: 'edit',
          stored,
          currentState,
          userRoles,
          values,
          newCategoryValue: newCategory,
          errors: [
            'This recipe was modified by someone else while you were editing. Please reload and re-apply your changes.',
          ],
        })
      }

      // Dual-scope check when moving a recipe into a different category
      const targetCategorySlug = slugify(String(values.category))
      if (!canMoveContentToCategory(user, 'recipes', stored.category, targetCategorySlug)) {
        ctx.set.status = 403
        return 'Forbidden: missing content:create permission for destination category'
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
      const imagesReadonly = evaluateFieldAccess(
        contentType.definition.fields.images,
        currentContext,
      ).readonly

      try {
        // First move/save bundle if category or title changed so disk images reside at target path
        const initialMd = serializeRecipeFromForm({
          title: String(values.title),
          status: transition.nextState,
          author: stored.recipe.author || user?.username || '',
          description: String(values.description),
          tags: formatTagsForWriter(values.tags),
          servings: String(values.servings),
          prepTime: String(values.prepTime ?? ''),
          defaultScales: String(values.defaultScales),
          ingredients: String(values.ingredients),
          instructions: String(values.instructions),
          images: stored.recipe.images,
          originalRaw: stored.rawContent,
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

        if (!imagesReadonly) {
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
            tags: formatTagsForWriter(values.tags),
            servings: String(values.servings),
            prepTime: String(values.prepTime ?? ''),
            defaultScales: String(values.defaultScales),
            ingredients: String(values.ingredients),
            instructions: String(values.instructions),
            images: finalImages,
            originalRaw: stored.rawContent,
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
        if (updated.id !== stored.id) {
          syncRecipeIngredients(stored.id)
        }
        syncRecipeIngredients(updated.id)
        let preparedNotice = ''
        if (
          body.trackPreparedItem &&
          userHasPermissionForScope(user, 'inventory:write', '/inventory')
        ) {
          try {
            const parRaw = String(body.preparedParCount ?? '').trim()
            const locRaw = String(body.preparedLocationId ?? '').trim()
            const prepared = syncPreparedItemForRecipe(
              {
                recipeId: updated.id,
                previousRecipeId: stored.id,
                recipeTitle: updated.recipe.title,
                servingsText: String(values.servings ?? ''),
                parCount: parRaw ? Number(parRaw) : null,
                unitSizeExpression: String(body.preparedUnitSize ?? '').trim() || undefined,
                initialTags: [...updated.recipe.tags, updated.category],
                locationId: locRaw ? Number(locRaw) : null,
              },
              user?.id ?? null,
            )
            preparedNotice = ` Updated Prepared Inventory item "${prepared.name}".`
          } catch (err) {
            preparedNotice = ` (Note: could not update Prepared Inventory item: ${err instanceof Error ? err.message : 'invalid input'})`
          }
        } else if (
          !body.trackPreparedItem &&
          userHasPermissionForScope(user, 'inventory:write', '/inventory')
        ) {
          const unlinked = unlinkPreparedItemFromRecipe(stored.id)
          if (unlinked > 0) {
            preparedNotice = ' Unlinked Prepared Inventory item (stock & history preserved).'
          }
        }
        recordUserContentView(user?.id, 'recipes', updated.id)

        const confirmRes = await applyEditorConfirmation({
          user,
          parent: {
            contentType: 'recipes',
            contentId: updated.id,
            title: updated.recipe.title,
            scopePath: scopeFor('recipes', updated.category, updated.slug),
            status: transition.nextState,
            author: updated.recipe.author || user?.username || '',
            viewUrl: `/recipes/${updated.id}`,
            isArchived: transition.nextState.toLowerCase() === 'archived',
          },
          body,
          isNew: false,
        })
        const saveFlash = `${confirmRes.notice ? `Saved "${updated.recipe.title}" (${transition.nextState}). ${confirmRes.notice}` : `Saved "${updated.recipe.title}" (${transition.nextState}).`}${preparedNotice}`

        return redirectWithFlash(buildAppUrl(`/recipes/${updated.id}`), saveFlash, 'success')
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
    { beforeHandle: requirePermission('content:create') },
  )
  .post(
    '/recipes/:category/:slug/delete',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const category = decodeURIComponent(ctx.params.category)
      const slug = decodeURIComponent(ctx.params.slug)
      const itemScope = scopeFor('recipes', category, slug)
      if (!userHasPermissionForScope(user, 'content:delete', itemScope)) {
        ctx.set.status = 403
        return 'Forbidden: missing content:delete permission for this recipe'
      }
      await deleteRecipe(`${category}/${slug}`, undefined, resolveGitAuthor(user))
      syncRecipeIngredients(`${category}/${slug}`)
      recordAuditEvent({
        actorUserId: user && user.id > 0 ? user.id : null,
        actorUsername: user?.username || 'system',
        eventType: 'content_deleted',
        target: `recipes/${category}/${slug}`,
      })
      return redirectWithFlash(
        buildAppUrl('/recipes'),
        `Deleted recipe "${category}/${slug}".`,
        'info',
      )
    },
    { beforeHandle: requirePermission('content:delete') },
  )
