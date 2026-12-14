/**
 * @file Web UI admin/utility routes: `/stats`, `/validate-all`, and `/export-all` (ZIP download).
 */

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import type { Archiver } from 'archiver'

const require = createRequire(import.meta.url)
const { ZipArchive } = require('archiver') as {
  ZipArchive: new (options?: { zlib?: { level?: number } }) => Archiver
}
import { Elysia } from 'elysia'
import { getConfig } from '@/config'
import { requirePermission } from '@/guards/auth'
import { createRateLimitGuard, withConcurrencyCap } from '@/guards/dosGuards'
import { computeCollectionStats, validateAllRecipes } from '@/modules/recipes/analytics'

type RenderFn = (view: string, data?: Record<string, unknown>) => string

/**
 * Builds an in-memory ZIP archive Buffer of all non-hidden files in `recipesDir`.
 *
 * @param recipesDir - Path to recipes root directory
 * @returns Promise resolving to a Uint8Array ZIP archive
 */
async function createRecipesZipBuffer(recipesDir: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const archive = new ZipArchive({ zlib: { level: 6 } })
    const chunks: Buffer[] = []

    archive.on('data', (chunk: Buffer) => chunks.push(chunk))
    archive.on('end', () => resolve(Buffer.concat(chunks)))
    archive.on('error', (err: Error) => reject(err))

    if (fs.existsSync(recipesDir)) {
      archive.glob('**/*', {
        cwd: recipesDir,
        dot: false,
        ignore: ['.git/**', '.git'],
      })
    }

    void archive.finalize()
  })
}

/**
 * Elysia router for `/stats`, `/validate-all`, and `/export-all`.
 */
export const webAdminRoutes = new Elysia()
  .get(
    '/stats',
    (ctx) => {
      const stats = computeCollectionStats()
      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('stats.pug', {
        title: 'Collection Statistics',
        stats,
      })
    },
    { beforeHandle: requirePermission('admin:stats') },
  )
  .get(
    '/validate-all',
    (ctx) => {
      const results = validateAllRecipes()
      const validCount = results.filter((r) => r.valid).length
      const invalidCount = results.length - validCount
      const warningCount = results.filter((r) => r.warnings.length > 0).length

      const renderPug = (ctx as unknown as { renderPug: RenderFn }).renderPug
      ctx.set.headers['Content-Type'] = 'text/html; charset=utf-8'
      return renderPug('validate_results.pug', {
        title: 'Recipe Compliance Audit',
        results,
        validCount,
        invalidCount,
        warningCount,
      })
    },
    { beforeHandle: requirePermission('admin:validate') },
  )
  .get(
    '/export-all',
    async ({ set }) => {
      const config = getConfig()
      const capped = await withConcurrencyCap('export-all', 2, () =>
        createRecipesZipBuffer(config.recipesDir),
      )
      if (!capped.acquired) {
        set.status = 503
        set.headers['Retry-After'] = '10'
        return 'An export is already in progress. Please try again in a few seconds.'
      }
      const zipBytes = capped.value
      const dateSlug = new Date().toISOString().slice(0, 10)
      const filename = `recipeneo-export-${dateSlug}.zip`

      set.headers['Content-Type'] = 'application/zip'
      set.headers['Content-Disposition'] = `attachment; filename="${path.basename(filename)}"`
      return new Response(new Blob([new Uint8Array(zipBytes)]), {
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${path.basename(filename)}"`,
        },
      })
    },
    { beforeHandle: [createRateLimitGuard('export-all', 6, 60_000), requirePermission('admin:export')] },
  )
