/**
 * @file Pure TypeScript unit normalization, same-family conversion, pack/cross-family conversion,
 * human-friendly quantity formatting, and quick-entry expression parser.
 */

import { parseNumberOrFraction } from '@/modules/recipes/parser'
import type { BaseStockUnit, InventoryUnitConversion, UnitOption } from './types'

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
  const rawLower = rawUnit?.trim().toLowerCase() ?? ''
  if (rawLower) {
    const exact = customConversions.find((c) => c.unit_name.trim().toLowerCase() === rawLower)
    if (exact && Number.isFinite(exact.to_base_factor) && exact.to_base_factor > 0) {
      return {
        baseQty: roundQty(qty * exact.to_base_factor),
        normalizedUnit: exact.unit_name,
      }
    }
  }
  if (norm) {
    const custom = customConversions.find((c) => normalizeUnitName(c.unit_name) === norm)
    if (custom && Number.isFinite(custom.to_base_factor) && custom.to_base_factor > 0) {
      return {
        baseQty: roundQty(qty * custom.to_base_factor),
        normalizedUnit: custom.unit_name,
      }
    }
    // Unambiguous prefix match (e.g. `2 bags` matches `bag (50 lbs)` when only one bag size exists)
    const prefixMatches = customConversions.filter((c) =>
      c.unit_name.trim().toLowerCase().startsWith(`${norm} (`),
    )
    if (
      prefixMatches.length === 1 &&
      Number.isFinite(prefixMatches[0].to_base_factor) &&
      prefixMatches[0].to_base_factor > 0
    ) {
      return {
        baseQty: roundQty(qty * prefixMatches[0].to_base_factor),
        normalizedUnit: prefixMatches[0].unit_name,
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

/** Standard same-family unit options shown in `+stockAdjuster` dropdowns. */
const STANDARD_UNITS_BY_BASE: Readonly<Record<BaseStockUnit, readonly { value: string; label: string; factor: number }[]>> = {
  g: [
    { value: 'kg', label: 'kg', factor: 1000 },
    { value: 'g', label: 'g', factor: 1 },
    { value: 'lb', label: 'lb', factor: 453.59237 },
    { value: 'oz', label: 'oz', factor: 28.349523125 },
  ],
  ml: [
    { value: 'l', label: 'L', factor: 1000 },
    { value: 'ml', label: 'ml', factor: 1 },
    { value: 'gal', label: 'gal', factor: 3785.411784 },
    { value: 'qt', label: 'qt', factor: 946.352946 },
    { value: 'cup', label: 'cup', factor: 236.5882365 },
    { value: 'fl oz', label: 'fl oz', factor: 29.5735295625 },
    { value: 'tbsp', label: 'tbsp', factor: 14.78676478125 },
    { value: 'tsp', label: 'tsp', factor: 4.92892159375 },
  ],
  each: [
    { value: 'each', label: 'each', factor: 1 },
    { value: 'dozen', label: 'dozen', factor: 12 },
  ],
}

/**
 * Returns the standard same-family unit options for a base stock unit.
 *
 * @param baseUnit - Item's base stock unit (`g`, `ml`, or `each`)
 * @returns Ordered standard UnitOption array
 */
export function getStandardUnitsForBase(baseUnit: BaseStockUnit): UnitOption[] {
  return (STANDARD_UNITS_BY_BASE[baseUnit] ?? STANDARD_UNITS_BY_BASE.each).map((u) => ({
    value: u.value,
    label: u.label,
    toBaseFactor: u.factor,
    group: 'standard' as const,
  }))
}

/**
 * Builds the complete ordered list of selectable unit options for an inventory item:
 * custom pack/density units first (e.g. `bag (50 lb)`), followed by same-family standard units.
 *
 * @param baseUnit - Item's base stock unit
 * @param conversions - Optional custom pack/density conversions for this item
 * @returns Ordered UnitOption array with `toBaseFactor` for instant client previews
 */
export function getUnitOptionsForItem(
  baseUnit: BaseStockUnit,
  conversions: readonly Pick<InventoryUnitConversion, 'unit_name' | 'to_base_factor' | 'display_amount'>[] = [],
): UnitOption[] {
  const customOptions: UnitOption[] = []
  const seen = new Set<string>()

  for (const c of conversions) {
    const rawName = c.unit_name.trim()
    if (!rawName) {
      continue
    }
    const key = rawName.toLowerCase()
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    const hasParens = rawName.includes('(')
    const detail = c.display_amount?.trim()
      ? c.display_amount.trim()
      : formatStockQuantity(c.to_base_factor, baseUnit)
    customOptions.push({
      value: rawName,
      label: hasParens ? rawName : `${rawName} (${detail})`,
      toBaseFactor: c.to_base_factor,
      group: 'custom',
    })
  }

  const standardOptions = getStandardUnitsForBase(baseUnit).filter((u) => !seen.has(u.value))
  return [...customOptions, ...standardOptions]
}

/**
 * Resolves the smartest default unit for an inventory item in a given operation mode:
 * - `add` (Receive) uses `defaultReceiveUnit` if configured
 * - `use` / `set` (Use / Stock-Take) uses `defaultCountUnit` if configured
 * - Falls back automatically to `kg` (weight), `l` (volume), or `each` (count)
 *
 * @param baseUnit - Item's base stock unit
 * @param mode - Operation mode (`add` | `use` | `set`)
 * @param defaultReceiveUnit - Optional configured receive unit
 * @param defaultCountUnit - Optional configured count/use unit
 * @returns Normalized unit key matching an option in `getUnitOptionsForItem()`
 */
export function resolveDefaultUnit(
  baseUnit: BaseStockUnit,
  mode: 'add' | 'use' | 'set',
  defaultReceiveUnit?: string | null,
  defaultCountUnit?: string | null,
): string {
  const preferred = mode === 'add' ? defaultReceiveUnit : defaultCountUnit
  const trimmedPreferred = preferred?.trim() ?? ''
  if (trimmedPreferred && trimmedPreferred !== 'manual') {
    return trimmedPreferred.includes('(') ? trimmedPreferred : normalizeUnitName(trimmedPreferred)
  }
  if (baseUnit === 'g') {
    return 'kg'
  }
  if (baseUnit === 'ml') {
    return 'l'
  }
  return 'each'
}

/**
 * Parses a natural pack conversion expression such as `"50 lb"`, `"2 kg"`, `"12 bags"`,
 * or `"120 g"` into a base-unit multiplier and clean display label.
 *
 * @param rawAmountExpr - Natural amount expression (e.g. `50 lb`)
 * @param baseUnit - Item's base stock unit
 * @param existingConversions - Existing custom conversions on this item (enables chaining like `1 case = 12 bags`)
 * @returns `{ toBaseFactor, displayAmount }` or `null` if invalid/incompatible
 */
export function parsePackConversionExpression(
  rawAmountExpr: string,
  baseUnit: BaseStockUnit,
  existingConversions: readonly Pick<InventoryUnitConversion, 'unit_name' | 'to_base_factor'>[] = [],
): { toBaseFactor: number; displayAmount: string } | null {
  const trimmed = rawAmountExpr.trim()
  if (!trimmed) {
    return null
  }
  const parsed = parseQuantityExpression(trimmed)
  if (!parsed || parsed.factor <= 0) {
    return null
  }
  const unitToConvert = parsed.unit ?? baseUnit
  const converted = convertToBaseUnit(parsed.factor, unitToConvert, baseUnit, existingConversions)
  if (!converted || converted.baseQty <= 0) {
    return null
  }
  const displayAmount = parsed.unit ? `${parsed.factor} ${parsed.unit}` : formatStockQuantity(converted.baseQty, baseUnit)
  return {
    toBaseFactor: converted.baseQty,
    displayAmount,
  }
}

/** Parsed pack conversion rule from a multi-line textarea entry. */
export interface ParsedPackRule {
  unitName: string
  toBaseFactor: number
  displayAmount: string
  sourceLine: string
}

/**
 * Parses a multi-line pack & unit conversion textarea where each line is one of:
 * - 2-part weight/volume/count: `bag, 50 lbs` | `box, 10 kg` | `case, 32`
 * - 3-part multi-pack with per-unit measure: `case, 6, 1 gal` | `case, 12, 0.5 l`
 *
 * Blank lines and `#` comment lines are skipped. Duplicate pack types with different sizes
 * (e.g. `bag, 50 lbs` and `bag, 25 lbs`) produce distinct `unitName` labels (`bag (50 lbs)`, `bag (25 lbs)`).
 *
 * @param rawText - Multi-line textarea content
 * @param baseUnit - Target item's `base_unit` (`g`, `ml`, or `each`)
 * @returns `{ rules, errors }`
 */
export function parsePackLinesTextarea(
  rawText: string,
  baseUnit: BaseStockUnit,
): { rules: ParsedPackRule[]; errors: string[] } {
  const rules: ParsedPackRule[] = []
  const errors: string[] = []
  const seenNames = new Set<string>()
  const lines = rawText.split(/\r?\n/)

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const lineNum = i + 1
    const parts = trimmed
      .split(',')
      .map((p) => p.trim())
      .filter((p) => p.length > 0)

    if (parts.length < 2 || parts.length > 3) {
      errors.push(
        `Line ${lineNum} ("${trimmed}"): expected "unit, amount" (e.g. "bag, 50 lbs") or "unit, count, per-unit" (e.g. "case, 6, 1 gal").`,
      )
      continue
    }

    const packType = normalizeUnitName(parts[0])
    if (!packType) {
      errors.push(`Line ${lineNum}: missing unit name before comma.`)
      continue
    }

    if (parts.length === 2) {
      const parsed = parsePackConversionExpression(parts[1], baseUnit)
      if (!parsed) {
        errors.push(
          `Line ${lineNum} ("${trimmed}"): "${parts[1]}" cannot be converted to ${baseUnit}.`,
        )
        continue
      }
      const displayAmount = parts[1]
      const unitName = `${packType} (${displayAmount})`
      const key = unitName.toLowerCase()
      if (seenNames.has(key)) {
        errors.push(`Line ${lineNum}: duplicate pack "${unitName}".`)
        continue
      }
      seenNames.add(key)
      rules.push({
        unitName,
        toBaseFactor: parsed.toBaseFactor,
        displayAmount,
        sourceLine: `${packType}, ${displayAmount}`,
      })
    } else {
      // 3-part: `case, 6, 1 gal` -> count * per-unit measure
      const count = parseNumberOrFraction(parts[1])
      if (count === null || !Number.isFinite(count) || count <= 0) {
        errors.push(`Line ${lineNum} ("${trimmed}"): "${parts[1]}" must be a positive count.`)
        continue
      }
      const perUnit = parsePackConversionExpression(parts[2], baseUnit)
      if (!perUnit) {
        errors.push(
          `Line ${lineNum} ("${trimmed}"): "${parts[2]}" cannot be converted to ${baseUnit}.`,
        )
        continue
      }
      const totalBase = roundQty(count * perUnit.toBaseFactor)
      const displayAmount = `${count} × ${parts[2]}`
      const unitName = `${packType} (${displayAmount})`
      const key = unitName.toLowerCase()
      if (seenNames.has(key)) {
        errors.push(`Line ${lineNum}: duplicate pack "${unitName}".`)
        continue
      }
      seenNames.add(key)
      rules.push({
        unitName,
        toBaseFactor: totalBase,
        displayAmount,
        sourceLine: `${packType}, ${parts[1]}, ${parts[2]}`,
      })
    }
  }

  return { rules, errors }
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
