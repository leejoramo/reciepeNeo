/**
 * @file 4-bucket heuristic ingredient extractor & normalizer for RecipeMD `## Ingredients` sections.
 *
 * Buckets:
 * 1. Auto-Ignore (silent): non-bullet lines (`> ` / plain text), entire `_italicized_` bullets
 *    with no scalable `*amount*`, and configurable trivial staples (`water`).
 * 2. Auto-Classify & Normalize: strips benign leading `+`, extracts parenthetical notes &
 *    optional add-ons (`(+*4tbsp* if needed)`), splits `A or B` alternatives (default = first),
 *    strips prep/size adjectives, and singularizes.
 * 3. Malformed / 1-Click Fix: bullet-wrapped sub-headings (`- ## Cake:` -> `### Cake`),
 *    numbered prefixes inside bullets (`- 1. *1 cup* Rice` -> `- *1 cup* Rice`), and close
 *    spelling matches against known canonical items.
 * 4. Unmatched Inbox: flags prose/serving-suggestion lines with `classification: 'prose'`
 *    and remaining unknown ingredients with `classification: 'ingredient'`.
 */

import { parseAmount } from '@/modules/recipes/parser'
import type { ParsedIngredientCandidate } from './types'
import { isVagueUnit } from './units'

/** Default trivial staples silently ignored unless explicitly created by the user. */
export const DEFAULT_AUTO_IGNORE_NAMES: readonly string[] = ['water']

/** Size/qualifier words that frequently appear inside `*2 large*` amount tokens. */
const SIZE_MODIFIERS = new Set(['small', 'medium', 'large', 'extra-large', 'xl', 'big', 'tiny'])

/** Common leading prep/state adjectives stripped when normalizing canonical ingredient names. */
const PREP_ADJECTIVES = [
  'room temperature',
  'freshly ground',
  'fresh ground',
  'finely chopped',
  'roughly chopped',
  'softened',
  'soft',
  'melted',
  'chopped',
  'diced',
  'minced',
  'sliced',
  'grated',
  'shredded',
  'crumbled',
  'ground',
  'fresh',
  'dried',
  'warm',
  'cold',
  'chilled',
  'hot',
  'lukewarm',
  'unsalted',
  'salted',
  'additional',
  'extra',
  'optional',
  'neutral',
  'light',
]

/** Irregular English plural -> singular mappings common in kitchens. */
const IRREGULAR_SINGULARS: Readonly<Record<string, string>> = {
  berries: 'berry',
  blueberries: 'blueberry',
  strawberries: 'strawberry',
  raspberries: 'raspberry',
  blackberries: 'blackberry',
  cranberries: 'cranberry',
  cherries: 'cherry',
  tomatoes: 'tomato',
  potatoes: 'potato',
  leaves: 'leaf',
  halves: 'half',
  loaves: 'loaf',
  cloves: 'clove',
  anchovies: 'anchovy',
  peaches: 'peach',
  radishes: 'radish',
}

/** Words ending in `s` that should NOT be stripped by simple singularization. */
const SINGULAR_KEEP_S = new Set([
  'hummus',
  'couscous',
  'molasses',
  'asparagus',
  'citrus',
  'oats',
  'grits',
  'raisins',
  'herbs',
  'greens',
  'beans',
  'lentils',
  'peas',
  'cornflakes',
  'breadcrumbs',
])

/**
 * Computes Levenshtein edit distance between two strings (used for typo suggestions).
 *
 * @param a - First string
 * @param b - Second string
 * @returns Edit distance integer
 */
export function levenshteinDistance(a: string, b: string): number {
  if (a === b) {
    return 0
  }
  if (!a.length) {
    return b.length
  }
  if (!b.length) {
    return a.length
  }
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  const curr = new Array<number>(b.length + 1)

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost)
    }
    for (let j = 0; j <= b.length; j++) {
      prev[j] = curr[j]
    }
  }
  return prev[b.length]
}

/**
 * Singularizes the final word of an ingredient phrase (e.g. `eggs` -> `egg`,
 * `blueberries` -> `blueberry`, `egg yolks` -> `egg yolk`).
 *
 * @param phrase - Lowercase ingredient phrase
 * @returns Singularized phrase
 */
export function singularizeIngredientPhrase(phrase: string): string {
  const words = phrase.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) {
    return ''
  }
  const last = words[words.length - 1]
  if (IRREGULAR_SINGULARS[last]) {
    words[words.length - 1] = IRREGULAR_SINGULARS[last]
    return words.join(' ')
  }
  if (SINGULAR_KEEP_S.has(last) || last.length <= 3) {
    return words.join(' ')
  }
  if (last.endsWith('ies') && last.length > 4) {
    words[words.length - 1] = `${last.slice(0, -3)}y`
  } else if (last.endsWith('es') && /(?:ch|sh|x|ss|z)es$/.test(last)) {
    words[words.length - 1] = last.slice(0, -2)
  } else if (last.endsWith('s') && !last.endsWith('ss') && !last.endsWith('us')) {
    words[words.length - 1] = last.slice(0, -1)
  }
  return words.join(' ')
}

/**
 * Normalizes a raw ingredient name for matching against canonical names and aliases:
 * strips Markdown emphasis, parentheticals, trailing usage phrases (`for the pan`, `if needed`),
 * leading prep/size adjectives, and singularizes.
 *
 * @param rawName - Raw ingredient name text
 * @returns Normalized lowercase key
 */
export function normalizeIngredientName(rawName: string): string {
  let text = rawName
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[*_`~]/g, '')
    .toLowerCase()
    .replace(/\s+(?:if needed|to taste|optional|for the pan|for pan|for frying|for baking|for serving|for garnish)\b.*$/i, '')
    .replace(/[,;:!?]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  // Iteratively strip leading prep/size adjectives
  let changed = true
  while (changed) {
    changed = false
    for (const adj of PREP_ADJECTIVES) {
      if (text.startsWith(`${adj} `) && text.length > adj.length + 2) {
        text = text.slice(adj.length + 1).trim()
        changed = true
        break
      }
    }
  }

  return singularizeIngredientPhrase(text)
}

/**
 * Checks whether a bullet line with no amount looks like a prose note or serving suggestion
 * rather than an actual ingredient (e.g. `Or you can use the jam of your choice!`).
 *
 * @param rawLine - Trimmed bullet body
 * @param hasAmount - Whether a numeric amount was parsed
 * @returns True if prose/serving-suggestion heuristic matches
 */
export function isLikelyProseLine(rawLine: string, hasAmount: boolean): boolean {
  const clean = rawLine.replace(/[*_`]/g, '').trim()
  if (!clean) {
    return true
  }
  if (/^or\s+/i.test(clean)) {
    return true
  }
  if (/\b(?:of choice|your choice|you can use|can be substituted)\b/i.test(clean)) {
    return true
  }
  if (clean.endsWith('!')) {
    return true
  }
  if (!hasAmount && clean.split(/\s+/).length > 6) {
    return true
  }
  return false
}

/**
 * Finds the closest canonical ingredient name if a normalized name is a likely typo
 * (Levenshtein distance <= 2 and length >= 5).
 *
 * @param normalizedName - Candidate normalized ingredient name
 * @param knownNames - Known canonical ingredient names (lowercased)
 * @returns Best matching canonical name or null
 */
export function findCloseSpellingSuggestion(
  normalizedName: string,
  knownNames: readonly string[],
): string | null {
  if (normalizedName.length < 5) {
    return null
  }
  let best: string | null = null
  let bestDist = 3
  for (const candidate of knownNames) {
    if (Math.abs(candidate.length - normalizedName.length) > 2) {
      continue
    }
    const dist = levenshteinDistance(normalizedName, candidate)
    if (dist > 0 && dist <= 2 && dist < bestDist) {
      bestDist = dist
      best = candidate
    }
  }
  return best
}

/** Options for `extractRecipeIngredientLines()`. */
export interface ExtractIngredientsOptions {
  /** Normalized names that should be silently auto-ignored (defaults to `['water']`). */
  autoIgnoreNames?: readonly string[]
}

/**
 * Extracts and classifies all ingredient candidates from a recipe's raw `## Ingredients`
 * Markdown section using the 4-bucket heuristic classifier.
 *
 * @param rawIngredientsSection - Raw Markdown inside the Ingredients section
 * @param options - Optional extractor settings
 * @returns Ordered list of ParsedIngredientCandidate items
 */
export function extractRecipeIngredientLines(
  rawIngredientsSection: string,
  options: ExtractIngredientsOptions = {},
): ParsedIngredientCandidate[] {
  const autoIgnoreSet = new Set(
    (options.autoIgnoreNames ?? DEFAULT_AUTO_IGNORE_NAMES).map((n) => n.toLowerCase()),
  )
  const candidates: ParsedIngredientCandidate[] = []
  const lines = rawIngredientsSection.split(/\r?\n/)

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const trimmed = lines[lineIndex].trim()
    if (!trimmed) {
      continue
    }

    // Standard sub-heading (e.g. `### Topping`) or non-bullet note (`> ...` / plain paragraph) -> Auto-Ignore
    const bulletMatch = trimmed.match(/^[-*+]\s+(.+)$/)
    if (!bulletMatch) {
      continue
    }

    const rawLine = bulletMatch[1].trim()
    if (!rawLine) {
      continue
    }

    // 1. Entire bullet wrapped in `_italics_` with no scalable `*amount*` -> Auto-Ignore note
    if (/^_[^_*]+_$/.test(rawLine)) {
      candidates.push({
        lineIndex,
        rawLine,
        parsedName: rawLine.slice(1, -1).trim(),
        normalizedName: normalizeIngredientName(rawLine),
        amountFactor: null,
        amountUnit: null,
        status: 'ignored',
        classification: 'auto_ignored',
        suggestedFix: null,
        altGroup: null,
        isDefault: false,
        isOptional: true,
        note: 'Italicized note line',
      })
      continue
    }

    // 2. Malformed: Bullet-wrapped sub-heading (`- ## Cake:` -> `### Cake`)
    const badHeadingMatch = rawLine.match(/^#{2,6}\s+(.+?):?\s*$/)
    if (badHeadingMatch) {
      const headingTitle = badHeadingMatch[1].trim()
      candidates.push({
        lineIndex,
        rawLine,
        parsedName: headingTitle,
        normalizedName: headingTitle.toLowerCase(),
        amountFactor: null,
        amountUnit: null,
        status: 'malformed',
        classification: 'malformed_heading',
        suggestedFix: `### ${headingTitle}`,
        altGroup: null,
        isDefault: false,
        isOptional: false,
        note: 'Bullet-wrapped sub-heading',
      })
      continue
    }

    // 3. Malformed: Numbered prefix inside bullet (`- 1. *1 cup* Rice` -> `- *1 cup* Rice`)
    const badNumberedMatch = rawLine.match(/^\d+\.\s+(.+)$/)
    if (badNumberedMatch) {
      const fixedBody = badNumberedMatch[1].trim()
      candidates.push({
        lineIndex,
        rawLine,
        parsedName: fixedBody,
        normalizedName: normalizeIngredientName(fixedBody),
        amountFactor: null,
        amountUnit: null,
        status: 'malformed',
        classification: 'malformed_numbered',
        suggestedFix: `- ${fixedBody}`,
        altGroup: null,
        isDefault: false,
        isOptional: false,
        note: 'Numbered prefix inside bullet',
      })
      continue
    }

    // 4. Parse leading amount (stripping benign leading `+` like `+*1tsp* baking soda`)
    const working = rawLine.replace(/^\+\s*/, '')
    let amountFactor: number | null = null
    let amountUnit: string | null = null
    let rest = working

    const emphMatch = working.match(/^(?:\*\*|\*|__)([^*_]+)(?:\*\*|\*|__)\s*(.*)$/)
    if (emphMatch) {
      const parsedAmt = parseAmount(emphMatch[1])
      if (parsedAmt) {
        amountFactor = parsedAmt.factor
        // Handle size qualifiers inside amount like `*2 large* eggs` -> unit: null, note: 'large'
        if (parsedAmt.unit && SIZE_MODIFIERS.has(parsedAmt.unit.toLowerCase())) {
          amountUnit = null
        } else {
          amountUnit = parsedAmt.unit ?? null
        }
        rest = emphMatch[2].trim()
      }
    }

    // Detect optional add-on inside parentheses like `(+*4tbsp* if needed)`
    let extraAmount: { factor: number; unit: string | null; note: string } | null = null
    const extraMatch = rest.match(/\(\s*\+\s*(?:\*|\*\*|__)?([^*_)]+?)(?:\*|\*\*|__)?\s+([^)]*)\)/i)
    if (extraMatch) {
      const parsedExtra = parseAmount(extraMatch[1])
      if (parsedExtra) {
        extraAmount = {
          factor: parsedExtra.factor,
          unit: parsedExtra.unit ?? null,
          note: extraMatch[2].trim() || 'if needed',
        }
        rest = rest.replace(extraMatch[0], '').trim()
      }
    }

    // Detect parenthetical notes & optional markers
    const parens: string[] = []
    const restNoParens = rest
      .replace(/\(([^)]+)\)/g, (_m, inner: string) => {
        parens.push(inner.trim())
        return ' '
      })
      .replace(/\s+/g, ' ')
      .trim()

    const combinedNote = parens.join('; ')
    const isOptional =
      /\b(?:optional|if needed|garnish)\b/i.test(rest) ||
      /^additional\b/i.test(restNoParens) ||
      isVagueUnit(amountUnit)

    // Check prose / serving-suggestion heuristic BEFORE splitting alternatives
    if (isLikelyProseLine(rawLine, amountFactor !== null)) {
      candidates.push({
        lineIndex,
        rawLine,
        parsedName: restNoParens || rawLine,
        normalizedName: normalizeIngredientName(restNoParens || rawLine),
        amountFactor,
        amountUnit,
        status: 'unmatched',
        classification: 'prose',
        suggestedFix: `> ${rawLine}`,
        altGroup: null,
        isDefault: false,
        isOptional: true,
        note: combinedNote || 'Likely serving suggestion or note',
      })
      continue
    }

    // Split `A or B` alternatives (e.g. `oil or butter for the pan`, `light corn syrup or golden syrup`)
    const altParts = restNoParens
      .split(/\s+or\s+/i)
      .map((p) => p.trim())
      .filter(Boolean)

    const isAlternative = altParts.length > 1
    const altGroup = isAlternative ? `alt_${lineIndex}` : null

    for (let i = 0; i < altParts.length; i++) {
      const part = altParts[i]
      const normalized = normalizeIngredientName(part)
      if (!normalized) {
        continue
      }
      const autoIgnored = autoIgnoreSet.has(normalized)
      candidates.push({
        lineIndex,
        rawLine,
        parsedName: part,
        normalizedName: normalized,
        amountFactor,
        amountUnit,
        status: autoIgnored ? 'ignored' : 'unmatched',
        classification: autoIgnored ? 'auto_ignored' : 'ingredient',
        suggestedFix: null,
        altGroup,
        // Alternatives default to the first option; optional add-ons default to NONE
        isDefault: isOptional ? false : isAlternative ? i === 0 : true,
        isOptional,
        note: combinedNote,
      })
    }

    // Emit secondary optional add-on candidate if `(+*4tbsp* if needed)` was present (default = NONE)
    if (extraAmount && altParts.length > 0) {
      const primaryNorm = normalizeIngredientName(altParts[0])
      if (primaryNorm && !autoIgnoreSet.has(primaryNorm)) {
        candidates.push({
          lineIndex,
          rawLine,
          parsedName: altParts[0],
          normalizedName: primaryNorm,
          amountFactor: extraAmount.factor,
          amountUnit: extraAmount.unit,
          status: 'unmatched',
          classification: 'ingredient',
          suggestedFix: null,
          altGroup: null,
          isDefault: false,
          isOptional: true,
          note: `+${extraAmount.factor}${extraAmount.unit ?? ''} ${extraAmount.note}`.trim(),
        })
      }
    }
  }

  return candidates
}
