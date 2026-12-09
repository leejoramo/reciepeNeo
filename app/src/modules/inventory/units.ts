/**
 * @file Pure TypeScript unit normalization, same-family conversion, pack/cross-family conversion,
 * human-friendly quantity formatting, and quick-entry expression parser.
 */

import { parseNumberOrFraction } from '@/modules/recipes/parser'
import type { BaseStockUnit, InventoryUnitConversion } from './types'

/** Built-in mass conversion factors to grams (`g`). */
const MASS_TO_GRAMS: Readonly<Record<string, number>> = {
  mg: 0.001,
  g: 1,
  kg: 1000,
  oz: 28.349523125,
  lb: 453.59237,
}

/** Built-in volume conversion factors to milliliters (`ml`). */
const VOLUME_TO_ML: Readonly<Record<string, number>> = {
  ml: 1,
  cl: 10,
  dl: 100,
  l: 1000,
  tsp: 4.92892159375,
  tbsp: 14.78676478125,
  'fl oz': 29.5735295625,
  cup: 236.5882365,
  pt: 473.176473,
  qt: 946.352946,
  gal: 3785.411784,
}

/** Built-in count conversion factors to `each`. */
const COUNT_TO_EACH: Readonly<Record<string, number>> = {
  each: 1,
  dozen: 12,
}

/** Common unit spelling variants normalized to canonical short keys. */
const UNIT_ALIASES: Readonly<Record<string, string>> = {
  mg: 'mg',
  milligram: 'mg',
  milligrams: 'mg',
  g: 'g',
  gr: 'g',
  gm: 'g',
  gram: 'g',
  grams: 'g',
  kg: 'kg',
  kgs: 'kg',
  kilo: 'kg',
  kilos: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
  oz: 'oz',
  ozs: 'oz',
  ounce: 'oz',
  ounces: 'oz',
  lb: 'lb',
  lbs: 'lb',
  pound: 'lb',
  pounds: 'lb',
  ml: 'ml',
  milliliter: 'ml',
  milliliters: 'ml',
  millilitre: 'ml',
  millilitres: 'ml',
  cl: 'cl',
  dl: 'dl',
  l: 'l',
  lt: 'l',
  liter: 'l',
  liters: 'l',
  litre: 'l',
  litres: 'l',
  tsp: 'tsp',
  tsps: 'tsp',
  teaspoon: 'tsp',
  teaspoons: 'tsp',
  tbsp: 'tbsp',
  tbsps: 'tbsp',
  tbs: 'tbsp',
  tbl: 'tbsp',
  tbls: 'tbsp',
  tablespoon: 'tbsp',
  tablespoons: 'tbsp',
  'fl oz': 'fl oz',
  floz: 'fl oz',
  'fluid ounce': 'fl oz',
  'fluid ounces': 'fl oz',
  cup: 'cup',
  cups: 'cup',
  c: 'cup',
  pt: 'pt',
  pint: 'pt',
  pints: 'pt',
  qt: 'qt',
  quart: 'qt',
  quarts: 'qt',
  gal: 'gal',
  gallon: 'gal',
  gallons: 'gal',
  each: 'each',
  ea: 'each',
  pc: 'each',
  pcs: 'each',
  piece: 'each',
  pieces: 'each',
  unit: 'each',
  units: 'each',
  dozen: 'dozen',
  doz: 'dozen',
}

/** Vague/non-convertible kitchen units that should degrade gracefully instead of erroring. */
const VAGUE_UNITS = new Set([
  'pinch',
  'pinches',
  'dash',
  'dashes',
  'handful',
  'handfuls',
  'splash',
  'drizzle',
  'sprinkle',
  'bunch',
  'sprig',
  'sprigs',
  'clove',
  'cloves',
  'slice',
  'slices',
  'taste',
  'to taste',
])

/** Result of converting a recipe or user-entered quantity into an item's base stock unit. */
export interface UnitConversionResult {
  baseQty: number
  normalizedUnit: string
}

/** Parsed result of a quick-entry quantity expression like `+2 bags`, `-500g`, or `1.5 kg`. */
export interface ParsedQuantityExpression {
  sign: '+' | '-' | null
  factor: number
  unit: string | null
}

/**
 * Normalizes a unit string (lowercased, trimmed, stripped trailing periods, mapped through
 * standard aliases or simple singularization for custom pack units like `bags` -> `bag`).
 *
 * @param rawUnit - Raw unit string (may be null or empty)
 * @returns Normalized unit key (empty string when unitless)
 */
export function normalizeUnitName(rawUnit: string | null | undefined): string {
  if (!rawUnit) {
    return ''
  }
  const cleaned = rawUnit.trim().toLowerCase().replace(/\.+$/g, '').replace(/\s+/g, ' ')
  if (!cleaned) {
    return ''
  }
  if (UNIT_ALIASES[cleaned]) {
    return UNIT_ALIASES[cleaned]
  }
  // Simple singularization for custom pack units (bags -> bag, boxes -> box, cases -> case)
  if (cleaned.length > 3 && /(?:ch|sh|x|ss|z)es$/.test(cleaned)) {
    return cleaned.slice(0, -2)
  }
  if (cleaned.length > 2 && cleaned.endsWith('s') && !cleaned.endsWith('ss')) {
    const singular = cleaned.slice(0, -1)
    if (UNIT_ALIASES[singular]) {
      return UNIT_ALIASES[singular]
    }
    return singular
  }
  return cleaned
}

/**
 * Checks whether a raw unit is a vague kitchen measure (`pinch`, `dash`, `to taste`, etc.).
 *
 * @param rawUnit - Raw unit string
 * @returns True if the unit is vague/unmeasured
 */
export function isVagueUnit(rawUnit: string | null | undefined): boolean {
  if (!rawUnit) {
    return false
  }
  return VAGUE_UNITS.has(rawUnit.trim().toLowerCase())
}

/**
 * Suggests a sensible default `BaseStockUnit` (`g`, `ml`, or `each`) from a recipe measurement unit.
 *
 * @param rawUnit - Unit parsed from a recipe line (e.g. `g`, `tbsp`, `large`, `null`)
 * @returns Suggested base stock unit
 */
export function suggestBaseUnitFromRecipeUnit(rawUnit: string | null | undefined): BaseStockUnit {
  const norm = normalizeUnitName(rawUnit)
  if (norm && norm in MASS_TO_GRAMS) {
    return 'g'
  }
  if (norm && norm in VOLUME_TO_ML) {
    return 'ml'
  }
  return 'each'
}

/**
 * Converts a numeric quantity + unit into an inventory item's `baseUnit` (`g`, `ml`, or `each`).
 * Checks per-item custom conversions first (e.g. `1 bag = 2000 g`, `1 cup = 120 g`), then
 * falls back to automatic same-family math (`g↔kg↔oz↔lb`, `ml↔L↔tsp↔tbsp↔cup`, `each↔dozen`).
 * Returns `null` gracefully when no valid conversion exists.
 *
 * @param qty - Positive or signed numeric quantity
 * @param rawUnit - Input unit string (null/empty treated as `each` when baseUnit is `each`)
 * @param baseUnit - Target base stock unit of the inventory item
 * @param customConversions - Optional item-specific pack or cross-family conversions
 * @returns `{ baseQty, normalizedUnit }` or `null` if unconvertible
 */
export function convertToBaseUnit(
  qty: number,
  rawUnit: string | null | undefined,
  baseUnit: BaseStockUnit,
  customConversions: readonly Pick<InventoryUnitConversion, 'unit_name' | 'to_base_factor'>[] = [],
): UnitConversionResult | null {
  if (!Number.isFinite(qty)) {
    return null
  }
  const norm = normalizeUnitName(rawUnit)

  // 1. Custom item-specific pack or cross-family conversion takes priority
  if (norm) {
    const custom = customConversions.find((c) => normalizeUnitName(c.unit_name) === norm)
    if (custom && Number.isFinite(custom.to_base_factor) && custom.to_base_factor > 0) {
      return {
        baseQty: roundQty(qty * custom.to_base_factor),
        normalizedUnit: norm,
      }
    }
  }

  // 2. Unitless input defaults cleanly to `baseUnit` when entering stock, or `each` for counts
  if (!norm) {
    if (baseUnit === 'each') {
      return { baseQty: roundQty(qty), normalizedUnit: 'each' }
    }
    return null
  }

  // 3. Automatic same-family conversions
  if (baseUnit === 'g' && norm in MASS_TO_GRAMS) {
    return { baseQty: roundQty(qty * MASS_TO_GRAMS[norm]), normalizedUnit: norm }
  }
  if (baseUnit === 'ml' && norm in VOLUME_TO_ML) {
    return { baseQty: roundQty(qty * VOLUME_TO_ML[norm]), normalizedUnit: norm }
  }
  if (baseUnit === 'each' && norm in COUNT_TO_EACH) {
    return { baseQty: roundQty(qty * COUNT_TO_EACH[norm]), normalizedUnit: norm }
  }

  return null
}

/**
 * Parses a human-friendly quick-entry stock expression such as `+2 bags`, `-500g`, `1.5 kg`,
 * `1 1/2 cups`, or `12`.
 *
 * @param rawInput - User-typed expression
 * @returns Parsed `{ sign, factor, unit }` or `null` if invalid
 */
export function parseQuantityExpression(rawInput: string): ParsedQuantityExpression | null {
  const trimmed = rawInput.trim()
  if (!trimmed) {
    return null
  }

  let sign: '+' | '-' | null = null
  let rest = trimmed
  if (rest.startsWith('+') || rest.startsWith('-')) {
    sign = rest[0] as '+' | '-'
    rest = rest.slice(1).trim()
  }

  const match = rest.match(/^(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:[.,]\d+)?)\s*(.*)$/)
  if (!match) {
    return null
  }

  const factor = parseNumberOrFraction(match[1])
  if (factor === null || !Number.isFinite(factor)) {
    return null
  }

  const unit = match[2].trim() || null
  return { sign, factor, unit }
}

/**
 * Formats a base-unit stock quantity for clean human display:
 * - `g` >= 1,000 displays as `kg` (e.g. `2400` -> `2.4 kg`, `450` -> `450 g`)
 * - `ml` >= 1,000 displays as `L` (e.g. `1500` -> `1.5 L`, `250` -> `250 ml`)
 * - `each` displays as a clean number with optional unit label (e.g. `12`)
 *
 * @param baseQty - Quantity in the item's `baseUnit`
 * @param baseUnit - Item's base stock unit
 * @returns Human-readable quantity string
 */
export function formatStockQuantity(baseQty: number, baseUnit: BaseStockUnit): string {
  const safe = Number.isFinite(baseQty) ? baseQty : 0
  const abs = Math.abs(safe)

  if (baseUnit === 'g') {
    if (abs >= 1000) {
      return `${formatCleanNumber(safe / 1000)} kg`
    }
    return `${formatCleanNumber(safe)} g`
  }
  if (baseUnit === 'ml') {
    if (abs >= 1000) {
      return `${formatCleanNumber(safe / 1000)} L`
    }
    return `${formatCleanNumber(safe)} ml`
  }
  return `${formatCleanNumber(safe)}`
}

function roundQty(value: number): number {
  return Math.round(value * 1000) / 1000
}

function formatCleanNumber(value: number): string {
  const rounded = Math.round(value * 100) / 100
  if (Object.is(rounded, -0)) {
    return '0'
  }
  return Number.isInteger(rounded) ? String(rounded) : String(rounded)
}
