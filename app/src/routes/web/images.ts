/**
 * @file Web UI authenticated image serving routes.
 * Enforces parent recipe content-scoped visibility (`Draft`/`Archived`) and sends
 * `Cache-Control: private` so private photos are never cached by shared proxies.
 *
 * All image uploads, reordering, captions, focal points, and deletions are handled
 * atomically through the schema-driven `image-gallery` widget on recipe save.
 */

import { Elysia, redirect } from 'elysia'
import { buildAppUrl, getConfig } from '@/config'
import { canReadContentItem, scopeFor } from '@/content/contentService'
import { reconcileContentImages } from '@/content/imageGallery'
import { getContentImagePath, listContentImages } from '@/content/imageService'
import { type AuthUser, requirePermission } from '@/guards/auth'
import { getStoredRecipe } from '@/modules/recipes/storage'

/**
 * Elysia router for serving recipe images with content-scoped authorization.
 */
export const webImageRoutes = new Elysia()
  .get(
    '/recipes/:category/:slug/image',
    (ctx) => {
      const config = getConfig()
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const category = decodeURIComponent(ctx.params.category)
      const slug = decodeURIComponent(ctx.params.slug)
      const stored = getStoredRecipe(`${category}/${slug}`)
      if (
        !stored ||
        !canReadContentItem(user, scopeFor('recipes', stored.category, stored.slug), stored.recipe.status, stored.recipe.author)
      ) {
        ctx.set.status = 404
        return 'Image not found'
      }
      const diskImages = listContentImages(config.recipesDir, category, slug)
      const { images } = reconcileContentImages(stored.recipe.images, diskImages, (f) => f)
      if (images.length === 0) {
        ctx.set.status = 404
        return 'Image not found'
      }
      const filePath = getContentImagePath(config.recipesDir, category, slug, images[0].filename)
      if (!filePath) {
        ctx.set.status = 404
        return 'Image not found'
      }
      ctx.set.headers['Cache-Control'] = 'private, max-age=3600'
      return Bun.file(filePath)
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .get(
    '/recipes/:category/:slug/image/:index',
    (ctx) => {
      const config = getConfig()
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const category = decodeURIComponent(ctx.params.category)
      const slug = decodeURIComponent(ctx.params.slug)
      const idx = Number(ctx.params.index)
      const stored = getStoredRecipe(`${category}/${slug}`)
      if (
        !stored ||
        !canReadContentItem(user, scopeFor('recipes', stored.category, stored.slug), stored.recipe.status, stored.recipe.author)
      ) {
        ctx.set.status = 404
        return 'Image not found'
      }
      const diskImages = listContentImages(config.recipesDir, category, slug)
      const { images } = reconcileContentImages(stored.recipe.images, diskImages, (f) => f)
      if (!Number.isInteger(idx) || idx < 0 || idx >= images.length) {
        ctx.set.status = 404
        return 'Image not found'
      }
      const filePath = getContentImagePath(config.recipesDir, category, slug, images[idx].filename)
      if (!filePath) {
        ctx.set.status = 404
        return 'Image not found'
      }
      ctx.set.headers['Cache-Control'] = 'private, max-age=3600'
      return Bun.file(filePath)
    },
    { beforeHandle: requirePermission('content:read') },
  )
  .get(
    '/recipes/:category/:slug/images',
    ({ params }) => {
      const category = encodeURIComponent(decodeURIComponent(params.category))
      const slug = encodeURIComponent(decodeURIComponent(params.slug))
      return redirect(buildAppUrl(`/recipes/${category}/${slug}/edit#recipe-images-section`))
    },
    { beforeHandle: requirePermission('content:create') },
  )
  .get(
    '/recipes/:category/:slug/images/:filename',
    (ctx) => {
      const config = getConfig()
      const user = (ctx as unknown as { user?: AuthUser | null }).user
      const category = decodeURIComponent(ctx.params.category)
      const slug = decodeURIComponent(ctx.params.slug)
      const filename = decodeURIComponent(ctx.params.filename)
      const stored = getStoredRecipe(`${category}/${slug}`)
      if (
        !stored ||
        !canReadContentItem(user, scopeFor('recipes', stored.category, stored.slug), stored.recipe.status, stored.recipe.author)
      ) {
        ctx.set.status = 404
        return 'Image not found'
      }
      const filePath = getContentImagePath(config.recipesDir, category, slug, filename)
      if (!filePath) {
        ctx.set.status = 404
        return 'Image not found'
      }
      ctx.set.headers['Cache-Control'] = 'private, max-age=3600'
      return Bun.file(filePath)
    },
    { beforeHandle: requirePermission('content:read') },
  )
