/**
 * @file Recipe Markdown renderer with selective measurement scaling.
 * Only measurements enclosed in `*measurement*` or `**measurement**` are scaled,
 * matching the legacy Python `RecipeMarkdownRenderer` behavior.
 */

import { renderMarkdownHtml } from '@/content/markdown'
import { parseNumberOrFraction } from './parser'

const KITCHEN_FRACTIONS: Array<[number, string]> = [
  [0.125, '1/8'],
  [0.25, '1/4'],
  [0.333, '1/3'],
  [0.375, '3/8'],
  [0.5, '1/2'],
  [0.625, '5/8'],
  [0.667, '2/3'],
  [0.75, '3/4'],
  [0.875, '7/8'],
]

const NON_SCALABLE_UNITS = new Set([
  'c',
  '°c',
  'f',
  '°f',
  'deg',
  'degrees',
  'min',
  'mins',
  'minute',
  'minutes',
  'hr',
  'hrs',
  'hour',
  'hours',
  'sec',
  'secs',
  'second',
  'seconds',
  '%',
  'cm',
  'mm',
  'inch',
  'inches',
  'in',
])

const METRIC_DECIMAL_UNITS = new Set([
  'g',
  'gm',
  'gram',
  'grams',
  'kg',
  'kilo',
  'kilos',
  'kilogram',
  'kilograms',
  'mg',
  'ml',
  'milliliter',
  'milliliters',
  'l',
  'liter',
  'liters',
  'litre',
  'litres',
  'dl',
  'cl',
])

/** Numeric formatting style for scaled recipe measurements. */
export type ScaledNumberStyle = 'fraction' | 'decimal'

function inferNumberStyle(rawToken: string, normalizedUnit: string): ScaledNumberStyle {
  if (rawToken.includes('/')) {
    return 'fraction'
  }
  if (/[.,]/.test(rawToken)) {
    return 'decimal'
  }
  if (normalizedUnit && METRIC_DECIMAL_UNITS.has(normalizedUnit)) {
    return 'decimal'
  }
  return 'fraction'
}

/**
 * Formats a scaled numeric value as a kitchen-friendly fraction or clean decimal,
 * preserving the author's original notation style (`decimal` vs `fraction`).
 *
 * @param value - Scaled positive number
 * @param style - `'fraction'` (default) or `'decimal'`
 * @returns Formatted number string (e.g. "1 1/2", "3/4", "0.5", "2.5", "600")
 */
export function formatScaledNumber(value: number, style: ScaledNumberStyle = 'fraction'): string {
  if (!Number.isFinite(value)) {
    return String(value)
  }

  if (style === 'decimal') {
    const rounded = Number(value.toFixed(2))
    return rounded.toString()
  }

  const whole = Math.floor(value)
  const remainder = value - whole

  if (remainder < 0.02) {
    return String(whole)
  }
  if (remainder > 0.98) {
    return String(whole + 1)
  }

  for (const [fracVal, label] of KITCHEN_FRACTIONS) {
    if (Math.abs(remainder - fracVal) < 0.03) {
      return whole > 0 ? `${whole} ${label}` : label
    }
  }

  return Number(value.toFixed(2)).toString()
}

/**
 * Scales a single measurement text (e.g. "600g", "1 1/2 cups", "2-3 tbsp", "4")
 * by `scaleFactor`. Returns null if the text is not a scalable measurement.
 *
 * @param rawMeasurement - Text inside `*...*` or `**...**`
 * @param scaleFactor - Multiplier (e.g. 0.5, 2)
 * @returns Scaled measurement text or null if not scalable
 */
export function scaleMeasurementText(rawMeasurement: string, scaleFactor: number): string | null {
  const trimmed = rawMeasurement.trim()
  if (!trimmed) {
    return null
  }

  // Range: "2-3 cups" or "1/2 - 1 tsp"
  const rangeMatch = trimmed.match(
    /^(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:[.,]\d+)?)\s*([-–])\s*(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:[.,]\d+)?)(\s*.*)$/,
  )
  if (rangeMatch) {
    const low = parseNumberOrFraction(rangeMatch[1])
    const high = parseNumberOrFraction(rangeMatch[3])
    const unitPart = rangeMatch[4]
    const normalizedUnit = unitPart.trim().toLowerCase()
    if (low === null || high === null || (normalizedUnit && NON_SCALABLE_UNITS.has(normalizedUnit))) {
      return null
    }
    const lowStyle = inferNumberStyle(rangeMatch[1], normalizedUnit)
    const highStyle = inferNumberStyle(rangeMatch[3], normalizedUnit)
    const scaledLow = formatScaledNumber(low * scaleFactor, lowStyle)
    const scaledHigh = formatScaledNumber(high * scaleFactor, highStyle)
    return `${scaledLow}${rangeMatch[2]}${scaledHigh}${unitPart}`
  }

  // Single amount: "600g", "1 1/2 cups", "4"
  const singleMatch = trimmed.match(/^(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:[.,]\d+)?)(\s*.*)$/)
  if (!singleMatch) {
    return null
  }

  const num = parseNumberOrFraction(singleMatch[1])
  const unitPart = singleMatch[2]
  const normalizedUnit = unitPart.trim().toLowerCase()
  if (num === null) {
    return null
  }
  // Distinguish "c" (cup) from temperature "°C": only block °c / °f / time / length
  if (normalizedUnit && normalizedUnit !== 'c' && NON_SCALABLE_UNITS.has(normalizedUnit)) {
    return null
  }

  const style = inferNumberStyle(singleMatch[1], normalizedUnit)
  const scaledNum = formatScaledNumber(num * scaleFactor, style)
  return `${scaledNum}${unitPart}`
}

/**
 * Escapes HTML special characters in attribute values.
 *
 * @param text - Raw string
 * @returns HTML-escaped string
 */
function escapeAttr(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Pre-processes Markdown to scale `*measurement*` and `**measurement**` tokens,
 * then renders and sanitizes HTML via `Bun.markdown`.
 *
 * @param markdown - Markdown section text (ingredients, description, or instructions)
 * @param scaleFactor - Multiplier (default 1)
 * @returns Sanitized HTML string with `<span class="scaled-measurement">` highlights
 */
export function renderScaledMarkdown(markdown: string, scaleFactor: number = 1): string {
  if (!markdown || !markdown.trim()) {
    return ''
  }

  const safeScale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1

  const transformed = markdown.replace(
    /(\*\*|\*)([^*\n]+?)\1/g,
    (fullMatch, delimiter: string, inner: string, offset: number) => {
      const trimmedInner = inner.trim()
      // If inner is a bare number (e.g. `*2*`), check if immediately followed by a non-scalable unit
      // like `*2* minutes` or `*150* °C` so cooking times/temperatures are not scaled.
      if (/^\d+(?:[.,]\d+)?$/.test(trimmedInner)) {
        const trailing = markdown.slice(offset + fullMatch.length)
        const nextWordMatch = trailing.match(/^\s*([°%]?[a-zA-Z°%]+)/)
        if (nextWordMatch && NON_SCALABLE_UNITS.has(nextWordMatch[1].toLowerCase())) {
          return fullMatch
        }
      }

      const scaled = scaleMeasurementText(trimmedInner, safeScale)
      if (!scaled) {
        return fullMatch
      }
      const isStrong = delimiter === '**'
      const tag = isStrong ? 'strong' : 'em'
      const isModified = safeScale !== 1
      const cls = isModified ? 'scaled-measurement is-scaled' : 'scaled-measurement'
      return `<span class="${cls}" data-original="${escapeAttr(trimmedInner)}"><${tag}>${escapeAttr(scaled)}</${tag}></span>`
    },
  )

  return renderMarkdownHtml(transformed)
}
