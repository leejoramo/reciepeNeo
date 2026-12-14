/**
 * @file Canonical RecipeMD Markdown serializer (YAML frontmatter + structured sections).
 */

import { stringifyFrontmatter } from '@/content/frontmatter'
import { type ImageEntry, serializeImagesMarkdownSection } from '@/content/imageGallery'
import { parseMarkdownDocument } from '@/content/markdownStore'
import { normalizePrepTime } from './parser'
import type { RecipeFormInput } from './schemas'
import type { Amount, Recipe } from './types'

const RECIPE_KNOWN_FM_KEYS = new Set([
  'guid',
  'type',
  'status',
  'author',
  'created',
  'description',
  'summary',
  'source',
  'tags',
  'scale',
  'scales',
  'default_scales',
  'servings',
  'yields',
  'yield',
  'prep_time',
  'prepTime',
  'title',
])

const RECIPE_KNOWN_SECTIONS = new Set([
  'description',
  'ingredients',
  'instructions',
  'directions',
  'steps',
  'method',
  'images',
])

/**
 * Formats an array of Amount yields back into a concise servings string (e.g. "6 portions").
 *
 * @param yields - Array of Amount objects
 * @returns Human-readable servings string
 */
export function formatYieldsText(yields: Amount[]): string {
  return yields
    .map((y) => {
      const numStr = Number.isInteger(y.factor) ? String(y.factor) : String(Number(y.factor.toFixed(2)))
      return y.unit ? `${numStr} ${y.unit}` : numStr
    })
    .join(', ')
}

/**
 * Serializes structured recipe form fields into canonical RecipeMD Markdown.
 *
 * @param input - Validated form fields
 * @returns Canonical RecipeMD string
 */
export function serializeRecipeFromForm(
  input: Pick<
    RecipeFormInput,
    'title' | 'description' | 'tags' | 'servings' | 'ingredients' | 'instructions'
  > & {
    prepTime?: string
    defaultScales?: string
    status?: string
    author?: string
    guid?: string
    created?: string
    source?: string
    images?: ImageEntry[]
    originalRaw?: string
  },
): string {
  const existingDoc = input.originalRaw ? parseMarkdownDocument(input.originalRaw) : null
  const extraFrontmatter: Record<string, unknown> = {}
  if (existingDoc) {
    for (const [k, v] of Object.entries(existingDoc.frontmatter)) {
      if (!RECIPE_KNOWN_FM_KEYS.has(k)) {
        extraFrontmatter[k] = v
      }
    }
  }

  const tagsList = input.tags
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)

  const resolvedGuid =
    (input.guid && input.guid.trim()) ||
    (typeof existingDoc?.frontmatter.guid === 'string' && existingDoc.frontmatter.guid.trim()) ||
    Bun.randomUUIDv7()
  const resolvedCreated =
    (input.created && input.created.trim()) ||
    (typeof existingDoc?.frontmatter.created === 'string' && existingDoc.frontmatter.created.trim()) ||
    new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' })

  const frontmatterData: Record<string, unknown> = {
    guid: resolvedGuid,
    type: 'recipe',
    status: (input.status || 'Draft').trim().toLowerCase(),
    created: resolvedCreated,
    ...extraFrontmatter,
  }
  if (input.author && input.author.trim()) {
    frontmatterData.author = input.author.trim()
  }
  if (input.description && input.description.trim()) {
    frontmatterData.description = input.description.trim()
  }
  if (input.source && input.source.trim()) {
    frontmatterData.source = input.source.trim()
  }
  if (tagsList.length > 0) {
    frontmatterData.tags = tagsList
  }
  if (input.defaultScales && input.defaultScales.trim()) {
    const scalesList = input.defaultScales
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0 && n <= 50)
    if (scalesList.length > 0) {
      frontmatterData.scale = scalesList.map((n) => (Number.isInteger(n) ? n.toFixed(1) : String(n)))
    }
  }
  if (input.servings && input.servings.trim()) {
    frontmatterData.servings = input.servings.trim()
  }
  const normalizedPrep = normalizePrepTime(input.prepTime)
  if (normalizedPrep) {
    frontmatterData.prep_time = normalizedPrep
  }

  const sections: string[] = [`# ${input.title.trim()}`]

  sections.push(`## Ingredients\n\n${input.ingredients.trim()}`)
  sections.push(`## Instructions\n\n${input.instructions.trim()}`)

  // Preserve any hand-authored extra `##` sections (e.g. `## Notes`, `## Equipment`, `## Source`) verbatim
  if (existingDoc) {
    for (const sec of existingDoc.sections) {
      if (!RECIPE_KNOWN_SECTIONS.has(sec.key) && sec.body) {
        sections.push(`## ${sec.heading}\n\n${sec.body}`)
      }
    }
  }

  const imagesMd = serializeImagesMarkdownSection(input.images || [])
  if (imagesMd) {
    sections.push(`## Images\n\n${imagesMd}`)
  }

  return `${stringifyFrontmatter(frontmatterData, sections.join('\n\n'))}\n`
}

/**
 * Serializes a parsed `Recipe` object back into canonical RecipeMD Markdown.
 *
 * @param recipe - Parsed Recipe object
 * @returns Canonical RecipeMD string
 */
export function serializeRecipe(recipe: Recipe): string {
  const ingredientsMd =
    recipe.rawIngredientsMarkdown ||
    recipe.ingredients
      .map((group) => {
        const lines: string[] = []
        if (group.title) {
          lines.push(`### ${group.title}\n`)
        }
        for (const ing of group.ingredients) {
          if (ing.rawLine) {
            lines.push(`- ${ing.rawLine}`)
          } else if (ing.amount) {
            const amt = `${ing.amount.factor}${ing.amount.unit ? ` ${ing.amount.unit}` : ''}`
            const label = ing.link ? `[${ing.name}](${ing.link})` : ing.name
            lines.push(`- *${amt}* ${label}`)
          } else {
            const label = ing.link ? `[${ing.name}](${ing.link})` : ing.name
            lines.push(`- ${label}`)
          }
        }
        return lines.join('\n')
      })
      .join('\n\n')

  return serializeRecipeFromForm({
    guid: recipe.guid,
    created: recipe.created,
    title: recipe.title,
    status: recipe.status,
    author: recipe.author,
    description: recipe.description,
    source: recipe.source,
    tags: recipe.tags.join(', '),
    servings: formatYieldsText(recipe.yields),
    prepTime: recipe.prepTime,
    defaultScales: recipe.defaultScales.length > 0 ? recipe.defaultScales.join(', ') : '',
    ingredients: ingredientsMd,
    instructions: recipe.instructions,
    images: recipe.images,
  })
}
