/**
 * @file Pure math helpers for Par Checks, friendly count units, and batch prep suggestions.
 */

import type { BaseStockUnit, InventoryUnitConversion } from '@/modules/inventory/types'
import { formatStockQuantity, normalizeUnitName } from '@/modules/inventory/units'
import type { FriendlyCountUnit } from './types'

/**
 * Resolves a human-friendly count unit for a Par Check row.
 *
 * A count input box is shown ONLY when an item has an explicit `default_count_unit`
 * (resolved via custom conversions or standard unit names) OR its `base_unit` is `'each'`.
 * Items tracked only in raw `g` or `ml` with no friendly count unit return `null` so staff
 * aren't confronted with a confusing raw gram/milliliter box.
 *
 * @param baseUnit - Item's `base_unit` (`'g' | 'ml' | 'each'`)
 * @param defaultCountUnit - Item's optional `default_count_unit`
 * @param conversions - Custom unit conversions configured on the item
 * @returns FriendlyCountUnit or `null` if no friendly unit is configured
 */
export function resolveFriendlyCountUnit(
  baseUnit: BaseStockUnit,
  defaultCountUnit: string | null | undefined,
  conversions: readonly InventoryUnitConversion[] = [],
): FriendlyCountUnit | null {
  const raw = (defaultCountUnit ?? '').trim()
  if (raw) {
    const exactConv = conversions.find(
      (c) => c.unit_name.toLowerCase() === raw.toLowerCase(),
    )
    if (exactConv && exactConv.to_base_factor > 0) {
      return {
        unitName: exactConv.unit_name.split(' (')[0].trim() || exactConv.unit_name,
        toBaseFactor: exactConv.to_base_factor,
      }
    }
    const norm = normalizeUnitName(raw.split(' (')[0])
    const normConv = conversions.find(
      (c) => normalizeUnitName(c.unit_name.split(' (')[0]) === norm,
    )
    if (normConv && normConv.to_base_factor > 0) {
      return {
        unitName: normConv.unit_name.split(' (')[0].trim() || normConv.unit_name,
        toBaseFactor: normConv.to_base_factor,
      }
    }
    const standardFactor = resolveStandardUnitFactor(norm, baseUnit)
    if (standardFactor !== null) {
      return { unitName: norm, toBaseFactor: standardFactor }
    }
  }

  if (baseUnit === 'each') {
    return { unitName: 'each', toBaseFactor: 1 }
  }

  // Fall back to the first configured custom pack/container conversion (e.g. bottle, flat, ninth pan)
  const firstCustom = conversions.find((c) => c.to_base_factor > 0)
  if (firstCustom) {
    return {
      unitName: firstCustom.unit_name.split(' (')[0].trim() || firstCustom.unit_name,
      toBaseFactor: firstCustom.to_base_factor,
    }
  }

  return null
}

function resolveStandardUnitFactor(unit: string, baseUnit: BaseStockUnit): number | null {
  if (baseUnit === 'each') {
    if (unit === 'each' || unit === 'ea' || unit === 'unit') {
      return 1
    }
    if (unit === 'dozen' || unit === 'doz') {
      return 12
    }
    return null
  }
  if (baseUnit === 'g') {
    if (unit === 'lb' || unit === 'lbs') {
      return 453.592
    }
    if (unit === 'kg') {
      return 1000
    }
    if (unit === 'oz') {
      return 28.3495
    }
    return null
  }
  if (baseUnit === 'ml') {
    if (unit === 'l' || unit === 'liter') {
      return 1000
    }
    if (unit === 'qt' || unit === 'quart') {
      return 946.353
    }
    if (unit === 'gal' || unit === 'gallon') {
      return 3785.412
    }
    if (unit === 'pt' || unit === 'pint') {
      return 473.176
    }
    return null
  }
  return null
}

/**
 * Formats a base quantity using a friendly unit when available (e.g. `4 bottle`),
 * falling back to `formatStockQuantity()`.
 *
 * @param baseQty - Quantity in base unit
 * @param baseUnit - Item base unit
 * @param friendlyUnit - Optional resolved friendly unit
 * @returns Concise display string
 */
export function formatInFriendlyUnit(
  baseQty: number,
  baseUnit: BaseStockUnit,
  friendlyUnit: FriendlyCountUnit | null,
): string {
  if (friendlyUnit && friendlyUnit.toBaseFactor > 0) {
    const val = Math.round((baseQty / friendlyUnit.toBaseFactor) * 100) / 100
    return `${val} ${friendlyUnit.unitName}`
  }
  return formatStockQuantity(baseQty, baseUnit)
}

/** Suggested prep batch calculation result. */
export interface PrepSuggestion {
  shortfallBaseQty: number
  shortfallDisplay: string | null
  suggestedBatches: number
}

/**
 * Computes the shortfall and suggested number of recipe batches (in half-batch increments,
 * minimum `0.5` when below par and `1` when getting ahead at/above par).
 *
 * @param currentBaseQty - Current on-hand quantity in base units
 * @param parBaseQty - Effective par level in base units, or null if unset
 * @param batchYieldBaseQty - Base units produced by 1x batch, or null if unset
 * @param baseUnit - Item base unit
 * @param friendlyUnit - Optional resolved friendly count unit
 * @returns PrepSuggestion with shortfall display and suggested batches
 */
export function computePrepSuggestion(
  currentBaseQty: number,
  parBaseQty: number | null,
  batchYieldBaseQty: number | null,
  baseUnit: BaseStockUnit,
  friendlyUnit: FriendlyCountUnit | null,
): PrepSuggestion {
  if (parBaseQty === null || parBaseQty <= 0 || currentBaseQty >= parBaseQty) {
    return {
      shortfallBaseQty: 0,
      shortfallDisplay: null,
      suggestedBatches: 1,
    }
  }

  const shortfallBaseQty = Math.round((parBaseQty - Math.max(0, currentBaseQty)) * 1000) / 1000
  const shortfallDisplay = formatInFriendlyUnit(shortfallBaseQty, baseUnit, friendlyUnit)

  if (!batchYieldBaseQty || batchYieldBaseQty <= 0) {
    return {
      shortfallBaseQty,
      shortfallDisplay,
      suggestedBatches: 1,
    }
  }

  const rawBatches = shortfallBaseQty / batchYieldBaseQty
  // Round up to nearest 0.5 batch (minimum 0.5) so kitchen staff aren't told to make 1.37 batches
  const rounded = Math.max(0.5, Math.ceil(rawBatches * 2) / 2)
  return {
    shortfallBaseQty,
    shortfallDisplay,
    suggestedBatches: rounded,
  }
}
