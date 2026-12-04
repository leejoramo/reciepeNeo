/**
 * @file Web UI image serving, gallery management, upload, and deletion routes.
 */

import { Elysia, redirect } from 'elysia'
import { buildAppUrl, getConfig } from '@/config'
import { gitCommitPaths } from '@/content/gitOperations'
import {
  deleteContentImage,
  getContentImagePath,
  listContentImages,
  processAndSaveImage,
} from '@/content/imageService'
import { requirePermission } from '@/guards/auth'
import { getStoredRecipe, invalidateRecipeCache } from '@/modules/recipes/storage'
import { redirectWithFlash } from '@/utils/flash'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

/**
 * Elysia router for serving and managing recipe images.
 */
export const webImageRoutes = new Elysia()
  .get(
    '/recipes/:category/:slug/image',
    ({ params, set }) => {
      const config = getConfig()
      const category = decodeURIComponent(params.category)
      const slug = decodeURIComponent(params.slug)
      const images = listContentImages(config.recipesDir, category, slug)
      if (images.length === 0) {
        set.status = 404
        return 'Image not found'
      }
      const filePath = getContentImagePath(config.recipesDir, category, slug, images[0].filename)
      if (!filePath) {
        set.status = 404
        return 'Image not found'
      }
      set.headers['Cache-Control'] = 'public, max-age=3600'
      return Bun.file(filePath)
    },
    { beforeHandle: requirePermission('recipes:read') },
  )
  .get(
    '/recipes/:category/:slug/image/:index',
    ({ params, set }) => {
      const config = getConfig()
      const category = decodeURIComponent(params.category)
      const slug = decodeURIComponent(params.slug)
      const idx = Number(params.index)
      const images = listContentImages(config.recipesDir, category, slug)
      if (!Number.isInteger(idx) || idx < 0 || idx >= images.length) {
        set.status = 404
        return 'Image not found'
      }
      const filePath = getContentImagePath(config.recipesDir, category, slug, images[idx].filename)
      if (!filePath) {
        set.status = 404
        return 'Image not found'
      }
      set.headers['Cache-Control'] = 'public, max-age=3600'
      return Bun.file(filePath)
    },
    { beforeHandle: requirePermission('recipes:read') },
  )
  .get(
    '/recipes/:category/:slug/images',
    (ctx) => {
      const config = getConfig()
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
          message: `Recipe "${category}/${slug}" not found.`,
        })
      }

      const images = listContentImages(config.recipesDir, stored.category, stored.slug)
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('manage_images.pug', {
        title: `Images: ${stored.recipe.title}`,
        stored,
        images,
      })
    },
    { beforeHandle: requirePermission('recipes:write') },
  )
  .post(
    '/recipes/:category/:slug/images',
    async ({ params, body }) => {
      const config = getConfig()
      const category = decodeURIComponent(params.category)
      const slug = decodeURIComponent(params.slug)
      const bodyObj = (body ?? {}) as Record<string, unknown>
      const rawImages = bodyObj.images
      const files = Array.isArray(rawImages) ? rawImages : rawImages ? [rawImages] : []

      let count = 0
      for (const item of files) {
        if (!(item instanceof File) || item.size === 0 || !item.name) {
          continue
        }
        const buf = new Uint8Array(await item.arrayBuffer())
        await processAndSaveImage(config.recipesDir, category, slug, item.name, buf)
        count++
      }

      if (count > 0) {
        invalidateRecipeCache()
        await gitCommitPaths(
          [`${category}/${slug}`],
          `Upload ${count} image(s) for recipe: ${category}/${slug}`,
        )
        return redirectWithFlash(
          buildAppUrl(`/recipes/${category}/${slug}/images`),
          `Uploaded ${count} photo${count === 1 ? '' : 's'}.`,
          'success',
        )
      }

      return redirect(buildAppUrl(`/recipes/${category}/${slug}/images`))
    },
    { beforeHandle: requirePermission('recipes:write') },
  )
  .get(
    '/recipes/:category/:slug/images/:filename',
    ({ params, set }) => {
      const config = getConfig()
      const category = decodeURIComponent(params.category)
      const slug = decodeURIComponent(params.slug)
      const filename = decodeURIComponent(params.filename)
      const filePath = getContentImagePath(config.recipesDir, category, slug, filename)
      if (!filePath) {
        set.status = 404
        return 'Image not found'
      }
      set.headers['Cache-Control'] = 'public, max-age=3600'
      return Bun.file(filePath)
    },
    { beforeHandle: requirePermission('recipes:read') },
  )
  .post(
    '/recipes/:category/:slug/images/:filename/delete',
    async ({ params, request }) => {
      const config = getConfig()
      const category = decodeURIComponent(params.category)
      const slug = decodeURIComponent(params.slug)
      const filename = decodeURIComponent(params.filename)
      const deleted = deleteContentImage(config.recipesDir, category, slug, filename)

      if (deleted) {
        invalidateRecipeCache()
        await gitCommitPaths(
          [`${category}/${slug}`],
          `Delete image ${filename} from recipe: ${category}/${slug}`,
        )
      }

      if ((request.headers.get('accept') || '').includes('application/json')) {
        return { deleted, filename }
      }
      if (deleted) {
        return redirectWithFlash(
          buildAppUrl(`/recipes/${category}/${slug}/images`),
          `Deleted photo "${filename}".`,
          'info',
        )
      }
      return redirect(buildAppUrl(`/recipes/${category}/${slug}/images`))
    },
    { beforeHandle: requirePermission('recipes:write') },
  )
