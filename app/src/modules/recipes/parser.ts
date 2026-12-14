/**
 * @file RecipeMD parser (YAML frontmatter + structured Markdown sections).
 * Maintains 1:1 compatibility with legacy RecipeServer `.md` files.
 */

import { parseFrontmatter } from '@/content/frontmatter'
import { parseImagesMarkdownSection } from '@/content/imageGallery'
import type { Amount, Ingredient, IngredientGroup, Recipe, RecipeValidationResult } from './types'

/**
 * Parses a numeric fraction, mixed number, or decimal string into a number.
 * Examples: "1/2" -> 0.5, "1 1/4" -> 1.25, "6.0" -> 6, "2,5" -> 2.5
 *
 * @param text - Raw numeric string
 * @returns Parsed number or null if invalid
 */
export function parseNumberOrFraction(text: string): number | null {
  const cleaned = text.trim().replace(',', '.')
  if (!cleaned) {
    return null
  }

  // Mixed number: "1 1/2"
  const mixedMatch = cleaned.match(/^(\d+)\s+(\d+)\/(\d+)$/)
  if (mixedMatch) {
    const whole = Number(mixedMatch[1])
    const num = Number(mixedMatch[2])
    const den = Number(mixedMatch[3])
    if (den !== 0) {
      return whole + num / den
    }
    return null
  }

  // Simple fraction: "3/4"
  const fracMatch = cleaned.match(/^(\d+)\/(\d+)$/)
  if (fracMatch) {
    const num = Number(fracMatch[1])
    const den = Number(fracMatch[2])
    if (den !== 0) {
      return num / den
    }
    return null
  }

  const num = Number(cleaned)
  return Number.isFinite(num) ? num : null
}

/**
 * Parses an amount string like "600g", "1 1/2 cups", "6.0 portions", or "4".
 *
 * @param text - Raw measurement string
 * @returns Amount object or null
 */
export function parseAmount(text: string): Amount | null {
  const trimmed = text.trim()
  if (!trimmed) {
    return null
  }
  const match = trimmed.match(/^(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:[.,]\d+)?)\s*(.*)$/)
  if (!match) {
    return null
  }
  const factor = parseNumberOrFraction(match[1])
  if (factor === null) {
    return null
  }
  const unit = match[2].trim() || null
  return { factor, unit }
}

/**
 * Normalizes tags from frontmatter (array or comma-separated string).
 *
 * @param rawTags - Frontmatter `tags` value
 * @returns Deduplicated array of trimmed lowercase tags
 */
export function parseTags(rawTags: unknown): string[] {
  if (!rawTags) {
    return []
  }
  const items = Array.isArray(rawTags)
    ? rawTags.map((t) => String(t))
    : String(rawTags).split(',')

  const seen = new Set<string>()
  const result: string[] = []
  for (const item of items) {
    const clean = item.trim()
    const key = clean.toLowerCase()
    if (clean && !seen.has(key)) {
      seen.add(key)
      result.push(clean)
    }
  }
  return result
}

/**
 * Parses yields/servings from frontmatter (`servings` or `yields`).
 *
 * @param rawYields - Frontmatter servings value
 * @returns Array of Amount entries
 */
export function parseYields(rawYields: unknown): Amount[] {
  if (rawYields === undefined || rawYields === null || rawYields === '') {
    return []
  }
  const items = Array.isArray(rawYields)
    ? rawYields.map((y) => String(y))
    : String(rawYields).split(',')

  const results: Amount[] = []
  for (const item of items) {
    const parsed = parseAmount(item)
    if (parsed) {
      results.push(parsed)
    }
  }
  return results
}

/**
 * Parses a single Markdown bullet ingredient line (e.g. `- *600g* heavy cream`).
 *
 * @param rawLine - Bullet line text (without leading `- ` or `* `)
 * @returns Parsed Ingredient
 */
export function parseIngredientLine(rawLine: string): Ingredient {
  const trimmed = rawLine.trim()
  let amount: Amount | null = null
  let rest = trimmed

  // Match leading italic/bold amount: *600g* or **1 1/2 cups** or _2 tbsp_
  const emphMatch = trimmed.match(/^(?:\*\*|\*|__)([^*_]+)(?:\*\*|\*|__)\s*(.*)$/)
  if (emphMatch) {
    const parsedAmt = parseAmount(emphMatch[1])
    if (parsedAmt) {
      amount = parsedAmt
      rest = emphMatch[2].trim()
    }
  }

  // Extract optional Markdown link [Name](url)
  let link: string | null = null
  let name = rest
  const linkMatch = rest.match(/\[([^\]]+)\]\(([^)]+)\)/)
  if (linkMatch) {
    name = rest.replace(linkMatch[0], linkMatch[1]).trim()
    link = linkMatch[2].trim()
  }

  return {
    name: name || trimmed,
    amount,
    link,
    rawLine: trimmed,
  }
}

/**
 * Parses the `## Ingredients` Markdown section into IngredientGroup entries.
 *
 * @param sectionBody - Raw Markdown inside the Ingredients section
 * @returns List of IngredientGroup objects
 */
export function parseIngredientsSection(sectionBody: string): IngredientGroup[] {
  const groups: IngredientGroup[] = []
  let currentGroup: IngredientGroup = { title: null, ingredients: [] }

  for (const line of sectionBody.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) {
      continue
    }

    const subHeading = trimmed.match(/^#{3,6}\s+(.+)$/)
    if (subHeading) {
      if (currentGroup.ingredients.length > 0 || currentGroup.title) {
        groups.push(currentGroup)
      }
      currentGroup = { title: subHeading[1].trim(), ingredients: [] }
      continue
    }

    const bulletMatch = trimmed.match(/^[-*+]\s+(.+)$/)
    if (bulletMatch) {
      currentGroup.ingredients.push(parseIngredientLine(bulletMatch[1]))
    }
  }

  if (currentGroup.ingredients.length > 0 || currentGroup.title) {
    groups.push(currentGroup)
  }

  return groups
}

/**
 * Parses custom default scale multipliers from YAML frontmatter (`scale`, `scales`, or `default_scales`).
 * Example: `scale: 8.0, 2.0, 1.0` -> `[8, 2, 1]`
 *
 * @param rawScales - Frontmatter scale value
 * @returns Deduplicated array of positive numbers
 */
export function parseDefaultScales(rawScales: unknown): number[] {
  if (rawScales === undefined || rawScales === null || rawScales === '') {
    return []
  }
  const items = Array.isArray(rawScales)
    ? rawScales.map((s) => String(s))
    : String(rawScales).split(',')

  const seen = new Set<number>()
  const result: number[] = []
  for (const item of items) {
    const val = Number(item.trim())
    if (Number.isFinite(val) && val > 0 && val <= 50 && !seen.has(val)) {
      seen.add(val)
      result.push(val)
    }
  }
  return result
}

const CANONICAL_STATUS_MAP: Record<string, string> = {
  draft: 'Draft',
  published: 'Published',
  archived: 'Archived',
}

/**
 * Normalizes a frontmatter `status` value. Missing or unrecognized statuses default safely to `'Draft'`.
 *
 * @param rawStatus - Raw frontmatter `status` field
 * @returns Canonical workflow state (`Draft` | `Published` | `Archived`)
 */
export function parseRecipeStatus(rawStatus: unknown): string {
  if (typeof rawStatus !== 'string' || !rawStatus.trim()) {
    return 'Draft'
  }
  return CANONICAL_STATUS_MAP[rawStatus.trim().toLowerCase()] ?? 'Draft'
}

/**
 * Parses flexible prep-time shorthand (`45m`, `1h 30m`, `01H 05M`, `90m`, `1.5h`, `1:30`)
 * into total positive minutes. Returns `0` for empty input, or `null` if invalid.
 */
function parsePrepTimeMinutes(raw: unknown): number | null {
  if (raw === undefined || raw === null) {
    return 0
  }
  const trimmed = String(raw).trim()
  if (!trimmed) {
    return 0
  }

  let totalMinutes = -1

  // Match "HH:MM" colon notation (e.g. "1:30", "0:45")
  const colonMatch = trimmed.match(/^(\d{1,3}):(\d{1,2})$/)
  if (colonMatch) {
    const h = Number(colonMatch[1])
    const m = Number(colonMatch[2])
    if (m < 60) {
      totalMinutes = h * 60 + m
    }
  }

  // Match decimal hours (e.g. "1.5h", "1.5 hours")
  if (totalMinutes < 0) {
    const decHourMatch = trimmed.match(/^(\d+\.\d+)\s*(?:h|hr|hrs|hour|hours)$/i)
    if (decHourMatch) {
      totalMinutes = Math.round(Number(decHourMatch[1]) * 60)
    }
  }

  // Match hours and/or minutes tokens (e.g. "01H 30M", "1h30m", "45m", "2 hours", "90 min")
  if (totalMinutes < 0) {
    const hmMatch = trimmed.match(
      /^(?:(\d{1,3})\s*(?:h|hr|hrs|hour|hours))?\s*(?:(\d{1,4})\s*(?:m|min|mins|minute|minutes))?$/i,
    )
    if (hmMatch && (hmMatch[1] !== undefined || hmMatch[2] !== undefined)) {
      const h = hmMatch[1] ? Number(hmMatch[1]) : 0
      const m = hmMatch[2] ? Number(hmMatch[2]) : 0
      totalMinutes = h * 60 + m
    }
  }

  if (!Number.isFinite(totalMinutes) || totalMinutes <= 0 || totalMinutes > 999 * 60) {
    return null
  }
  return totalMinutes
}

/**
 * Parses flexible prep-time shorthand (`45m`, `1h 30m`, `01H 05M`, `90m`, `1.5h`, `1:30`)
 * and normalizes it to canonical `H`/`M` format omitting zero components
 * (e.g. `45M`, `1H`, `1H 30M`, `2H 05M`).
 *
 * Returns `''` for empty input, or `null` if a non-empty string cannot be parsed.
 *
 * @param raw - Raw prep time string from user input or frontmatter
 * @returns Normalized prep time string, `''` if blank, or `null` if invalid
 */
export function normalizePrepTime(raw: unknown): string | null {
  const totalMinutes = parsePrepTimeMinutes(raw)
  if (totalMinutes === null) {
    return null
  }
  if (totalMinutes === 0) {
    return ''
  }

  const hours = Math.floor(totalMinutes / 60)
  const mins = totalMinutes % 60

  if (hours > 0 && mins > 0) {
    return `${hours}H ${String(mins).padStart(2, '0')}M`
  }
  if (hours > 0) {
    return `${hours}H`
  }
  return `${mins}M`
}

/**
 * Formats a prep-time string as zero-padded `HH:MM` clock notation (`01:15`, `00:45`, `02:00`)
 * for compact display beside the Instructions heading.
 *
 * @param raw - Prep time string (e.g. `1H 15M`, `45M`)
 * @returns `HH:MM` string, or `''` if empty/unparseable
 */
export function formatPrepTimeClock(raw: unknown): string {
  const totalMinutes = parsePrepTimeMinutes(raw)
  if (totalMinutes === null || totalMinutes <= 0) {
    return ''
  }
  const hours = Math.floor(totalMinutes / 60)
  const mins = totalMinutes % 60
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`
}

/**
 * Parses a complete RecipeMD Markdown document (YAML frontmatter + sections) into a `Recipe`.
 *
 * @param rawContent - Raw `.md` file contents
 * @returns Parsed Recipe object
 */
export function parseRecipeMarkdown(rawContent: string): Recipe {
  const { data, content } = parseFrontmatter(rawContent)

  let title = typeof data.title === 'string' ? data.title.trim() : ''
  const status = parseRecipeStatus(data.status)
  const author = typeof data.author === 'string' ? data.author.trim() : ''
  const tags = parseTags(data.tags)
  const yields = parseYields(data.servings ?? data.yields ?? data.yield)
  const defaultScales = parseDefaultScales(data.scale ?? data.scales ?? data.default_scales)

  const sections = new Map<string, string[]>()
  let currentSection = '_preamble'
  sections.set(currentSection, [])

  for (const line of content.split(/\r?\n/)) {
    const h1Match = line.match(/^#\s+(.+)$/)
    if (h1Match && !title) {
      title = h1Match[1].trim()
      continue
    }

    const h2Match = line.match(/^##\s+(.+)$/)
    if (h2Match) {
      currentSection = h2Match[1].trim().toLowerCase()
      if (!sections.has(currentSection)) {
        sections.set(currentSection, [])
      }
      continue
    }

    const bucket = sections.get(currentSection)
    if (bucket) {
      bucket.push(line)
    }
  }

  const fmDescription =
    typeof data.description === 'string' && data.description.trim()
      ? data.description.trim()
      : typeof data.summary === 'string' && data.summary.trim()
        ? data.summary.trim()
        : ''
  const descriptionLines = sections.get('description') ?? sections.get('_preamble') ?? []
  const description = fmDescription || descriptionLines.join('\n').trim()

  const guid = typeof data.guid === 'string' && data.guid.trim() ? data.guid.trim() : undefined
  const created =
    typeof data.created === 'string' && data.created.trim() ? data.created.trim() : undefined
  const source =
    typeof data.source === 'string' && data.source.trim() ? data.source.trim() : undefined

  const rawIngredientsMarkdown = (sections.get('ingredients') ?? []).join('\n').trim()
  const ingredients = parseIngredientsSection(rawIngredientsMarkdown)

  const instructionsLines =
    sections.get('instructions') ??
    sections.get('directions') ??
    sections.get('steps') ??
    sections.get('method') ??
    []
  const instructions = instructionsLines.join('\n').trim()

  const imagesMarkdown = (sections.get('images') ?? []).join('\n').trim()
  const images = parseImagesMarkdownSection(imagesMarkdown)

  const rawPrepTime = data.prep_time ?? data.prepTime ?? ''
  const prepTime = normalizePrepTime(rawPrepTime) ?? (typeof rawPrepTime === 'string' ? rawPrepTime.trim() : '')

  return {
    ...(guid ? { guid } : {}),
    title: title || 'Untitled Recipe',
    status,
    author,
    ...(created ? { created } : {}),
    description,
    ...(source ? { source } : {}),
    tags,
    yields,
    prepTime,
    defaultScales,
    ingredients,
    instructions,
    rawIngredientsMarkdown,
    images,
  }
}

/**
 * Validates a RecipeMD Markdown string for structural compliance and best practices.
 *
 * @param rawContent - Raw `.md` content
 * @returns RecipeValidationResult with errors and warnings
 */
export function validateRecipeMarkdown(rawContent: string): RecipeValidationResult {
  const errors: string[] = []
  const warnings: string[] = []

  if (!rawContent || !rawContent.trim()) {
    return { valid: false, errors: ['Recipe content is empty'], warnings }
  }

  const { hasFrontmatter } = parseFrontmatter(rawContent)
  if (!hasFrontmatter) {
    warnings.push('Missing YAML frontmatter block (--- ... ---)')
  }

  const recipe = parseRecipeMarkdown(rawContent)

  if (!recipe.title || recipe.title === 'Untitled Recipe') {
    errors.push('Missing recipe title (# Title)')
  }

  const totalIngredients = recipe.ingredients.reduce((sum, g) => sum + g.ingredients.length, 0)
  if (totalIngredients === 0) {
    errors.push('Missing ingredients section (## Ingredients with bullet items)')
  }

  if (!recipe.instructions) {
    errors.push('Missing instructions section (## Instructions)')
  }

  if (recipe.tags.length === 0) {
    warnings.push('No tags defined in frontmatter')
  }

  if (recipe.yields.length === 0) {
    warnings.push('No servings/yield defined in frontmatter')
  }

  return {
    valid: errors.length === 0,
    title: recipe.title,
    errors,
    warnings,
  }
}
