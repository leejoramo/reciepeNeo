#!/usr/bin/env bun
/**
 * @fileoverview One-time migration script converting legacy flat/.DATA/.IMAGES recipes into
 * the single canonical Named Page-Bundle structure: `<category>/<slug>/<slug>.md` + co-located images.
 *
 * @category cli
 * @alias migrate-layout
 * @usage rs_tools migrate-recipes-layout [--apply]
 */

import fs from 'node:fs'
import path from 'node:path'
import { getConfig } from '@/config'
import { isSafeImageFilename } from '@/utils/pathSafety'

const ALLOWED_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp'])

/**
 * Copies valid image files from `srcDir` into `destDir` without overwriting duplicates.
 */
function copyImagesFromDir(srcDir: string, destDir: string, apply: boolean): number {
  if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
    return 0
  }
  let count = 0
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (!entry.isFile() || !isSafeImageFilename(entry.name, ALLOWED_EXTS)) {
      continue
    }
    const target = path.join(destDir, entry.name)
    if (fs.existsSync(target)) {
      continue
    }
    if (apply) {
      fs.mkdirSync(destDir, { recursive: true })
      fs.copyFileSync(path.join(srcDir, entry.name), target)
    }
    count++
  }
  return count
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply')
  const recipesDir = getConfig().recipesDir

  if (!fs.existsSync(recipesDir)) {
    console.error(`Recipes directory not found: ${recipesDir}`)
    process.exit(1)
  }

  console.log(`Target recipes directory: ${recipesDir} (${apply ? 'APPLY' : 'DRY RUN'})`)

  // 1. Remove root-level legacy test `.md` files and `junk/`
  for (const entry of fs.readdirSync(recipesDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) {
      continue
    }
    const fullPath = path.join(recipesDir, entry.name)
    if (entry.isFile() || entry.name === 'junk') {
      console.log(`  [prune] ${entry.name}${entry.isDirectory() ? '/' : ''}`)
      if (apply) {
        fs.rmSync(fullPath, { recursive: true, force: true })
      }
    }
  }

  // 2. Reconnect orphaned main-dish/brocolli-amp-tofu/images -> dinner/brocolli-amp-tofu/
  const orphanBroccoli = path.join(recipesDir, 'main-dish', 'brocolli-amp-tofu', 'images')
  const dinnerBroccoliBundle = path.join(recipesDir, 'dinner', 'brocolli-amp-tofu')
  if (fs.existsSync(orphanBroccoli) && fs.existsSync(path.join(recipesDir, 'dinner', 'brocolli-amp-tofu.md'))) {
    const moved = copyImagesFromDir(orphanBroccoli, dinnerBroccoliBundle, apply)
    console.log(`  [reconnect] main-dish/brocolli-amp-tofu/images -> dinner/brocolli-amp-tofu/ (${moved} images)`)
    if (apply) {
      fs.rmSync(path.join(recipesDir, 'main-dish', 'brocolli-amp-tofu'), { recursive: true, force: true })
    }
  }

  // 3. Migrate each category directory
  const categories = fs
    .readdirSync(recipesDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'junk')
    .map((e) => e.name)
    .sort()

  let migratedRecipes = 0
  let migratedImages = 0

  for (const category of categories) {
    const catDir = path.join(recipesDir, category)
    const entries = fs.readdirSync(catDir, { withFileTypes: true })

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md') || entry.name === '_category.md') {
        continue
      }

      // Normalize double `.md.md` extensions (e.g. vegan-carrot-cake.md.md)
      const slug = entry.name.replace(/(\.md)+$/i, '')
      const srcMd = path.join(catDir, entry.name)
      const bundleDir = path.join(catDir, slug)
      const destMd = path.join(bundleDir, `${slug}.md`)

      let imgCount = 0
      // Collect images from all legacy locations
      imgCount += copyImagesFromDir(path.join(catDir, `${slug}.DATA`, 'images'), bundleDir, apply)
      imgCount += copyImagesFromDir(path.join(catDir, slug, 'images'), bundleDir, apply)
      imgCount += copyImagesFromDir(path.join(catDir, `${slug}.IMAGES`), bundleDir, apply)

      // Collect loose sibling image (e.g. basic-tagliatelle.jpg)
      for (const ext of ALLOWED_EXTS) {
        const loose = path.join(catDir, `${slug}.${ext}`)
        if (fs.existsSync(loose)) {
          if (apply) {
            fs.mkdirSync(bundleDir, { recursive: true })
            fs.copyFileSync(loose, path.join(bundleDir, `${slug}.${ext}`))
            fs.unlinkSync(loose)
          }
          imgCount++
        }
      }

      if (apply) {
        fs.mkdirSync(bundleDir, { recursive: true })
        fs.renameSync(srcMd, destMd)
        // Clean up legacy nested/suffix folders
        fs.rmSync(path.join(catDir, `${slug}.DATA`), { recursive: true, force: true })
        fs.rmSync(path.join(catDir, `${slug}.IMAGES`), { recursive: true, force: true })
        fs.rmSync(path.join(bundleDir, 'images'), { recursive: true, force: true })
      }

      console.log(`  [bundle] ${category}/${slug}/${slug}.md (${imgCount} images)`)
      migratedRecipes++
      migratedImages += imgCount
    }

    // Remove any remaining orphaned `.DATA`, `.IMAGES`, or loose `.svg` files in category
    if (apply) {
      for (const leftover of fs.readdirSync(catDir, { withFileTypes: true })) {
        if (
          leftover.name.endsWith('.DATA') ||
          leftover.name.endsWith('.IMAGES') ||
          leftover.name.endsWith('.svg')
        ) {
          fs.rmSync(path.join(catDir, leftover.name), { recursive: true, force: true })
        }
      }
    }
  }

  console.log(`\nSummary: ${migratedRecipes} recipes bundled, ${migratedImages} images co-located.`)
  if (!apply) {
    console.log('Dry run complete. Re-run with --apply to perform migration.')
  }
}

if (import.meta.main) {
  await main()
}
