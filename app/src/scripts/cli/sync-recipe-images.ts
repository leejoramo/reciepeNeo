#!/usr/bin/env bun
/**
 * @fileoverview Reconciles and backfills `## Images` sections across all recipe Markdown files
 * so every co-located photo is listed with a clean title/alt text.
 *
 * @category cli
 * @alias sync-recipe-images, sync-images
 * @usage rs_tools sync-recipe-images [--apply]
 */

import fs from 'node:fs'
import { getConfig } from '@/config'
import { gitCommitPaths } from '@/content/gitOperations'
import { reconcileContentImages } from '@/content/imageGallery'
import { listContentImages } from '@/content/imageService'
import { getRecipeFilePath, getStoredRecipe, listRecipeSummaries } from '@/modules/recipes/storage'
import { serializeRecipe } from '@/modules/recipes/writer'

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply')
  const config = getConfig()
  const summaries = listRecipeSummaries(config.recipesDir, true)

  const changedPaths: string[] = []
  for (const summary of summaries) {
    const stored = getStoredRecipe(summary.id, config.recipesDir)
    if (!stored) {
      continue
    }
    const diskImages = listContentImages(config.recipesDir, stored.category, stored.slug)
    const reconciled = reconcileContentImages(stored.recipe.images, diskImages, (f) => f)
    const needsUpdate =
      reconciled.unlistedOnDisk.length > 0 || reconciled.missingFromDisk.length > 0

    if (!needsUpdate) {
      continue
    }

    const updatedRecipe = {
      ...stored.recipe,
      images: reconciled.images.map((i) => ({ filename: i.filename, title: i.title })),
    }
    const nextMd = serializeRecipe(updatedRecipe)
    console.log(
      `${apply ? '[APPLY]' : '[DRY-RUN]'} ${stored.id}: +${reconciled.unlistedOnDisk.length} unlisted, -${reconciled.missingFromDisk.length} missing -> ${updatedRecipe.images.length} photo(s)`,
    )

    if (apply) {
      const filePath = getRecipeFilePath(stored.id, config.recipesDir)
      fs.writeFileSync(filePath, nextMd, 'utf-8')
      changedPaths.push(`${stored.category}/${stored.slug}/${stored.slug}.md`)
    }
  }

  if (apply && changedPaths.length > 0) {
    await gitCommitPaths(changedPaths, `Sync ## Images sections for ${changedPaths.length} recipes`)
    console.log(`Committed ${changedPaths.length} updated recipe(s).`)
  } else if (!apply) {
    console.log('Dry run complete. Re-run with --apply to write changes and commit.')
  } else {
    console.log('All recipes are already in sync.')
  }
}

if (import.meta.main) {
  await main()
}
