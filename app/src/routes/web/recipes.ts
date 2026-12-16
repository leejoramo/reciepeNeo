/**
 * @file Web UI recipe browsing, tag filtering, viewing, scaling, and raw JSON/MD downloads.
 */

import { Elysia, redirect } from 'elysia'
import { buildAppUrl, getConfig } from '@/config'
import { canReadContentItem, scopeFor, userHasPermissionForScope } from '@/content/contentService'
import { reconcileContentImages } from '@/content/imageGallery'
import { listContentImages } from '@/content/imageService'
import { type AuthUser, requirePermission, userHasPermission } from '@/guards/auth'
import { listRenderedComments, resolveParentContent } from '@/modules/comments/commentsService'
import { getAuthorInitials, groupCommentThreads } from '@/modules/comments/parser'
import { decorateIngredientsHtml } from '@/modules/inventory/highlight'
import { getProducedItemPreviewForRecipe, getRecipeHighlights } from '@/modules/inventory/inventoryService'
import { recordUserContentView } from '@/modules/notifications/contentViewsService'
import { isTargetMuted } from '@/modules/notifications/notificationService'
import { formatPrepTimeClock, validateRecipeMarkdown } from '@/modules/recipes/parser'
import { renderScaledMarkdown } from '@/modules/recipes/scalingRenderer'
import {
  getCategoryMetadata,
  getStoredRecipe,
  listCategories,
  listRecipeSummaries,
} from '@/modules/recipes/storage'
import { formatYieldsText } from '@/modules/recipes/writer'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

/**
 * Elysia router for browsing and viewing recipes.
 */
export const webRecipeRoutes = new Elysia()
  .get(
    '/recipes',
    (ctx) => {
      const config = getConfig()
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const all = listRecipeSummaries().filter((r) =>
        canReadContentItem(user, scopeFor('recipes', r.category, r.slug), r.status, r.author),
      )
      const categories = listCategories()

      const activeCategory =
        typeof ctx.query.category === 'string' ? ctx.query.category.trim().toLowerCase() : ''
      const activeTag = typeof ctx.query.tag === 'string' ? ctx.query.tag.trim().toLowerCase() : ''
      const activeStatus =
        typeof ctx.query.status === 'string' ? ctx.query.status.trim().toLowerCase() : ''
      const searchQuery = typeof ctx.query.q === 'string' ? ctx.query.q.trim() : ''
      const loweredQ = searchQuery.toLowerCase()

      let filtered = all
      if (activeCategory) {
        filtered = filtered.filter((r) => r.category.toLowerCase() === activeCategory)
      }
      if (activeTag) {
        filtered = filtered.filter((r) => r.tags.some((t) => t.toLowerCase() === activeTag))
      }
      if (activeStatus) {
        filtered = filtered.filter((r) => r.status.toLowerCase() === activeStatus)
      }
      if (loweredQ) {
        filtered = filtered.filter(
          (r) =>
            r.title.toLowerCase().includes(loweredQ) ||
            r.description.toLowerCase().includes(loweredQ) ||
            r.category.toLowerCase().includes(loweredQ) ||
            r.tags.some((t) => t.toLowerCase().includes(loweredQ)),
        )
      }

      const categoryMeta = activeCategory ? getCategoryMetadata(activeCategory) : null
      const totalCount = filtered.length
      const totalPages = Math.max(1, Math.ceil(totalCount / config.recipesPerPage))
      const page = Math.min(totalPages, Math.max(1, Number(ctx.query.page) || 1))
      const start = (page - 1) * config.recipesPerPage
      const paged = filtered.slice(start, start + config.recipesPerPage)

      const recipesScope = activeCategory ? scopeFor('recipes', activeCategory) : scopeFor('recipes')
      const canCreate = userHasPermissionForScope(user, 'content:create', recipesScope)
      const isAdminUsers = userHasPermissionForScope(user, 'admin:users', '/')
      const newRecipeHref = activeCategory
        ? `/recipes/new?category=${encodeURIComponent(activeCategory)}`
        : '/recipes/new'
      const breadcrumbs = activeCategory
        ? [
            { label: 'Home', href: '/' },
            { label: 'Recipes', href: '/recipes' },
            { label: categoryMeta ? categoryMeta.title : activeCategory },
          ]
        : [{ label: 'Home', href: '/' }, { label: 'Recipes' }]
      const editorial = {
        activeTab: 'view',
        viewHref: activeCategory ? `/recipes?category=${encodeURIComponent(activeCategory)}` : '/recipes',
        canCreate,
        addTypes: [{ id: 'recipe', label: 'Recipe', href: newRecipeHref }],
        permissionsHref: isAdminUsers
          ? `/admin/users?scope=${encodeURIComponent(recipesScope)}`
          : undefined,
      }

      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('recipes.pug', {
        title: categoryMeta ? categoryMeta.title : 'All Recipes',
        breadcrumbs,
        editorial,
        canCreateRecipe: canCreate,
        categoryMeta,
        recipes: paged,
        categories,
        activeCategory,
        activeTag,
        activeStatus,
        searchQuery,
        page,
        totalPages,
        totalCount,
      })
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .get(
    '/recipes/tag/:tag',
    (ctx) => {
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const tag = decodeURIComponent(ctx.params.tag).trim().toLowerCase()
      const all = listRecipeSummaries().filter((r) =>
        canReadContentItem(user, scopeFor('recipes', r.category, r.slug), r.status, r.author),
      )
      const filtered = all.filter((r) => r.tags.some((t) => t.toLowerCase() === tag))

      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('recipes.pug', {
        title: `Tag: #${tag}`,
        recipes: filtered,
        categories: listCategories(),
        activeCategory: '',
        activeTag: tag,
        searchQuery: '',
        page: 1,
        totalPages: 1,
        totalCount: filtered.length,
      })
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .get(
    '/recipes/:category/:slug',
    (ctx) => {
      const config = getConfig()
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const category = decodeURIComponent(ctx.params.category)
      const rawSlug = decodeURIComponent(ctx.params.slug)

      // Handle `.json` and `.md` downloads cleanly on the same path pattern
      if (rawSlug.endsWith('.json')) {
        const slug = rawSlug.slice(0, -5)
        const stored = getStoredRecipe(`${category}/${slug}`)
        if (
          !stored ||
          !canReadContentItem(user, scopeFor('recipes', stored.category, stored.slug), stored.recipe.status, stored.recipe.author)
        ) {
          ctx.set.status = 404
          return { error: 'Recipe not found' }
        }
        return {
          id: stored.id,
          category: stored.category,
          slug: stored.slug,
          updatedAt: stored.updatedAt,
          recipe: stored.recipe,
        }
      }

      if (rawSlug.endsWith('.md')) {
        const slug = rawSlug.slice(0, -3)
        const stored = getStoredRecipe(`${category}/${slug}`)
        if (
          !stored ||
          !canReadContentItem(user, scopeFor('recipes', stored.category, stored.slug), stored.recipe.status, stored.recipe.author)
        ) {
          ctx.set.status = 404
          return 'Recipe not found'
        }
        ctx.set.headers['Content-Type'] = 'text/markdown; charset=utf-8'
        ctx.set.headers['Content-Disposition'] = `inline; filename="${slug}.md"`
        return stored.rawContent
      }

      const stored = getStoredRecipe(`${category}/${rawSlug}`)
      if (
        !stored ||
        !canReadContentItem(user, scopeFor('recipes', stored.category, stored.slug), stored.recipe.status, stored.recipe.author)
      ) {
        ctx.set.status = 404
        const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
        ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
        return renderPug('error.pug', {
          title: 'Recipe Not Found',
          statusCode: 404,
          message: `Could not find recipe "${category}/${rawSlug}".`,
        })
      }

      const defaultScales = stored.recipe.defaultScales
      if (ctx.query.scale === undefined && defaultScales.length > 0) {
        return redirect(buildAppUrl(`/recipes/${stored.id}?scale=${defaultScales[0]}`))
      }

      const rawScale = Number(ctx.query.scale)
      const scale = Number.isFinite(rawScale) && rawScale > 0 && rawScale <= 50 ? rawScale : 1
      const scaleButtons =
        defaultScales.length > 0
          ? Array.from(new Set([...defaultScales, 1]))
          : [0.5, 1, 1.5, 2, 3]
      const diskImages = listContentImages(config.recipesDir, stored.category, stored.slug)
      const { images } = reconcileContentImages(
        stored.recipe.images,
        diskImages,
        (filename) => buildAppUrl(`/recipes/${stored.id}/images/${encodeURIComponent(filename)}`),
      )

      const scaledYields = stored.recipe.yields.map((y) => ({
        factor: Number((y.factor * scale).toFixed(2)),
        unit: y.unit,
      }))
      const basePortions = stored.recipe.yields.length > 0 ? stored.recipe.yields[0].factor : 1
      const currentPortions = Number((basePortions * scale).toFixed(2))
      const portionsUnit = stored.recipe.yields[0]?.unit || 'portions'

      const parentInfo = resolveParentContent('recipes', stored.id)
      recordUserContentView(user?.id, 'recipes', stored.id)
      const comments = parentInfo ? listRenderedComments(user, parentInfo) : []
      const { visibleThreads, olderResolvedThreads } = groupCommentThreads(comments)
      const viewerInitials = getAuthorInitials(user?.displayName || '', user?.username || 'Me')
      const isArchivedRecipe = stored.recipe.status.trim().toLowerCase() === 'archived'
      const isDraftRecipe = stored.recipe.status.trim().toLowerCase() === 'draft'
      const isOwner =
        Boolean(user && stored.recipe.author) &&
        stored.recipe.author.trim().toLowerCase() === user!.username.trim().toLowerCase()
      const isThreadMuted = user && user.id > 0 ? isTargetMuted(user.id, 'recipes', stored.id) : false
      const itemScope = scopeFor('recipes', stored.category, stored.slug)
      const canEditRecipe = isArchivedRecipe
        ? userHasPermissionForScope(user, 'content:publish', itemScope)
        : userHasPermissionForScope(user, 'content:edit', itemScope) ||
          (isDraftRecipe && isOwner && userHasPermissionForScope(user, 'content:create', itemScope))
      let complianceIssues: {
        errors: string[]
        warnings: string[]
        editHref: string
        auditHref?: string
        contentLabel: string
      } | null = null
      if (!isArchivedRecipe && canEditRecipe) {
        const validation = validateRecipeMarkdown(stored.rawContent)
        if (validation.errors.length > 0 || validation.warnings.length > 0) {
          complianceIssues = {
            errors: validation.errors,
            warnings: validation.warnings,
            editHref: `/recipes/${stored.id}/edit`,
            auditHref: userHasPermission(user, 'admin:validate') ? '/validate-all' : undefined,
            contentLabel: 'recipe',
          }
        }
      }

      const rawIngredientsHtml = renderScaledMarkdown(stored.recipe.rawIngredientsMarkdown, scale)
      const inventoryHighlights = userHasPermission(user, 'inventory:read')
        ? getRecipeHighlights(stored.id)
        : []
      const ingredientsHtml = decorateIngredientsHtml(rawIngredientsHtml, inventoryHighlights)
      const canViewInventoryPage = userHasPermissionForScope(user, 'inventory:read', '/inventory')
      const canWriteInventory =
        userHasPermissionForScope(user, 'inventory:write', '/inventory') && !isArchivedRecipe
      const producedItem = canViewInventoryPage
        ? getProducedItemPreviewForRecipe(stored.id, scale)
        : null

      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('view_recipe.pug', {
        title: stored.recipe.title,
        stored,
        recipe: stored.recipe,
        scale,
        defaultScales,
        scaleButtons,
        basePortions,
        currentPortions,
        portionsUnit,
        servingsDisplay: formatYieldsText(scaledYields),
        prepTimeClock: formatPrepTimeClock(stored.recipe.prepTime),
        descriptionHtml: renderScaledMarkdown(stored.recipe.description, scale),
        ingredientsHtml,
        instructionsHtml: renderScaledMarkdown(stored.recipe.instructions, scale),
        hasInventoryHighlights: inventoryHighlights.length > 0,
        producedItem,
        canViewInventoryPage,
        canWriteInventory,
        canEditRecipe,
        complianceIssues,
        images,
        comments,
        commentCount: comments.length,
        visibleCommentThreads: visibleThreads,
        olderResolvedCommentThreads: olderResolvedThreads,
        viewerInitials,
        canPostComment: !isArchivedRecipe,
        isArchivedRecipe,
        isThreadMuted,
      })
    },
    { beforeHandle: requirePermission('content:read') },
  )
