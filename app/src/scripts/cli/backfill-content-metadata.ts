#!/usr/bin/env bun
/**
 * @fileoverview Backfills Dublin Core metadata (`guid`, `type`, `created`) and migrates
 * legacy `summary` frontmatter / Recipe `## Description` sections into standardized YAML
 * frontmatter `description:` across all Markdown page-bundles in `/content`.
 *
 * @category content
 * @alias backfill-metadata
 * @usage rs_tools backfill-metadata [--dry-run]
 */

import fs from 'node:fs'
import path from 'node:path'
import { getConfig } from '@/config'
import { parseFrontmatter, stringifyFrontmatter } from '@/content/frontmatter'
import { gitCommitPaths } from '@/content/gitOperations'
import { parseMarkdownDocument } from '@/content/markdownStore'
import { listSections } from '@/content/sectionRegistry'
import { parseRecipeMarkdown } from '@/modules/recipes/parser'
import { serializeRecipeFromForm, formatYieldsText } from '@/modules/recipes/writer'

/** Result summary returned by `backfillContentMetadata()`. */
export interface BackfillResult {
  scanned: number
  updated: number
  updatedPaths: string[]
}

function walkMarkdownBundles(dir: string, out: string[]): void {
  if (!fs.existsSync(dir)) {
    return
  }
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name.startsWith('_')) {
      continue
    }
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      const bundleMd = path.join(full, `${entry.name}.md`)
      if (fs.existsSync(bundleMd)) {
        out.push(bundleMd)
      }
      walkMarkdownBundles(full, out)
    }
  }
}

/**
 * Backfills `guid` (UUIDv7), `type`, `created`, and YAML frontmatter `description`
 * across all Markdown page-bundles under `contentDir`.
 *
 * @param options - Optional directory and dryRun flags
 * @returns BackfillResult summary
 */
export async function backfillContentMetadata(options: {
  contentDir?: string
  dryRun?: boolean
} = {}): Promise<BackfillResult> {
  const contentDir = path.resolve(options.contentDir ?? getConfig().contentDir)
  const dryRun = Boolean(options.dryRun)
  const sections = listSections(contentDir)
  const updatedPaths: string[] = []
  let scanned = 0

  for (const section of sections) {
    const mdFiles: string[] = []
    walkMarkdownBundles(section.dirPath, mdFiles)

    for (const mdPath of mdFiles) {
      scanned++
      const raw = fs.readFileSync(mdPath, 'utf-8')
      const parsed = parseMarkdownDocument(raw)
      const stats = fs.statSync(mdPath)
      const fallbackCreated = stats.mtime.toLocaleDateString('en-CA', {
        timeZone: 'America/Denver',
      })

      const isRecipe =
        section.defaultType === 'recipe' ||
        parsed.frontmatter.type === 'recipe' ||
        section.sectionId === 'recipes'

      const needsGuid = typeof parsed.frontmatter.guid !== 'string' || !parsed.frontmatter.guid.trim()
      const needsType = typeof parsed.frontmatter.type !== 'string' || !parsed.frontmatter.type.trim()
      const needsCreated =
        typeof parsed.frontmatter.created !== 'string' || !parsed.frontmatter.created.trim()
      const hasLegacySummary = typeof parsed.frontmatter.summary === 'string'
      const hasLegacyContentType = typeof parsed.frontmatter.content_type === 'string'
      const hasLegacyDescSection =
        isRecipe && parsed.sections.some((s) => s.key === 'description')

      if (
        !needsGuid &&
        !needsType &&
        !needsCreated &&
        !hasLegacySummary &&
        !hasLegacyContentType &&
        !hasLegacyDescSection
      ) {
        continue
      }

      let nextRaw: string
      if (isRecipe) {
        const recipe = parseRecipeMarkdown(raw)
        nextRaw = serializeRecipeFromForm({
          guid: recipe.guid || Bun.randomUUIDv7(),
          created: recipe.created || fallbackCreated,
          title: recipe.title,
          status: recipe.status,
          author: recipe.author,
          description: recipe.description,
          source: recipe.source,
          tags: recipe.tags.join(', '),
          servings: formatYieldsText(recipe.yields),
          prepTime: recipe.prepTime,
          defaultScales: recipe.defaultScales.length > 0 ? recipe.defaultScales.join(', ') : '',
          ingredients: recipe.rawIngredientsMarkdown,
          instructions: recipe.instructions,
          images: recipe.images,
          originalRaw: raw,
        })
      } else {
        const nextFm: Record<string, unknown> = {
          guid:
            typeof parsed.frontmatter.guid === 'string' && parsed.frontmatter.guid.trim()
              ? parsed.frontmatter.guid.trim()
              : Bun.randomUUIDv7(),
          type:
            typeof parsed.frontmatter.type === 'string' && parsed.frontmatter.type.trim()
              ? parsed.frontmatter.type.trim().toLowerCase()
              : typeof parsed.frontmatter.content_type === 'string' &&
                  parsed.frontmatter.content_type.trim()
                ? parsed.frontmatter.content_type.trim().toLowerCase()
                : section.defaultType,
          created:
            typeof parsed.frontmatter.created === 'string' && parsed.frontmatter.created.trim()
              ? parsed.frontmatter.created.trim()
              : fallbackCreated,
          ...parsed.frontmatter,
        }
        if (typeof parsed.frontmatter.summary === 'string' && !nextFm.description) {
          nextFm.description = parsed.frontmatter.summary.trim()
        }
        delete nextFm.summary
        delete nextFm.content_type
        const bodyContent = parseFrontmatter(raw).content.trim()
        nextRaw = `${stringifyFrontmatter(nextFm, bodyContent)}\n`
      }

      const relPath = path.relative(contentDir, mdPath)
      updatedPaths.push(relPath)
      if (!dryRun) {
        fs.writeFileSync(mdPath, nextRaw, 'utf-8')
      }
    }
  }

  if (!dryRun && updatedPaths.length > 0) {
    await gitCommitPaths(
      updatedPaths,
      `Backfill Dublin Core metadata (guid, type, created, frontmatter description) on ${updatedPaths.length} file(s)`,
      { authorName: 'Lee A Joramo', authorEmail: 'lee@joramo.com', repoDir: contentDir },
    )
  }

  return { scanned, updated: updatedPaths.length, updatedPaths }
}

if (import.meta.main) {
  const dryRun = process.argv.includes('--dry-run')
  const res = await backfillContentMetadata({ dryRun })
  console.log(
    `[backfill-metadata] Scanned ${res.scanned} file(s), ${dryRun ? 'would update' : 'updated'} ${res.updated} file(s).`,
  )
}
