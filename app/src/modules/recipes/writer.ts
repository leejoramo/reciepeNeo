/**
 * @file Canonical RecipeMD Markdown serializer (YAML frontmatter + structured sections).
 */

import { stringifyFrontmatter } from '@/content/frontmatter'
import { type ImageEntry, serializeImagesMarkdownSection } from '@/content/imageGallery'
import type { RecipeFormInput } from './schemas'
import type { Amount, Recipe } from './types'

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
  > & { defaultScales?: string; status?: string; author?: string; images?: ImageEntry[] },
): string {
  const tagsList = input.tags
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)

  const frontmatterData: Record<string, unknown> = {
    status: (input.status || 'Draft').trim().toLowerCase(),
  }
  if (input.author && input.author.trim()) {
    frontmatterData.author = input.author.trim()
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

  const sections: string[] = [`# ${input.title.trim()}`]

  if (input.description && input.description.trim()) {
    sections.push(`## Description\n\n${input.description.trim()}`)
  }

  sections.push(`## Ingredients\n\n${input.ingredients.trim()}`)
  sections.push(`## Instructions\n\n${input.instructions.trim()}`)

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
    title: recipe.title,
    status: recipe.status,
    author: recipe.author,
    description: recipe.description,
    tags: recipe.tags.join(', '),
    servings: formatYieldsText(recipe.yields),
    defaultScales: recipe.defaultScales.length > 0 ? recipe.defaultScales.join(', ') : '',
    ingredients: ingredientsMd,
    instructions: recipe.instructions,
    images: recipe.images,
  })
}
