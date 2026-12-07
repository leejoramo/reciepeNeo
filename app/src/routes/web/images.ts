/**
 * @file Web UI image serving, gallery management, upload, and deletion routes.
 */

import { Elysia, redirect } from 'elysia'
import { buildAppUrl, getConfig } from '@/config'
import { gitCommitPaths } from '@/content/gitOperations'
import { reconcileContentImages } from '@/content/imageGallery'
import {
  deleteContentImage,
  getContentImagePath,
  listContentImages,
  processAndSaveImage,
} from '@/content/imageService'
import { requirePermission } from '@/guards/auth'
import { getStoredRecipe, invalidateRecipeCache } from '@/modules/recipes/storage'
import { redirectWithFlash } from '@/utils/flash'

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
      const diskImages = listContentImages(config.recipesDir, category, slug)
      const stored = getStoredRecipe(`${category}/${slug}`)
      const { images } = reconcileContentImages(
        stored?.recipe.images || [],
        diskImages,
        (f) => f,
      )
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
    { beforeHandle: requirePermission('content:read') },
  )
  .get(
    '/recipes/:category/:slug/image/:index',
    ({ params, set }) => {
      const config = getConfig()
      const category = decodeURIComponent(params.category)
      const slug = decodeURIComponent(params.slug)
      const idx = Number(params.index)
      const diskImages = listContentImages(config.recipesDir, category, slug)
      const stored = getStoredRecipe(`${category}/${slug}`)
      const { images } = reconcileContentImages(
        stored?.recipe.images || [],
        diskImages,
        (f) => f,
      )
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
          buildAppUrl(`/recipes/${category}/${slug}/edit#recipe-images-section`),
          `Uploaded ${count} photo${count === 1 ? '' : 's'}.`,
          'success',
        )
      }

      return redirect(buildAppUrl(`/recipes/${category}/${slug}/edit#recipe-images-section`))
    },
    { beforeHandle: requirePermission('content:create') },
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
    { beforeHandle: requirePermission('content:read') },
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
          buildAppUrl(`/recipes/${category}/${slug}/edit#recipe-images-section`),
          `Deleted photo "${filename}".`,
          'info',
        )
      }
      return redirect(buildAppUrl(`/recipes/${category}/${slug}/edit#recipe-images-section`))
    },
    { beforeHandle: requirePermission('content:create') },
  )
