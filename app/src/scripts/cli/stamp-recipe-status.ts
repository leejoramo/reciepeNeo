#!/usr/bin/env bun
/**
 * @fileoverview Stamps all existing recipes in RECIPES_DIR that lack a recognized `status`
 * frontmatter value with `status: published`. Going forward, recipes without a valid status
 * default to `Draft` at runtime.
 *
 * @category cli
 * @alias stamp-status
 * @usage rs_tools stamp-recipe-status [--apply]
 */

import fs from 'node:fs'
import path from 'node:path'
import { getConfig } from '@/config'
import { parseFrontmatter, stringifyFrontmatter } from '@/content/frontmatter'

const VALID_STATUSES = new Set(['draft', 'published', 'archived'])

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply')
  const recipesDir = getConfig().recipesDir

  if (!fs.existsSync(recipesDir)) {
    console.error(`Recipes directory not found: ${recipesDir}`)
    process.exit(1)
  }

  let updatedCount = 0
  let alreadyValid = 0

  for (const catEntry of fs.readdirSync(recipesDir, { withFileTypes: true })) {
    if (!catEntry.isDirectory() || catEntry.name.startsWith('.')) {
      continue
    }
    const catDir = path.join(recipesDir, catEntry.name)
    for (const bundleEntry of fs.readdirSync(catDir, { withFileTypes: true })) {
      if (!bundleEntry.isDirectory() || bundleEntry.name.startsWith('.')) {
        continue
      }
      const mdPath = path.join(catDir, bundleEntry.name, `${bundleEntry.name}.md`)
      if (!fs.existsSync(mdPath)) {
        continue
      }

      const raw = fs.readFileSync(mdPath, 'utf-8')
      const parsed = parseFrontmatter(raw)
      const current = typeof parsed.data.status === 'string' ? parsed.data.status.trim().toLowerCase() : ''

      if (VALID_STATUSES.has(current)) {
        alreadyValid++
        continue
      }

      const nextData: Record<string, unknown> = {
        status: 'published',
        ...parsed.data,
      }
      nextData.status = 'published'

      const nextRaw = `${stringifyFrontmatter(nextData, parsed.content).trimEnd()}\n`
      console.log(`  [stamp] ${catEntry.name}/${bundleEntry.name}/${bundleEntry.name}.md -> status: published`)
      if (apply) {
        fs.writeFileSync(mdPath, nextRaw, 'utf-8')
      }
      updatedCount++
    }
  }

  console.log(`\nSummary: ${updatedCount} recipe(s) stamped as published, ${alreadyValid} already had valid status.`)
  if (!apply) {
    console.log('Dry run only. Re-run with --apply to write changes.')
  }
}

if (import.meta.main) {
  await main()
}
