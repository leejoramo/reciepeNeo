/**
 * @file REST API endpoints for RecipeMD CRUD, parsing, validation, and path collision checking.
 * Enforces the same content-scoped RBAC, `Draft`/`Archived` visibility, `workflow.md` transitions,
 * lossless Markdown round-tripping, and Git author attribution as the Web UI.
 */

import { Elysia } from 'elysia'
import { recordAuditEvent } from '@/auth/auditService'
import { getConfig } from '@/config'
import {
  canReadContentItem,
  getEffectiveRolesForContent,
  isRevisionCurrent,
  scopeFor,
  userHasPermissionForScope,
} from '@/content/contentService'
import { resolveGitAuthor } from '@/content/gitOperations'
import { computeDocumentRevision } from '@/content/markdownStore'
import { type AuthUser, requirePermission } from '@/guards/auth'
import { syncRecipeIngredients } from '@/modules/inventory/inventoryService'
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
  parseRecipeId,
  recipeExists,
  saveRecipe,
} from '@/modules/recipes/storage'
import { formatYieldsText, serializeRecipeFromForm } from '@/modules/recipes/writer'
import { getContentType } from '@/schemaEngine/registry'
import { normalizeWorkflowState, resolveWorkflowAction } from '@/schemaEngine/workflowEngine'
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
    (ctx) => {
      const config = getConfig()
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      let items = listRecipeSummaries().filter((r) =>
        canReadContentItem(user, scopeFor('recipes', r.category, r.slug), r.status, r.author),
      )

      const category = typeof ctx.query.category === 'string' ? ctx.query.category.trim().toLowerCase() : ''
      const tag = typeof ctx.query.tag === 'string' ? ctx.query.tag.trim().toLowerCase() : ''
      const q = typeof ctx.query.q === 'string' ? ctx.query.q.trim().toLowerCase() : ''
      const page = Math.max(1, Number(ctx.query.page) || 1)
      const perPage = Math.max(1, Math.min(100, Number(ctx.query.limit) || config.recipesPerPage))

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
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const parsed = recipeApiPayloadSchema.safeParse(ctx.body)
      if (!parsed.success) {
        ctx.set.status = 400
        return { error: 'Invalid recipe payload', details: parsed.error.flatten() }
      }

      const data = parsed.data
      const category = slugify(data.category || 'uncategorized')
      const targetScope = scopeFor('recipes', category)
      if (!userHasPermissionForScope(user, 'content:create', targetScope)) {
        ctx.set.status = 403
        return { error: 'Forbidden: missing content:create permission for target category' }
      }

      const contentType = getContentType('recipes')
      const userRoles = getEffectiveRolesForContent(user, targetScope, null, true)
      const requestedAction =
        typeof (ctx.body as Record<string, unknown>)?._action === 'string'
          ? String((ctx.body as Record<string, unknown>)._action)
          : undefined
      const transition = resolveWorkflowAction(
        contentType.workflow,
        contentType.workflow.initialState,
        requestedAction,
        userRoles,
      )
      if (!transition) {
        ctx.set.status = 403
        return { error: 'Forbidden: unauthorized workflow action' }
      }

      let rawContent = data.content?.trim() || ''
      if (!rawContent) {
        if (!data.title || !data.ingredients || !data.instructions) {
          ctx.set.status = 400
          return {
            error: 'Provide either raw RecipeMD `content` or structured `title`, `ingredients`, and `instructions`.',
          }
        }
        const tagsStr = Array.isArray(data.tags) ? data.tags.join(', ') : data.tags || ''
        rawContent = serializeRecipeFromForm({
          title: data.title,
          status: transition.nextState,
          author: user?.username || '',
          description: data.description || '',
          tags: tagsStr,
          servings: data.servings || '',
          prepTime: data.prepTime || '',
          ingredients: data.ingredients,
          instructions: data.instructions,
        })
      }

      const parsedRecipe = parseRecipeMarkdown(rawContent)
      const slug = slugify(data.name || parsedRecipe.title)
      const targetId = `${category}/${slug}`

      if (recipeExists(targetId)) {
        ctx.set.status = 409
        return { error: `Recipe "${targetId}" already exists` }
      }

      const saved = await saveRecipe(category, slug, rawContent, {
        isNew: true,
        ...resolveGitAuthor(user),
      })
      syncRecipeIngredients(saved.id)
      ctx.set.status = 201
      return {
        id: saved.id,
        category: saved.category,
        slug: saved.slug,
        revision: computeDocumentRevision(saved.rawContent),
        recipe: saved.recipe,
      }
    },
    { beforeHandle: requirePermission('content:create') },
  )
  .get(
    '/recipes/*',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const recipeRef = decodeURIComponent(ctx.params['*'] || '')
      try {
        const stored = getStoredRecipe(recipeRef)
        if (
          !stored ||
          !canReadContentItem(
            user,
            scopeFor('recipes', stored.category, stored.slug),
            stored.recipe.status,
            stored.recipe.author,
          )
        ) {
          ctx.set.status = 404
          return { error: `Recipe "${recipeRef}" not found` }
        }
        const scale = Number(ctx.query.scale) > 0 ? Number(ctx.query.scale) : 1
        return {
          id: stored.id,
          category: stored.category,
          slug: stored.slug,
          scale,
          revision: computeDocumentRevision(stored.rawContent),
          updatedAt: stored.updatedAt,
          recipe: stored.recipe,
          rendered: {
            descriptionHtml: renderScaledMarkdown(stored.recipe.description, scale),
            ingredientsHtml: renderScaledMarkdown(stored.recipe.rawIngredientsMarkdown, scale),
            instructionsHtml: renderScaledMarkdown(stored.recipe.instructions, scale),
          },
        }
      } catch (err) {
        ctx.set.status = 400
        return { error: err instanceof Error ? err.message : 'Invalid recipe path' }
      }
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .put(
    '/recipes/*',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const recipeRef = decodeURIComponent(ctx.params['*'] || '')
      const parsed = recipeApiPayloadSchema.safeParse(ctx.body)
      if (!parsed.success) {
        ctx.set.status = 400
        return { error: 'Invalid recipe payload', details: parsed.error.flatten() }
      }

      try {
        const existing = getStoredRecipe(recipeRef)
        if (!existing) {
          ctx.set.status = 404
          return { error: `Recipe "${recipeRef}" not found` }
        }

        const itemScope = scopeFor('recipes', existing.category, existing.slug)
        const contentType = getContentType('recipes')
        const currentState = normalizeWorkflowState(contentType.workflow, existing.recipe.status)
        const userRoles = getEffectiveRolesForContent(user, itemScope, existing.recipe.author, false)
        const rawBody = (ctx.body ?? {}) as Record<string, unknown>
        const requestedAction = typeof rawBody._action === 'string' ? rawBody._action : undefined

        const transition = resolveWorkflowAction(
          contentType.workflow,
          currentState,
          requestedAction,
          userRoles,
        )
        if (!transition) {
          ctx.set.status = 403
          return { error: 'Forbidden: unauthorized workflow action for this recipe' }
        }

        const submittedRevision =
          typeof rawBody.baseRevision === 'string' ? rawBody.baseRevision : undefined
        if (!isRevisionCurrent(submittedRevision, existing.rawContent)) {
          ctx.set.status = 409
          return { error: 'Conflict: recipe has been modified since baseRevision' }
        }

        const data = parsed.data
        let rawContent = data.content?.trim() || ''
        if (rawContent) {
          // Enforce workflow status: prevent callers from smuggling an unauthorized status in raw Markdown
          const incomingParsed = parseRecipeMarkdown(rawContent)
          rawContent = serializeRecipeFromForm({
            title: incomingParsed.title,
            status: transition.nextState,
            author: existing.recipe.author || user?.username || '',
            description: incomingParsed.description,
            tags: incomingParsed.tags.join(', '),
            servings: formatYieldsText(incomingParsed.yields),
            prepTime: incomingParsed.prepTime,
            defaultScales: incomingParsed.defaultScales.join(', '),
            ingredients: incomingParsed.rawIngredientsMarkdown,
            instructions: incomingParsed.instructions,
            images: incomingParsed.images.length > 0 ? incomingParsed.images : existing.recipe.images,
            originalRaw: existing.rawContent,
          })
        } else {
          const tagsStr = Array.isArray(data.tags) ? data.tags.join(', ') : data.tags || ''
          rawContent = serializeRecipeFromForm({
            title: data.title || existing.recipe.title,
            status: transition.nextState,
            author: existing.recipe.author || user?.username || '',
            description: data.description ?? existing.recipe.description,
            tags: tagsStr || existing.recipe.tags.join(', '),
            servings: data.servings ?? formatYieldsText(existing.recipe.yields),
            prepTime: data.prepTime ?? existing.recipe.prepTime,
            defaultScales: existing.recipe.defaultScales.join(', '),
            ingredients: data.ingredients || existing.recipe.rawIngredientsMarkdown,
            instructions: data.instructions || existing.recipe.instructions,
            images: existing.recipe.images,
            originalRaw: existing.rawContent,
          })
        }

        const updated = await saveRecipe(existing.category, existing.slug, rawContent, {
          isNew: false,
          ...resolveGitAuthor(user),
        })
        syncRecipeIngredients(updated.id)
        return {
          id: updated.id,
          category: updated.category,
          slug: updated.slug,
          revision: computeDocumentRevision(updated.rawContent),
          recipe: updated.recipe,
        }
      } catch (err) {
        ctx.set.status = 400
        return { error: err instanceof Error ? err.message : 'Failed to update recipe' }
      }
    },
    { beforeHandle: requirePermission('content:create') },
  )
  .delete(
    '/recipes/*',
    async (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const recipeRef = decodeURIComponent(ctx.params['*'] || '')
      try {
        const parsedId = parseRecipeId(recipeRef)
        const itemScope = scopeFor('recipes', parsedId.category, parsedId.slug)
        if (!userHasPermissionForScope(user, 'content:delete', itemScope)) {
          ctx.set.status = 403
          return { error: 'Forbidden: missing content:delete permission for this recipe' }
        }
        const deleted = await deleteRecipe(recipeRef, undefined, resolveGitAuthor(user))
        if (!deleted) {
          ctx.set.status = 404
          return { error: `Recipe "${recipeRef}" not found` }
        }
        syncRecipeIngredients(parsedId.id)
        recordAuditEvent({
          actorUserId: user && user.id > 0 ? user.id : null,
          actorUsername: user?.username || 'system',
          eventType: 'content_deleted',
          target: `recipes/${parsedId.id}`,
        })
        return { deleted: true, id: recipeRef }
      } catch (err) {
        ctx.set.status = 400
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
