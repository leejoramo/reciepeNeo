#!/usr/bin/env bun
/**
 * @fileoverview Inspects and optionally prunes legacy test/junk markdown files in RECIPES_DIR.
 *
 * @category cli
 * @alias cleanup-recipes, prune-test-recipes
 * @usage rs_tools cleanup-test-recipes [--apply]
 */

import fs from 'node:fs'
import path from 'node:path'
import { getConfig } from '@/config'

const LEGACY_TEST_PATTERNS = [
  /^test[-_.].*\.md$/i,
  /^test\.md$/i,
  /^integration_format_recipe\.md$/i,
  /^new-put-recipe\.md$/i,
  /^new-recipe\.md$/i,
  /^recipe_rm_rf\.md$/i,
  /^recipe_withspecialcharacters.*\.md$/i,
  /^moms_special_caf.*\.md$/i,
  /^junk$/i,
]

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply')
  const recipesDir = getConfig().recipesDir

  if (!fs.existsSync(recipesDir)) {
    console.error(`Recipes directory does not exist: ${recipesDir}`)
    process.exit(1)
  }

  const entries = fs.readdirSync(recipesDir, { withFileTypes: true })
  const matches = entries.filter((entry) =>
    LEGACY_TEST_PATTERNS.some((pattern) => pattern.test(entry.name)),
  )

  if (matches.length === 0) {
    console.log('No legacy test artifacts found in recipes directory.')
    return
  }

  console.log(`Found ${matches.length} legacy test artifact(s) in ${recipesDir}:`)
  for (const match of matches) {
    console.log(`  - ${match.name}${match.isDirectory() ? '/' : ''}`)
  }

  if (!apply) {
    console.log('\nDry run only. Re-run with --apply to remove these entries.')
    return
  }

  for (const match of matches) {
    const fullPath = path.join(recipesDir, match.name)
    fs.rmSync(fullPath, { recursive: true, force: true })
    console.log(`Removed: ${match.name}`)
  }
}

if (import.meta.main) {
  await main()
}
