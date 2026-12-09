/**
 * @file Sub-millisecond single-pass server HTML decorator that wraps known inventory ingredients
 * inside a recipe's `## Ingredients` HTML with subtle dotted-underline triggers.
 */

import type { RecipeIngredientHighlight } from './types'

function escapeHtmlAttr(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const OUT_OF_STOCK_ICON_SVG =
  '<svg class="inv-out-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="5.6" y1="5.6" x2="18.4" y2="18.4"/></svg>'

/**
 * Decorates already-rendered `## Ingredients` HTML with subtle `.inv-ingredient-hl` triggers
 * for matched inventory items without modifying HTML tags or existing links/buttons.
 *
 * @param ingredientsHtml - Rendered HTML of the recipe's Ingredients section
 * @param highlights - Matched RecipeIngredientHighlight records from SQLite
 * @returns Decorated HTML string
 */
export function decorateIngredientsHtml(
  ingredientsHtml: string,
  highlights: readonly RecipeIngredientHighlight[],
): string {
  if (!ingredientsHtml || highlights.length === 0) {
    return ingredientsHtml
  }

  // Deduplicate by lowercase parsedName, longest first so multi-word phrases match before substrings
  const byPhrase = new Map<string, RecipeIngredientHighlight>()
  for (const h of highlights) {
    const key = h.parsedName.trim().toLowerCase()
    if (key && !byPhrase.has(key)) {
      byPhrase.set(key, h)
    }
  }
  const ordered = Array.from(byPhrase.values()).sort(
    (a, b) => b.parsedName.length - a.parsedName.length,
  )
  if (ordered.length === 0) {
    return ingredientsHtml
  }

  const pattern = new RegExp(
    `\\b(${ordered.map((h) => escapeRegExp(h.parsedName.trim())).join('|')})\\b`,
    'gi',
  )

  let inAnchorOrButton = false
  return ingredientsHtml
    .split(/(<[^>]+>)/g)
    .map((segment) => {
      if (segment.startsWith('<')) {
        const lower = segment.toLowerCase()
        if (lower.startsWith('<a') || lower.startsWith('<button')) {
          inAnchorOrButton = true
        } else if (lower.startsWith('</a') || lower.startsWith('</button')) {
          inAnchorOrButton = false
        }
        return segment
      }
      if (inAnchorOrButton || !segment.trim()) {
        return segment
      }
      return segment.replace(pattern, (matched) => {
        const h = byPhrase.get(matched.trim().toLowerCase())
        if (!h) {
          return matched
        }
        const tip = `${h.itemName} · ${h.status === 'out' ? 'Out of stock' : `${h.formattedQty} on hand`}`
        const outIcon = h.status === 'out' ? OUT_OF_STOCK_ICON_SVG : ''
        return `<button type="button" class="inv-ingredient-hl is-${h.status}" data-action="inspect-ingredient" data-inv-slug="${escapeHtmlAttr(h.itemSlug)}" data-inv-name="${escapeHtmlAttr(h.itemName)}" data-inv-qty="${escapeHtmlAttr(h.formattedQty)}" data-inv-status="${h.status}" data-inv-unit="${h.baseUnit}" data-inv-location="${escapeHtmlAttr(h.locationPath ?? '')}" title="${escapeHtmlAttr(tip)}">${matched}${outIcon}</button>`
      })
    })
    .join('')
}
